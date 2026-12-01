import { EmpleadoModel, TIPOS_ANEXO } from "../models/empleado.js";
import { UbicacionModel } from "../models/ubicacion.js";
import { redimensionarFoto } from "../middlewares/uploadM.js";

/**
 * Valida un id de catálogo que llega como campo del formulario (multipart
 * siempre manda texto) o como JSON. Devuelve el entero listo para la base,
 * `null` cuando el cliente pide limpiar el campo y `undefined` cuando la
 * petición no lo envió (no se toca la columna).
 *
 * @param {unknown} valor
 * @param {string} etiqueta nombre del catálogo para el mensaje en español
 * @param {(id: number) => Promise<boolean>} existe
 * @returns {Promise<{ ok: true, valor?: number | null } | { ok: false, message: string }>}
 */
const resolverIdCatalogo = async (valor, etiqueta, existe) => {
  if (valor === undefined) return { ok: true, valor: undefined };
  if (valor === null || valor === "") return { ok: true, valor: null };

  const texto = typeof valor === "string" ? valor.trim() : valor;
  const esEnteroPositivo =
    (typeof texto === "number" && Number.isInteger(texto) && texto > 0) ||
    (typeof texto === "string" && /^\d+$/.test(texto) && Number(texto) > 0);

  if (!esEnteroPositivo) {
    return {
      ok: false,
      message: `El ${etiqueta} debe ser un número entero positivo`,
    };
  }

  const id = Number(texto);
  if (!(await existe(id))) {
    return { ok: false, message: `El ${etiqueta} seleccionado no existe` };
  }

  return { ok: true, valor: id };
};

/**
 * Build a safe filename for the Content-Disposition header.
 * Prefers `nombre_anexo`, falls back to the annex type; strips quotes,
 * backslashes and control characters (incl. CR/LF) and guarantees a `.pdf`
 * suffix so the header can never be broken by user-controlled input.
 */
const buildAnexoFilename = (nombre_anexo, tipo) => {
  const raw =
    typeof nombre_anexo === "string" && nombre_anexo.trim()
      ? nombre_anexo
      : tipo;
  const safe = raw.replace(/[\u0000-\u001F"\\]/g, "").trim();
  const base = safe || tipo;
  return base.toLowerCase().endsWith(".pdf") ? base : `${base}.pdf`;
};

export class EmpleadoController {
  static getEmpleadoId = async (req, res) => {
    try {
      const { id } = req.params;
      const empleadoId = await EmpleadoModel.getEmpleadoId(id);

      if (!empleadoId)
        return res
          .status(404)
          .json({ message: "ID del empleado no encontrado" });

      return res.json(empleadoId);
    } catch (error) {
      console.log("Error al obtener el ID del empleado.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  static getById = async (req, res) => {
    try {
      const { id } = req.params;

      const empleado = await EmpleadoModel.getById(id);

      if (!empleado)
        return res.status(404).json({ message: "Empleado no encontrado" });

      return res.json(empleado);
    } catch (error) {
      console.log("Error al obtener usuario.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  static getAnexosById = async (req, res) => {
    try {
      const { id } = req.params;
      const anexos = await EmpleadoModel.getAnexosById(id);
      return res.json(anexos);
    } catch (error) {
      console.log("Error al obtener anexos.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // Streams the stored PDF as a binary download (never wrapped in JSON).
  static getAnexoArchivo = async (req, res) => {
    try {
      const { id, tipo } = req.params; // id_empleado, tipo_anexo

      if (!TIPOS_ANEXO.includes(tipo))
        return res.status(400).json({ message: "Tipo de anexo inválido" });

      const anexo = await EmpleadoModel.getAnexoArchivo(id, tipo);

      if (!anexo || !anexo.archivo_anexo)
        return res.status(404).json({ message: "Anexo no encontrado" });

      const buffer = anexo.archivo_anexo; // Buffer (MEDIUMBLOB)
      const filename = buildAnexoFilename(anexo.nombre_anexo, tipo);

      res.set({
        "Content-Type": "application/pdf",
        "Content-Length": buffer.length,
        "Content-Disposition": `inline; filename="${filename}"`,
      });

      return res.send(buffer);
    } catch (error) {
      console.log("Error al descargar el anexo.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  static updateEmpleado = async (req, res) => {
    try {
      const { id } = req.params;
      const updateData = { ...req.body };

      // These are transport-only fields, never persisted.
      delete updateData.id_usuario;
      const removeFoto = updateData.eliminar_foto === "1";
      delete updateData.eliminar_foto;

      // S4: el departamento se deriva del municipio; el id se valida contra el
      // catálogo antes de tocar la base.
      const municipio = await resolverIdCatalogo(
        updateData.id_municipio,
        "municipio",
        UbicacionModel.existeMunicipio,
      );
      if (!municipio.ok)
        return res.status(400).json({ message: municipio.message });
      if (municipio.valor === undefined) delete updateData.id_municipio;
      else updateData.id_municipio = municipio.valor;

      // S1: el país es un dato fijo de la ficha, no un campo libre del cliente.
      updateData.pais = "Colombia";

      // The photo travels as a multipart file (multer -> req.file). Only touch
      // `foto` when the client actually changed it; otherwise leave it out so
      // the stored BLOB is preserved.
      if (req.file) {
        updateData.foto = await redimensionarFoto(req.file.buffer);
      } else if (removeFoto) {
        updateData.foto = null;
      } else {
        delete updateData.foto;
      }

      const updatedEmpleado = await EmpleadoModel.updateEmpleado(
        id,
        updateData,
      );

      if (!updatedEmpleado.rows || updatedEmpleado.rows.affectedRows === 0)
        return res
          .status(204)
          .json({ error: "Información básica no actualizada" });

      return res.json(updatedEmpleado);
    } catch (error) {
      console.log("Error al actualizar la información básica.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  static updateEmpleadoSalud = async (req, res) => {
    try {
      const { id } = req.params;
      const updateData = { ...req.body };

      const updatedEmpleadoSalud = await EmpleadoModel.updateEmpleadoSalud(
        id,
        updateData,
      );

      if (
        !updatedEmpleadoSalud.rows ||
        updatedEmpleadoSalud.rows.affectedRows === 0
      )
        return res
          .status(204)
          .json({ error: "Información de salud no actualizada" });

      return res.json(updatedEmpleadoSalud);
    } catch (error) {
      console.log("Error al actualizar la información de salud.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  static updateEmpleadoFinanciero = async (req, res) => {
    try {
      const { id } = req.params;
      const updateData = { ...req.body };

      // S5: el banco es un id del catálogo; se valida antes de tocar la base.
      const banco = await resolverIdCatalogo(
        updateData.id_banco,
        "banco",
        UbicacionModel.existeBanco,
      );
      if (!banco.ok) return res.status(400).json({ message: banco.message });
      if (banco.valor === undefined) delete updateData.id_banco;
      else updateData.id_banco = banco.valor;

      const updatedEmpleadoFinanciero =
        await EmpleadoModel.updateEmpleadoFinanciero(id, updateData);

      if (
        !updatedEmpleadoFinanciero.rows ||
        updatedEmpleadoFinanciero.rows.affectedRows === 0
      )
        return res
          .status(204)
          .json({ error: "Información financiera no actualizada" });

      return res.json(updatedEmpleadoFinanciero);
    } catch (error) {
      console.log(
        "Error al actualizar la información financiera del empleado.",
        error,
      );
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  static createAnexo = async (req, res) => {
    try {
      const { id } = req.params; // id_empleado
      const { tipo_anexo, nombre_anexo } = req.body;

      if (!req.file || !req.file.buffer)
        return res
          .status(400)
          .json({ message: "El archivo PDF es obligatorio" });

      if (!TIPOS_ANEXO.includes(tipo_anexo))
        return res.status(400).json({ message: "Tipo de anexo inválido" });

      const rows = await EmpleadoModel.upsertAnexo(
        id,
        tipo_anexo,
        nombre_anexo,
        req.file.buffer,
      );

      return res.status(201).json({
        message: "Anexo guardado exitosamente",
        anexo: { id_empleado: id, tipo_anexo, nombre_anexo },
        rows,
      });
    } catch (error) {
      console.log("Error al guardar el anexo.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  static deleteAnexo = async (req, res) => {
    try {
      const { id, tipo } = req.params; // id_empleado, tipo_anexo

      if (!TIPOS_ANEXO.includes(tipo))
        return res.status(400).json({ message: "Tipo de anexo inválido" });

      const rows = await EmpleadoModel.deleteAnexo(id, tipo);

      if (!rows || rows.affectedRows === 0)
        return res.status(404).json({ message: "Anexo no encontrado" });

      return res.json({
        message: "Anexo eliminado exitosamente",
        anexo: { id_empleado: id, tipo_anexo: tipo },
      });
    } catch (error) {
      console.log("Error al eliminar el anexo.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };
}
