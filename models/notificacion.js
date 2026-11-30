import { db } from "../config/db.js";

// DATE/TIME are projected as strings (DATE_FORMAT) so the JSON payload is a
// stable "YYYY-MM-DD HH:MM:SS" instead of a JS Date that could shift across
// timezones. `leida` comes back as 1/0 from the TINYINT column and is exposed
// as a real boolean, so the frontend never has to guess.
const BASE_SELECT = `
  SELECT
      n.id
  ,   n.id_empleado
  ,   n.tipo
  ,   n.titulo
  ,   n.mensaje
  ,   n.id_campeonato
  ,   n.codigo_partido
  ,   n.leida
  ,   DATE_FORMAT(n.fecha_creacion, '%Y-%m-%d %H:%i:%s') AS fecha_creacion
  ,   DATE_FORMAT(n.fecha_lectura, '%Y-%m-%d %H:%i:%s')  AS fecha_lectura
  FROM notificaciones n
`;

// The tray shows the most recent notices; an old notice stays in the table but
// is no longer worth the payload.
const LIMITE_LISTA = 50;

const mapRow = (row) => (row ? { ...row, leida: Boolean(row.leida) } : row);

export class NotificacionModel {
  // Notifications of one employee, most recent first.
  static async listarPorEmpleado(idEmpleado) {
    const [rows] = await db.pitar.query(
      `${BASE_SELECT} WHERE n.id_empleado = ? ORDER BY n.fecha_creacion DESC, n.id DESC LIMIT ${LIMITE_LISTA}`,
      [idEmpleado],
    );
    return rows.map(mapRow);
  }

  // Unread count that feeds the sidebar badge.
  static async contarNoLeidas(idEmpleado) {
    const [rows] = await db.pitar.query(
      "SELECT COUNT(*) AS total FROM notificaciones WHERE id_empleado = ? AND leida = 0",
      [idEmpleado],
    );
    return Number(rows[0]?.total ?? 0);
  }

  // Marks one notification as read. Ownership lives in the WHERE so a notice
  // from another employee can never be touched; an already-read row is left
  // alone (the first read timestamp is the truthful one).
  static async marcarLeida({ id, idEmpleado }) {
    await db.pitar.execute(
      `UPDATE notificaciones
          SET leida = 1, fecha_lectura = COALESCE(fecha_lectura, CURRENT_TIMESTAMP)
        WHERE id = ? AND id_empleado = ? AND leida = 0`,
      [id, idEmpleado],
    );
    const [rows] = await db.pitar.query(
      `${BASE_SELECT} WHERE n.id = ? AND n.id_empleado = ?`,
      [id, idEmpleado],
    );
    return mapRow(rows[0]);
  }

  // Marks every unread notice of the employee as read. Returns how many rows
  // changed so the caller can report it.
  static async marcarTodasLeidas(idEmpleado) {
    const [result] = await db.pitar.execute(
      `UPDATE notificaciones
          SET leida = 1, fecha_lectura = CURRENT_TIMESTAMP
        WHERE id_empleado = ? AND leida = 0`,
      [idEmpleado],
    );
    return result.affectedRows;
  }

  // Persists one notice for the designated referee. Throws on failure: the
  // caller decides whether a notification problem may reach the response (it
  // never does — same never-throw contract as the designation email).
  static async create({ idEmpleado, tipo, titulo, mensaje, idCampeonato, codigoPartido }) {
    const [result] = await db.pitar.execute(
      `INSERT INTO notificaciones
         (id_empleado, tipo, titulo, mensaje, id_campeonato, codigo_partido)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [idEmpleado, tipo, titulo, mensaje, idCampeonato ?? null, codigoPartido ?? null],
    );
    const [rows] = await db.pitar.query(`${BASE_SELECT} WHERE n.id = ?`, [result.insertId]);
    return mapRow(rows[0]);
  }
}
