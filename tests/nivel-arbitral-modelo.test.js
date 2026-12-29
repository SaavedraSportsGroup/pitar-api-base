import { describe, it, expect, vi, beforeEach } from "vitest";

// Utilidades puras del nivel arbitral (combos válidos y niveles que ofrecen los
// formularios) y el modelo real contra un pool/conexión falsos: fija el SQL, los
// parámetros y la transacción del alta y del ascenso.
const { dbFake } = vi.hoisted(() => ({
  dbFake: { query: vi.fn(), execute: vi.fn(), getConnection: vi.fn() },
}));

vi.mock("../config/db.js", () => ({
  db: {
    pitar: {
      query: dbFake.query,
      execute: dbFake.execute,
      getConnection: dbFake.getConnection,
    },
    siscamp: { query: vi.fn(), execute: vi.fn() },
  },
}));

const {
  COMBOS_VALIDOS,
  normalizarNivel,
  construirNivelesArbitro,
} = await vi.importActual("../utils/nivelArbitral.js");
const { ArbitroNivelModel } = await vi.importActual(
  "../models/arbitroNivel.js",
);

const CATEGORIAS = [
  { codigo: "I", descripcion: "Internacional" },
  { codigo: "N", descripcion: "Nacional" },
  { codigo: "D", descripcion: "Departamental" },
  { codigo: "L", descripcion: "Local" },
];

const NIVELES = [
  { codigo: "A", descripcion: "A", valor_auxiliar: "N" },
  { codigo: "B", descripcion: "B", valor_auxiliar: "N" },
  { codigo: "C", descripcion: "C", valor_auxiliar: "N" },
  { codigo: "ASP", descripcion: "Aspirante C", valor_auxiliar: "N" },
  { codigo: "D1", descripcion: "Nivel 1", valor_auxiliar: "D" },
  { codigo: "D2", descripcion: "Nivel 2", valor_auxiliar: "D" },
];

describe("combos de nivel arbitral (S8)", () => {
  it("acepta los únicos combos válidos y normaliza I/L sin rango", () => {
    expect(COMBOS_VALIDOS.N).toEqual(["A", "B", "C", "ASP"]);
    expect(COMBOS_VALIDOS.D).toEqual(["D1", "D2"]);

    expect(normalizarNivel("N", "A")).toEqual({ categoria: "N", rango: "A" });
    expect(normalizarNivel("n", "asp")).toEqual({
      categoria: "N",
      rango: "ASP",
    });
    expect(normalizarNivel("D", "D1")).toEqual({
      categoria: "D",
      rango: "D1",
    });
    expect(normalizarNivel("I", null)).toEqual({ categoria: "I", rango: null });
    expect(normalizarNivel("L", "")).toEqual({ categoria: "L", rango: null });
  });

  it("rechaza los combos inexistentes y los datos faltantes", () => {
    expect(normalizarNivel("D", "A")).toBeNull();
    expect(normalizarNivel("D", "B")).toBeNull();
    expect(normalizarNivel("D", "C")).toBeNull();
    expect(normalizarNivel("N", "D1")).toBeNull();
    expect(normalizarNivel("N", "D2")).toBeNull();
    expect(normalizarNivel("N", null)).toBeNull();
    expect(normalizarNivel("I", "A")).toBeNull();
    expect(normalizarNivel("X", "A")).toBeNull();
    expect(normalizarNivel(null, "A")).toBeNull();
    expect(normalizarNivel("", "")).toBeNull();
  });

  it("construye los niveles-rango que ofrecen los formularios desde los catálogos", () => {
    const filas = construirNivelesArbitro(CATEGORIAS, NIVELES);

    expect(filas.map((f) => f.clave)).toEqual([
      "D-1",
      "D-2",
      "I",
      "L",
      "N-A",
      "N-ASP",
      "N-B",
      "N-C",
    ]);
    expect(filas.find((f) => f.clave === "D-1")).toEqual({
      categoria: "D",
      rango: "D1",
      clave: "D-1",
      nombre: "Departamental Nivel 1",
    });
    expect(filas.find((f) => f.clave === "N-ASP")).toEqual({
      categoria: "N",
      rango: "ASP",
      clave: "N-ASP",
      nombre: "Nacional Aspirante C",
    });
    expect(filas.find((f) => f.clave === "I")).toEqual({
      categoria: "I",
      rango: null,
      clave: "I",
      nombre: "Internacional",
    });
  });
});

describe("ArbitroNivelModel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbFake.query.mockResolvedValue([[], []]);
    dbFake.execute.mockResolvedValue([{ affectedRows: 1 }, []]);
  });

  it("upsertPerfil escribe sólo los campos de perfil, nunca categoria/rango", async () => {
    const res = await ArbitroNivelModel.upsertPerfil(9, {
      especialidad: "IV",
      fecha_inicio: "2026-01-15",
      categoria: "N",
      rango: "A",
    });

    expect(res.fieldsUpdated).toEqual(["especialidad", "fecha_inicio"]);
    const [sql, params] = dbFake.execute.mock.calls[0];
    expect(sql).toContain("INSERT INTO arbitros_nivel (id_empleado, especialidad, fecha_inicio)");
    expect(sql).toContain("ON DUPLICATE KEY UPDATE especialidad = VALUES(especialidad)");
    expect(sql).not.toContain("categoria");
    expect(sql).not.toContain("rango");
    expect(params).toEqual([9, "IV", "2026-01-15"]);
  });

  it("upsertPerfil sin campos no toca la base", async () => {
    const res = await ArbitroNivelModel.upsertPerfil(9, { categoria: "N" });

    expect(res).toEqual({ message: "No hay campos para actualizar" });
    expect(dbFake.execute).not.toHaveBeenCalled();
  });

  it("getByEmpleado expone fechas y bytes del certificado, nunca el blob", async () => {
    dbFake.query.mockResolvedValue([
      [{ id_empleado: 9, categoria: "N", rango: "B", certificado_bytes: 1200 }],
      [],
    ]);

    const fila = await ArbitroNivelModel.getByEmpleado(9);

    expect(fila).toEqual({
      id_empleado: 9,
      categoria: "N",
      rango: "B",
      certificado_bytes: 1200,
    });
    const [sql, params] = dbFake.query.mock.calls[0];
    expect(sql).toContain("OCTET_LENGTH(certificado_curso)");
    expect(sql).not.toContain("SELECT certificado_curso");
    expect(params).toEqual([9]);
  });

  it("getHistorial lista del más reciente al más viejo con el usuario que registró", async () => {
    dbFake.query.mockResolvedValue([
      [
        {
          id: 2,
          categoria: "D",
          rango: "D1",
          fecha_registro: "2026-12-30 10:00:00",
          id_usuario_registro: 1,
          usuario_registro: "admin",
        },
      ],
      [],
    ]);

    const filas = await ArbitroNivelModel.getHistorial(9);

    expect(filas).toHaveLength(1);
    const [sql, params] = dbFake.query.mock.calls[0];
    expect(sql).toContain("FROM arbitros_nivel_historial h");
    expect(sql).toContain("ORDER BY h.fecha_registro DESC, h.id DESC");
    expect(params).toEqual([9]);
  });

  it("registrarAscenso actualiza el vigente e inserta historial en una transacción con la misma fecha", async () => {
    const conn = {
      beginTransaction: vi.fn().mockResolvedValue(),
      query: vi.fn().mockResolvedValue([{}, []]),
      commit: vi.fn().mockResolvedValue(),
      rollback: vi.fn().mockResolvedValue(),
      release: vi.fn(),
    };
    dbFake.getConnection.mockResolvedValue(conn);

    await ArbitroNivelModel.registrarAscenso({
      idEmpleado: 9,
      categoria: "D",
      rango: "D1",
      idUsuarioRegistro: 1,
    });

    expect(conn.beginTransaction).toHaveBeenCalledTimes(1);
    expect(conn.query).toHaveBeenCalledTimes(2);
    const [sqlVigente, paramsVigente] = conn.query.mock.calls[0];
    const [sqlHist, paramsHist] = conn.query.mock.calls[1];
    expect(sqlVigente).toContain("INSERT INTO arbitros_nivel (id_empleado, categoria, rango, fecha_registro)");
    expect(sqlVigente).toContain("ON DUPLICATE KEY UPDATE categoria = VALUES(categoria)");
    expect(sqlHist).toContain("INSERT INTO arbitros_nivel_historial");
    expect(paramsVigente.slice(0, 3)).toEqual([9, "D", "D1"]);
    expect(paramsHist.slice(0, 3)).toEqual([9, "D", "D1"]);
    expect(paramsHist[4]).toBe(1);
    // La misma fecha (instante) en las dos filas.
    expect(paramsHist[3]).toBe(paramsVigente[3]);
    expect(conn.commit).toHaveBeenCalledTimes(1);
    expect(conn.release).toHaveBeenCalledTimes(1);
  });

  it("registrarAscenso revierte todo si falla el historial", async () => {
    const conn = {
      beginTransaction: vi.fn().mockResolvedValue(),
      query: vi
        .fn()
        .mockResolvedValueOnce([{}, []])
        .mockRejectedValueOnce(new Error("sin disco")),
      commit: vi.fn().mockResolvedValue(),
      rollback: vi.fn().mockResolvedValue(),
      release: vi.fn(),
    };
    dbFake.getConnection.mockResolvedValue(conn);

    await expect(
      ArbitroNivelModel.registrarAscenso({
        idEmpleado: 9,
        categoria: "I",
        rango: null,
        idUsuarioRegistro: 1,
      }),
    ).rejects.toThrow("sin disco");

    expect(conn.commit).not.toHaveBeenCalled();
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.release).toHaveBeenCalledTimes(1);
  });

  it("crearNivelInicial usa la conexión recibida (transacción del alta) con la misma fecha", async () => {
    const conn = { query: vi.fn().mockResolvedValue([{}, []]) };

    await ArbitroNivelModel.crearNivelInicial(conn, {
      idEmpleado: 12,
      categoria: "N",
      rango: "B",
      idUsuarioRegistro: 1,
    });

    expect(conn.query).toHaveBeenCalledTimes(2);
    const [sqlVigente, paramsVigente] = conn.query.mock.calls[0];
    const [sqlHist, paramsHist] = conn.query.mock.calls[1];
    expect(sqlVigente).toContain("INSERT INTO arbitros_nivel");
    expect(sqlHist).toContain("INSERT INTO arbitros_nivel_historial");
    expect(paramsVigente.slice(0, 3)).toEqual([12, "N", "B"]);
    expect(paramsHist.slice(0, 3)).toEqual([12, "N", "B"]);
    expect(paramsHist[4]).toBe(1);
    expect(paramsHist[3]).toBe(paramsVigente[3]);
  });

  it("certificado: upsert y borrado por empleado", async () => {
    await ArbitroNivelModel.upsertCertificado(9, Buffer.from("%PDF-1.4"));
    const [sqlUp, paramsUp] = dbFake.execute.mock.calls[0];
    expect(sqlUp).toContain("INSERT INTO arbitros_nivel (id_empleado, certificado_curso)");
    expect(sqlUp).toContain("ON DUPLICATE KEY UPDATE certificado_curso = VALUES(certificado_curso)");
    expect(paramsUp[0]).toBe(9);

    dbFake.execute.mockResolvedValue([{ affectedRows: 1 }, []]);
    const rows = await ArbitroNivelModel.deleteCertificado(9);
    expect(rows).toEqual({ affectedRows: 1 });
    const [sqlDel, paramsDel] = dbFake.execute.mock.calls[1];
    expect(sqlDel).toBe(
      "UPDATE arbitros_nivel SET certificado_curso = NULL WHERE id_empleado = ?",
    );
    expect(paramsDel).toEqual([9]);
  });
});
