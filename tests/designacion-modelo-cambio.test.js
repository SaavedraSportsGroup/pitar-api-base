import { describe, it, expect, vi, beforeEach } from "vitest";

// Modelo real contra un pool falso: fija el SQL y los parámetros de las piezas
// nuevas de 4.11 (consulta de asignación previa, cambio de función y el id de
// la fila en misFunciones).
const { pool } = vi.hoisted(() => ({
  pool: {
    pitarQuery: vi.fn(),
    pitarExecute: vi.fn(),
    siscampQuery: vi.fn(),
  },
}));

vi.mock("../config/db.js", () => ({
  db: {
    pitar: { query: pool.pitarQuery, execute: pool.pitarExecute },
    siscamp: { query: pool.siscampQuery, execute: vi.fn() },
  },
}));

const { DesignacionModel } = await vi.importActual("../models/designacion.js");

beforeEach(() => {
  vi.clearAllMocks();
  pool.pitarQuery.mockResolvedValue([[], []]);
  pool.pitarExecute.mockResolvedValue([{ affectedRows: 1 }, []]);
});

describe("DesignacionModel — 4.11", () => {
  it("existeAsignacionDeEmpleadoEnPartido consulta por designado y devuelve false sin filas", async () => {
    const existe = await DesignacionModel.existeAsignacionDeEmpleadoEnPartido({
      idCampeonato: 26,
      codigoPartido: "MAYM42",
      idEmpleado: 9,
    });

    expect(existe).toBe(false);
    const [sql, params] = pool.pitarQuery.mock.calls[0];
    expect(sql).toContain("FROM partidos_arbitros");
    expect(sql).toContain("id_arbitro_des = ?");
    expect(params).toEqual([26, "MAYM42", 9, null, null]);
  });

  it("existeAsignacionDeEmpleadoEnPartido devuelve true con fila y respeta excluirId", async () => {
    pool.pitarQuery.mockResolvedValue([[{ 1: 1 }], []]);

    const existe = await DesignacionModel.existeAsignacionDeEmpleadoEnPartido({
      idCampeonato: 26,
      codigoPartido: "MAYM42",
      idEmpleado: 9,
      excluirId: 44,
    });

    expect(existe).toBe(true);
    expect(pool.pitarQuery.mock.calls[0][1]).toEqual([26, "MAYM42", 9, 44, 44]);
  });

  it("cambiarFuncion mueve la fila por id y devuelve la fila refrescada", async () => {
    pool.pitarQuery.mockResolvedValue([[{ id: 44, id_funcion: 2 }], []]);

    const fila = await DesignacionModel.cambiarFuncion({ id: 44, idFuncion: 2 });

    expect(pool.pitarExecute).toHaveBeenCalledWith(
      "UPDATE partidos_arbitros SET id_funcion = ? WHERE id = ?",
      [2, 44],
    );
    expect(pool.pitarQuery.mock.calls[0][0]).toContain("WHERE pa.id = ?");
    expect(pool.pitarQuery.mock.calls[0][1]).toEqual([44]);
    expect(fila).toEqual({ id: 44, id_funcion: 2 });
  });

  it("misFuncionesPorPartido incluye el id de la fila", async () => {
    pool.pitarQuery.mockResolvedValue([
      [
        {
          id_campeonato: 26,
          codigo_partido: "MAYM42",
          id: 44,
          id_funcion: 3,
          codigo: "RR",
          nombre: "Relojero",
        },
      ],
      [],
    ]);

    const mapa = await DesignacionModel.misFuncionesPorPartido(
      [{ id_campeonato: 26, codigo: "MAYM42" }],
      9,
    );

    expect(mapa.get("26:MAYM42")).toEqual([
      { id: 44, id_funcion: 3, codigo: "RR", nombre: "Relojero" },
    ]);
    expect(pool.pitarQuery.mock.calls[0][0]).toMatch(/SELECT\s+pa\.id\s*,/);
  });
});
