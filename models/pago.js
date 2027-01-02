import { db } from "../config/db.js";

// DECIMAL(12,2) arrives from mysql2 as a string ("45000.00"). The Fase 8
// contract publishes real numbers (S8-S10), so every money column is converted
// once, here, before it leaves the model.
const numero = (valor) => (valor == null ? null : Number(valor));

// Typed business failure. Each one is an expected outcome that the controller
// maps to a status and an exact Spanish message (S11); anything not raised as a
// PagoError keeps its raw form and ends up as a 500.
export class PagoError extends Error {
  constructor(code, detalles = {}) {
    super(code);
    this.name = "PagoError";
    this.code = code;
    Object.assign(this, detalles);
  }
}

// The payload keys are camelCase because the pagos contract fixes them (S8, S9,
// S10); aliasing in SQL keeps a single source of truth for the names.
const TARIFA_SELECT = `
  SELECT
      t.id_campeonato   AS idCampeonato
  ,   t.id_funcion      AS idFuncion
  ,   af.codigo         AS funcionCodigo
  ,   af.nombre         AS funcionNombre
  ,   t.nivel           AS nivel
  ,   t.anio            AS anio
  ,   t.valor           AS valor
  FROM tarifas_pago t
  JOIN arbitros_funciones af ON af.id = t.id_funcion
`;

// S8 (amended): the tariff tab needs the whole function catalogue, not only the
// functions that already own a row, so a campeonato can receive its first tariff
// for a function that still has none. `ambito` decides whether the function is
// paid by referee category (`PARTIDO`) or by campeonato alone (`ORGANIZACION`).
const FUNCION_SELECT = `
  SELECT
      af.id       AS idFuncion
  ,   af.codigo   AS funcionCodigo
  ,   af.nombre   AS funcionNombre
  ,   af.orden    AS orden
  ,   af.ambito   AS ambito
  FROM arbitros_funciones af
`;

// S9: la lista de categorías de tarifa sale de `tablas_codigos`: cada fila de
// `ARBITROS_CATEGORIA` aporta la categoría y sus niveles son las filas de
// `ARBITROS_NIVEL` cuyo `valor_auxiliar` iguala su código (N → A, ASP, B, C;
// D → D1, D2; I y L no tienen). La clave se compone `<categoria>-<nivel>`
// quitando del nivel el prefijo de la categoría cuando lo lleva (`D1` → `D-1`);
// una categoría sin niveles vale por sí misma. Función pura para poder probarla
// sin base; el orden es por código de categoría y de nivel.
export const componerCategorias = (categorias, niveles) => {
  const porCategoria = new Map();
  for (const nivel of niveles) {
    const lista = porCategoria.get(nivel.valor_auxiliar) || [];
    lista.push(nivel);
    porCategoria.set(nivel.valor_auxiliar, lista);
  }

  const porCodigo = (a, b) => String(a.codigo).localeCompare(String(b.codigo));
  const filas = [];

  for (const categoria of [...categorias].sort(porCodigo)) {
    const subniveles = [...(porCategoria.get(categoria.codigo) || [])].sort(
      porCodigo,
    );
    if (subniveles.length === 0) {
      filas.push({ nivel: categoria.codigo, nombre: categoria.descripcion });
      continue;
    }
    for (const nivel of subniveles) {
      const codigo = String(nivel.codigo);
      const sufijo = codigo.startsWith(categoria.codigo)
        ? codigo.slice(categoria.codigo.length)
        : codigo;
      filas.push({
        nivel: `${categoria.codigo}-${sufijo}`,
        nombre: `${categoria.descripcion} ${nivel.descripcion}`,
      });
    }
  }

  return filas;
};

// S2 (amended 2026-12-13): the tariff key of a cancha function is composed the
// same way the catalogue composes it: `<categoria>-<rango>` with the category
// prefix removed from the rank when it carries one (D + D1 → D-1), the category
// alone when it has no levels (I, L), and '' for ORGANIZACION functions or when
// the datum is missing. This expression is the single source used by the pending
// list, both tariff joins and the report; the CASE is never duplicated.
// Un árbitro sin nivel (sin fila en arbitros_nivel, o sin categoría/rango con
// el que componer la clave) cobra como Local ('L').
const NIVEL_SQL = `
    CASE
      WHEN af.ambito <> 'PARTIDO' THEN ''
      WHEN an.categoria IS NULL THEN 'L'
      WHEN an.categoria IN ('I', 'L') THEN an.categoria
      WHEN an.rango IS NULL THEN 'L'
      ELSE CONCAT(an.categoria, '-', IF(LEFT(an.rango, 1) = an.categoria, SUBSTRING(an.rango, 2), an.rango))
    END
`;

// Año de referencia de las tarifas por defecto: el del campeonato
// (`YEAR(c.Finicio)`). Un partido sin campeonato registrado en SISCAMP o con
// `Finicio` vacío toma el año de su propia fecha (`v_partidos.Fecha`, el único
// dato de fecha del partido). Sin ninguna de las dos no hay año y la tarifa no
// resuelve. Misma expresión en la lista de pendientes y en el reporte.
const ANIO_REFERENCIA = "COALESCE(YEAR(c.Finicio), YEAR(p.Fecha))";

// S9: an actuación that has not been reported yet. Same derivation as Fase 7
// (models/actuacion.js): only what SISCAMP marked as played and only who
// actually acted (`id_arbitro_act`); the designated-without-actuante row is not
// payable. A row that already has a payment leaves the pending list.
// The value resolves campeonato first and default (`id_campeonato = 0`) second,
// and `origenTarifa` states which of the two answered (S2).
const PENDIENTE_SELECT = `
  SELECT
      pa.id                                     AS idPartidosArbitro
  ,   pa.id_arbitro_act                         AS idEmpleado
  ,   CONCAT(e.nombres, ' ', e.apellidos)       AS empleadoNombre
  ,   pa.id_campeonato                          AS idCampeonato
  ,   c.Nomcamp                                 AS campeonato
  ,   pa.codigo_partido                         AS codigoPartido
  ,   DATE_FORMAT(p.Fecha, '%Y-%m-%d')          AS fecha
  ,   TIME_FORMAT(p.Hora, '%H:%i')              AS hora
  ,   pa.id_funcion                             AS idFuncion
  ,   af.codigo                                 AS funcionCodigo
  ,   af.nombre                                 AS funcionNombre
  ,   ${NIVEL_SQL}                              AS nivel
  ,   COALESCE(tc.valor, tg.valor)              AS valor
  ,   CASE
        WHEN tc.valor IS NOT NULL THEN 'CAMPEONATO'
        WHEN tg.valor IS NOT NULL THEN 'DEFECTO'
        ELSE NULL
      END                                       AS origenTarifa
  FROM partidos_arbitros pa
  JOIN arbitros_funciones af ON af.id = pa.id_funcion
  JOIN bdsiscamp.v_partidos p
    ON p.IdCamp = pa.id_campeonato
   AND p.Codigo = pa.codigo_partido
  LEFT JOIN bdsiscamp.campeonatos c ON c.IdCamp = pa.id_campeonato
  JOIN empleados e ON e.id = pa.id_arbitro_act
  LEFT JOIN arbitros_nivel an ON an.id_empleado = pa.id_arbitro_act
  LEFT JOIN pagos pg ON pg.id_partidos_arbitro = pa.id
  JOIN partido_reportes pr
    ON pr.id_campeonato = pa.id_campeonato
   AND pr.codigo_partido = pa.codigo_partido
   AND pr.estado = 'Aprobado'
  LEFT JOIN tarifas_pago tc
    ON tc.id_campeonato = pa.id_campeonato
   AND tc.id_funcion = pa.id_funcion
   AND tc.nivel = ${NIVEL_SQL}
   AND tc.anio = 0
  LEFT JOIN tarifas_pago tg
    ON tg.id_campeonato = 0
   AND tg.id_funcion = pa.id_funcion
   AND tg.nivel = ${NIVEL_SQL}
   AND tg.anio = (
     SELECT MAX(t2.anio)
       FROM tarifas_pago t2
      WHERE t2.id_campeonato = 0
        AND t2.id_funcion = pa.id_funcion
        AND t2.nivel = ${NIVEL_SQL}
        AND t2.anio <= ${ANIO_REFERENCIA}
   )
  WHERE p.Estado = 'Jugado'
    AND pa.id_arbitro_act IS NOT NULL
    AND pg.id IS NULL
    AND EXISTS (
      SELECT 1
        FROM partidos_arbitros pa1
        JOIN arbitros_funciones af1 ON af1.id = pa1.id_funcion
       WHERE pa1.id_campeonato = pa.id_campeonato
         AND pa1.codigo_partido = pa.codigo_partido
         AND af1.codigo = 'R1'
         AND pa1.id_arbitro_act IS NOT NULL
    )
`;

// S10: a persisted payment, read from its own snapshots (S7). Nothing here
// depends on `partidos_arbitros` or on the match still existing in SISCAMP, so a
// payment survives the deletion of its designation (id_partidos_arbitro → NULL).
// The joins below only look up display labels from ids the snapshot froze
// (employee, function, campeonato); all three are LEFT JOINs, so a missing label
// never drops a financial row.
const PAGO_SELECT = `
  SELECT
      pg.id                            AS idPago
  ,   pg.id_partidos_arbitro           AS idPartidosArbitro
  ,   pg.id_empleado                   AS idEmpleado
  ,   CONCAT(e.nombres, ' ', e.apellidos) AS empleadoNombre
  ,   pg.id_campeonato                 AS idCampeonato
  ,   c.Nomcamp                        AS campeonato
  ,   pg.codigo_partido                AS codigoPartido
  ,   DATE_FORMAT(pg.fecha_partido, '%Y-%m-%d')            AS fecha
  ,   pg.id_funcion                    AS idFuncion
  ,   pg.funcion_codigo                AS funcionCodigo
  ,   af.nombre                        AS funcionNombre
  ,   pg.valor                         AS valor
  ,   pg.estado                        AS estado
  ,   pg.id_planilla                   AS idPlanilla
  ,   DATE_FORMAT(pl.fecha_pago, '%Y-%m-%d')               AS fechaPlanilla
  ,   pl.estado                        AS estadoPlanilla
  ,   DATE_FORMAT(pg.fecha_reporte, '%Y-%m-%d %H:%i:%s')   AS fechaReporte
  ,   DATE_FORMAT(pg.fecha_pago, '%Y-%m-%d %H:%i:%s')      AS fechaPago
  FROM pagos pg
  LEFT JOIN empleados e ON e.id = pg.id_empleado
  LEFT JOIN arbitros_funciones af ON af.id = pg.id_funcion
  LEFT JOIN bdsiscamp.campeonatos c ON c.IdCamp = pg.id_campeonato
  LEFT JOIN planillas_pago pl ON pl.id = pg.id_planilla
`;

// Planilla para pago: cabecera + totales de los pagos que agrupa.
const PLANILLA_SELECT = `
  SELECT
      pl.id                            AS idPlanilla
  ,   DATE_FORMAT(pl.fecha_pago, '%Y-%m-%d')               AS fechaPago
  ,   pl.estado                        AS estado
  ,   pl.id_empleado_crea              AS idEmpleadoCrea
  ,   DATE_FORMAT(pl.fecha_creacion, '%Y-%m-%d %H:%i:%s')  AS fechaCreacion
  ,   DATE_FORMAT(pl.fecha_cierre, '%Y-%m-%d %H:%i:%s')    AS fechaCierre
  ,   COUNT(DISTINCT CONCAT(pg.id_campeonato, '-', pg.codigo_partido)) AS partidos
  ,   COUNT(pg.id)                     AS actuaciones
  ,   COALESCE(SUM(pg.valor), 0)       AS total
  FROM planillas_pago pl
  LEFT JOIN pagos pg ON pg.id_planilla = pl.id
`;

const mapPlanilla = (row) => ({
  ...row,
  partidos: Number(row.partidos),
  actuaciones: Number(row.actuaciones),
  total: numero(row.total),
});

// Everything the report transition needs to decide, in one round trip: the
// actuación itself, the match state and the payment that may already exist.
const ACTUACION_SELECT = `
  SELECT
      pa.id                                   AS idPartidosArbitro
  ,   pa.id_arbitro_act                       AS idEmpleado
  ,   pa.id_campeonato                        AS idCampeonato
  ,   pa.codigo_partido                       AS codigoPartido
  ,   pa.id_funcion                           AS idFuncion
  ,   af.codigo                               AS funcionCodigo
  ,   ${NIVEL_SQL}                            AS nivel
  ,   ${ANIO_REFERENCIA}                       AS anioCampeonato
  ,   DATE_FORMAT(p.Fecha, '%Y-%m-%d')        AS fechaPartido
  ,   p.Estado                                AS estadoPartido
  ,   pg.estado                               AS pagoEstado
  FROM partidos_arbitros pa
  JOIN arbitros_funciones af ON af.id = pa.id_funcion
  LEFT JOIN bdsiscamp.campeonatos c ON c.IdCamp = pa.id_campeonato
  LEFT JOIN bdsiscamp.v_partidos p
    ON p.IdCamp = pa.id_campeonato
   AND p.Codigo = pa.codigo_partido
  LEFT JOIN arbitros_nivel an ON an.id_empleado = pa.id_arbitro_act
  LEFT JOIN pagos pg ON pg.id_partidos_arbitro = pa.id
  WHERE pa.id = ?
`;

const mapTarifa = (row) => (row ? { ...row, valor: numero(row.valor) } : row);

// `PENDIENTE` is derived, never stored (S3): it is an actuación without a row.
const mapPendiente = (row) => ({
  ...row,
  valor: numero(row.valor),
  estado: "PENDIENTE",
});

// A payment snapshot carries no match time and no tariff origin: the value is
// frozen at report time, so both fields stay null instead of being re-derived
// from today's data (S7). The keys are kept so the S10 shape exposes the same
// fields as S9.
const mapPago = (row) => ({
  ...row,
  hora: null,
  origenTarifa: null,
  valor: numero(row.valor),
});

export class PagoModel {
  // S8: the full function catalogue by `orden` plus every existing tariff, the
  // `id_campeonato = 0` default included, by function code, campeonato and level.
  // S4: the payload also carries the category catalogue for the screen.
  static async listarTarifas() {
    const [funciones] = await db.pitar.query(`${FUNCION_SELECT} ORDER BY af.orden`);
    const [rows] = await db.pitar.query(
      `${TARIFA_SELECT} ORDER BY af.codigo, t.id_campeonato, t.nivel, t.anio`,
    );
    return {
      funciones,
      tarifas: rows.map(mapTarifa),
      categorias: await this.categoriasTarifa(),
    };
  }

  // S9: el catálogo de categorías tal como lo publica la pantalla (clave + label),
  // derivado de `tablas_codigos`. Son dos lecturas chicas: el catálogo tiene ~10 filas.
  static async categoriasTarifa() {
    const [categorias] = await db.pitar.query(
      `SELECT codigo, descripcion
         FROM tablas_codigos
        WHERE tabla = 'ARBITROS_CATEGORIA'
        ORDER BY codigo`,
    );
    const [niveles] = await db.pitar.query(
      `SELECT codigo, descripcion, valor_auxiliar
         FROM tablas_codigos
        WHERE tabla = 'ARBITROS_NIVEL'
        ORDER BY codigo`,
    );
    return componerCategorias(categorias, niveles);
  }

  // S4: the function's ambito (`PARTIDO` / `ORGANIZACION`) decides which levels
  // are valid; `null` means the function does not exist.
  static async funcionAmbito(idFuncion) {
    const [rows] = await db.pitar.query(
      "SELECT ambito FROM arbitros_funciones WHERE id = ? LIMIT 1",
      [idFuncion],
    );
    return rows[0]?.ambito ?? null;
  }

  // S1: upsert on the (id_campeonato, id_funcion, nivel, anio) unique key. A
  // tariff is overwritten, never duplicated and never deleted. The row is
  // re-read so the response always carries what the database actually stores.
  static async guardarTarifa({ idCampeonato, idFuncion, nivel, anio = 0, valor }) {
    await db.pitar.execute(
      `INSERT INTO tarifas_pago (id_campeonato, id_funcion, nivel, anio, valor)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE valor = VALUES(valor)`,
      [idCampeonato, idFuncion, nivel, anio, valor],
    );
    const [rows] = await db.pitar.query(
      `${TARIFA_SELECT} WHERE t.id_campeonato = ? AND t.id_funcion = ? AND t.nivel = ? AND t.anio = ?`,
      [idCampeonato, idFuncion, nivel, anio],
    );
    return mapTarifa(rows[0]);
  }

  // S9: actuaciones acted in a played match that have no payment yet. Optional
  // filters: match date range, campeonato and employee.
  static async listarPendientes({ desde, hasta, idCampeonato, idEmpleado } = {}) {
    const where = [];
    const params = [];

    if (desde) {
      where.push("p.Fecha >= ?");
      params.push(desde);
    }
    if (hasta) {
      where.push("p.Fecha <= ?");
      params.push(hasta);
    }
    if (idCampeonato != null) {
      where.push("pa.id_campeonato = ?");
      params.push(idCampeonato);
    }
    if (idEmpleado != null) {
      where.push("pa.id_arbitro_act = ?");
      params.push(idEmpleado);
    }

    const filtros = where.length ? ` AND ${where.join(" AND ")}` : "";
    const [rows] = await db.pitar.query(
      `${PENDIENTE_SELECT}${filtros}
       ORDER BY p.Fecha DESC, p.Hora DESC, af.orden`,
      params,
    );
    return rows.map(mapPendiente);
  }

  // S10: reports and payments, newest payment first. Same optional filters as the
  // pending list plus the real `estado`.
  static async listarPagos({ desde, hasta, idCampeonato, idEmpleado, estado } = {}) {
    const where = [];
    const params = [];

    if (desde) {
      where.push("pg.fecha_partido >= ?");
      params.push(desde);
    }
    if (hasta) {
      where.push("pg.fecha_partido <= ?");
      params.push(hasta);
    }
    if (idCampeonato != null) {
      where.push("pg.id_campeonato = ?");
      params.push(idCampeonato);
    }
    if (idEmpleado != null) {
      where.push("pg.id_empleado = ?");
      params.push(idEmpleado);
    }
    if (estado) {
      where.push("pg.estado = ?");
      params.push(estado);
    }

    const filtros = where.length ? ` WHERE ${where.join(" AND ")}` : "";
    const [rows] = await db.pitar.query(
      `${PAGO_SELECT}${filtros}
       ORDER BY pg.fecha_pago DESC, pg.fecha_reporte DESC, pg.id DESC`,
      params,
    );
    return rows.map(mapPago);
  }

  // S12: one employee's payments (the CRUD scope of the read-only ARB view).
  static async listarPorEmpleado(idEmpleado) {
    return this.listarPagos({ idEmpleado });
  }

  static async getById(idPago) {
    const [rows] = await db.pitar.query(`${PAGO_SELECT} WHERE pg.id = ?`, [idPago]);
    return rows.length ? mapPago(rows[0]) : undefined;
  }

  // S3: resolution order in one query: the campeonato row first, the
  // `id_campeonato = 0` default second, both for the SAME level. There is no
  // comodín: a different level never resolves with another level's tariff.
  // `null` means "sin tarifa".
  static async resolverValor(idCampeonato, idFuncion, nivel, anioCampeonato) {
    const [rows] = await db.pitar.query(
      `SELECT valor
         FROM tarifas_pago
        WHERE id_funcion = ?
          AND nivel = ?
          AND (
            (id_campeonato = ? AND anio = 0)
            OR (id_campeonato = 0 AND anio = (
              SELECT MAX(t2.anio)
                FROM tarifas_pago t2
               WHERE t2.id_campeonato = 0
                 AND t2.id_funcion = ?
                 AND t2.nivel = ?
                 AND t2.anio <= ?
            ))
          )
        ORDER BY CASE WHEN id_campeonato = 0 THEN 1 ELSE 0 END
        LIMIT 1`,
      [idFuncion, nivel, idCampeonato, idFuncion, nivel, anioCampeonato],
    );
    return numero(rows[0]?.valor ?? null);
  }

  // Partidos habilitados para pago agrupados por partido: actuaciones jugadas
  // con evidencias Aprobadas, R1 presente y sin pago.
  static async listarHabilitados(filtros = {}) {
    const filas = await this.listarPendientes(filtros);
    const porPartido = new Map();
    for (const fila of filas) {
      const clave = `${fila.idCampeonato}-${fila.codigoPartido}`;
      if (!porPartido.has(clave)) {
        porPartido.set(clave, {
          idCampeonato: fila.idCampeonato,
          campeonato: fila.campeonato,
          codigoPartido: fila.codigoPartido,
          fecha: fila.fecha,
          hora: fila.hora,
          actuaciones: [],
          total: 0,
        });
      }
      const grupo = porPartido.get(clave);
      grupo.actuaciones.push({
        idPartidosArbitro: fila.idPartidosArbitro,
        idEmpleado: fila.idEmpleado,
        empleadoNombre: fila.empleadoNombre,
        idFuncion: fila.idFuncion,
        funcionCodigo: fila.funcionCodigo,
        funcionNombre: fila.funcionNombre,
        nivel: fila.nivel,
        valor: fila.valor,
        origenTarifa: fila.origenTarifa,
      });
      grupo.total += fila.valor ?? 0;
    }
    return [...porPartido.values()];
  }

  static async listarPlanillas() {
    const [rows] = await db.pitar.query(
      `${PLANILLA_SELECT}
       GROUP BY pl.id
       ORDER BY pl.fecha_pago DESC, pl.id DESC`,
    );
    return rows.map(mapPlanilla);
  }

  static async getPlanilla(idPlanilla) {
    const [rows] = await db.pitar.query(
      `${PLANILLA_SELECT}
       WHERE pl.id = ?
       GROUP BY pl.id`,
      [idPlanilla],
    );
    return rows.length ? mapPlanilla(rows[0]) : undefined;
  }

  static async detallePlanilla(idPlanilla) {
    const [rows] = await db.pitar.query(
      `${PAGO_SELECT} WHERE pg.id_planilla = ?
       ORDER BY pg.codigo_partido, af.orden`,
      [idPlanilla],
    );
    return rows.map(mapPago);
  }

  // Filas de la planilla con los datos bancarios del empleado para el Excel.
  static async filasPlanillaPago(idPlanilla) {
    const [rows] = await db.pitar.query(
      `SELECT
          pg.id                              AS idPago
      ,   pg.id_campeonato                   AS idCampeonato
      ,   c.Nomcamp                          AS campeonato
      ,   pg.codigo_partido                  AS codigoPartido
      ,   DATE_FORMAT(pg.fecha_partido, '%Y-%m-%d') AS fechaPartido
      ,   pg.id_funcion                      AS idFuncion
      ,   pg.funcion_codigo                  AS funcionCodigo
      ,   af.nombre                          AS funcionNombre
      ,   pg.id_empleado                     AS idEmpleado
      ,   CONCAT(e.nombres, ' ', e.apellidos) AS empleadoNombre
      ,   e.documento                        AS documento
      ,   ef.entidad_financiera              AS entidadFinanciera
      ,   b.nombre                           AS banco
      ,   ef.tipo_cuenta                     AS tipoCuenta
      ,   ef.numero_cuenta                   AS numeroCuenta
      ,   pg.valor                           AS valor
      ,   pg.estado                          AS estado
      FROM pagos pg
      LEFT JOIN empleados e ON e.id = pg.id_empleado
      LEFT JOIN empleados_financiero ef ON ef.id_empleado = pg.id_empleado
      LEFT JOIN bancos b ON b.id = ef.id_banco
      LEFT JOIN arbitros_funciones af ON af.id = pg.id_funcion
      LEFT JOIN bdsiscamp.campeonatos c ON c.IdCamp = pg.id_campeonato
      WHERE pg.id_planilla = ?
      ORDER BY pg.codigo_partido, af.orden, pg.id`,
      [idPlanilla],
    );
    return rows.map((row) => ({ ...row, valor: numero(row.valor) }));
  }

  // Crea la planilla Abierta con los partidos dados y marca sus actuaciones
  // como REPORTADO (una fila de pago por actuación). Cada partido debe tener al
  // menos una actuación habilitada: sin evidencias aprobadas, sin R1 o ya
  // pagado/en planilla no entra.
  static async crearPlanilla({ fechaPago, idEmpleadoCrea, partidos }) {
    const habilitadas = new Map();
    for (const partido of partidos) {
      const filas = await this.listarPendientes({
        idCampeonato: partido.idCampeonato,
      });
      const delPartido = filas.filter(
        (fila) => fila.codigoPartido === partido.codigoPartido,
      );
      if (delPartido.length === 0) {
        throw new PagoError("PARTIDO_NO_HABILITADO", {
          codigoPartido: partido.codigoPartido,
        });
      }
      habilitadas.set(
        `${partido.idCampeonato}-${partido.codigoPartido}`,
        delPartido,
      );
    }

    const [alta] = await db.pitar.execute(
      `INSERT INTO planillas_pago (fecha_pago, id_empleado_crea)
       VALUES (?, ?)`,
      [fechaPago, idEmpleadoCrea ?? null],
    );
    const idPlanilla = alta.insertId;

    for (const filas of habilitadas.values()) {
      for (const fila of filas) {
        await this.reportar(fila.idPartidosArbitro);
        await db.pitar.execute(
          "UPDATE pagos SET id_planilla = ? WHERE id_partidos_arbitro = ?",
          [idPlanilla, fila.idPartidosArbitro],
        );
      }
    }
    return this.getPlanilla(idPlanilla);
  }

  // Pago total: todo lo reportado en la planilla pasa a PAGADO y la planilla se
  // cierra como Pagada.
  static async pagoTotalPlanilla(idPlanilla) {
    const planilla = await this.getPlanilla(idPlanilla);
    if (!planilla) throw new PagoError("PLANILLA_NO_ENCONTRADA");
    if (planilla.estado !== "Abierta") throw new PagoError("PLANILLA_CERRADA");

    await db.pitar.execute(
      `UPDATE pagos
          SET estado = 'PAGADO', fecha_pago = CURRENT_TIMESTAMP
        WHERE id_planilla = ? AND estado = 'REPORTADO'`,
      [idPlanilla],
    );
    await db.pitar.execute(
      `UPDATE planillas_pago
          SET estado = 'Pagada', fecha_cierre = CURRENT_TIMESTAMP
        WHERE id = ? AND estado = 'Abierta'`,
      [idPlanilla],
    );
    return this.getPlanilla(idPlanilla);
  }

  // Pago parcial: los partidos marcados como NO pagados se liberan (se borra su
  // fila REPORTADO y vuelven a quedar habilitados para otra planilla); el resto
  // pasa a PAGADO. La planilla se cierra como Parcial y guarda sólo lo pagado.
  static async pagoParcialPlanilla(idPlanilla, noPagados) {
    const planilla = await this.getPlanilla(idPlanilla);
    if (!planilla) throw new PagoError("PLANILLA_NO_ENCONTRADA");
    if (planilla.estado !== "Abierta") throw new PagoError("PLANILLA_CERRADA");

    const detalle = await this.detallePlanilla(idPlanilla);
    const claves = new Set(
      detalle.map((pago) => `${pago.idCampeonato}-${pago.codigoPartido}`),
    );
    const liberar = noPagados.map((p) => `${p.idCampeonato}-${p.codigoPartido}`);
    if (liberar.length === 0) throw new PagoError("NO_PAGADOS_VACIO");
    for (const clave of liberar) {
      if (!claves.has(clave)) throw new PagoError("NO_PAGADO_AJENO");
    }
    if (new Set(liberar).size >= claves.size) {
      throw new PagoError("PARCIAL_SIN_PAGADOS");
    }

    for (const partido of noPagados) {
      await db.pitar.execute(
        `DELETE FROM pagos
          WHERE id_planilla = ? AND id_campeonato = ? AND codigo_partido = ?
            AND estado = 'REPORTADO'`,
        [idPlanilla, partido.idCampeonato, partido.codigoPartido],
      );
    }
    await db.pitar.execute(
      `UPDATE pagos
          SET estado = 'PAGADO', fecha_pago = CURRENT_TIMESTAMP
        WHERE id_planilla = ? AND estado = 'REPORTADO'`,
      [idPlanilla],
    );
    await db.pitar.execute(
      `UPDATE planillas_pago
          SET estado = 'Parcial', fecha_cierre = CURRENT_TIMESTAMP
        WHERE id = ? AND estado = 'Abierta'`,
      [idPlanilla],
    );
    return this.getPlanilla(idPlanilla);
  }

  // Anular planilla: sólo si sigue Abierta (sin ningún pago confirmado); libera
  // todas sus actuaciones habilitándolas para otra planilla.
  static async anularPlanilla(idPlanilla) {
    const planilla = await this.getPlanilla(idPlanilla);
    if (!planilla) throw new PagoError("PLANILLA_NO_ENCONTRADA");
    if (planilla.estado !== "Abierta") throw new PagoError("PLANILLA_CERRADA");

    await db.pitar.execute(
      "DELETE FROM pagos WHERE id_planilla = ? AND estado = 'REPORTADO'",
      [idPlanilla],
    );
    await db.pitar.execute(
      "DELETE FROM planillas_pago WHERE id = ? AND estado = 'Abierta'",
      [idPlanilla],
    );
    return { idPlanilla, anulada: true };
  }

  // S11 report transition: validates the actuación, resolves the tariff and
  // writes the payment in ONE atomic statement (snapshots + estado REPORTADO).
  // The upsert on `uq_pago_actuacion` is what settles a concurrent second report:
  // it never fails on the unique key, and it only rewrites `valor` and
  // `fecha_reporte` while the stored row is still REPORTADO (S3: the amount stays
  // correctable until it is paid; a PAGADO row is left untouched). The stored row
  // is then re-read by `id_partidos_arbitro` — `insertId` is absent on the update
  // branch — and a row that is already PAGADO raises YA_PAGADO.
  static async reportar(idPartidosArbitro) {
    const [rows] = await db.pitar.query(ACTUACION_SELECT, [idPartidosArbitro]);
    const actuacion = rows[0];

    if (!actuacion) throw new PagoError("ACTUACION_NO_ENCONTRADA");
    if (actuacion.estadoPartido !== "Jugado" || actuacion.idEmpleado == null) {
      throw new PagoError("NO_PAGABLE");
    }
    if (actuacion.pagoEstado === "PAGADO") throw new PagoError("YA_PAGADO");

    const valor = await this.resolverValor(
      actuacion.idCampeonato,
      actuacion.idFuncion,
      actuacion.nivel,
      actuacion.anioCampeonato,
    );
    if (valor == null) {
      throw new PagoError("SIN_TARIFA", {
        funcionCodigo: actuacion.funcionCodigo,
        idCampeonato: actuacion.idCampeonato,
      });
    }

    const [result] = await db.pitar.execute(
      `INSERT INTO pagos
         (id_partidos_arbitro, id_empleado, id_campeonato, codigo_partido
        , id_funcion, funcion_codigo, fecha_partido, valor, estado)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'REPORTADO')
       ON DUPLICATE KEY UPDATE
         id = LAST_INSERT_ID(id)
       , valor = IF(estado = 'REPORTADO', VALUES(valor), valor)
       , fecha_reporte = IF(estado = 'REPORTADO', CURRENT_TIMESTAMP, fecha_reporte)`,
      [
        actuacion.idPartidosArbitro,
        actuacion.idEmpleado,
        actuacion.idCampeonato,
        actuacion.codigoPartido,
        actuacion.idFuncion,
        actuacion.funcionCodigo,
        actuacion.fechaPartido ?? null,
        valor,
      ],
    );

    // Both branches of the upsert expose the stored payment id through
    // LAST_INSERT_ID(): reading it back by id_partidos_arbitro would fail after
    // a designation deletion nulled that column mid-request.
    const [guardado] = await db.pitar.query(`${PAGO_SELECT} WHERE pg.id = ?`, [
      result.insertId,
    ]);
    const pago = guardado.length ? mapPago(guardado[0]) : undefined;

    if (!pago) throw new PagoError("ACTUACION_NO_ENCONTRADA");
    if (pago.estado === "PAGADO") throw new PagoError("YA_PAGADO");

    return pago;
  }
}
