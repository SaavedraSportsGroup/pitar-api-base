import { db } from "../config/db.js";

// Evidencias de actuación por partido: una fila por (campeonato, partido, tipo)
// en `partido_evidencias` (PITAR) y el envío a revisión en `partido_reportes`.
// El resultado del partido no se guarda aquí: vive en SISCAMP
// (`bdsiscamp.resultados_partidos`) y se consulta en modo lectura.

export const TIPOS_EVIDENCIA = Object.freeze(["PLANILLA", "FOTO"]);

const SELECT_EVIDENCIAS = `
  SELECT
      tipo
  ,   nombre_archivo
  ,   DATE_FORMAT(fecha_subida, '%Y-%m-%d %H:%i:%s') AS fecha_subida
  ,   id_empleado_subio
  ,   revisada
  ,   estado_revision
  ,   motivo_rechazo
  ,   DATE_FORMAT(fecha_revision, '%Y-%m-%d %H:%i:%s') AS fecha_revision
  ,   OCTET_LENGTH(archivo) AS bytes
  FROM partido_evidencias
  WHERE id_campeonato = ? AND codigo_partido = ?
`;

const SELECT_REPORTE = `
  SELECT
      id
  ,   id_campeonato
  ,   codigo_partido
  ,   id_empleado_envio
  ,   DATE_FORMAT(fecha_envio, '%Y-%m-%d %H:%i:%s') AS fecha_envio
  ,   estado
  ,   DATE_FORMAT(fecha_revision, '%Y-%m-%d %H:%i:%s') AS fecha_revision
  FROM partido_reportes
  WHERE id_campeonato = ? AND codigo_partido = ?
`;

export class EvidenciaModel {
  // Metadata only: the BLOB is never selected, only its size.
  static async listarPorPartido({ idCampeonato, codigoPartido }) {
    const [rows] = await db.pitar.query(SELECT_EVIDENCIAS, [
      idCampeonato,
      codigoPartido,
    ]);
    return rows.map((row) => ({ ...row, revisada: Boolean(row.revisada) }));
  }

  static async upsertEvidencia({
    idCampeonato,
    codigoPartido,
    tipo,
    nombreArchivo,
    archivo,
    idEmpleadoSubio,
  }) {
    await db.pitar.execute(
      `INSERT INTO partido_evidencias
         (id_campeonato, codigo_partido, tipo, nombre_archivo, archivo, id_empleado_subio)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         nombre_archivo = VALUES(nombre_archivo),
         archivo = VALUES(archivo),
         id_empleado_subio = VALUES(id_empleado_subio),
         fecha_subida = CURRENT_TIMESTAMP,
         revisada = 0,
         estado_revision = 'Pendiente',
         motivo_rechazo = NULL,
         fecha_revision = NULL`,
      [
        idCampeonato,
        codigoPartido,
        tipo,
        nombreArchivo,
        archivo,
        idEmpleadoSubio ?? null,
      ],
    );
    const filas = await this.listarPorPartido({ idCampeonato, codigoPartido });
    return filas.find((fila) => fila.tipo === tipo) ?? null;
  }

  static async getReporte({ idCampeonato, codigoPartido }) {
    const [rows] = await db.pitar.query(SELECT_REPORTE, [
      idCampeonato,
      codigoPartido,
    ]);
    return rows[0];
  }

  static async crearReporte({
    idCampeonato,
    codigoPartido,
    idEmpleadoEnvio,
  }) {
    await db.pitar.execute(
      `INSERT INTO partido_reportes
         (id_campeonato, codigo_partido, id_empleado_envio)
       VALUES (?, ?, ?)`,
      [idCampeonato, codigoPartido, idEmpleadoEnvio ?? null],
    );
    return this.getReporte({ idCampeonato, codigoPartido });
  }

  // Pasa el reporte de EnRevision a Aprobado/Rechazado y marca `revisada` en
  // todas las evidencias del partido, con su `estado_revision` alineado al del
  // reporte. Devuelve null si ya no estaba EnRevision.
  static async revisarReporte({ idCampeonato, codigoPartido, estado, motivo }) {
    const [result] = await db.pitar.execute(
      `UPDATE partido_reportes
          SET estado = ?, fecha_revision = CURRENT_TIMESTAMP
        WHERE id_campeonato = ? AND codigo_partido = ? AND estado = 'EnRevision'`,
      [estado, idCampeonato, codigoPartido],
    );
    if (!result || result.affectedRows === 0) return null;
    await db.pitar.execute(
      `UPDATE partido_evidencias
          SET revisada = 1, estado_revision = ?, motivo_rechazo = ?,
              fecha_revision = CURRENT_TIMESTAMP
        WHERE id_campeonato = ? AND codigo_partido = ?`,
      [estado, estado === "Rechazado" ? (motivo ?? null) : null, idCampeonato, codigoPartido],
    );
    return this.getReporte({ idCampeonato, codigoPartido });
  }

  // Reenvío tras una devolución: el reporte Rechazado vuelve a EnRevision y
  // espera al REV de nuevo. Devuelve null si ya no estaba Rechazado.
  static async reenviarReporte({ idCampeonato, codigoPartido, idEmpleadoEnvio }) {
    const [result] = await db.pitar.execute(
      `UPDATE partido_reportes
          SET estado = 'EnRevision', fecha_envio = CURRENT_TIMESTAMP,
              fecha_revision = NULL, id_empleado_envio = ?
        WHERE id_campeonato = ? AND codigo_partido = ? AND estado = 'Rechazado'`,
      [idEmpleadoEnvio ?? null, idCampeonato, codigoPartido],
    );
    if (!result || result.affectedRows === 0) return null;
    return this.getReporte({ idCampeonato, codigoPartido });
  }

  // Estado del reporte por partido de un campeonato: alimenta la cola del REV
  // (EnRevision) y el historial (Aprobado/Rechazado).
  static async getReportesDeCampeonato(idCampeonato) {
    const [rows] = await db.pitar.query(
      `SELECT codigo_partido, estado
         FROM partido_reportes
        WHERE id_campeonato = ?`,
      [idCampeonato],
    );
    return rows;
  }

  // Decide one attachment: stores its `estado_revision`, marks it `revisada`
  // and recomputes the report state from the whole set of attachments.
  // Returns null when that attachment is not loaded.
  static async revisarEvidencia({ idCampeonato, codigoPartido, tipo, estado, motivo }) {
    const antes = await this.listarPorPartido({ idCampeonato, codigoPartido });
    if (!antes.some((fila) => fila.tipo === tipo)) return null;

    const motivoRechazo = estado === "Rechazado" ? (motivo ?? null) : null;
    await db.pitar.execute(
      `UPDATE partido_evidencias
          SET estado_revision = ?, revisada = 1, motivo_rechazo = ?,
              fecha_revision = CURRENT_TIMESTAMP
        WHERE id_campeonato = ? AND codigo_partido = ? AND tipo = ?`,
      [estado, motivoRechazo, idCampeonato, codigoPartido, tipo],
    );

    const filas = antes.map((fila) =>
      fila.tipo === tipo
        ? { ...fila, estado_revision: estado, revisada: true, motivo_rechazo: motivoRechazo }
        : fila,
    );
    const estadoReporte = await this.derivarEstadoReporte({
      idCampeonato,
      codigoPartido,
      filas,
    });
    return {
      ...filas.find((fila) => fila.tipo === tipo),
      estadoReporte,
    };
  }

  // Report state derived from the attachments: Rechazado if any attachment is
  // Rechazado, Aprobado when every loaded attachment is Aprobado, EnRevision
  // otherwise. `fecha_revision` records the last decision.
  static async derivarEstadoReporte({
    idCampeonato,
    codigoPartido,
    filas,
  }) {
    const actuales =
      filas ?? (await this.listarPorPartido({ idCampeonato, codigoPartido }));
    const estado = actuales.some((fila) => fila.estado_revision === "Rechazado")
      ? "Rechazado"
      : actuales.length > 0 &&
          actuales.every((fila) => fila.estado_revision === "Aprobado")
        ? "Aprobado"
        : "EnRevision";
    await db.pitar.execute(
      `UPDATE partido_reportes
          SET estado = ?,
              fecha_revision = CASE WHEN ? = 'EnRevision' THEN NULL ELSE CURRENT_TIMESTAMP END
        WHERE id_campeonato = ? AND codigo_partido = ?`,
      [estado, estado, idCampeonato, codigoPartido],
    );
    return estado;
  }

  // Bytes of one attachment. This is the only query that selects the BLOB.
  static async getArchivo({ idCampeonato, codigoPartido, tipo }) {
    const [rows] = await db.pitar.query(
      `SELECT nombre_archivo, archivo
         FROM partido_evidencias
        WHERE id_campeonato = ? AND codigo_partido = ? AND tipo = ?
        LIMIT 1`,
      [idCampeonato, codigoPartido, tipo],
    );
    return rows[0];
  }

  // Un partido ya incluido en una planilla para pago (Abierta, Pagada o
  // Parcial) no cambia más su revisión.
  static async tienePagoEnPlanilla({ idCampeonato, codigoPartido }) {
    const [rows] = await db.pitar.query(
      `SELECT 1
         FROM pagos
        WHERE id_campeonato = ? AND codigo_partido = ? AND id_planilla IS NOT NULL
        LIMIT 1`,
      [idCampeonato, codigoPartido],
    );
    return rows.length > 0;
  }

  static async getPartidoInfo({ idCampeonato, codigoPartido }) {
    const [rows] = await db.siscamp.query(
      `SELECT
          IdCamp AS id_campeonato
      ,   Codigo AS codigo
      ,   IdCat AS id_cat
      ,   IdGrupo AS id_grupo
      ,   DATE_FORMAT(Fecha, '%Y-%m-%d') AS fecha
      ,   Estado AS estado
       FROM v_partidos
       WHERE IdCamp = ? AND Codigo = ?
       LIMIT 1`,
      [idCampeonato, codigoPartido],
    );
    return rows[0];
  }

  // El resultado del partido es de SISCAMP (solo lectura).
  static async resultadoSubido({ idCampeonato, codigoPartido }) {
    const [rows] = await db.siscamp.query(
      `SELECT 1
         FROM resultados_partidos
        WHERE id_campeonato = ? AND codigo_partido = ?
        LIMIT 1`,
      [idCampeonato, codigoPartido],
    );
    return rows.length > 0;
  }

  // Filas de `partidos_arbitros` del partido en las que el empleado es el
  // designado o quien actuó. El controlador decide qué hacer con ellas.
  static async getActuante({ idCampeonato, codigoPartido, idEmpleado }) {
    const [rows] = await db.pitar.query(
      `SELECT id, id_arbitro_des, id_arbitro_act, estado_confirmacion
         FROM partidos_arbitros
        WHERE id_campeonato = ? AND codigo_partido = ?
          AND (id_arbitro_des = ? OR id_arbitro_act = ?)`,
      [idCampeonato, codigoPartido, idEmpleado, idEmpleado],
    );
    return rows;
  }
}
