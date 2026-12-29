import { PushSuscripcionModel } from "../models/pushSuscripcion.js";
import { getVapidConfig } from "../services/pushService.js";

const SUSCRIPCION_INVALIDA = "Suscripción inválida.";

const textoNoVacio = (valor) =>
  typeof valor === "string" && valor.trim().length > 0;

// Servicios de push reales: un endpoint arbitrario haría que el servidor
// postee a hosts internos en cada notificación (SSRF).
const HOSTS_PUSH = [
  "fcm.googleapis.com",
  "android.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
];
// Chrome reparte las suscripciones entre hosts regionales de FCM del tipo
// jmt17.google.com/fcm/send/<token>.
const HOST_FCM_REGIONAL = /^[a-z0-9-]+\.google\.com$/;

const esEndpointPushValido = (valor) => {
  if (!textoNoVacio(valor)) return false;
  let url;
  try {
    url = new URL(valor.trim());
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  if (host.endsWith(".notify.windows.com")) return true;
  if (HOSTS_PUSH.includes(host)) return true;
  return HOST_FCM_REGIONAL.test(host) && url.pathname.startsWith("/fcm/send/");
};

const leerSuscripcion = (body) => {
  if (!body || typeof body !== "object") return null;
  const { endpoint, keys } = body;
  if (!esEndpointPushValido(endpoint)) return null;
  if (!keys || typeof keys !== "object") return null;
  if (!textoNoVacio(keys.p256dh) || !textoNoVacio(keys.auth)) return null;
  return {
    endpoint: endpoint.trim(),
    p256dh: keys.p256dh,
    auth: keys.auth,
  };
};

const idEmpleadoDe = (req) =>
  req.user?.id_empleado == null ? null : Number(req.user.id_empleado);

export class PushController {
  // GET /api/push/clave-publica
  static clavePublica = (req, res) => {
    const config = getVapidConfig();
    if (!config) {
      return res
        .status(503)
        .json({ message: "Las notificaciones push no están configuradas." });
    }
    return res.status(200).json({ publicKey: config.publicKey });
  };

  // GET /api/push/suscripciones
  // Estado del empleado de la sesión en la tabla de suscripciones: la campanita
  // lo usa para mostrar Desactivar aunque el navegador todavía no haya
  // recuperado su service worker tras recargar. Devuelve también los endpoints
  // para poder borrar las filas cuando el dispositivo no tiene suscripción local.
  static listar = async (req, res) => {
    try {
      const idEmpleado = idEmpleadoDe(req);
      if (!idEmpleado) {
        return res.status(200).json({ suscrito: false, endpoints: [] });
      }

      const filas = await PushSuscripcionModel.listarPorEmpleado(idEmpleado);
      const endpoints = (Array.isArray(filas) ? filas : [])
        .map((fila) => fila.endpoint)
        .filter(Boolean);
      return res.status(200).json({
        suscrito: endpoints.length > 0,
        endpoints,
      });
    } catch (error) {
      console.log("Error al listar suscripciones push.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // POST /api/push/suscripciones
  static suscribir = async (req, res) => {
    try {
      const datos = leerSuscripcion(req.body);
      if (!datos) {
        return res.status(400).json({ message: SUSCRIPCION_INVALIDA });
      }

      const idEmpleado = idEmpleadoDe(req);
      if (!idEmpleado) {
        return res
          .status(400)
          .json({ message: "El usuario no tiene empleado asociado." });
      }

      await PushSuscripcionModel.upsert({ idEmpleado, ...datos });
      return res.status(201).json({ message: "Suscripción registrada." });
    } catch (error) {
      console.log("Error al registrar suscripción push.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // DELETE /api/push/suscripciones
  static eliminar = async (req, res) => {
    try {
      const endpoint = req.body?.endpoint;
      if (!textoNoVacio(endpoint)) {
        return res.status(400).json({ message: SUSCRIPCION_INVALIDA });
      }

      const idEmpleado = idEmpleadoDe(req);
      if (idEmpleado) {
        await PushSuscripcionModel.eliminar({
          endpoint: endpoint.trim(),
          idEmpleado,
        });
      }
      return res.status(200).json({ message: "Suscripción eliminada." });
    } catch (error) {
      console.log("Error al eliminar suscripción push.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };
}
