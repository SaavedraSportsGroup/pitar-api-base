import { db } from "../config/db.js";

const BASE_SELECT = `
  SELECT
      s.id
  ,   s.id_empleado
  ,   s.endpoint
  ,   s.p256dh
  ,   s.auth
  ,   DATE_FORMAT(s.fecha_creacion, '%Y-%m-%d %H:%i:%s') AS fecha_creacion
  FROM push_subscriptions s
`;

export class PushSuscripcionModel {
  // Every device subscribed by one employee. Used to fan out a notification.
  static async listarPorEmpleado(idEmpleado) {
    const [rows] = await db.pitar.query(
      `${BASE_SELECT} WHERE s.id_empleado = ? ORDER BY s.id ASC`,
      [idEmpleado],
    );
    return rows;
  }

  // One row per endpoint: a device re-subscribing updates its keys and, if a
  // different user signs in on that device, moves the subscription to them.
  static async upsert({ idEmpleado, endpoint, p256dh, auth }) {
    const [result] = await db.pitar.execute(
      `INSERT INTO push_subscriptions (id_empleado, endpoint, p256dh, auth)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         id_empleado = VALUES(id_empleado),
         p256dh = VALUES(p256dh),
         auth = VALUES(auth)`,
      [idEmpleado, endpoint, p256dh, auth],
    );
    return result;
  }

  // Ownership lives in the WHERE so a user can only remove their own device.
  static async eliminar({ endpoint, idEmpleado }) {
    const [result] = await db.pitar.execute(
      "DELETE FROM push_subscriptions WHERE endpoint = ? AND id_empleado = ?",
      [endpoint, idEmpleado],
    );
    return result.affectedRows;
  }

  // Cleanup after the push service reports the subscription is gone (404/410).
  static async eliminarPorEndpoint(endpoint) {
    const [result] = await db.pitar.execute(
      "DELETE FROM push_subscriptions WHERE endpoint = ?",
      [endpoint],
    );
    return result.affectedRows;
  }
}
