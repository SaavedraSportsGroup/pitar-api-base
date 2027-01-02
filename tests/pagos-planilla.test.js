import { describe, it, expect, vi, beforeEach } from "vitest";

// Reglas de la planilla para pago que viven en el SQL del modelo: compuerta de
// evidencias Aprobadas + R1 obligatorio, cierre total/parcial (los partidos no
// pagados se liberan) y anulación. Sin base de datos: doble del pool.
const { pool } = vi.hoisted(() => ({
  pool: { pitar: { query: vi.fn(), execute: vi.fn() } },
}));

vi.mock("../config/db.js", () => ({
  db: {
    pitar: { query: pool.pitar.query, execute: pool.pitar.execute },
    siscamp: { query: vi.fn() },
  },
}));

import { PagoModel } from "../models/pago.js";

const planilla = (estado = "Abierta") => ({
  idPlanilla: 5,
  fechaPago: "2026-12-01",
  estado,
  partidos: 2,
  actuaciones: 2,
  total: 180000,
});

const detalle = [
  { idCampeonato: 26, codigoPartido: "MAYM01", valor: 90000 },
  { idCampeonato: 26, codigoPartido: "MAYM02", valor: 90000 },
];

const sql = (call) => call[0].replace(/\s+/g, " ");

beforeEach(() => {
  vi.clearAllMocks();
  pool.pitar.execute.mockResolvedValue([{ affectedRows: 1, insertId: 5 }]);
});

describe("compuerta de la planilla para pago — solo evidencias Aprobadas y con R1", () => {
  it("la lista de habilitados exige reporte Aprobado y la actuación de R1", async () => {
    pool.pitar.query.mockResolvedValue([[]]);

    await PagoModel.listarPendientes({});

    const consulta = sql(pool.pitar.query.mock.calls[0]);
    expect(consulta).toContain(
      "JOIN partido_reportes pr ON pr.id_campeonato = pa.id_campeonato AND pr.codigo_partido = pa.codigo_partido AND pr.estado = 'Aprobado'",
    );
    expect(consulta).toContain("af1.codigo = 'R1'");
    expect(consulta).toContain("pa1.id_arbitro_act IS NOT NULL");
  });

  it("no crea la planilla si un partido no está habilitado", async () => {
    pool.pitar.query.mockResolvedValue([[]]);

    await expect(
      PagoModel.crearPlanilla({
        fechaPago: "2026-12-01",
        idEmpleadoCrea: 55,
        partidos: [{ idCampeonato: 26, codigoPartido: "MAYM01" }],
      }),
    ).rejects.toMatchObject({
      code: "PARTIDO_NO_HABILITADO",
      codigoPartido: "MAYM01",
    });
    expect(pool.pitar.execute).not.toHaveBeenCalled();
  });
});

describe("cierre de la planilla para pago", () => {
  it("pago parcial libera los partidos NO pagados y cierra la planilla como Parcial", async () => {
    pool.pitar.query
      .mockResolvedValueOnce([[planilla()]])
      .mockResolvedValueOnce([detalle])
      .mockResolvedValueOnce([[planilla("Parcial")]]);

    const resultado = await PagoModel.pagoParcialPlanilla(5, [
      { idCampeonato: 26, codigoPartido: "MAYM02" },
    ]);

    expect(resultado.estado).toBe("Parcial");
    const llamadas = pool.pitar.execute.mock.calls;
    expect(llamadas).toHaveLength(3);
    expect(sql(llamadas[0])).toContain(
      "DELETE FROM pagos WHERE id_planilla = ? AND id_campeonato = ? AND codigo_partido = ? AND estado = 'REPORTADO'",
    );
    expect(llamadas[0][1]).toEqual([5, 26, "MAYM02"]);
    expect(sql(llamadas[1])).toContain(
      "SET estado = 'PAGADO', fecha_pago = CURRENT_TIMESTAMP WHERE id_planilla = ? AND estado = 'REPORTADO'",
    );
    expect(sql(llamadas[2])).toContain(
      "SET estado = 'Parcial', fecha_cierre = CURRENT_TIMESTAMP WHERE id = ? AND estado = 'Abierta'",
    );
  });

  it("pago parcial rechaza dejarlo todo sin pagar y partidos ajenos", async () => {
    pool.pitar.query
      .mockResolvedValueOnce([[planilla()]])
      .mockResolvedValueOnce([detalle]);

    await expect(
      PagoModel.pagoParcialPlanilla(5, [
        { idCampeonato: 26, codigoPartido: "MAYM01" },
        { idCampeonato: 26, codigoPartido: "MAYM02" },
      ]),
    ).rejects.toMatchObject({ code: "PARCIAL_SIN_PAGADOS" });
    expect(pool.pitar.execute).not.toHaveBeenCalled();

    pool.pitar.query
      .mockResolvedValueOnce([[planilla()]])
      .mockResolvedValueOnce([detalle]);
    await expect(
      PagoModel.pagoParcialPlanilla(5, [
        { idCampeonato: 26, codigoPartido: "MAYM99" },
      ]),
    ).rejects.toMatchObject({ code: "NO_PAGADO_AJENO" });
    expect(pool.pitar.execute).not.toHaveBeenCalled();
  });

  it("pago total marca PAGADO lo reportado y cierra la planilla como Pagada", async () => {
    pool.pitar.query
      .mockResolvedValueOnce([[planilla()]])
      .mockResolvedValueOnce([[planilla("Pagada")]]);

    const resultado = await PagoModel.pagoTotalPlanilla(5);

    expect(resultado.estado).toBe("Pagada");
    const llamadas = pool.pitar.execute.mock.calls;
    expect(sql(llamadas[0])).toContain(
      "SET estado = 'PAGADO', fecha_pago = CURRENT_TIMESTAMP WHERE id_planilla = ? AND estado = 'REPORTADO'",
    );
    expect(sql(llamadas[1])).toContain(
      "SET estado = 'Pagada', fecha_cierre = CURRENT_TIMESTAMP WHERE id = ? AND estado = 'Abierta'",
    );
  });

  it("una planilla cerrada no admite pago total, parcial ni anulación", async () => {
    pool.pitar.query.mockResolvedValue([[planilla("Pagada")]]);

    await expect(PagoModel.pagoTotalPlanilla(5)).rejects.toMatchObject({
      code: "PLANILLA_CERRADA",
    });
    await expect(
      PagoModel.pagoParcialPlanilla(5, [
        { idCampeonato: 26, codigoPartido: "MAYM02" },
      ]),
    ).rejects.toMatchObject({ code: "PLANILLA_CERRADA" });
    await expect(PagoModel.anularPlanilla(5)).rejects.toMatchObject({
      code: "PLANILLA_CERRADA",
    });
    expect(pool.pitar.execute).not.toHaveBeenCalled();
  });

  it("anular planilla Abierta borra lo reportado y la planilla", async () => {
    pool.pitar.query.mockResolvedValueOnce([[planilla()]]);

    await PagoModel.anularPlanilla(5);

    const llamadas = pool.pitar.execute.mock.calls;
    expect(sql(llamadas[0])).toContain(
      "DELETE FROM pagos WHERE id_planilla = ? AND estado = 'REPORTADO'",
    );
    expect(sql(llamadas[1])).toContain(
      "DELETE FROM planillas_pago WHERE id = ? AND estado = 'Abierta'",
    );
  });
});
