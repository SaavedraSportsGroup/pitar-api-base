import { setVapidDetails, sendNotification } from "web-push";
import "dotenv/config";
import { PushSuscripcionModel } from "../models/pushSuscripcion.js";

// Same destination as the in-app tray (DESTINO_DESIGNACION in the frontend).
export const PUSH_CLICK_URL = "/dashboard/mis-partidos";

// VAPID credentials from the environment, or null when any of the three is
// missing (push is then considered not configured and nothing is sent).
export const getVapidConfig = () => {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;
  if (!publicKey || !privateKey || !subject) return null;
  return { publicKey, privateKey, subject };
};

// Sends the notification to every device subscribed by the employee. Never
// throws: a push failure must not affect the request that created the notice.
// A 404/410 from the push service means the subscription is gone, so that row
// is removed.
export const sendPushToEmployee = async ({ idEmpleado, id, titulo, mensaje }) => {
  try {
    const config = getVapidConfig();
    if (!config) {
      console.warn("VAPID no configurado: no se envió la notificación push.");
      return;
    }

    const suscripciones = await PushSuscripcionModel.listarPorEmpleado(idEmpleado);
    if (!Array.isArray(suscripciones) || suscripciones.length === 0) return;

    setVapidDetails(config.subject, config.publicKey, config.privateKey);
    const payload = JSON.stringify({
      titulo,
      mensaje,
      url: PUSH_CLICK_URL,
      id,
    });

    await Promise.allSettled(
      suscripciones.map(async (suscripcion) => {
        try {
          await sendNotification(
            {
              endpoint: suscripcion.endpoint,
              keys: { p256dh: suscripcion.p256dh, auth: suscripcion.auth },
            },
            payload,
          );
        } catch (error) {
          const status = error?.statusCode ?? error?.status;
          if (status === 404 || status === 410) {
            try {
              await PushSuscripcionModel.eliminarPorEndpoint(suscripcion.endpoint);
            } catch (cleanupError) {
              console.error(
                "Error al eliminar la suscripción push vencida:",
                cleanupError.message,
              );
            }
          } else {
            console.error(
              "Error al enviar notificación push:",
              error?.message ?? error,
            );
          }
        }
      }),
    );
  } catch (error) {
    console.error(
      "Error al enviar notificaciones push:",
      error?.message ?? error,
    );
  }
};
