import { db } from "../config/db.js";

const CAMPOS_BASE = [
  "tipo_documento",
  "fecha_nacimiento",
  "genero",
  "telefono",
  "direccion",
  // `ciudad` y `departamento` son legado: manda el municipio (id_municipio) y no
  // se aceptan para escritura, así ningún cliente viejo vuelve a llenar el texto.
  // `pais` sí se acepta porque el controlador lo fija en "Colombia".
  "pais",
  "id_municipio",
  "profesion",
  "talla_camiseta",
  "talla_pantalon",
  "foto",
];

const CAMPOS_EMPLEADO_SALUD = [
  "tipo_sangre",
  "rh",
  "eps",
  "lugar_atencion",
  "contacto_emergencia",
  "parentesco_emergencia",
  "telefono_emergencia",
];

const CAMPOS_EMPLEADO_FINANCIERO = [
  "entidad_financiera",
  "id_banco",
  "tipo_cuenta",
  "numero_cuenta",
];

// Allowed values for `empleados_anexos.tipo_anexo` (matches the DB ENUM).
export const TIPOS_ANEXO = ["DNI", "RUT", "CCB"];

export class EmpleadoModel {
  static async getEmpleadoId(id_usuario) {
    const [rows] = await db.pitar.query(
      "SELECT id_empleado FROM v_empleados WHERE id_usuario = ?",
      [id_usuario],
    );
    return rows[0];
  }

  static async getById(id) {
    // La vista no proyecta los ids de los catálogos nuevos; se traen de las
    // tablas para que el formulario pueda preseleccionar municipio y banco.
    // El banco va como subconsulta agregada para no duplicar la fila si el
    // empleado tuviera más de una fila financiera.
    const [rows] = await db.pitar.query(
      `SELECT v.*, emp.id_municipio,
              (SELECT MAX(fin.id_banco)
                 FROM empleados_financiero fin
                WHERE fin.id_empleado = emp.id) AS id_banco
         FROM v_empleados v
         JOIN empleados emp ON emp.id = v.id_empleado
        WHERE v.id_empleado = ?`,
      [id],
    );
    return rows[0];
  }

  // Metadata only: the MEDIUMBLOB is never selected, so it can never leak into
  // the JSON payload. `bytes` exposes the file size via OCTET_LENGTH instead.
  static async getAnexosById(id) {
    const [rows] = await db.pitar.query(
      `SELECT tipo_anexo, nombre_anexo, fecha_actualizacion,
              OCTET_LENGTH(archivo_anexo) AS bytes
         FROM v_empleados_anexos
        WHERE id_empleado = ?`,
      [id],
    );
    return rows;
  }

  // Returns the raw PDF buffer for one annex (or null when it does not exist).
  static async getAnexoArchivo(id_empleado, tipo_anexo) {
    const [rows] = await db.pitar.query(
      `SELECT nombre_anexo, archivo_anexo
         FROM empleados_anexos
        WHERE id_empleado = ? AND tipo_anexo = ?`,
      [id_empleado, tipo_anexo],
    );
    return rows[0] ?? null;
  }

  static async updateEmpleado(id, updateData) {
    // Filtrar solo los campos que no son null o undefined
    const fieldsToUpdate = Object.fromEntries(
      Object.entries(updateData)
        .filter(
          ([key]) =>
            CAMPOS_BASE.includes(key) &&
            key !== "foto" &&
            key !== "id_municipio",
        )
        .filter(
          ([_, value]) => value !== null && value !== undefined && value !== "",
        ),
    );

    // `id_municipio` es un id de catálogo: `null` es un valor (limpiar el
    // municipio), no un campo vacío. Se incluye solo si el cliente lo envió.
    if (updateData.id_municipio !== undefined) {
      fieldsToUpdate.id_municipio = updateData.id_municipio;
    }

    // `foto` is handled separately: include it ONLY when the caller explicitly
    // provided a value (a new Buffer to replace it, or null to clear it). When
    // absent, the stored BLOB must be left untouched.
    if (updateData.foto !== undefined) {
      fieldsToUpdate.foto = updateData.foto;
    }

    if (Object.keys(fieldsToUpdate).length === 0) {
      return { message: "No hay campos para actualizar", rows: [] };
    }

    // Construir dinámicamente la consulta UPDATE
    const setClause = Object.keys(fieldsToUpdate)
      .map((key) => `${key} = ?`)
      .join(", ");

    const values = Object.values(fieldsToUpdate);
    values.push(id);

    const [rows] = await db.pitar.execute(
      `UPDATE empleados SET ${setClause} WHERE id = ?`,
      values,
    );

    return {
      message: "Información básica actualizada exitosamente",
      fieldsUpdated: Object.keys(fieldsToUpdate),
      rows,
    };
  }

  static async updateEmpleadoSalud(id_empleado, updateData) {
    // Filtrar solo los campos que no son null o undefined
    const fieldsToUpdate = Object.fromEntries(
      Object.entries(updateData)
        .filter(([key]) => CAMPOS_EMPLEADO_SALUD.includes(key))
        .filter(
          ([_, value]) => value !== null && value !== undefined && value !== "",
        ),
    );

    if (Object.keys(fieldsToUpdate).length === 0) {
      return { message: "No hay campos para actualizar", rows: [] };
    }

    // Construir dinámicamente la consulta UPDATE
    const setClause = Object.keys(fieldsToUpdate)
      .map((key) => `${key} = ?`)
      .join(", ");

    const values = Object.values(fieldsToUpdate);
    values.push(id_empleado);

    const [rows] = await db.pitar.execute(
      `UPDATE empleados_salud SET ${setClause} WHERE id_empleado = ?`,
      values,
    );

    return {
      message: "Información de salud actualizada exitosamente",
      fieldsUpdated: Object.keys(fieldsToUpdate),
      rows,
    };
  }

  static async updateEmpleadoFinanciero(id_empleado, updateData) {
    // Filtrar solo los campos que no son null o undefined
    const fieldsToUpdate = Object.fromEntries(
      Object.entries(updateData)
        .filter(
          ([key]) =>
            CAMPOS_EMPLEADO_FINANCIERO.includes(key) && key !== "id_banco",
        )
        .filter(
          ([_, value]) => value !== null && value !== undefined && value !== "",
        ),
    );

    // `id_banco` es un id de catálogo: `null` limpia el banco (ver
    // `id_municipio` en updateEmpleado).
    if (updateData.id_banco !== undefined) {
      fieldsToUpdate.id_banco = updateData.id_banco;
    }

    if (Object.keys(fieldsToUpdate).length === 0) {
      return { message: "No hay campos para actualizar", rows: [] };
    }

    // Construir dinámicamente la consulta UPDATE
    const setClause = Object.keys(fieldsToUpdate)
      .map((key) => `${key} = ?`)
      .join(", ");

    const values = Object.values(fieldsToUpdate);
    values.push(id_empleado);

    const [rows] = await db.pitar.execute(
      `UPDATE empleados_financiero SET ${setClause} WHERE id_empleado = ?`,
      values,
    );

    return {
      message: "Información financiera actualizada exitosamente",
      fieldsUpdated: Object.keys(fieldsToUpdate),
      rows,
    };
  }

  static async upsertAnexo(id_empleado, tipo_anexo, nombre_anexo, archivoBuffer) {
    if (!TIPOS_ANEXO.includes(tipo_anexo)) {
      throw new Error(`Tipo de anexo inválido: ${tipo_anexo}`);
    }

    const [rows] = await db.pitar.execute(
      `INSERT INTO empleados_anexos (id_empleado, tipo_anexo, nombre_anexo, archivo_anexo)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         nombre_anexo = VALUES(nombre_anexo),
         archivo_anexo = VALUES(archivo_anexo)`,
      [id_empleado, tipo_anexo, nombre_anexo, archivoBuffer],
    );

    return rows;
  }

  static async deleteAnexo(id_empleado, tipo_anexo) {
    const [rows] = await db.pitar.execute(
      "DELETE FROM empleados_anexos WHERE id_empleado = ? AND tipo_anexo = ?",
      [id_empleado, tipo_anexo],
    );

    return rows;
  }
}
