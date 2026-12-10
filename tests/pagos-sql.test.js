// Integration test for the PagoModel SQL against a live MySQL/MariaDB.
//
// The rest of the suite replaces models with doubles (see vitest.config.js), so
// the joins, the tariff resolution order and the upsert were never exercised.
// This file does the opposite: it runs the real SQL and checks the values only
// the database can produce.
//
// It is opt-in because CI has no database: run it with
//   PITAR_DB_E2E=1 pnpm test
// Without that variable the whole file is skipped and the database-free suite
// stays exactly as it was.
//
// Fixtures live only in the PITAR schema and are removed in afterAll. Nothing is
// written to SISCAMP: the played match is read, never touched.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { config as loadEnv } from "dotenv";

// tests/setup.js fills placeholder DB values with ??=, so the real ones from
// .env have to win before config/db.js is imported.
loadEnv({ override: true });

const conBase = process.env.PITAR_DB_E2E === "1";

describe.skipIf(!conBase)("PagoModel: SQL real contra la base", () => {
  let db;
  let PagoModel;
  let partido; // { idCampeonato, codigo }
  let idFuncion;
  let idEmpleado;
  let idPartidosArbitro;
  let idPago;

  const clavesTarifa = [
    { id_campeonato: 0, id_funcion: 0 },
  ];

  const limpiar = async () => {
    if (!db) return;
    if (idPago) await db.pitar.execute("DELETE FROM pagos WHERE id = ?", [idPago]);
    if (idPartidosArbitro) {
      await db.pitar.execute("DELETE FROM pagos WHERE id_partidos_arbitro = ?", [
        idPartidosArbitro,
      ]);
      await db.pitar.execute("DELETE FROM partidos_arbitros WHERE id = ?", [
        idPartidosArbitro,
      ]);
    }
    for (const clave of clavesTarifa) {
      await db.pitar.execute(
        "DELETE FROM tarifas_pago WHERE id_campeonato = ? AND id_funcion = ?",
        [clave.id_campeonato, clave.id_funcion],
      );
    }
  };

  beforeAll(async () => {
    ({ db } = await import("../config/db.js"));
    ({ PagoModel } = await import("../models/pago.js"));

    const [[jugado]] = await db.pitar.query(
      `SELECT p.IdCamp AS idCampeonato, p.Codigo AS codigo
         FROM bdsiscamp.v_partidos p
        WHERE p.Estado = 'Jugado'
        ORDER BY p.Fecha DESC
        LIMIT 1`,
    );
    if (!jugado) throw new Error("No hay ningún partido 'Jugado' en SISCAMP.");
    partido = jugado;

    const [[funcion]] = await db.pitar.query(
      "SELECT id FROM arbitros_funciones WHERE ambito = 'PARTIDO' ORDER BY orden LIMIT 1",
    );
    const [[empleado]] = await db.pitar.query(
      "SELECT id FROM empleados ORDER BY id LIMIT 1",
    );
    idFuncion = funcion.id;
    idEmpleado = empleado.id;

    clavesTarifa.length = 0;
    clavesTarifa.push({ id_campeonato: 0, id_funcion: idFuncion });
    clavesTarifa.push({ id_campeonato: partido.idCampeonato, id_funcion: idFuncion });

    // The actuación that will feed the pending list. Only the PITAR schema is
    // written; the match itself is only read from SISCAMP.
    const [alta] = await db.pitar.execute(
      `INSERT INTO partidos_arbitros
         (id_campeonato, codigo_partido, id_funcion, id_arbitro_des, id_arbitro_act,
          fecha_creacion, fecha_actualizacion)
       VALUES (?, ?, ?, ?, ?, NOW(), NOW())`,
      [partido.idCampeonato, partido.codigo, idFuncion, idEmpleado, idEmpleado],
    );
    idPartidosArbitro = alta.insertId;
  });

  afterAll(async () => {
    await limpiar();
    if (db) await db.pitar.end();
  });

  const pendientes = () =>
    PagoModel.listarPendientes({ idCampeonato: partido.idCampeonato, idEmpleado });

  it("resuelve la tarifa del campeonato antes que la de defecto", async () => {
    await PagoModel.guardarTarifa({
      idCampeonato: 0,
      idFuncion,
      nivel: "",
      valor: 100000,
    });
    await PagoModel.guardarTarifa({
      idCampeonato: partido.idCampeonato,
      idFuncion,
      nivel: "",
      valor: 120000,
    });

    const filas = await pendientes();
    const fila = filas.find((f) => f.idPartidosArbitro === idPartidosArbitro);

    expect(fila).toBeTruthy();
    expect(fila.valor).toBe(120000);
    expect(fila.origenTarifa).toBe("CAMPEONATO");
  });

  it("cae en la tarifa de defecto cuando el campeonato no tiene la suya", async () => {
    await db.pitar.execute(
      "DELETE FROM tarifas_pago WHERE id_campeonato = ? AND id_funcion = ?",
      [partido.idCampeonato, idFuncion],
    );

    const filas = await pendientes();
    const fila = filas.find((f) => f.idPartidosArbitro === idPartidosArbitro);

    expect(fila.valor).toBe(100000);
    expect(fila.origenTarifa).toBe("DEFECTO");
  });

  it("una actuación ya pagada sale de pendientes y queda en el reporte", async () => {
    const [alta] = await db.pitar.execute(
      `INSERT INTO pagos
         (id_partidos_arbitro, id_empleado, id_campeonato, codigo_partido, id_funcion,
          funcion_codigo, fecha_partido, valor, estado, fecha_reporte, fecha_pago)
       VALUES (?, ?, ?, ?, ?, 'R1', '2026-01-01', 100000, 'REPORTADO', NOW(), NULL)`,
      [idPartidosArbitro, idEmpleado, partido.idCampeonato, partido.codigo, idFuncion],
    );
    idPago = alta.insertId;

    const filas = await pendientes();
    expect(filas.find((f) => f.idPartidosArbitro === idPartidosArbitro)).toBeUndefined();

    const pagos = await PagoModel.listarPagos({ idEmpleado });
    const pago = pagos.find((p) => p.idPago === idPago);
    expect(pago?.estado).toBe("REPORTADO");
    // El monto queda congelado en el pago, no se re-deriva de la tarifa de hoy.
    expect(pago?.valor).toBe(100000);
  });

  it("guardar dos veces la misma tarifa actualiza la fila en vez de duplicarla", async () => {
    await PagoModel.guardarTarifa({
      idCampeonato: 0,
      idFuncion,
      nivel: "",
      valor: 155000,
    });
    await PagoModel.guardarTarifa({
      idCampeonato: 0,
      idFuncion,
      nivel: "",
      valor: 160000,
    });

    const [[cuenta]] = await db.pitar.query(
      "SELECT COUNT(*) n FROM tarifas_pago WHERE id_campeonato = 0 AND id_funcion = ? AND nivel = ''",
      [idFuncion],
    );
    expect(cuenta.n).toBe(1);

    const { tarifas } = await PagoModel.listarTarifas();
    const guardada = tarifas.find(
      (t) => t.idCampeonato === 0 && t.idFuncion === idFuncion && t.nivel === "",
    );
    expect(guardada.valor).toBe(160000);
  });
});
