import { DesignacionModel } from "../models/designacion.js";
import { CampeonatoModel } from "../models/campeonato.js";
import { sendDesignacionEmail } from "../config/mail.js";
import { NotificacionModel } from "../models/notificacion.js";
import { UsuarioModel } from "../models/usuario.js";
import { sendPushToEmployee } from "../services/pushService.js";
const invalidId = (raw) => {
  const n = Number(raw);
  return !Number.isInteger(n) || n <= 0;
};

const invalidCodigo = (raw) =>
  typeof raw !== "string" || raw.trim().length === 0 || raw.trim().length > 7;

// Estados posibles del campo propio `partidos_arbitros.estado_confirmacion`.
const ESTADOS_CONFIRMACION = Object.freeze(["Pendiente", "Confirmado"]);

const DENY_MESSAGE = "No tiene permisos para realizar esta acción";

// Un partido ya cumplió su fecha y hora cuando ese instante local ya pasó (o es
// ahora): desde ese momento no se asignan ni se cambian designaciones.
const partidoCumplido = (partido) => {
  if (!partido?.fecha || !partido?.hora) return false;
  const cuando = new Date(`${partido.fecha}T${partido.hora}`);
  return !Number.isNaN(cuando.getTime()) && cuando.getTime() <= Date.now();
};

// Validates and normalizes the (campeonato, partido) key from the URL. Returns
// `{ error, message }` when invalid, or `{ idCampeonato, codigoPartido }`.
const getPartidoCtx = (req) => {
  const idCampeonato = Number(req.params.id);
  const codigoPartido = String(req.params.codigo ?? "").trim();
  if (invalidId(idCampeonato)) {
    return { error: 400, message: "id de campeonato inválido" };
  }
  if (invalidCodigo(codigoPartido)) {
    return { error: 400, message: "código de partido inválido" };
  }
  return { idCampeonato, codigoPartido };
};

// Returns a Spanish error message when the referee id is not an assignable
// employee (active user + ARB role), or null when valid.
const errorArbitro = async (raw) => {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    return "id de árbitro inválido (debe ser un entero positivo)";
  }
  const ok = await DesignacionModel.arbitroAsignable(n);
  return ok ? null : "Árbitro no asignable (debe ser un empleado activo con rol ARB)";
};

// Like errorArbitro, PLUS the business rule "la designación es solo para
// árbitros con disponibilidad para el partido": the employee must have a free
// (DISPONIBLE) slot covering the match date/time, or already be designated in
// that same match. Used for `id_arbitro_des` only.
const errorArbitroDesignado = async (raw, ctx) => {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    return "id de árbitro inválido (debe ser un entero positivo)";
  }
  const ok = await DesignacionModel.arbitroAsignable(n);
  if (!ok) return "Árbitro no asignable (debe ser un empleado activo con rol ARB)";

  const partido = await DesignacionModel.datosPartido(ctx);
  if (!partido) return "No se pudo leer la fecha/hora del partido";

  const disponible = await DesignacionModel.arbitroDisponibleParaPartido(n, {
    ...ctx,
    fecha: partido.fecha,
    hora: partido.hora,
  });
  return disponible
    ? null
    : "El árbitro no tiene disponibilidad para la fecha/hora de este partido";
};

// --- Paso 5: bloqueo de franja y notificación --------------------------------

const formatearFecha = (iso) => {
  if (!iso) return "";
  const [a, m, d] = iso.split("-");
  return d ? `${d}/${m}/${a}` : iso;
};

// Marks ASIGNADO (only if it was DISPONIBLE) the availability slot of the
// designated referee that covers the match date/time. Never fails the response:
// no slot → nothing to do.
const bloquearFranja = async (fila) => {
  if (!fila?.id_arbitro_des) return;
  try {
    const partido = await DesignacionModel.datosPartido({
      idCampeonato: fila.id_campeonato,
      codigoPartido: fila.codigo_partido,
    });
    if (!partido) return;
    const franja = await DesignacionModel.franjaQueCubre(
      fila.id_arbitro_des,
      partido.fecha,
      partido.hora,
    );
    if (franja && franja.estado === "DISPONIBLE") {
      await DesignacionModel.setEstadoFranja(franja.id, "ASIGNADO");
    }
  } catch (error) {
    console.error("Error al bloquear franja por designación:", error.message);
  }
};

// Reverts the slot to DISPONIBLE only when no OTHER active designation of the
// employee keeps covering it. Same non-blocking contract.
const liberarFranja = async (fila) => {
  if (!fila?.id_arbitro_des) return;
  try {
    const partido = await DesignacionModel.datosPartido({
      idCampeonato: fila.id_campeonato,
      codigoPartido: fila.codigo_partido,
    });
    if (!partido) return;
    const franja = await DesignacionModel.franjaQueCubre(
      fila.id_arbitro_des,
      partido.fecha,
      partido.hora,
    );
    if (!franja || franja.estado !== "ASIGNADO") return;
    const cubierta = await DesignacionModel.franjaCubiertaPorDesignacion({
      idEmpleado: fila.id_arbitro_des,
      fecha: partido.fecha,
      horaInicio: franja.hora_inicio,
      horaFin: franja.hora_fin,
      excluir: {
        idCampeonato: fila.id_campeonato,
        codigoPartido: fila.codigo_partido,
        idFuncion: fila.id_funcion,
      },
    });
    if (!cubierta) {
      await DesignacionModel.setEstadoFranja(franja.id, "DISPONIBLE");
    }
  } catch (error) {
    console.error("Error al liberar franja por designación:", error.message);
  }
};

// Text of the in-app notice. Same trigger as the email: creating the
// designation and changing the designated referee. Editing only "quién actuó"
// and removing the designation do not notify.
const textoNotificacion = (fila, partido, tipo) => {
  const funcion = `${fila.funcion_codigo} (${fila.funcion_nombre})`;
  const cuando = [formatearFecha(partido.fecha), partido.hora?.slice(0, 5)]
    .filter(Boolean)
    .join(" ");
  const lugar = partido.lugar ? ` en ${partido.lugar}` : "";
  return tipo === "designacion_cambiada"
    ? `Ahora arbitrás como ${funcion} el partido ${fila.codigo_partido} del ${cuando}${lugar}.`
    : `Te designaron como ${funcion} para el partido ${fila.codigo_partido} del ${cuando}${lugar}.`;
};

// Fire-and-forget notification of the designated referee: the in-app notice
// (the sidebar tray) and the email. Neither failure may reach the response, so
// both stay inside this block; sendDesignacionEmail itself never throws.
const notificarDesignacion = (fila, tipo = "designacion_asignada") => {
  if (!fila?.id_arbitro_des) return;
  (async () => {
    let partido;
    try {
      partido = await DesignacionModel.datosPartido({
        idCampeonato: fila.id_campeonato,
        codigoPartido: fila.codigo_partido,
      });
    } catch (error) {
      console.error("Error al leer el partido para notificar:", error.message);
      return;
    }
    if (!partido) return;

    const titulo =
      tipo === "designacion_cambiada"
        ? "Designación actualizada"
        : "Nueva designación";
    const mensaje = textoNotificacion(fila, partido, tipo);
    try {
      const notificacion = await NotificacionModel.create({
        idEmpleado: fila.id_arbitro_des,
        tipo,
        titulo,
        mensaje,
        idCampeonato: fila.id_campeonato,
        codigoPartido: fila.codigo_partido,
      });
      // Same titulo/mensaje as the tray notice; never throws.
      await sendPushToEmployee({
        idEmpleado: fila.id_arbitro_des,
        id: notificacion?.id,
        titulo,
        mensaje,
      });
    } catch (error) {
      console.error("Error al crear la notificación in-app:", error.message);
    }

    if (!fila.des_email) return;
    await sendDesignacionEmail({
      to: fila.des_email,
      nombre: fila.des_nombre,
      codigoPartido: fila.codigo_partido,
      funcion: `${fila.funcion_codigo} (${fila.funcion_nombre})`,
      fecha: formatearFecha(partido.fecha),
      hora: partido.hora?.slice(0, 5),
      lugar: partido.lugar,
      equipos: `${partido.equipo_1} vs ${partido.equipo_2}`,
    });
  })();
};

// Aviso al programador cuando un árbitro confirma su designación.
// `notificaciones` es por empleado (`id_empleado`), así que primero se resuelve
// qué empleados tienen rol ADM/GER y después se crea una fila por cada uno.
// Fire-and-forget: ningún fallo alcanza la respuesta ni revierte la confirmación.
const notificarConfirmacion = (fila) => {
  (async () => {
    let destinatarios;
    try {
      destinatarios = await UsuarioModel.getEmpleadoIdsPorRoles(["ADM", "GER"]);
    } catch (error) {
      console.error(
        "Error al resolver los destinatarios de la confirmación:",
        error.message,
      );
      return;
    }
    if (!Array.isArray(destinatarios) || destinatarios.length === 0) return;

    let partido;
    try {
      partido = await DesignacionModel.datosPartido({
        idCampeonato: fila.id_campeonato,
        codigoPartido: fila.codigo_partido,
      });
    } catch (error) {
      console.error(
        "Error al leer el partido para notificar la confirmación:",
        error.message,
      );
      return;
    }
    if (!partido) return;

    // `notificaciones.mensaje` es VARCHAR(255): el nombre del árbitro es dato de
    // usuario, así que se acota en vez de dejar que el INSERT falle.
    const mensaje = `${fila.des_nombre} confirmó el partido ${fila.codigo_partido} del ${formatearFecha(partido.fecha)} como ${fila.funcion_codigo} (${fila.funcion_nombre}).`.slice(
      0,
      255,
    );

    for (const idEmpleado of destinatarios) {
      try {
        const notificacion = await NotificacionModel.create({
          idEmpleado,
          tipo: "designacion_confirmada",
          titulo: "Designación confirmada",
          mensaje,
          idCampeonato: fila.id_campeonato,
          codigoPartido: fila.codigo_partido,
        });
        await sendPushToEmployee({
          idEmpleado,
          id: notificacion?.id,
          titulo: "Designación confirmada",
          mensaje,
        });
      } catch (error) {
        console.error(
          "Error al crear la notificación de la confirmación:",
          error.message,
        );
      }
    }
  })();
};

export class DesignacionController {  // GET /api/campeonatos/:id/partidos/:codigo/arbitros
  static listar = async (req, res) => {
    try {
      const ctx = getPartidoCtx(req);
      if (ctx.error) return res.status(ctx.error).json({ message: ctx.message });

      const existe = await CampeonatoModel.partidoExiste(ctx);
      if (!existe) {
        return res.status(404).json({ message: "Partido no encontrado" });
      }

      const filas = await DesignacionModel.listarPorPartido(ctx);
      return res.json(filas);
    } catch (error) {
      console.log("Error al obtener designaciones.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // POST /api/campeonatos/:id/partidos/:codigo/arbitros
  // Body: { id_funcion, id_arbitro_des, id_arbitro_act? }
  static create = async (req, res) => {
    try {
      const ctx = getPartidoCtx(req);
      if (ctx.error) return res.status(ctx.error).json({ message: ctx.message });

      const programado = await CampeonatoModel.partidoProgramadoExiste(ctx);
      if (!programado) {
        return res
          .status(404)
          .json({ message: "Partido no encontrado o no está en estado Programado" });
      }

      const { id_funcion, id_arbitro_des, id_arbitro_act } = req.body ?? {};

      if (invalidId(id_funcion)) {
        return res
          .status(400)
          .json({ message: "id_funcion es obligatorio y debe ser un entero positivo" });
      }
      const funcionOk = await DesignacionModel.funcionExiste(Number(id_funcion));
      if (!funcionOk) {
        return res.status(400).json({ message: "Función no encontrada" });
      }

      const partidoDesignacion = await DesignacionModel.datosPartido(ctx);
      if (partidoCumplido(partidoDesignacion)) {
        return res.status(409).json({
          message:
            "El partido ya cumplió su fecha y hora; no se pueden asignar árbitros.",
        });
      }

      const msgDes = await errorArbitroDesignado(id_arbitro_des, ctx);
      if (msgDes) return res.status(400).json({ message: msgDes });

      if (id_arbitro_act !== undefined && id_arbitro_act !== null) {
        const msgAct = await errorArbitro(id_arbitro_act);
        if (msgAct) return res.status(400).json({ message: msgAct });
      }

      const yaAsignado =
        await DesignacionModel.existeAsignacionDeEmpleadoEnPartido({
          ...ctx,
          idEmpleado: Number(id_arbitro_des),
        });
      if (yaAsignado) {
        return res.status(409).json({
          message: "El árbitro ya tiene una asignación en este partido.",
        });
      }

      const yaExiste = await DesignacionModel.getPorFuncion({
        ...ctx,
        idFuncion: Number(id_funcion),
      });
      if (yaExiste) {
        return res.status(409).json({
          message: "Ya existe una designación para esta función en el partido",
        });
      }

      const creada = await DesignacionModel.create({
        ...ctx,
        idFuncion: Number(id_funcion),
        idArbitroDes: Number(id_arbitro_des),
        idArbitroAct:
          id_arbitro_act === undefined || id_arbitro_act === null
            ? null
            : Number(id_arbitro_act),
      });

      await bloquearFranja(creada);
      notificarDesignacion(creada);

      return res.status(201).json(creada);
    } catch (error) {
      if (error?.errno === 1062) {
        return res.status(409).json({
          message: "Ya existe una designación para esta función en el partido",
        });
      }
      console.log("Error al crear designación.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // PUT /api/campeonatos/:id/partidos/:codigo/arbitros/:idFuncion
  // Body (at least one): { id_arbitro_des?, id_arbitro_act? (null clears it) }
  static update = async (req, res) => {
    try {
      const ctx = getPartidoCtx(req);
      if (ctx.error) return res.status(ctx.error).json({ message: ctx.message });

      const idFuncion = Number(req.params.idFuncion);
      if (invalidId(idFuncion)) {
        return res.status(400).json({ message: "id_funcion inválido" });
      }

      const actual = await DesignacionModel.getPorFuncion({ ...ctx, idFuncion });
      if (!actual) {
        return res.status(404).json({ message: "Designación no encontrada" });
      }

      const { id_arbitro_des, id_arbitro_act } = req.body ?? {};
      const campos = {};

      if (id_arbitro_des !== undefined && id_arbitro_des !== null) {
        const msg = await errorArbitroDesignado(id_arbitro_des, ctx);
        if (msg) return res.status(400).json({ message: msg });
        campos.id_arbitro_des = Number(id_arbitro_des);
        const duplicado =
          await DesignacionModel.existeAsignacionDeEmpleadoEnPartido({
            ...ctx,
            idEmpleado: campos.id_arbitro_des,
            excluirId: actual.id,
          });
        if (duplicado) {
          return res.status(409).json({
            message: "El árbitro ya tiene una asignación en este partido.",
          });
        }
      }
      if (id_arbitro_act !== undefined) {
        if (id_arbitro_act === null) {
          campos.id_arbitro_act = null;
        } else {
          const msg = await errorArbitro(id_arbitro_act);
          if (msg) return res.status(400).json({ message: msg });
          campos.id_arbitro_act = Number(id_arbitro_act);
        }
      }

      if (Object.keys(campos).length === 0) {
        return res
          .status(400)
          .json({ message: "No se enviaron campos para actualizar" });
      }

      const updated = await DesignacionModel.update({ ...ctx, idFuncion, campos });

      // When the designated referee changes: release the old slot, lock the new
      // one, and notify the incoming referee (fire-and-forget).
      if (updated.id_arbitro_des !== actual.id_arbitro_des) {
        await liberarFranja(actual);
        await bloquearFranja(updated);
        notificarDesignacion(updated, "designacion_cambiada");
      }

      return res.json(updated);
    } catch (error) {
      if (error?.errno === 1062) {
        return res.status(409).json({
          message: "Ya existe una designación para esta función en el partido",
        });
      }
      console.log("Error al actualizar designación.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // DELETE /api/campeonatos/:id/partidos/:codigo/arbitros/:idFuncion
  static remove = async (req, res) => {
    try {
      const ctx = getPartidoCtx(req);
      if (ctx.error) return res.status(ctx.error).json({ message: ctx.message });

      const idFuncion = Number(req.params.idFuncion);
      if (invalidId(idFuncion)) {
        return res.status(400).json({ message: "id_funcion inválido" });
      }

      const actual = await DesignacionModel.getPorFuncion({ ...ctx, idFuncion });
      if (!actual) {
        return res.status(404).json({ message: "Designación no encontrada" });
      }

      await DesignacionModel.remove({ ...ctx, idFuncion });
      await liberarFranja(actual);
      return res.json({ message: "Designación eliminada exitosamente" });
    } catch (error) {
      console.log("Error al eliminar designación.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // PATCH /api/designaciones/:id/funcion
  // Body: { id_funcion }
  // Mueve la asignación del árbitro a otra función del mismo partido. Sólo
  // antes de que el partido cumpla su fecha y hora, y sólo si la función
  // destino no está cubierta por otro árbitro.
  static cambiarFuncion = async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (invalidId(id)) {
        return res.status(400).json({ message: "id de designación inválido" });
      }

      const { id_funcion } = req.body ?? {};
      if (invalidId(id_funcion)) {
        return res.status(400).json({
          message:
            "id_funcion es obligatorio y debe ser un entero positivo",
        });
      }

      const fila = await DesignacionModel.getById(id);
      if (!fila) {
        return res.status(404).json({ message: "Designación no encontrada" });
      }

      const partido = await DesignacionModel.datosPartido({
        idCampeonato: fila.id_campeonato,
        codigoPartido: fila.codigo_partido,
      });
      if (!partido) {
        return res
          .status(400)
          .json({ message: "No se pudo leer la fecha/hora del partido" });
      }
      if (partidoCumplido(partido)) {
        return res.status(409).json({
          message:
            "El partido ya cumplió su fecha y hora; no se puede cambiar la asignación.",
        });
      }

      const idFuncion = Number(id_funcion);
      const funcionOk = await DesignacionModel.funcionExiste(idFuncion);
      if (!funcionOk) {
        return res.status(400).json({ message: "Función no encontrada" });
      }

      const ocupada = await DesignacionModel.getPorFuncion({
        idCampeonato: fila.id_campeonato,
        codigoPartido: fila.codigo_partido,
        idFuncion,
      });
      if (ocupada) {
        return res.status(409).json({
          message: "Ya existe una designación para esta función en el partido",
        });
      }

      const actualizada = await DesignacionModel.cambiarFuncion({
        id,
        idFuncion,
      });

      notificarDesignacion(actualizada, "designacion_cambiada");

      return res.json(actualizada);
    } catch (error) {
      if (error?.errno === 1062) {
        return res.status(409).json({
          message: "Ya existe una designación para esta función en el partido",
        });
      }
      console.log("Error al cambiar la función de la designación.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // PATCH /api/designaciones/:id/confirmacion
  // Body: { estado: "Confirmado" | "Pendiente" }
  // El árbitro designado confirma su propia designación; ADM/GER la devuelven a
  // Pendiente. No toca el `Estado` del partido, que es de SISCAMP.
  static confirmacion = async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (invalidId(id)) {
        return res.status(400).json({ message: "id de designación inválido" });
      }

      const { estado } = req.body ?? {};
      if (!ESTADOS_CONFIRMACION.includes(estado)) {
        return res.status(400).json({
          message: "estado de confirmación inválido (Confirmado o Pendiente)",
        });
      }

      const fila = await DesignacionModel.getById(id);
      if (!fila) {
        return res.status(404).json({ message: "Designación no encontrada" });
      }

      const roleCodes = Array.isArray(req.user?.roleCodes)
        ? req.user.roleCodes
        : [];
      const esProgramador =
        roleCodes.includes("ADM") || roleCodes.includes("GER");
      const esDesignado =
        req.user?.id_empleado != null &&
        String(req.user.id_empleado) === String(fila.id_arbitro_des);

      // Confirmar es del árbitro designado; revertir es del programador.
      const autorizado = estado === "Confirmado" ? esDesignado : esProgramador;
      if (!autorizado) {
        return res.status(403).json({ message: DENY_MESSAGE });
      }

      // Idempotente: si ya está en el estado pedido no se reescribe ni se
      // vuelve a notificar.
      if (fila.estado_confirmacion === estado) {
        return res.json(fila);
      }

      const actualizada = await DesignacionModel.setConfirmacion({ id, estado });

      if (estado === "Confirmado") notificarConfirmacion(actualizada);

      return res.json(actualizada);
    } catch (error) {
      console.log("Error al confirmar la designación.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // GET /api/designaciones/empleado/:idEmpleado
  // The employee's own designations (as designated referee), enriched with the
  // SISCAMP partido data. Ownership is enforced by the route middleware.
  static listarPorEmpleado = async (req, res) => {
    try {
      const idEmpleado = Number(req.params.idEmpleado);
      if (!Number.isInteger(idEmpleado) || idEmpleado <= 0) {
        return res.status(400).json({ message: "idEmpleado inválido" });
      }

      const existe = await DesignacionModel.empleadoExiste(idEmpleado);
      if (!existe) {
        return res.status(404).json({ message: "Empleado no encontrado" });
      }

      const filas = await DesignacionModel.listarPorEmpleado(idEmpleado);
      return res.json(filas);
    } catch (error) {
      console.log("Error al obtener designaciones del empleado.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };
}