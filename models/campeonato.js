import { db } from "../config/db.js";

// SISCAMP owns competitions and matches; PITAR only READS them through this
// model (pool `db.siscamp`). Every query here is read-only and never mutates
// the SISCAMP schema. DATE/TIME are projected as strings (DATE_FORMAT /
// TIME_FORMAT) so the JSON payload is a stable `YYYY-MM-DD` / `HH:MM:SS`,
// same convention as models/disponibilidad.js.

const BASE_CAMPEONATOS = `
  SELECT
      IdCamp                                  AS id
  ,   Nomcamp                                 AS nombre
  ,   CASE WHEN Activo = 'S' THEN TRUE ELSE FALSE END AS activo
  ,   Lugar                                   AS lugar
  ,   DATE_FORMAT(Finicio, '%Y-%m-%d')        AS fecha_inicio
  ,   DATE_FORMAT(Ffinal,  '%Y-%m-%d')        AS fecha_fin
  FROM campeonatos
`;

// Column list shared by every match query, so a new query only has to add its
// own extra columns (campeonato name, ...) instead of repeating the projection.
// Las columnas van calificadas con el alias `v` de la vista: con un JOIN a
// campeonatos, `IdCamp` y `Lugar` existen en las dos tablas y quedan ambiguas.
const CAMPOS_PARTIDOS = `
      v.IdCamp                                AS id_campeonato
  ,   v.Codigo                                AS codigo
  ,   v.Numero                                AS numero
  ,   DATE_FORMAT(v.Fecha, '%Y-%m-%d')        AS fecha
  ,   TIME_FORMAT(v.Hora,  '%H:%i:%s')        AS hora
  ,   v.Lugar                                 AS lugar
  ,   v.Categoria                             AS categoria
  ,   v.Rama                                  AS rama
  ,   v.equipo_1                              AS equipo_1
  ,   v.equipo_2                              AS equipo_2
  ,   v.Estado                                AS estado
`;

const BASE_PARTIDOS = `
  SELECT ${CAMPOS_PARTIDOS}
  FROM v_partidos v
`;

export class CampeonatoModel {
  // All competitions, optionally narrowed to the ACTIVE ones (Activo='S').
  // `activo` is a boolean (CASE over the S/N enum), not a query filter.
  static async listar({ soloActivos = false } = {}) {
    const [rows] = await db.siscamp.query(
      `${BASE_CAMPEONATOS} ${
        soloActivos ? "WHERE Activo = 'S'" : ""
      } ORDER BY Nomcamp`,
    );
    return rows;
  }

  // Matches of one competition. Only `Programado` matches are assignable, so
  // Jugado/Cancelado/Pendiente are never returned by this endpoint.
  static async partidosDe(idCampeonato) {
    const [rows] = await db.siscamp.query(
      `${BASE_PARTIDOS} WHERE v.IdCamp = ? AND v.Estado = 'Programado' ORDER BY v.Numero ASC`,
      [idCampeonato],
    );
    return rows;
  }

  // Played matches of one competition: the Evidencias module controls only
  // the matches that are already Jugado in SISCAMP.
  static async partidosJugadosDe(idCampeonato) {
    const [rows] = await db.siscamp.query(
      `${BASE_PARTIDOS} WHERE v.IdCamp = ? AND v.Estado = 'Jugado' ORDER BY v.Numero ASC`,
      [idCampeonato],
    );
    return rows;
  }

  // Assignable matches of the ACTIVE competitions that START inside the
  // half-open window [horaInicio, horaFin) of `fecha`: a match starting exactly
  // at horaFin belongs to the next window. The competition name is joined here
  // because `campeonatos` lives in the same SISCAMP pool; the pending referee
  // functions live in PITAR and are resolved by DesignacionModel (the two pools
  // cannot be joined). Order is decided by the caller.
  static async partidosEnVentana({ fecha, horaInicio, horaFin }) {
    const [rows] = await db.siscamp.query(
      `SELECT
          ${CAMPOS_PARTIDOS}
      ,   c.Nomcamp                             AS campeonato
       FROM v_partidos v
       JOIN campeonatos c ON c.IdCamp = v.IdCamp AND c.Activo = 'S'
       WHERE v.Fecha = ?
         AND v.Hora >= ?
         AND v.Hora < ?
         AND v.Estado = 'Programado'`,
      [fecha, horaInicio, horaFin],
    );
    return rows;
  }

  static async existe(idCampeonato) {
    const [rows] = await db.siscamp.query(
      "SELECT 1 FROM campeonatos WHERE IdCamp = ? LIMIT 1",
      [idCampeonato],
    );
    return rows.length > 0;
  }

  // A (campeonato, codigo) match exists in any state.
  static async partidoExiste({ idCampeonato, codigoPartido }) {
    const [rows] = await db.siscamp.query(
      "SELECT 1 FROM v_partidos WHERE IdCamp = ? AND Codigo = ? LIMIT 1",
      [idCampeonato, codigoPartido],
    );
    return rows.length > 0;
  }

  // A (campeonato, codigo) match that is still Programado → assignable.
  static async partidoProgramadoExiste({ idCampeonato, codigoPartido }) {
    const [rows] = await db.siscamp.query(
      `SELECT 1 FROM v_partidos
       WHERE IdCamp = ? AND Codigo = ? AND Estado = 'Programado'
       LIMIT 1`,
      [idCampeonato, codigoPartido],
    );
    return rows.length > 0;
  }
}