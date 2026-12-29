import { db } from "../config/db.js";

// Nivel de un árbitro: `arbitros_nivel` guarda la fila VIGENTE (PK
// id_empleado; una sola fila por empleado para que los LEFT JOIN de pagos y
// árbitros no se dupliquen) y `arbitros_nivel_historial` es el registro
// append-only (alta + ascensos) con su fecha y el usuario que lo registró.
// Los combos válidos se validan con `utils/nivelArbitral.js`.

export class ArbitroNivelModel {
  // Fila vigente (o undefined). Nunca proyecta el MEDIUMBLOB: expone su
  // longitud en `certificado_bytes`.
  static async getByEmpleado(idEmpleado) {
    const [rows] = await db.pitar.query(
      `SELECT id_empleado, categoria, rango, especialidad,
              DATE_FORMAT(fecha_inicio, '%Y-%m-%d')        AS fecha_inicio,
              DATE_FORMAT(fecha_ultimo_curso, '%Y-%m-%d')  AS fecha_ultimo_curso,
              fecha_registro,
              OCTET_LENGTH(certificado_curso)              AS certificado_bytes
         FROM arbitros_nivel
        WHERE id_empleado = ?`,
      [idEmpleado],
    );
    return rows[0];
  }

  // Registros del historial, del más reciente al más viejo.
  static async getHistorial(idEmpleado) {
    const [rows] = await db.pitar.query(
      `SELECT h.id, h.categoria, h.rango, h.fecha_registro,
              h.id_usuario_registro, u.username AS usuario_registro
         FROM arbitros_nivel_historial h
         LEFT JOIN usuarios u ON u.id = h.id_usuario_registro
        WHERE h.id_empleado = ?
        ORDER BY h.fecha_registro DESC, h.id DESC`,
      [idEmpleado],
    );
    return rows;
  }

  // Actualiza SÓLO los campos de perfil (especialidad, fechas). Nunca escribe
  // categoria/rango: esos sólo cambian por el alta o por un ascenso. Crea la
  // fila si el empleado todavía no tiene nivel.
  static async upsertPerfil(idEmpleado, datos = {}) {
    const columnas = ["especialidad", "fecha_inicio", "fecha_ultimo_curso"]
      .filter((columna) => datos?.[columna] !== undefined)
      .map((columna) => [columna, datos[columna] === "" ? null : datos[columna]]);

    if (columnas.length === 0) {
      return { message: "No hay campos para actualizar" };
    }

    const nombres = columnas.map(([columna]) => columna);
    const valores = columnas.map(([, valor]) => valor);
    const updates = nombres
      .map((columna) => `${columna} = VALUES(${columna})`)
      .join(", ");

    await db.pitar.execute(
      `INSERT INTO arbitros_nivel (id_empleado, ${nombres.join(", ")})
       VALUES (?, ${nombres.map(() => "?").join(", ")})
       ON DUPLICATE KEY UPDATE ${updates}`,
      [idEmpleado, ...valores],
    );

    return {
      message: "Nivel arbitral actualizado exitosamente",
      fieldsUpdated: nombres,
    };
  }

  // Escribe la fila vigente y el registro de historial que comparten una misma
  // conexión transaccional y la misma fecha (instante) de registro.
  static async escribirNivelYHistorial(
    conn,
    { idEmpleado, categoria, rango, idUsuarioRegistro, fecha },
  ) {
    const cuando = fecha ?? new Date();
    await conn.query(
      `INSERT INTO arbitros_nivel (id_empleado, categoria, rango, fecha_registro)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE categoria = VALUES(categoria),
         rango = VALUES(rango), fecha_registro = VALUES(fecha_registro)`,
      [idEmpleado, categoria, rango, cuando],
    );
    await conn.query(
      `INSERT INTO arbitros_nivel_historial
         (id_empleado, categoria, rango, fecha_registro, id_usuario_registro)
       VALUES (?, ?, ?, ?, ?)`,
      [idEmpleado, categoria, rango, cuando, idUsuarioRegistro ?? null],
    );
  }

  // Alta del árbitro: se ejecuta dentro de la transacción de
  // `UsuarioModel.create` con la conexión que ésta le pasa.
  static async crearNivelInicial(conn, datos) {
    await this.escribirNivelYHistorial(conn, datos);
  }

  // Ascenso (ADM/GER): actualiza el nivel vigente y agrega el registro al
  // historial en una transacción. Sin restricciones de jerarquía: el par ya
  // viene validado por el controlador.
  static async registrarAscenso({
    idEmpleado,
    categoria,
    rango,
    idUsuarioRegistro,
  }) {
    const conn = await db.pitar.getConnection();
    try {
      await conn.beginTransaction();
      await this.escribirNivelYHistorial(conn, {
        idEmpleado,
        categoria,
        rango,
        idUsuarioRegistro,
      });
      await conn.commit();
    } catch (error) {
      await conn.rollback().catch(() => {});
      throw error;
    } finally {
      conn.release();
    }
  }

  static async upsertCertificado(idEmpleado, archivoBuffer) {
    await db.pitar.execute(
      `INSERT INTO arbitros_nivel (id_empleado, certificado_curso)
       VALUES (?, ?)
       ON DUPLICATE KEY UPDATE certificado_curso = VALUES(certificado_curso)`,
      [idEmpleado, archivoBuffer],
    );
    return { message: "Certificado guardado exitosamente" };
  }

  static async deleteCertificado(idEmpleado) {
    const [rows] = await db.pitar.execute(
      "UPDATE arbitros_nivel SET certificado_curso = NULL WHERE id_empleado = ?",
      [idEmpleado],
    );
    return rows;
  }

  static async getCertificado(idEmpleado) {
    const [rows] = await db.pitar.query(
      "SELECT certificado_curso FROM arbitros_nivel WHERE id_empleado = ?",
      [idEmpleado],
    );
    return rows[0] ?? null;
  }
}
