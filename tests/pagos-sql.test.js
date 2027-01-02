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
// Fixtures live only in the PITAR schema and are removed in afterAll; the
// pre-existing tariff rows the fixtures overlap (default rows per year) are
// snapshotted first and restored in afterAll. Nothing is written to SISCAMP:
// the played match is read, never touched.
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
  let anioCampeonato;

  // Se llena en beforeAll con las claves que el test escribe; vacío hasta
  // entonces, así un fallo temprano de beforeAll no borra filas ajenas.
  const clavesTarifa = [];
  let tarifasPrevias = [];
  // Compuerta de pago: R1 actuado y reporte de evidencias Aprobado. El test los
  // asegura de forma temporal y los devuelve a su estado original en limpiar().
  let r1Ajuste = null;
  let reportePrevio = null;
  let reporteCreado = false;
  let partidoReporte = null;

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
    for (const fila of tarifasPrevias) {
      await db.pitar.execute(
        `INSERT INTO tarifas_pago (id_campeonato, id_funcion, nivel, anio, valor)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE valor = VALUES(valor)`,
        [fila.id_campeonato, fila.id_funcion, fila.nivel, fila.anio, fila.valor],
      );
    }
    if (r1Ajuste) {
      if (r1Ajuste.previo === "borrar") {
        await db.pitar.execute("DELETE FROM partidos_arbitros WHERE id = ?", [
          r1Ajuste.id,
        ]);
      } else {
        await db.pitar.execute(
          "UPDATE partidos_arbitros SET id_arbitro_act = NULL WHERE id = ?",
          [r1Ajuste.id],
        );
      }
    }
    if (partidoReporte) {
      if (reporteCreado) {
        await db.pitar.execute(
          "DELETE FROM partido_reportes WHERE id_campeonato = ? AND codigo_partido = ?",
          [partidoReporte.idCampeonato, partidoReporte.codigo],
        );
      } else if (reportePrevio && reportePrevio.estado !== "Aprobado") {
        await db.pitar.execute(
          "UPDATE partido_reportes SET estado = ? WHERE id = ?",
          [reportePrevio.estado, reportePrevio.id],
        );
      }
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

    const [[campeonato]] = await db.pitar.query(
      "SELECT YEAR(Finicio) AS anio FROM bdsiscamp.campeonatos WHERE IdCamp = ?",
      [partido.idCampeonato],
    );
    if (campeonato?.anio == null) {
      throw new Error("El campeonato del partido jugado no tiene Finicio en SISCAMP.");
    }
    anioCampeonato = Number(campeonato.anio);

    // A function with no designation on that match: the development database
    // already carries real actuaciones and `uq_partido_funcion` rejects a
    // duplicate.
    const [[funcion]] = await db.pitar.query(
      `SELECT af.id
         FROM arbitros_funciones af
        WHERE af.ambito = 'PARTIDO'
          AND NOT EXISTS (
            SELECT 1
              FROM partidos_arbitros pa
             WHERE pa.id_campeonato = ?
               AND pa.codigo_partido = ?
               AND pa.id_funcion = af.id
          )
        ORDER BY af.orden
        LIMIT 1`,
      [partido.idCampeonato, partido.codigo],
    );
    if (!funcion) {
      throw new Error("Ese partido ya tiene todas sus funciones designadas.");
    }
    const [[empleado]] = await db.pitar.query(
      "SELECT id FROM empleados ORDER BY id LIMIT 1",
    );
    idFuncion = funcion.id;
    idEmpleado = empleado.id;

    clavesTarifa.length = 0;
    clavesTarifa.push({ id_campeonato: 0, id_funcion: idFuncion });
    clavesTarifa.push({ id_campeonato: partido.idCampeonato, id_funcion: idFuncion });

    // The run deletes these keys, and a populated database already carries
    // default rows (one per year) for the function: snapshot them first so
    // afterAll puts back exactly what was there.
    const [previas] = await db.pitar.query(
      `SELECT id_campeonato, id_funcion, nivel, anio, valor
         FROM tarifas_pago
        WHERE id_funcion = ? AND id_campeonato IN (0, ?)`,
      [idFuncion, partido.idCampeonato],
    );
    tarifasPrevias = previas;

    // R1 actuado: si el partido tiene fila de R1 sin actuante se le asigna uno
    // (y se restaura a NULL); si no existe, se crea (y se borra en limpiar).
    partidoReporte = partido;
    const [[r1]] = await db.pitar.query(
      `SELECT pa.id, pa.id_arbitro_act
         FROM partidos_arbitros pa
         JOIN arbitros_funciones af ON af.id = pa.id_funcion
        WHERE pa.id_campeonato = ? AND pa.codigo_partido = ? AND af.codigo = 'R1'`,
      [partido.idCampeonato, partido.codigo],
    );
    if (r1) {
      if (r1.id_arbitro_act == null) {
        r1Ajuste = { id: r1.id, previo: "null" };
        await db.pitar.execute(
          "UPDATE partidos_arbitros SET id_arbitro_act = ? WHERE id = ?",
          [idEmpleado, r1.id],
        );
      }
    } else {
      const [altaR1] = await db.pitar.execute(
        `INSERT INTO partidos_arbitros
           (id_campeonato, codigo_partido, id_funcion, id_arbitro_des, id_arbitro_act,
            fecha_creacion, fecha_actualizacion)
         SELECT ?, ?, id, ?, ?, NOW(), NOW() FROM arbitros_funciones WHERE codigo = 'R1'`,
        [partido.idCampeonato, partido.codigo, idEmpleado, idEmpleado],
      );
      r1Ajuste = { id: altaR1.insertId, previo: "borrar" };
    }

    // Reporte de evidencias Aprobado.
    const [[reporte]] = await db.pitar.query(
      "SELECT id, estado FROM partido_reportes WHERE id_campeonato = ? AND codigo_partido = ?",
      [partido.idCampeonato, partido.codigo],
    );
    if (reporte) {
      reportePrevio = reporte;
      if (reporte.estado !== "Aprobado") {
        await db.pitar.execute(
          "UPDATE partido_reportes SET estado = 'Aprobado' WHERE id = ?",
          [reporte.id],
        );
      }
    } else {
      reporteCreado = true;
      await db.pitar.execute(
        "INSERT INTO partido_reportes (id_campeonato, codigo_partido, estado) VALUES (?, ?, 'Aprobado')",
        [partido.idCampeonato, partido.codigo],
      );
    }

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
      nivel: "L",
      anio: anioCampeonato,
      valor: 100000,
    });
    await PagoModel.guardarTarifa({
      idCampeonato: partido.idCampeonato,
      idFuncion,
      nivel: "L",
      anio: 0,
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

  it("una tarifa por defecto de un año futuro no cambia el valor del campeonato existente", async () => {
    await PagoModel.guardarTarifa({
      idCampeonato: 0,
      idFuncion,
      nivel: "L",
      anio: anioCampeonato + 1,
      valor: 999000,
    });

    const filas = await pendientes();
    const fila = filas.find((f) => f.idPartidosArbitro === idPartidosArbitro);

    expect(fila.valor).toBe(100000);
    expect(fila.origenTarifa).toBe("DEFECTO");
    expect(
      await PagoModel.resolverValor(partido.idCampeonato, idFuncion, "L", anioCampeonato),
    ).toBe(100000);
  });

  it("hereda la tarifa por defecto del mayor año anterior cuando falta el del campeonato", async () => {
    await db.pitar.execute(
      "DELETE FROM tarifas_pago WHERE id_campeonato = 0 AND id_funcion = ? AND nivel = 'L' AND anio = ?",
      [idFuncion, anioCampeonato],
    );
    await PagoModel.guardarTarifa({
      idCampeonato: 0,
      idFuncion,
      nivel: "L",
      anio: anioCampeonato - 2,
      valor: 50000,
    });
    await PagoModel.guardarTarifa({
      idCampeonato: 0,
      idFuncion,
      nivel: "L",
      anio: anioCampeonato - 1,
      valor: 70000,
    });

    const filas = await pendientes();
    const fila = filas.find((f) => f.idPartidosArbitro === idPartidosArbitro);

    expect(fila.valor).toBe(70000);
    expect(fila.origenTarifa).toBe("DEFECTO");
    expect(
      await PagoModel.resolverValor(partido.idCampeonato, idFuncion, "L", anioCampeonato),
    ).toBe(70000);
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
      nivel: "L",
      anio: anioCampeonato,
      valor: 155000,
    });
    await PagoModel.guardarTarifa({
      idCampeonato: 0,
      idFuncion,
      nivel: "L",
      anio: anioCampeonato,
      valor: 160000,
    });

    const [[cuenta]] = await db.pitar.query(
      "SELECT COUNT(*) n FROM tarifas_pago WHERE id_campeonato = 0 AND id_funcion = ? AND nivel = 'L' AND anio = ?",
      [idFuncion, anioCampeonato],
    );
    expect(cuenta.n).toBe(1);

    const { tarifas } = await PagoModel.listarTarifas();
    const guardada = tarifas.find(
      (t) =>
        t.idCampeonato === 0 &&
        t.idFuncion === idFuncion &&
        t.nivel === "L" &&
        t.anio === anioCampeonato,
    );
    expect(guardada.valor).toBe(160000);
  });

  it("otro año de la tarifa por defecto crea una fila nueva", async () => {
    await db.pitar.execute(
      "DELETE FROM tarifas_pago WHERE id_campeonato = 0 AND id_funcion = ? AND nivel = 'L'",
      [idFuncion],
    );
    await PagoModel.guardarTarifa({
      idCampeonato: 0,
      idFuncion,
      nivel: "L",
      anio: anioCampeonato,
      valor: 100000,
    });
    await PagoModel.guardarTarifa({
      idCampeonato: 0,
      idFuncion,
      nivel: "L",
      anio: anioCampeonato + 1,
      valor: 120000,
    });

    const [[cuenta]] = await db.pitar.query(
      "SELECT COUNT(*) n FROM tarifas_pago WHERE id_campeonato = 0 AND id_funcion = ? AND nivel = 'L'",
      [idFuncion],
    );
    expect(cuenta.n).toBe(2);

    const { tarifas } = await PagoModel.listarTarifas();
    const filas = tarifas.filter(
      (t) =>
        t.idCampeonato === 0 && t.idFuncion === idFuncion && t.nivel === "L",
    );
    expect(filas).toHaveLength(2);
    expect(filas.find((t) => t.anio === anioCampeonato)?.valor).toBe(100000);
    expect(filas.find((t) => t.anio === anioCampeonato + 1)?.valor).toBe(120000);
  });
});
