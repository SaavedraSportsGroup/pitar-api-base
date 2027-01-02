import { EvidenciaModel, TIPOS_EVIDENCIA } from "../models/evidencia.js";
import { UsuarioModel } from "../models/usuario.js";
import { NotificacionModel } from "../models/notificacion.js";
import { sendPushToEmployee } from "../services/pushService.js";
import { construirUrlResultados } from "../services/siscampResultados.js";
import {
  ALLOWED_FOTO_MIMES,
  MAX_EVIDENCIA_SIZE,
  comprimirFotoEvidencia,
} from "../middlewares/uploadM.js";

const invalidId = (raw) => {
  const n = Number(raw);
  return !Number.isInteger(n) || n <= 0;
};

const invalidCodigo = (raw) =>
  typeof raw !== "string" || raw.trim().length === 0 || raw.trim().length > 7;

const DENY_MESSAGE = "No tiene permisos para realizar esta acción";

const ESTADOS_REVISION = Object.freeze(["Aprobado", "Rechazado"]);

const LOCK_MESSAGE =
  "El reporte de actuación ya fue enviado para revisión; no se pueden modificar las evidencias.";

// Devolución con motivo por archivo: la revisión aprobada es irreversible y el
// rechazo exige motivo (máx. 300) para que los actuantes sepan qué corregir.
const REVISION_APROBADA_MESSAGE =
  "La revisión ya fue aprobada; no se puede cambiar.";
const REVISION_DEVUELTA_MESSAGE =
  "La revisión fue devuelta a los actuantes; espera el reenvío.";
const MOTIVO_OBLIGATORIO_MESSAGE = "El motivo del rechazo es obligatorio.";
const MOTIVO_LARGO_MESSAGE =
  "El motivo del rechazo no puede superar 300 caracteres.";
const MOTIVO_MAX = 300;
const REEMPLAZO_SOLO_DEVUELTOS_MESSAGE =
  "Solo se pueden reemplazar los archivos devueltos por el revisor.";
const CORREGIR_DEVUELTOS_MESSAGE =
  "Corrige los archivos devueltos antes de reenviar el reporte.";
const REENVIO_MESSAGE = "Reporte de actuación reenviado para revisión";
const EN_PLANILLA_MESSAGE =
  "El partido ya está en una planilla para pago; no se puede cambiar la revisión.";

const leerMotivo = (req) => String(req.body?.motivo ?? "").trim();

const getPartidoCtx = (req) => {
  const idCampeonato = Number(req.params.idCampeonato ?? req.params.id);
  const codigoPartido = String(req.params.codigo ?? "").trim();
  if (invalidId(idCampeonato)) {
    return { error: 400, message: "id de campeonato inválido" };
  }
  if (invalidCodigo(codigoPartido)) {
    return { error: 400, message: "código de partido inválido" };
  }
  return { idCampeonato, codigoPartido };
};

const rolesDe = (req) =>
  Array.isArray(req.user?.roleCodes) ? req.user.roleCodes : [];

// Rol con el que se emite el pase de acceso a SISCAMP: ADM > GER > ARB.
const ROLES_ACCESO = ["ADM", "GER", "ARB"];
const rolAccesoDe = (req) =>
  ROLES_ACCESO.find((code) => rolesDe(req).includes(code)) ?? null;

// REV reads the attachments of any match from the Evidencias module.
const esLectorPrivilegiado = (req) =>
  rolesDe(req).some((code) => ["ADM", "GER", "SUP", "REV"].includes(code));

const esGestor = (req) =>
  rolesDe(req).some((code) => ["ADM", "GER"].includes(code));

// Quienes pueden leer el archivo de un anexo además del actuante confirmado
// del partido (que es quien lo cargó).
const esRevisorDeAnexos = (req) =>
  rolesDe(req).some((code) => ["ADM", "GER", "REV"].includes(code));

const esActuante = async (ctx, idEmpleado) => {
  if (idEmpleado == null) return false;
  const filas = await EvidenciaModel.getActuante({ ...ctx, idEmpleado });
  return Array.isArray(filas) && filas.length > 0;
};

const esActuanteConfirmado = async (ctx, idEmpleado) => {
  if (idEmpleado == null) return false;
  const filas = await EvidenciaModel.getActuante({ ...ctx, idEmpleado });
  return (
    Array.isArray(filas) &&
    filas.some((fila) => fila.estado_confirmacion === "Confirmado")
  );
};

// La planilla se guarda como PDF (tal cual) o como JPEG (recomprimida), así que
// la extensión del nombre guardado dice con qué Content-Type se sirve después.
const extensionEvidencia = (tipo, mimetype) =>
  tipo === "PLANILLA" && mimetype === "application/pdf" ? "pdf" : "jpg";

const contentTypeDe = (nombreArchivo) =>
  String(nombreArchivo ?? "").toLowerCase().endsWith(".pdf")
    ? "application/pdf"
    : "image/jpeg";

const nombreEvidencia = (
  tipo,
  { idCampeonato, codigoPartido },
  extension = "jpg",
) => {
  const codigo = String(codigoPartido).replace(/[^A-Za-z0-9_-]/g, "");
  return tipo === "PLANILLA"
    ? `planilla-${idCampeonato}-${codigo}.${extension}`
    : `foto-${idCampeonato}-${codigo}.jpg`;
};

const formatearFecha = (iso) => {
  if (!iso) return "";
  const [a, m, d] = iso.split("-");
  return d ? `${d}/${m}/${a}` : iso;
};

// Aviso a los revisores (rol REV) cuando se envía un reporte de actuación.
// Fire-and-forget: ningún fallo alcanza la respuesta ni revierte el envío.
const notificarRevision = (ctx, partido) => {
  (async () => {
    let destinatarios;
    try {
      destinatarios = await UsuarioModel.getEmpleadoIdsPorRoles(["REV"]);
    } catch (error) {
      console.error(
        "Error al resolver los revisores del reporte de actuación:",
        error.message,
      );
      return;
    }
    if (!Array.isArray(destinatarios) || destinatarios.length === 0) return;

    const mensaje =
      `Reporte de actuación del partido ${ctx.codigoPartido} del ${formatearFecha(partido.fecha)} enviado para revisión.`.slice(
        0,
        255,
      );

    for (const idEmpleado of destinatarios) {
      try {
        const notificacion = await NotificacionModel.create({
          idEmpleado,
          tipo: "reporte_actuacion_enviado",
          titulo: "Reporte de actuación para revisión",
          mensaje,
          idCampeonato: ctx.idCampeonato,
          codigoPartido: ctx.codigoPartido,
        });
        await sendPushToEmployee({
          idEmpleado,
          id: notificacion?.id,
          titulo: "Reporte de actuación para revisión",
          mensaje,
        });
      } catch (error) {
        console.error(
          "Error al crear la notificación del reporte de actuación:",
          error.message,
        );
      }
    }
  })();
};

const esJugado = (partido) => String(partido?.estado ?? "").toLowerCase() === "jugado";

export class EvidenciaController {
  // GET /api/partidos/:idCampeonato/:codigo/evidencias
  static listar = async (req, res) => {
    try {
      const ctx = getPartidoCtx(req);
      if (ctx.error) return res.status(ctx.error).json({ message: ctx.message });

      const partido = await EvidenciaModel.getPartidoInfo(ctx);
      if (!partido) {
        return res.status(404).json({ message: "Partido no encontrado" });
      }

      const privilegiado = esLectorPrivilegiado(req);
      if (!privilegiado && !(await esActuante(ctx, req.user?.id_empleado))) {
        return res.status(403).json({ message: DENY_MESSAGE });
      }

      const [filas, resultadoSubido, reporte] = await Promise.all([
        EvidenciaModel.listarPorPartido(ctx),
        EvidenciaModel.resultadoSubido(ctx),
        EvidenciaModel.getReporte(ctx),
      ]);

      const porTipo = new Map(filas.map((fila) => [fila.tipo, fila]));
      const evidencias = TIPOS_EVIDENCIA.map((tipo) => {
        const fila = porTipo.get(tipo);
        return {
          tipo,
          cargada: Boolean(fila),
          nombre_archivo: fila?.nombre_archivo ?? null,
          fecha_subida: fila?.fecha_subida ?? null,
          id_empleado_subio: fila?.id_empleado_subio ?? null,
          revisada: Boolean(fila?.revisada),
          estado_revision: fila?.estado_revision ?? null,
          motivo_rechazo: fila?.motivo_rechazo ?? null,
          fecha_revision: fila?.fecha_revision ?? null,
          bytes: fila?.bytes ?? null,
        };
      });

      const rolAcceso = rolAccesoDe(req);
      return res.json({
        resultadoSubido: Boolean(resultadoSubido),
        resultadosUrl: construirUrlResultados({
          idCampeonato: partido.id_campeonato,
          idCat: partido.id_cat,
          idGrupo: partido.id_grupo,
          codigo: partido.codigo,
          rol: rolAcceso,
          arbitro: rolAcceso === "ARB" ? req.user?.username : null,
        }),
        evidencias,
        reporteEnviado: Boolean(reporte),
        fechaEnvio: reporte?.fecha_envio ?? null,
        estadoRevision: reporte?.estado ?? null,
      });
    } catch (error) {
      console.log("Error al obtener las evidencias.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // POST /api/partidos/:idCampeonato/:codigo/evidencias
  // multipart: campo `archivo` + campo `tipo` (PLANILLA | FOTO)
  static subir = async (req, res) => {
    try {
      const ctx = getPartidoCtx(req);
      if (ctx.error) return res.status(ctx.error).json({ message: ctx.message });

      const partido = await EvidenciaModel.getPartidoInfo(ctx);
      if (!partido) {
        return res.status(404).json({ message: "Partido no encontrado" });
      }

      if (!esJugado(partido)) {
        return res.status(409).json({
          message: "El partido aún no está Jugado; no se pueden cargar evidencias.",
        });
      }

      const tipo = String(req.body?.tipo ?? "").toUpperCase();
      if (!TIPOS_EVIDENCIA.includes(tipo)) {
        return res
          .status(400)
          .json({ message: "tipo de evidencia inválido (PLANILLA o FOTO)" });
      }

      const autorizado =
        esGestor(req) ||
        (await esActuanteConfirmado(ctx, req.user?.id_empleado));
      if (!autorizado) {
        return res.status(403).json({ message: DENY_MESSAGE });
      }

      const reporte = await EvidenciaModel.getReporte(ctx);
      if (reporte && reporte.estado !== "Rechazado") {
        return res.status(409).json({ message: LOCK_MESSAGE });
      }
      if (reporte) {
        // Revisión devuelta: solo se reemplaza el archivo que el revisor rechazó.
        const filas = await EvidenciaModel.listarPorPartido(ctx);
        const actual = filas.find((fila) => fila.tipo === tipo);
        if (!actual || actual.estado_revision !== "Rechazado") {
          return res
            .status(409)
            .json({ message: REEMPLAZO_SOLO_DEVUELTOS_MESSAGE });
        }
      }

      if (!req.file || !req.file.buffer) {
        return res.status(400).json({ message: "El archivo es obligatorio" });
      }

      let archivo = req.file.buffer;
      const mimetype = req.file.mimetype;
      const esPlanilla = tipo === "PLANILLA";
      if (esPlanilla && mimetype === "application/pdf") {
        // La planilla en PDF se guarda tal cual; el límite es de entrada.
        if (archivo.length > MAX_EVIDENCIA_SIZE) {
          return res
            .status(413)
            .json({ message: "El archivo supera el límite de 1 MB" });
        }
      } else if (ALLOWED_FOTO_MIMES.includes(mimetype)) {
        // La foto y la planilla en imagen se recomprimen a JPEG ≤ 1 MB.
        try {
          archivo = await comprimirFotoEvidencia(archivo);
        } catch {
          return res
            .status(400)
            .json({ message: "No se pudo procesar la imagen" });
        }
        if (archivo.length > MAX_EVIDENCIA_SIZE) {
          return res
            .status(413)
            .json({ message: "La imagen supera el límite de 1 MB" });
        }
      } else {
        return res.status(400).json({
          message: esPlanilla
            ? "Solo se permiten archivos PDF o imágenes JPG, PNG, WEBP o GIF"
            : "Solo se permiten imágenes JPG, PNG, WEBP o GIF",
        });
      }

      const evidencia = await EvidenciaModel.upsertEvidencia({
        ...ctx,
        tipo,
        nombreArchivo: nombreEvidencia(
          tipo,
          ctx,
          extensionEvidencia(tipo, mimetype),
        ),
        archivo,
        idEmpleadoSubio: req.user?.id_empleado ?? null,
      });

      return res.status(201).json({
        message: "Evidencia cargada exitosamente",
        evidencia: { ...evidencia, cargada: true },
      });
    } catch (error) {
      console.log("Error al cargar la evidencia.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // POST /api/partidos/:idCampeonato/:codigo/evidencias/reporte
  static enviarReporte = async (req, res) => {
    try {
      const ctx = getPartidoCtx(req);
      if (ctx.error) return res.status(ctx.error).json({ message: ctx.message });

      const partido = await EvidenciaModel.getPartidoInfo(ctx);
      if (!partido) {
        return res.status(404).json({ message: "Partido no encontrado" });
      }

      if (!esJugado(partido)) {
        return res.status(409).json({
          message: "El partido aún no está Jugado; no se puede enviar el reporte.",
        });
      }

      const autorizado =
        esGestor(req) ||
        (await esActuanteConfirmado(ctx, req.user?.id_empleado));
      if (!autorizado) {
        return res.status(403).json({ message: DENY_MESSAGE });
      }

      const existente = await EvidenciaModel.getReporte(ctx);
      if (existente && existente.estado !== "Rechazado") {
        return res.status(409).json({
          message: "El reporte de actuación ya fue enviado para revisión.",
        });
      }

      const [resultadoSubido, filas] = await Promise.all([
        EvidenciaModel.resultadoSubido(ctx),
        EvidenciaModel.listarPorPartido(ctx),
      ]);
      const tiposCargados = new Set(filas.map((fila) => fila.tipo));
      const completo =
        resultadoSubido &&
        TIPOS_EVIDENCIA.every((tipo) => tiposCargados.has(tipo));
      if (!completo) {
        return res.status(409).json({
          message: "No se puede enviar el reporte hasta cargar todas las evidencias.",
        });
      }
      if (
        existente &&
        filas.some((fila) => fila.estado_revision === "Rechazado")
      ) {
        return res
          .status(409)
          .json({ message: CORREGIR_DEVUELTOS_MESSAGE });
      }

      // Revisión devuelta: el reenvío la devuelve a la cola del REV.
      if (existente) {
        const reenviado = await EvidenciaModel.reenviarReporte({
          ...ctx,
          idEmpleadoEnvio: req.user?.id_empleado ?? null,
        });
        if (!reenviado) {
          return res.status(409).json({
            message: "El reporte de actuación ya fue enviado para revisión.",
          });
        }
        notificarRevision(ctx, partido);
        return res.status(201).json({ message: REENVIO_MESSAGE, reporte: reenviado });
      }

      let reporte;
      try {
        reporte = await EvidenciaModel.crearReporte({
          ...ctx,
          idEmpleadoEnvio: req.user?.id_empleado ?? null,
        });
      } catch (error) {
        if (error?.errno === 1062) {
          return res.status(409).json({
            message: "El reporte de actuación ya fue enviado para revisión.",
          });
        }
        throw error;
      }

      notificarRevision(ctx, partido);

      return res.status(201).json({
        message: "Reporte de actuación enviado para revisión",
        reporte,
      });
    } catch (error) {
      console.log("Error al enviar el reporte de actuación.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // PATCH /api/partidos/:idCampeonato/:codigo/evidencias/:tipo/revision
  // Body: { estado: "Aprobado" | "Rechazado" } — roles ADM/GER/REV (guard en
  // ruta). Decide un anexo; el estado del reporte se deriva del conjunto.
  static revisarAnexo = async (req, res) => {
    try {
      const ctx = getPartidoCtx(req);
      if (ctx.error) return res.status(ctx.error).json({ message: ctx.message });

      const tipo = String(req.params.tipo ?? "").toUpperCase();
      if (!TIPOS_EVIDENCIA.includes(tipo)) {
        return res
          .status(400)
          .json({ message: "tipo de evidencia inválido (PLANILLA o FOTO)" });
      }

      const estado = req.body?.estado;
      if (!ESTADOS_REVISION.includes(estado)) {
        return res.status(400).json({
          message: "estado de revisión inválido (Aprobado o Rechazado)",
        });
      }
      const motivo = leerMotivo(req);
      if (estado === "Rechazado") {
        if (!motivo) {
          return res
            .status(400)
            .json({ message: MOTIVO_OBLIGATORIO_MESSAGE });
        }
        if (motivo.length > MOTIVO_MAX) {
          return res.status(400).json({ message: MOTIVO_LARGO_MESSAGE });
        }
      }
      const motivoRechazo = estado === "Rechazado" ? motivo : null;

      const reporte = await EvidenciaModel.getReporte(ctx);
      if (!reporte) {
        return res
          .status(404)
          .json({ message: "El partido no tiene reporte enviado para revisión." });
      }
      if (reporte.estado === "Aprobado") {
        return res
          .status(409)
          .json({ message: REVISION_APROBADA_MESSAGE });
      }
      if (reporte.estado !== "EnRevision") {
        return res
          .status(409)
          .json({ message: REVISION_DEVUELTA_MESSAGE });
      }
      if (await EvidenciaModel.tienePagoEnPlanilla(ctx)) {
        return res.status(409).json({ message: EN_PLANILLA_MESSAGE });
      }

      const actualizado = await EvidenciaModel.revisarEvidencia({
        ...ctx,
        tipo,
        estado,
        motivo: motivoRechazo,
      });
      if (!actualizado) {
        return res
          .status(404)
          .json({ message: "La evidencia no está cargada." });
      }

      return res.json({
        tipo: actualizado.tipo,
        estado_revision: actualizado.estado_revision,
        revisada: actualizado.revisada,
        motivo_rechazo: actualizado.motivo_rechazo ?? null,
        estadoReporte: actualizado.estadoReporte,
      });
    } catch (error) {
      console.log("Error al revisar el anexo de evidencias.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // GET /api/partidos/:idCampeonato/:codigo/evidencias/:tipo/archivo
  // Devuelve el anexo cargado (solo consulta) — revisores ADM/GER/REV o el
  // árbitro actuante confirmado del partido.
  static archivo = async (req, res) => {
    try {
      const ctx = getPartidoCtx(req);
      if (ctx.error) return res.status(ctx.error).json({ message: ctx.message });

      const tipo = String(req.params.tipo ?? "").toUpperCase();
      if (!TIPOS_EVIDENCIA.includes(tipo)) {
        return res
          .status(400)
          .json({ message: "tipo de evidencia inválido (PLANILLA o FOTO)" });
      }

      const autorizado =
        esRevisorDeAnexos(req) ||
        (await esActuanteConfirmado(ctx, req.user?.id_empleado));
      if (!autorizado) {
        return res.status(403).json({ message: DENY_MESSAGE });
      }

      const fila = await EvidenciaModel.getArchivo({ ...ctx, tipo });
      if (!fila?.archivo) {
        return res
          .status(404)
          .json({ message: "La evidencia no está cargada." });
      }

      res.setHeader("Content-Type", contentTypeDe(fila.nombre_archivo));
      res.setHeader(
        "Content-Disposition",
        `inline; filename="${fila.nombre_archivo}"`,
      );
      res.setHeader("Cache-Control", "private, no-store");
      return res.send(fila.archivo);
    } catch (error) {
      console.log("Error al obtener el archivo de la evidencia.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // PATCH /api/partidos/:idCampeonato/:codigo/evidencias/revision
  // Body: { estado: "Aprobado" | "Rechazado" } — sólo rol REV (guard en ruta).
  static revision = async (req, res) => {
    try {
      const ctx = getPartidoCtx(req);
      if (ctx.error) return res.status(ctx.error).json({ message: ctx.message });

      const estado = req.body?.estado;
      if (!ESTADOS_REVISION.includes(estado)) {
        return res.status(400).json({
          message: "estado de revisión inválido (Aprobado o Rechazado)",
        });
      }
      const motivo = leerMotivo(req);
      if (estado === "Rechazado") {
        if (!motivo) {
          return res
            .status(400)
            .json({ message: MOTIVO_OBLIGATORIO_MESSAGE });
        }
        if (motivo.length > MOTIVO_MAX) {
          return res.status(400).json({ message: MOTIVO_LARGO_MESSAGE });
        }
      }

      const reporte = await EvidenciaModel.getReporte(ctx);
      if (!reporte) {
        return res
          .status(404)
          .json({ message: "El partido no tiene reporte enviado para revisión." });
      }
      if (reporte.estado === "Aprobado") {
        return res
          .status(409)
          .json({ message: REVISION_APROBADA_MESSAGE });
      }
      if (reporte.estado !== "EnRevision") {
        return res
          .status(409)
          .json({ message: "El reporte de actuación ya fue revisado." });
      }
      if (await EvidenciaModel.tienePagoEnPlanilla(ctx)) {
        return res.status(409).json({ message: EN_PLANILLA_MESSAGE });
      }

      const actualizado = await EvidenciaModel.revisarReporte({
        ...ctx,
        estado,
        motivo: estado === "Rechazado" ? motivo : null,
      });
      if (!actualizado) {
        return res
          .status(409)
          .json({ message: "El reporte de actuación ya fue revisado." });
      }
      return res.json(actualizado);
    } catch (error) {
      console.log("Error al registrar la revisión de evidencias.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };
}
