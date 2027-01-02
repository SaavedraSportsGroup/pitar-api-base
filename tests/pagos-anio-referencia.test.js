import { describe, it, expect, vi, beforeEach } from "vitest";

// Año de referencia de la tarifa por defecto: el del campeonato y, cuando el
// partido no tiene campeonato con Finicio, el año de la fecha del partido.
// La regla vive en el SQL de dos consultas (pendientes y reporte); sin base de
// datos el único guardián es fijar la expresión que ambas emiten.
const { pool } = vi.hoisted(() => ({
  pool: {
    pitar: { query: vi.fn(), execute: vi.fn() },
    siscamp: { query: vi.fn() },
  },
}));

vi.mock("../config/db.js", () => ({
  db: {
    pitar: { query: pool.pitar.query, execute: pool.pitar.execute },
    siscamp: pool.siscamp,
  },
}));

import { PagoModel } from "../models/pago.js";

const ANIO_REFERENCIA = "COALESCE(YEAR(c.Finicio), YEAR(p.Fecha))";

const sqlDe = (call) => call[0].replace(/\s+/g, " ");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("año de referencia de la tarifa por defecto — partido sin campeonato", () => {
  it("la lista de pendientes resuelve el año por el campeonato o por la fecha del partido", async () => {
    pool.pitar.query.mockResolvedValue([[]]);

    await PagoModel.listarPendientes({});

    const sql = sqlDe(pool.pitar.query.mock.calls[0]);
    expect(sql).toContain(`t2.anio <= ${ANIO_REFERENCIA}`);
    expect(sql).not.toContain("t2.anio <= YEAR(c.Finicio)");
  });

  it("el reporte toma ese mismo año de referencia", async () => {
    pool.pitar.query.mockResolvedValue([[]]);

    await expect(PagoModel.reportar(1)).rejects.toThrow();

    const sql = sqlDe(pool.pitar.query.mock.calls[0]);
    expect(sql).toContain(`${ANIO_REFERENCIA} AS anioCampeonato`);
  });
});
