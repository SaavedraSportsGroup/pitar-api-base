import { db } from "../config/db.js";

/**
 * Catálogos de ubicación (DIVIPOLA del DANE) y bancario (establecimientos de
 * crédito de la Superfinanciera). Cada fila viaja con su `id` y su `codigo`:
 * el `id` es lo que guarda `empleados.id_municipio` / `id_banco` y lo que
 * valida la escritura, y el `codigo` DIVIPOLA o bancario es con lo que el
 * formulario hace la cascada departamento -> municipio.
 */
export class UbicacionModel {
  static async getDepartamentos() {
    const [rows] = await db.pitar.query(
      "SELECT id, codigo, nombre FROM departamentos ORDER BY nombre, codigo",
    );
    return rows;
  }

  // El departamento de cada municipio viaja como código DIVIPOLA para que el
  // formulario haga la cascada sin un segundo pedido.
  static async getMunicipios() {
    const [rows] = await db.pitar.query(
      `SELECT m.id, m.codigo, m.nombre, d.codigo AS codigo_departamento
         FROM municipios m
         JOIN departamentos d ON d.id = m.id_departamento
        ORDER BY m.nombre, m.codigo`,
    );
    return rows;
  }

  static async getBancos() {
    const [rows] = await db.pitar.query(
      "SELECT id, codigo, nombre FROM bancos ORDER BY nombre, codigo",
    );
    return rows;
  }

  static async existeMunicipio(id) {
    const [rows] = await db.pitar.query(
      "SELECT 1 FROM municipios WHERE id = ? LIMIT 1",
      [id],
    );
    return rows.length > 0;
  }

  static async existeBanco(id) {
    const [rows] = await db.pitar.query(
      "SELECT 1 FROM bancos WHERE id = ? LIMIT 1",
      [id],
    );
    return rows.length > 0;
  }
}
