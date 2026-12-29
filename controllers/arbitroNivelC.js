import { EmpleadoModel } from "../models/empleado.js";
import { ArbitroNivelModel } from "../models/arbitroNivel.js";
import { ParametrosModel } from "../models/parametros.js";
import { normalizarNivel } from "../utils/nivelArbitral.js";

const invalidId = (raw) => {
  const n = Number(raw);
  return !Number.isInteger(n) || n <= 0;
};

// Fecha ISO YYYY-MM-DD válida, o null para limpiar; `undefined` = no se envía.
// Devuelve null cuando el valor no es una fecha válida.
const parseFecha = (valor) => {
  if (valor === null || valor === "") return { ok: true, valor: null };
  if (typeof valor !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) {
    return { ok: false };
  }
  const fecha = new Date(`${valor}T00:00:00Z`);
  if (
    Number.isNaN(fecha.getTime()) ||
    fecha.toISOString().slice(0, 10) !== valor
  ) {
    return { ok: false };
  }
  return { ok: true, valor };
};

// Payload de lectura: fila vigente saneada (sin el blob) + historial.
const respuestaNivel = async (idEmpleado) => {
  const [fila, historial] = await Promise.all([
    ArbitroNivelModel.getByEmpleado(idEmpleado),
    ArbitroNivelModel.getHistorial(idEmpleado),
  ]);
  const bytes = Number(fila?.certificado_bytes || 0);
  const nivel = fila
    ? {
        id_empleado: fila.id_empleado,
        categoria: fila.categoria,
        rango: fila.rango,
        especialidad: fila.especialidad,
        fecha_inicio: fila.fecha_inicio,
        fecha_ultimo_curso: fila.fecha_ultimo_curso,
        fecha_registro: fila.fecha_registro,
        certificado: { cargado: bytes > 0, bytes },
      }
    : null;
  return { nivel, historial: historial || [] };
};

const empleadoExiste = async (idEmpleado) => {
  const empleado = await EmpleadoModel.getById(idEmpleado);
  return Boolean(empleado);
};

export class ArbitroNivelController {
  // GET /api/empleados/:id/nivel
  static getNivel = async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (invalidId(id)) {
        return res.status(400).json({ message: "id de empleado inválido" });
      }
      return res.json(await respuestaNivel(id));
    } catch (error) {
      console.log("Error al obtener el nivel arbitral.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // PATCH /api/empleados/:id/nivel
  // Body: { especialidad?, fecha_inicio?, fecha_ultimo_curso? }
  // El nivel-rango NO se edita aquí (sólo por alta o ascenso): si el cuerpo
  // trae `categoria` o `rango` se rechaza con 400.
  static updateNivel = async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (invalidId(id)) {
        return res.status(400).json({ message: "id de empleado inválido" });
      }
      const body = req.body ?? {};
      if (
        Object.prototype.hasOwnProperty.call(body, "categoria") ||
        Object.prototype.hasOwnProperty.call(body, "rango")
      ) {
        return res.status(400).json({
          message: "El nivel-rango no se edita desde la hoja de vida",
        });
      }
      if (!(await empleadoExiste(id))) {
        return res.status(404).json({ message: "Empleado no encontrado" });
      }

      const datos = {};

      if (body.especialidad !== undefined) {
        if (body.especialidad === null || body.especialidad === "") {
          datos.especialidad = null;
        } else {
          const catalogo =
            (await ParametrosModel.getTablasCodigos("ARBITROS_ESPECIALIDAD")) ||
            [];
          const codigos = catalogo.map((fila) => String(fila.codigo));
          const valor = String(body.especialidad).trim().toUpperCase();
          if (!codigos.includes(valor)) {
            return res.status(400).json({ message: "Especialidad inválida" });
          }
          datos.especialidad = valor;
        }
      }

      for (const campo of ["fecha_inicio", "fecha_ultimo_curso"]) {
        if (body[campo] !== undefined) {
          const fecha = parseFecha(body[campo]);
          if (!fecha.ok) {
            return res.status(400).json({ message: `${campo} inválida` });
          }
          datos[campo] = fecha.valor;
        }
      }

      const resultado = await ArbitroNivelModel.upsertPerfil(id, datos);
      return res.json(resultado);
    } catch (error) {
      console.log("Error al actualizar el nivel arbitral.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // POST /api/empleados/:id/ascensos  (ADM/GER)
  // Body: { categoria, rango? }. Flujo sin restricciones (S6): cualquier combo
  // válido de S8 se acepta como nivel nuevo.
  static registrarAscenso = async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (invalidId(id)) {
        return res.status(400).json({ message: "id de empleado inválido" });
      }
      const { categoria, rango } = req.body ?? {};
      const nivel = normalizarNivel(categoria, rango);
      if (!nivel) {
        return res.status(400).json({ message: "Nivel-rango inválido" });
      }
      if (!(await empleadoExiste(id))) {
        return res.status(404).json({ message: "Empleado no encontrado" });
      }

      await ArbitroNivelModel.registrarAscenso({
        idEmpleado: id,
        categoria: nivel.categoria,
        rango: nivel.rango,
        idUsuarioRegistro: req.user?.id ?? null,
      });

      return res.status(201).json({
        message: "Ascenso registrado exitosamente",
        ...(await respuestaNivel(id)),
      });
    } catch (error) {
      console.log("Error al registrar el ascenso.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // POST /api/empleados/:id/nivel/certificado  (multipart, campo `archivo`)
  static uploadCertificado = async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (invalidId(id)) {
        return res.status(400).json({ message: "id de empleado inválido" });
      }
      if (!req.file || !req.file.buffer) {
        return res
          .status(400)
          .json({ message: "El archivo PDF es obligatorio" });
      }
      await ArbitroNivelModel.upsertCertificado(id, req.file.buffer);
      return res
        .status(201)
        .json({ message: "Certificado guardado exitosamente" });
    } catch (error) {
      console.log("Error al guardar el certificado del curso.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // GET /api/empleados/:id/nivel/certificado
  static getCertificadoArchivo = async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (invalidId(id)) {
        return res.status(400).json({ message: "id de empleado inválido" });
      }
      const fila = await ArbitroNivelModel.getCertificado(id);
      if (!fila || !fila.certificado_curso) {
        return res.status(404).json({ message: "Certificado no encontrado" });
      }
      const buffer = fila.certificado_curso;
      res.set({
        "Content-Type": "application/pdf",
        "Content-Length": buffer.length,
        "Content-Disposition":
          'attachment; filename="certificado-curso.pdf"',
      });
      return res.send(buffer);
    } catch (error) {
      console.log("Error al descargar el certificado del curso.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // DELETE /api/empleados/:id/nivel/certificado
  static deleteCertificado = async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (invalidId(id)) {
        return res.status(400).json({ message: "id de empleado inválido" });
      }
      const rows = await ArbitroNivelModel.deleteCertificado(id);
      if (!rows || rows.affectedRows === 0) {
        return res.status(404).json({ message: "Certificado no encontrado" });
      }
      return res.json({ message: "Certificado eliminado exitosamente" });
    } catch (error) {
      console.log("Error al eliminar el certificado del curso.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };
}
