import { db } from "../config/db.js";

// Una actuación no se guarda: se deriva de `partidos_arbitros` (PITAR) cruzada
// con el partido de SISCAMP. Sólo cuenta lo que SISCAMP marcó como jugado, y
// quién actuó manda sobre quién fue designado: `id_arbitro_act` es el registro
// real, `id_arbitro_des` es la intención. Sin `id_arbitro_act` la fila cuenta
// para el designado, pero se devuelve `actuo: false` para que la vista no
// afirme algo que el dato no dice.
const BASE_SELECT = `
  SELECT
      pa.id_campeonato
  ,   pa.codigo_partido
  ,   pa.id_funcion
  ,   af.codigo                                   AS funcion_codigo
  ,   af.nombre                                   AS funcion_nombre
  ,   pa.id_arbitro_des
  ,   pa.id_arbitro_act
  ,   p.Numero                                    AS numero
  ,   DATE_FORMAT(p.Fecha, '%Y-%m-%d')            AS fecha
  ,   TIME_FORMAT(p.Hora, '%H:%i')                AS hora
  ,   p.Lugar                                     AS lugar
  ,   p.Categoria                                 AS categoria
  ,   p.Rama                                      AS rama
  ,   p.equipo_1
  ,   p.equipo_2
  ,   p.Estado                                    AS estado
  ,   c.Nomcamp                                   AS campeonato
  FROM partidos_arbitros pa
  JOIN arbitros_funciones af ON af.id = pa.id_funcion
  JOIN bdsiscamp.v_partidos p
    ON p.IdCamp = pa.id_campeonato
   AND p.Codigo = pa.codigo_partido
  LEFT JOIN bdsiscamp.campeonatos c ON c.IdCamp = pa.id_campeonato
  WHERE p.Estado = 'Jugado'
    AND (
      pa.id_arbitro_act = ?
      OR (pa.id_arbitro_act IS NULL AND pa.id_arbitro_des = ?)
    )
`;

export class ActuacionModel {
  static async empleadoExiste(idEmpleado) {
    const [rows] = await db.pitar.query(
      "SELECT 1 FROM empleados WHERE id = ? LIMIT 1",
      [idEmpleado],
    );
    return rows.length > 0;
  }

  // Historial del empleado. Filtros opcionales: rango de fechas del partido y
  // campeonato. Orden: lo más reciente primero, y dentro del partido por el
  // orden del catálogo de funciones.
  static async listarPorEmpleado({ idEmpleado, desde, hasta, idCampeonato }) {
    const filtros = [];
    const params = [idEmpleado, idEmpleado];

    if (desde) {
      filtros.push("p.Fecha >= ?");
      params.push(desde);
    }
    if (hasta) {
      filtros.push("p.Fecha <= ?");
      params.push(hasta);
    }
    if (idCampeonato != null) {
      filtros.push("pa.id_campeonato = ?");
      params.push(idCampeonato);
    }

    const where = filtros.length ? ` AND ${filtros.join(" AND ")}` : "";
    const [rows] = await db.pitar.query(
      `${BASE_SELECT}${where}
       ORDER BY p.Fecha DESC, p.Hora DESC, af.orden`,
      params,
    );

    return rows.map((row) => ({
      ...row,
      actuo:
        row.id_arbitro_act != null &&
        String(row.id_arbitro_act) === String(idEmpleado),
    }));
  }
}
