import { UsuarioModel } from "../models/usuario.js";
import { sendWelcomeEmail } from "../config/mail.js";

import { normalizarNivel } from "../utils/nivelArbitral.js";

export class UsuarioController {
  // El rol ADM no se asigna: sólo existe un ADM y es la cuenta ADMIN.
  static ROLES_VALIDOS = ["GER", "SUP", "ARB", "CNT", "REV"];

  static getAll = async (req, res) => {
    try {
      // Extraer el término de búsqueda
      const { q } = req.query;

      const usuarios = await UsuarioModel.getAll(q);

      if (!usuarios) {
        return res.status(500).json({
          message: "Error al obtener usuarios",
        });
      }

      return res.json({
        data: usuarios,
        search: q,
        total: usuarios.length,
      });
    } catch (error) {
      console.log("Error al obtener usuarios.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  static getById = async (req, res) => {
    try {
      const { id } = req.params;

      const usuario = await UsuarioModel.getById(id);

      if (!usuario)
        return res.status(404).json({ message: "Usuario no encontrado" });

      return res.json(usuario);
    } catch (error) {
      console.log("Error al obtener usuario.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  static getByUser = async (req, res) => {
    try {
      const { username } = req.params;

      const usuario = await UsuarioModel.getByUser(username);

      if (!usuario)
        return res.status(404).json({ message: "Usuario no encontrado" });

      return res.json(usuario);
    } catch (error) {
      console.log("Error al obtener usuario.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  static create = async (req, res) => {
    try {
      const { nombres, apellidos, documento, email, roles, rol } = req.body;
      // El formulario envía `tipoDocumento` (camelCase); se acepta también la
      // clave snake_case por compatibilidad con clientes anteriores.
      const tipo_documento = req.body.tipo_documento ?? req.body.tipoDocumento;
      // El formulario envía `roles` (array). Se acepta también el `rol` único
      // heredado por compatibilidad hacia atrás.
      const rolesSolicitados = Array.isArray(roles) ? roles : rol ? [rol] : [];

      // Se validan TODOS los códigos antes de tocar la BD: con un código
      // inexistente el SP fallaría a mitad de ejecución y dejaría un usuario
      // sin rol. Se deduplican para no romper la PK de usuario_rol.
      const rolesUnicos = [...new Set(rolesSolicitados.filter(Boolean))];
      const rolesValidos =
        rolesUnicos.length > 0 &&
        rolesUnicos.every((codigo) =>
          UsuarioController.ROLES_VALIDOS.includes(codigo),
        );
      if (!rolesValidos) {
        return res.status(400).json({
          message:
            "Rol inválido. Valores permitidos: GER, SUP, ARB, CNT, REV",
        });
      }

      // El nivel-rango sólo aplica a árbitros (S1/S7): con rol ARB es
      // obligatorio y válido (S8); sin ARB no se pide ni se escribe.
      let nivelNormalizado = null;
      if (rolesUnicos.includes("ARB")) {
        const nivel = req.body.nivel;
        const tieneDatos =
          nivel && (nivel.categoria != null || nivel.rango != null);
        if (!tieneDatos) {
          return res.status(400).json({
            message: "El nivel-rango es obligatorio para árbitros",
          });
        }
        nivelNormalizado = normalizarNivel(nivel.categoria, nivel.rango);
        if (!nivelNormalizado) {
          return res.status(400).json({ message: "Nivel-rango inválido" });
        }
      }

      const newUsuario = await UsuarioModel.create(
        nombres,
        apellidos,
        tipo_documento,
        documento,
        email,
        rolesUnicos,
        nivelNormalizado,
        req.user?.id ?? null,
      );

      if (!newUsuario)
        return res.status(204).json({ error: "Usuario no creado" });

      // Enviar el correo de bienvenida con las credenciales solo si se generó
      // el username y hay email. sendWelcomeEmail nunca propaga errores, así
      // que un fallo de SMTP no interrumpe la creación del usuario.
      if (newUsuario.username && newUsuario.email) {
        await sendWelcomeEmail({
          to: newUsuario.email,
          // Igual que la plantilla de designación: el saludo usa el nombre
          // completo del empleado, nunca el nombre de usuario.
          nombre:
            `${nombres ?? ""} ${apellidos ?? ""}`.trim() ||
            newUsuario.username,
          username: newUsuario.username,
          password: newUsuario.temporaryPassword,
        });
      }

      // La contraseña temporal es exclusiva del correo; no se expone al cliente.
      return res.json({
        message: newUsuario.message,
        username: newUsuario.username,
      });
    } catch (error) {
      console.log("Error al crear usuario.", error);
      // La unicidad de empleados.documento la garantiza el índice UNIQUE de la
      // tabla (atómico en INSERT y UPDATE); el ER_DUP_ENTRY (1062) es un
      // documento repetido, no un error interno.
      if (error?.errno === 1062) {
        return res.status(409).json({ message: "El documento ya existe." });
      }
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  static update = async (req, res) => {
    try {
      const { id } = req.params;
      // La cuenta ADMIN no se controla desde la API, ni con rol ADM.
      if (await UsuarioModel.esCuentaAdmin(id)) {
        return res
          .status(403)
          .json({ message: "La cuenta ADMIN no se puede modificar." });
      }
      const { email, activo, roles } = req.body;
      if (Array.isArray(roles) && roles.includes("ADM")) {
        return res
          .status(400)
          .json({ message: "El rol ADM no se puede asignar." });
      }
      const updatedUsuario = await UsuarioModel.update(
        id,
        email,
        activo,
        roles,
      );

      if (!updatedUsuario)
        return res.status(204).json({ error: "Usuario no actualizado" });

      return res.json(updatedUsuario);
    } catch (error) {
      console.log("Error al actualizar usuario.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  static updatePass = async (req, res) => {
    try {
      const { id } = req.params;
      // La cuenta ADMIN sólo la administra quien la usa: otro ADM/GER no puede
      // resetearle la contraseña (su cambio propio sigue funcionando).
      if (
        (await UsuarioModel.esCuentaAdmin(id)) &&
        Number(req.user?.id) !== Number(id)
      ) {
        return res.status(403).json({
          message: "La cuenta ADMIN sólo puede cambiar su propia contraseña.",
        });
      }
      const { password } = req.body;
      const user = await UsuarioModel.getUserCredentialsById(id);
      if (!user) {
        return res.status(401).json({ message: "Usuario no encontrado" });
      }

      const isPasswordValid = !(await UsuarioModel.verifyPassword(
        password,
        user.pass_hash,
      ));
      if (!isPasswordValid) {
        return res
          .status(401)
          .json({ message: "La nueva contraseña es la misma que la anterior" });
      }

      const updatedUsuario = await UsuarioModel.updatePass(id, password);

      if (!updatedUsuario)
        return res.status(204).json({ error: "Contraseña no actualizada" });

      return res.json(updatedUsuario);
    } catch (error) {
      console.log("Error al actualizar la contraseña.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  static delete = async (req, res) => {
    try {
      const { id } = req.params;

      if (await UsuarioModel.esCuentaAdmin(id)) {
        return res
          .status(403)
          .json({ message: "La cuenta ADMIN no se puede eliminar." });
      }

      const deletedUsuario = await UsuarioModel.delete(id);

      if (!deletedUsuario)
        return res.status(204).json({ error: "Usuario no eliminado" });

      return res.json(deletedUsuario);
    } catch (error) {
      console.log("Error al eliminar usuario.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };
}
