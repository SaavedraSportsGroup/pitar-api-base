import { db } from "../config/db.js";

// Referee assignments live entirely in PITAR (`partidos_arbitros`): one row per
// (campeonato, partido, función). The designated referee (`id_arbitro_des`) and
// the one who actually acted (`id_arbitro_act`) may differ; a single referee
// can cover several functions of the same match. `codigo_partido` alone is NOT
// unique in SISCAMP (composite PK with the campeonato), hence every method is
// scoped by (id_campeonato, codigo_partido).

const BASE_SELECT = `
  SELECT
      pa.id
  ,   pa.id_campeonato
  ,   pa.codigo_partido
  ,   pa.id_funcion
  ,   af.codigo                                   AS funcion_codigo
  ,   af.nombre                                   AS funcion_nombre
  ,   pa.id_arbitro_des
  ,   des.username                                AS des_codigo
  ,   des.email                                   AS des_email
  ,   des_e.telefono                              AS des_telefono
  ,   CONCAT(des_e.nombres, ' ', des_e.apellidos) AS des_nombre
  ,   pa.id_arbitro_act
  ,   act.username                                AS act_codigo
  ,   CONCAT(act_e.nombres, ' ', act_e.apellidos) AS act_nombre
  ,   pa.estado_confirmacion                        AS estado_confirmacion
  ,   pr.estado                                    AS estado_evidencias
  ,   CASE
        WHEN pr.estado <> 'Aprobado' THEN NULL
        WHEN EXISTS (
          SELECT 1 FROM pagos pg
           WHERE pg.id_campeonato = pa.id_campeonato
             AND pg.codigo_partido = pa.codigo_partido
             AND pg.estado = 'REPORTADO'
        ) THEN 'EN_PLANILLA'
        WHEN EXISTS (
          SELECT 1 FROM pagos pg
           WHERE pg.id_campeonato = pa.id_campeonato
             AND pg.codigo_partido = pa.codigo_partido
             AND pg.estado = 'PAGADO'
        ) THEN 'PAGADO'
        WHEN EXISTS (
          SELECT 1
            FROM partidos_arbitros pa1
            JOIN arbitros_funciones af1 ON af1.id = pa1.id_funcion
           WHERE pa1.id_campeonato = pa.id_campeonato
             AND pa1.codigo_partido = pa.codigo_partido
             AND af1.codigo = 'R1'
             AND pa1.id_arbitro_act IS NOT NULL
        ) THEN 'HABILITADO'
        ELSE NULL
      END                                           AS estado_pago
  FROM partidos_arbitros pa
  JOIN arbitros_funciones af ON af.id = pa.id_funcion
  LEFT JOIN empleados des_e ON des_e.id = pa.id_arbitro_des
  LEFT JOIN usuarios  des   ON des.id = des_e.id_usuario
  LEFT JOIN empleados act_e ON act_e.id = pa.id_arbitro_act
  LEFT JOIN usuarios  act   ON act.id = act_e.id_usuario
  LEFT JOIN partido_reportes pr
         ON pr.id_campeonato = pa.id_campeonato
        AND pr.codigo_partido = pa.codigo_partido
`;

export class DesignacionModel {
  // All function slots of one match, ordered by the catalog position.
  static async listarPorPartido({ idCampeonato, codigoPartido }) {
    const [rows] = await db.pitar.query(
      `${BASE_SELECT}
       WHERE pa.id_campeonato = ? AND pa.codigo_partido = ?
       ORDER BY af.orden`,
      [idCampeonato, codigoPartido],
    );
    return rows;
  }

  // One function slot (or undefined). Used as the uniqueness check too, since
  // the DB enforces UNIQUE (id_campeonato, codigo_partido, id_funcion).
  static async getPorFuncion({ idCampeonato, codigoPartido, idFuncion }) {
    const [rows] = await db.pitar.query(
      `${BASE_SELECT}
       WHERE pa.id_campeonato = ? AND pa.codigo_partido = ? AND pa.id_funcion = ?`,
      [idCampeonato, codigoPartido, idFuncion],
    );
    return rows[0];
  }

  static async getById(id) {
    const [rows] = await db.pitar.query(
      `${BASE_SELECT} WHERE pa.id = ?`,
      [id],
    );
    return rows[0];
  }

  static async funcionExiste(idFuncion) {
    const [rows] = await db.pitar.query(
      "SELECT 1 FROM arbitros_funciones WHERE id = ? LIMIT 1",
      [idFuncion],
    );
    return rows.length > 0;
  }

  // --- Funciones pendientes de varios partidos (designación rápida) ----------

  // Missing referee functions of each match, computed against the FULL catalog
  // of per-match functions (never a hardcoded list in the API): a catalog
  // function of ámbito PARTIDO with no `partidos_arbitros` row for the match
  // (id_campeonato, codigo_partido) is still pending. The dirección y apoyo
  // roles (DC/CA/PA) are ámbito ORGANIZACION: they live in the catalog but a
  // match is not waiting for them, so they never show as pending. The matches come from
  // SISCAMP and the designations from PITAR (separate pools, no JOIN), so the
  // caller passes the match keys it already read.
  // Returns a Map keyed "id_campeonato:codigo_partido" →
  // [{ id_funcion, codigo, nombre }] in catalog order ([] = fully assigned).
  static async funcionesPendientesPorPartido(partidos) {
    if (!partidos || partidos.length === 0) return new Map();

    // `codigo_partido` alone is NOT unique, hence the composite pairs.
    const where = partidos
      .map(() => "(id_campeonato = ? AND codigo_partido = ?)")
      .join(" OR ");
    const params = partidos.flatMap((p) => [p.id_campeonato, p.codigo]);

    const [[catalogo], [asignadas]] = await Promise.all([
      db.pitar.query(
        "SELECT id, codigo, nombre FROM arbitros_funciones WHERE ambito = 'PARTIDO' ORDER BY orden",
      ),
      db.pitar.query(
        `SELECT id_campeonato, codigo_partido, id_funcion
           FROM partidos_arbitros
          WHERE ${where}`,
        params,
      ),
    ]);

    const cubiertasPorPartido = new Map();
    for (const asignada of asignadas) {
      const clave = `${asignada.id_campeonato}:${asignada.codigo_partido}`;
      if (!cubiertasPorPartido.has(clave)) cubiertasPorPartido.set(clave, new Set());
      cubiertasPorPartido.get(clave).add(asignada.id_funcion);
    }

    const pendientes = new Map();
    for (const partido of partidos) {
      const cubiertas = cubiertasPorPartido.get(
        `${partido.id_campeonato}:${partido.codigo}`,
      ) ?? new Set();
      pendientes.set(
        `${partido.id_campeonato}:${partido.codigo}`,
        catalogo
          .filter((funcion) => !cubiertas.has(funcion.id))
          .map((funcion) => ({
            id_funcion: funcion.id,
            codigo: funcion.codigo,
            nombre: funcion.nombre,
          })),
      );
    }
    return pendientes;
  }

  // Assignable referees: ACTIVE employees whose user holds the ARB role.
  // Funciones ya asignadas a un empleado en los partidos dados (por la llave
  // compuesta campeonato + código). Devuelve un Map por partido para que el
  // listado de pendientes pueda mostrar también los partidos que el empleado
  // ya tiene cubiertos aunque no quede ninguna función libre.
  static async misFuncionesPorPartido(partidos, idEmpleado) {
    if (!partidos || partidos.length === 0) return new Map();

    const where = partidos
      .map(() => "(pa.id_campeonato = ? AND pa.codigo_partido = ?)")
      .join(" OR ");
    const params = partidos.flatMap((p) => [p.id_campeonato, p.codigo]);

    const [filas] = await db.pitar.query(
      `SELECT pa.id, pa.id_campeonato, pa.codigo_partido, pa.id_funcion,
              af.codigo, af.nombre
         FROM partidos_arbitros pa
         JOIN arbitros_funciones af ON af.id = pa.id_funcion
        WHERE (${where})
          AND pa.id_arbitro_des = ?
        ORDER BY af.orden`,
      [...params, idEmpleado],
    );

    const porPartido = new Map();
    for (const fila of filas) {
      const clave = `${fila.id_campeonato}:${fila.codigo_partido}`;
      if (!porPartido.has(clave)) porPartido.set(clave, []);
      porPartido.get(clave).push({
        id: fila.id,
        id_funcion: fila.id_funcion,
        codigo: fila.codigo,
        nombre: fila.nombre,
      });
    }
    return porPartido;
  }

  static async arbitroAsignable(idEmpleado) {
    const [rows] = await db.pitar.query(
      `SELECT 1
         FROM empleados e
         JOIN usuarios u     ON u.id = e.id_usuario AND u.activo = 1
         JOIN usuario_rol ur ON ur.id_usuario = u.id
         JOIN roles r        ON r.id = ur.id_rol AND r.codigo = 'ARB'
        WHERE e.id = ?
        LIMIT 1`,
      [idEmpleado],
    );
    return rows.length > 0;
  }

  // Can this employee be DESIGNATED for a given partido? True when they have a
  // free (DISPONIBLE) availability slot covering the match date/time, OR when
  // they are already designated in this same match (the same referee while
  // editing his own row; its slot is already locked as ASIGNADO).
  static async arbitroDisponibleParaPartido(
    idEmpleado,
    { idCampeonato, codigoPartido, fecha, hora },
  ) {
    const franja = await this.franjaQueCubre(idEmpleado, fecha, hora);
    if (franja && franja.estado === "DISPONIBLE") return true;
    const [rows] = await db.pitar.query(
      `SELECT 1
         FROM partidos_arbitros
        WHERE id_arbitro_des = ? AND id_campeonato = ? AND codigo_partido = ?
        LIMIT 1`,
      [idEmpleado, idCampeonato, codigoPartido],
    );
    return rows.length > 0;
  }

  static async create({
    idCampeonato,
    codigoPartido,
    idFuncion,
    idArbitroDes,
    idArbitroAct,
  }) {
    const [result] = await db.pitar.execute(
      `INSERT INTO partidos_arbitros
         (id_campeonato, codigo_partido, id_funcion, id_arbitro_des, id_arbitro_act)
       VALUES (?, ?, ?, ?, ?)`,
      [idCampeonato, codigoPartido, idFuncion, idArbitroDes, idArbitroAct],
    );
    return this.getById(result.insertId);
  }

  // Dynamic UPDATE restricted to the referee columns (the (campeonato, partido,
  // función) key is immutable). Returns the refreshed row.
  static async update({ idCampeonato, codigoPartido, idFuncion, campos }) {
    const setClause = Object.keys(campos)
      .map((key) => `${key} = ?`)
      .join(", ");
    const values = [...Object.values(campos), idCampeonato, codigoPartido, idFuncion];

    await db.pitar.execute(
      `UPDATE partidos_arbitros SET ${setClause}
        WHERE id_campeonato = ? AND codigo_partido = ? AND id_funcion = ?`,
      values,
    );

    return this.getPorFuncion({ idCampeonato, codigoPartido, idFuncion });
  }

  // ¿El empleado ya tiene una designación (como designado) en ese partido?
  // `excluirId` ignora la fila que se está reevaluando (PUT del mismo
  // designado). Regla 4.11: una sola asignación por árbitro y partido.
  static async existeAsignacionDeEmpleadoEnPartido({
    idCampeonato,
    codigoPartido,
    idEmpleado,
    excluirId = null,
  }) {
    const [rows] = await db.pitar.query(
      `SELECT 1
         FROM partidos_arbitros
        WHERE id_campeonato = ? AND codigo_partido = ? AND id_arbitro_des = ?
          AND (? IS NULL OR id <> ?)
        LIMIT 1`,
      [idCampeonato, codigoPartido, idEmpleado, excluirId, excluirId],
    );
    return rows.length > 0;
  }

  // Mueve la fila existente a otra función del mismo partido. Una sola sentencia
  // UPDATE (atómica); la clave única (campeonato, partido, función) es el
  // respaldo de concurrencia y su errno 1062 lo traduce el controlador a 409.
  // La confirmación del árbitro y su franja no cambian: mismo partido y hora.
  static async cambiarFuncion({ id, idFuncion }) {
    await db.pitar.execute(
      "UPDATE partidos_arbitros SET id_funcion = ? WHERE id = ?",
      [idFuncion, id],
    );
    return this.getById(id);
  }

  // Estado de confirmación del árbitro (no del partido). Es un campo propio de
  // PITAR: el `Estado` que muestra "Mis partidos" viene de SISCAMP
  // (`bdsiscamp.v_partidos.Estado`) y PITAR nunca lo escribe.
  static async setConfirmacion({ id, estado }) {
    await db.pitar.execute(
      "UPDATE partidos_arbitros SET estado_confirmacion = ? WHERE id = ?",
      [estado, id],
    );
    return this.getById(id);
  }

  static async remove({ idCampeonato, codigoPartido, idFuncion }) {    const [result] = await db.pitar.execute(
      `DELETE FROM partidos_arbitros
        WHERE id_campeonato = ? AND codigo_partido = ? AND id_funcion = ?`,
      [idCampeonato, codigoPartido, idFuncion],
    );
    return result.affectedRows;
  }

  // --- Consulta del empleado y bloqueo de franjas (Paso 5) -------------------

  // Does the employee exist? (foreign key target of id_arbitro_des).
  static async empleadoExiste(idEmpleado) {
    const [rows] = await db.pitar.query(
      "SELECT 1 FROM empleados WHERE id = ? LIMIT 1",
      [idEmpleado],
    );
    return rows.length > 0;
  }

  // One employee's designations (as DESIGNATED referee), enriched with the
  // SISCAMP partido data. `codigo_partido` alone is not unique, hence the
  // composite key used to join v_partidos.
  static async listarPorEmpleado(idEmpleado) {
    const [rows] = await db.pitar.query(
      `${BASE_SELECT}
       WHERE pa.id_arbitro_des = ?
       ORDER BY pa.id_campeonato, pa.codigo_partido, af.orden`,
      [idEmpleado],
    );
    if (rows.length === 0) return rows;

    const pares = [...new Map(rows.map((r) => [
      `${r.id_campeonato}:${r.codigo_partido}`,
      [r.id_campeonato, r.codigo_partido],
    ])).values()];
    const where = pares.map(() => "(IdCamp = ? AND Codigo = ?)").join(" OR ");
    const [partidos] = await db.siscamp.query(
      `SELECT
          IdCamp                                   AS id_campeonato
      ,   Codigo                                   AS codigo_partido
      ,   DATE_FORMAT(Fecha, '%Y-%m-%d')           AS fecha
      ,   TIME_FORMAT(Hora, '%H:%i:%s')            AS hora
      ,   Lugar                                    AS lugar
      ,   equipo_1
      ,   equipo_2
      ,   Categoria                                AS categoria
      ,   Rama                                     AS rama
      ,   Estado                                   AS estado
       FROM bdsiscamp.v_partidos
       WHERE ${where}`,
      pares.flat(),
    );
    const porClave = new Map(
      partidos.map((p) => [`${p.id_campeonato}:${p.codigo_partido}`, p]),
    );
    return rows.map((r) => ({
      ...r,
      ...(porClave.get(`${r.id_campeonato}:${r.codigo_partido}`) || {}),
    }));
  }

  // Fecha/hora (y lugar/equipos para el correo) del partido en SISCAMP.
  static async datosPartido({ idCampeonato, codigoPartido }) {
    const [rows] = await db.siscamp.query(
      `SELECT
          DATE_FORMAT(Fecha, '%Y-%m-%d') AS fecha
      ,   TIME_FORMAT(Hora, '%H:%i:%s')  AS hora
      ,   Lugar                          AS lugar
      ,   equipo_1
      ,   equipo_2
       FROM v_partidos
       WHERE IdCamp = ? AND Codigo = ?
       LIMIT 1`,
      [idCampeonato, codigoPartido],
    );
    return rows[0];
  }

  // Availability slot of the employee that covers [fecha, hora]. Half-open
  // interval: hora_inicio <= hora < hora_fin.
  static async franjaQueCubre(idEmpleado, fecha, hora) {
    const [rows] = await db.pitar.query(
      `SELECT
          id
      ,   estado
      ,   TIME_FORMAT(hora_inicio, '%H:%i:%s') AS hora_inicio
      ,   TIME_FORMAT(hora_fin,   '%H:%i:%s')   AS hora_fin
       FROM arbitros_disponibilidad
       WHERE id_empleado = ? AND fecha = ?
         AND hora_inicio <= ? AND hora_fin > ?
       LIMIT 1`,
      [idEmpleado, fecha, hora, hora],
    );
    return rows[0];
  }

  // Does an ACTIVE designation of this employee cover the slot? Used to avoid
  // releasing an availability slot that another match keeps occupying.
  // `excluir` skips the designation being removed/relocated (same composite key).
  static async franjaCubiertaPorDesignacion({
    idEmpleado,
    fecha,
    horaInicio,
    horaFin,
    excluir,
  }) {
    const [designaciones] = await db.pitar.query(
      `SELECT id_campeonato, codigo_partido
         FROM partidos_arbitros
        WHERE id_arbitro_des = ?`,
      [idEmpleado],
    );
    for (const d of designaciones) {
      if (
        excluir &&
        d.id_campeonato === excluir.idCampeonato &&
        d.codigo_partido === excluir.codigoPartido &&
        d.id_funcion === excluir.idFuncion
      ) {
        continue;
      }
      const partido = await this.datosPartido({
        idCampeonato: d.id_campeonato,
        codigoPartido: d.codigo_partido,
      });
      if (
        partido &&
        partido.fecha === fecha &&
        partido.hora >= horaInicio &&
        partido.hora < horaFin
      ) {
        return true;
      }
    }
    return false;
  }

  static async setEstadoFranja(id, estado) {
    await db.pitar.execute(
      "UPDATE arbitros_disponibilidad SET estado = ? WHERE id = ?",
      [estado, id],
    );
  }
}