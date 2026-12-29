import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app.js";
// Catálogo vigente de `tablas_codigos` (ARBITROS_CATEGORIA + ARBITROS_NIVEL): Nacional
// A / Aspirante C / B / C, Departamental Nivel 1 y 2, Internacional y Local. Lo
// devuelve `PagoModel.categoriasTarifa()`, que aquí está doblado.
const CATEGORIAS = [
  { nivel: "D-1", nombre: "Departamental Nivel 1" },
  { nivel: "D-2", nombre: "Departamental Nivel 2" },
  { nivel: "I", nombre: "Internacional" },
  { nivel: "L", nombre: "Local" },
  { nivel: "N-A", nombre: "Nacional A" },
  { nivel: "N-ASP", nombre: "Nacional Aspirante C" },
  { nivel: "N-B", nombre: "Nacional B" },
  { nivel: "N-C", nombre: "Nacional C" },
];

// The models are doubled: what is verified is the HTTP contract of Fase 8
// (status codes, exact Spanish messages, role scoping and payload shape), not
// the SQL. No database is touched.
const { pagos } = vi.hoisted(() => ({
  pagos: {
    listarTarifas: vi.fn(),
    categoriasTarifa: vi.fn(),
    guardarTarifa: vi.fn(),
    funcionAmbito: vi.fn(),
    listarPendientes: vi.fn(),
    listarPagos: vi.fn(),
    listarPorEmpleado: vi.fn(),
    reportar: vi.fn(),
    marcarPagado: vi.fn(),
  },
}));

const { actuaciones } = vi.hoisted(() => ({
  actuaciones: { empleadoExiste: vi.fn() },
}));

const { usuarios } = vi.hoisted(() => ({
  usuarios: { getById: vi.fn(), getRoleCodes: vi.fn() },
}));

// Only the model's queries are doubled (PagoModel); the module's own exports are
// kept, because the category catalogue is the single source the controller
// validates `nivel` against (S4).
vi.mock("../models/pago.js", async (importOriginal) => ({
  ...(await importOriginal()),
  PagoModel: pagos,
}));
vi.mock("../models/actuacion.js", () => ({ ActuacionModel: actuaciones }));
vi.mock("../models/usuario.js", () => ({ UsuarioModel: usuarios }));

const DENY_MESSAGE = "No tiene permisos para realizar esta acción";

// v_usuarios projects id_empleado; the administrator carries no employee row.
const ARB = { id: 9, username: "JHCÁ893", id_empleado: 9, activo: 1, roles: ["ARB"] };
const ADM = { id: 1, username: "admin", id_empleado: null, activo: 1, roles: ["ADM"] };
const GER = { id: 2, username: "GER", id_empleado: 77, activo: 1, roles: ["GER"] };
// The employee id differs from the user id on purpose: an implementation that
// reads the wrong field stops passing.
const CNT = { id: 3, username: "CNT", id_empleado: 55, activo: 1, roles: ["CNT"] };

const entrar = (usuario) => {
  usuarios.getById.mockResolvedValue(usuario);
  usuarios.getRoleCodes.mockResolvedValue(usuario.roles);
  return jwt.sign({ id: usuario.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
};

// Model failures are signalled by a `code`; the controller owns the mapping.
const falla = (code, detalles = {}) =>
  Object.assign(new Error(code), { code, ...detalles });

const tarifa = (overrides = {}) => ({
  idCampeonato: 0,
  idFuncion: 1,
  funcionCodigo: "R1",
  funcionNombre: "Primer árbitro",
  nivel: "N-A",
  anio: 0,
  valor: 45000,
  ...overrides,
});

// S8 (amended): the tariff tab also receives the whole function catalogue, and
// S4 adds the ambito that decides which levels each function admits.
const funcion = (overrides = {}) => ({
  idFuncion: 1,
  funcionCodigo: "R1",
  funcionNombre: "Primer árbitro",
  orden: 1,
  ambito: "PARTIDO",
  ...overrides,
});

const pendiente = (overrides = {}) => ({
  idPartidosArbitro: 42,
  idEmpleado: 9,
  empleadoNombre: "Jhon Henry Cáceres",
  idCampeonato: 26,
  campeonato: "Copa Mayores",
  codigoPartido: "MAYM42",
  fecha: "2026-11-30",
  hora: "09:00",
  idFuncion: 1,
  funcionCodigo: "R1",
  funcionNombre: "Primer árbitro",
  nivel: "N-A",
  valor: 45000,
  estado: "PENDIENTE",
  origenTarifa: "CAMPEONATO",
  ...overrides,
});

// S10 shape: the S9 fields plus the payment identity and its two timestamps.
const pago = (overrides = {}) => ({
  ...pendiente(),
  idPago: 7,
  hora: null,
  origenTarifa: null,
  estado: "REPORTADO",
  fechaReporte: "2026-11-30 08:00:00",
  fechaPago: null,
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  pagos.listarTarifas.mockResolvedValue({
    funciones: [],
    tarifas: [],
    categorias: CATEGORIAS,
  });
  pagos.funcionAmbito.mockResolvedValue("PARTIDO");
  pagos.categoriasTarifa.mockResolvedValue(CATEGORIAS);
  pagos.listarPendientes.mockResolvedValue([]);
  pagos.listarPagos.mockResolvedValue([]);
  pagos.listarPorEmpleado.mockResolvedValue([]);
  actuaciones.empleadoExiste.mockResolvedValue(true);
});

describe("autorización de /api/pagos", () => {
  it("rechaza una petición sin token", async () => {
    const res = await request(app).get("/api/pagos");

    expect(res.status).toBe(401);
    expect(pagos.listarPagos).not.toHaveBeenCalled();
  });

  it("ARB no accede a ningún endpoint operativo", async () => {
    const token = entrar(ARB);

    const peticiones = [
      () => request(app).get("/api/pagos/tarifas"),
      () => request(app).put("/api/pagos/tarifas").send({ idFuncion: 1, valor: 45000 }),
      () => request(app).get("/api/pagos/pendientes"),
      () => request(app).get("/api/pagos"),
      () => request(app).patch("/api/pagos/actuaciones/42/reporte"),
      () => request(app).patch("/api/pagos/7/pago"),
    ];

    for (const pedir of peticiones) {
      const res = await pedir().set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ message: DENY_MESSAGE });
    }

    expect(pagos.listarTarifas).not.toHaveBeenCalled();
    expect(pagos.guardarTarifa).not.toHaveBeenCalled();
    expect(pagos.listarPendientes).not.toHaveBeenCalled();
    expect(pagos.listarPagos).not.toHaveBeenCalled();
    expect(pagos.reportar).not.toHaveBeenCalled();
    expect(pagos.marcarPagado).not.toHaveBeenCalled();
  });

  it("GER y SUP leen el tablero pero no reportan ni marcan pagado", async () => {
    const token = entrar(GER);

    const lectura = await request(app)
      .get("/api/pagos")
      .set("Authorization", `Bearer ${token}`);
    const escritura = await request(app)
      .patch("/api/pagos/7/pago")
      .set("Authorization", `Bearer ${token}`);

    expect(lectura.status).toBe(200);
    expect(escritura.status).toBe(403);
    expect(escritura.body).toEqual({ message: DENY_MESSAGE });
    expect(pagos.marcarPagado).not.toHaveBeenCalled();
  });
});

describe("GET /api/pagos/empleado/:idEmpleado", () => {
  it("ARB no puede leer los pagos de otro empleado", async () => {
    const token = entrar(ARB);

    const res = await request(app)
      .get("/api/pagos/empleado/77")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ message: DENY_MESSAGE });
    expect(pagos.listarPorEmpleado).not.toHaveBeenCalled();
  });

  it("ARB lee sus propios pagos", async () => {
    pagos.listarPorEmpleado.mockResolvedValue([pago({ idPago: 7 })]);
    const token = entrar(ARB);

    const res = await request(app)
      .get("/api/pagos/empleado/9")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].idPago).toBe(7);
    expect(pagos.listarPorEmpleado).toHaveBeenCalledWith(9);
  });

  it("CNT consulta los pagos de cualquier empleado", async () => {
    pagos.listarPorEmpleado.mockResolvedValue([pago({ idEmpleado: 77 })]);
    const token = entrar(CNT);

    const res = await request(app)
      .get("/api/pagos/empleado/77")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(pagos.listarPorEmpleado).toHaveBeenCalledWith(77);
  });

  it("responde 400 con un id que no es un entero positivo", async () => {
    const token = entrar(CNT);

    for (const id of ["abc", "0", "-3", "1.5"]) {
      const res = await request(app)
        .get(`/api/pagos/empleado/${id}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: "idEmpleado inválido" });
    }
    expect(pagos.listarPorEmpleado).not.toHaveBeenCalled();
  });

  it("responde 404 cuando el empleado no existe", async () => {
    actuaciones.empleadoExiste.mockResolvedValue(false);
    const token = entrar(CNT);

    const res = await request(app)
      .get("/api/pagos/empleado/404")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: "Empleado no encontrado" });
    expect(pagos.listarPorEmpleado).not.toHaveBeenCalled();
  });
});

describe("GET /api/pagos/tarifas", () => {
  it("devuelve el catálogo de funciones y las tarifas con el valor como número", async () => {
    const funciones = [funcion(), funcion({ idFuncion: 4, funcionCodigo: "L1", orden: 4 })];
    pagos.listarTarifas.mockResolvedValue({
      funciones,
      tarifas: [
        tarifa({ idCampeonato: 0, anio: 2026 }),
        tarifa({ idCampeonato: 26, anio: 0, valor: 60000 }),
      ],
      categorias: CATEGORIAS,
    });
    const token = entrar(ADM);

    const res = await request(app)
      .get("/api/pagos/tarifas")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.funciones).toEqual(funciones);
    expect(res.body.tarifas).toEqual([
      tarifa({ idCampeonato: 0, anio: 2026 }),
      tarifa({ idCampeonato: 26, anio: 0, valor: 60000 }),
    ]);
    expect(typeof res.body.tarifas[1].valor).toBe("number");
  });

  it("publica el año de cada tarifa", async () => {
    pagos.listarTarifas.mockResolvedValue({
      funciones: [],
      tarifas: [
        tarifa({ idCampeonato: 0, anio: 2026 }),
        tarifa({ idCampeonato: 26, anio: 0, valor: 60000 }),
      ],
      categorias: CATEGORIAS,
    });
    const token = entrar(CNT);

    const res = await request(app)
      .get("/api/pagos/tarifas")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.tarifas.map((t) => t.anio)).toEqual([2026, 0]);
  });

  it("devuelve el catálogo completo aunque todavía no haya ninguna tarifa", async () => {
    const funciones = [funcion(), funcion({ idFuncion: 4, funcionCodigo: "L1", orden: 4 })];
    pagos.listarTarifas.mockResolvedValue({
      funciones,
      tarifas: [],
      categorias: CATEGORIAS,
    });
    const token = entrar(CNT);

    const res = await request(app)
      .get("/api/pagos/tarifas")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      funciones,
      tarifas: [],
      categorias: CATEGORIAS,
    });
    expect(res.body.funciones).toHaveLength(2);
  });

  // S4: the screen receives the level of every tariff, the ambito of every
  // function and the eight categories with their label, so it hard-codes neither.
  it("agrega el nivel a cada tarifa, el ámbito a cada función y las ocho categorías", async () => {
    const funciones = [
      funcion(),
      funcion({
        idFuncion: 10,
        funcionCodigo: "DC",
        funcionNombre: "Director de campeonato",
        orden: 10,
        ambito: "ORGANIZACION",
      }),
    ];
    pagos.listarTarifas.mockResolvedValue({
      funciones,
      tarifas: [
        tarifa({ nivel: "N-A", anio: 2026 }),
        tarifa({
          idFuncion: 10,
          funcionCodigo: "DC",
          funcionNombre: "Director de campeonato",
          nivel: "",
          anio: 2026,
          valor: 80000,
        }),
      ],
      categorias: CATEGORIAS,
    });
    const token = entrar(CNT);

    const res = await request(app)
      .get("/api/pagos/tarifas")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.tarifas.map((t) => t.nivel)).toEqual(["N-A", ""]);
    expect(res.body.funciones.map((f) => f.ambito)).toEqual(["PARTIDO", "ORGANIZACION"]);
    expect(res.body.categorias).toEqual([
      { nivel: "D-1", nombre: "Departamental Nivel 1" },
      { nivel: "D-2", nombre: "Departamental Nivel 2" },
      { nivel: "I", nombre: "Internacional" },
      { nivel: "L", nombre: "Local" },
      { nivel: "N-A", nombre: "Nacional A" },
      { nivel: "N-ASP", nombre: "Nacional Aspirante C" },
      { nivel: "N-B", nombre: "Nacional B" },
      { nivel: "N-C", nombre: "Nacional C" },
    ]);
  });
});

describe("PUT /api/pagos/tarifas", () => {
  it("guarda la tarifa por defecto cuando el campeonato se omite", async () => {
    pagos.guardarTarifa.mockResolvedValue(
      tarifa({ idCampeonato: 0, anio: 2026, valor: 45000 }),
    );
    const token = entrar(CNT);

    const res = await request(app)
      .put("/api/pagos/tarifas")
      .set("Authorization", `Bearer ${token}`)
      .send({ idFuncion: 1, nivel: "N-A", anio: 2026, valor: 45000 });

    expect(res.status).toBe(201);
    expect(res.body).toEqual(tarifa({ idCampeonato: 0, anio: 2026, valor: 45000 }));
    expect(pagos.guardarTarifa).toHaveBeenCalledWith({
      idCampeonato: 0,
      idFuncion: 1,
      nivel: "N-A",
      anio: 2026,
      valor: 45000,
    });
  });

  it("guarda la tarifa de un campeonato concreto", async () => {
    pagos.guardarTarifa.mockResolvedValue(
      tarifa({ idCampeonato: 26, anio: 0, valor: 60000 }),
    );
    const token = entrar(ADM);

    const res = await request(app)
      .put("/api/pagos/tarifas")
      .set("Authorization", `Bearer ${token}`)
      .send({
        idCampeonato: 26,
        idFuncion: 1,
        nivel: "N-A",
        anio: 2025,
        valor: 60000,
      });

    expect(res.status).toBe(201);
    expect(res.body.anio).toBe(0);
    expect(pagos.guardarTarifa).toHaveBeenCalledWith({
      idCampeonato: 26,
      idFuncion: 1,
      nivel: "N-A",
      anio: 0,
      valor: 60000,
    });
  });

  // S1: an ORGANIZACION function has no category, so it is stored with "".
  it("guarda la tarifa de una función de organización sin nivel", async () => {
    pagos.funcionAmbito.mockResolvedValue("ORGANIZACION");
    pagos.guardarTarifa.mockResolvedValue(
      tarifa({
        idFuncion: 10,
        funcionCodigo: "DC",
        funcionNombre: "Director de campeonato",
        nivel: "",
        anio: 2026,
        valor: 80000,
      }),
    );
    const token = entrar(CNT);

    const res = await request(app)
      .put("/api/pagos/tarifas")
      .set("Authorization", `Bearer ${token}`)
      .send({ idFuncion: 10, anio: 2026, valor: 80000 });

    expect(res.status).toBe(201);
    expect(pagos.guardarTarifa).toHaveBeenCalledWith({
      idCampeonato: 0,
      idFuncion: 10,
      nivel: "",
      anio: 2026,
      valor: 80000,
    });
  });

  // S4: a level outside the catalogue is rejected before touching the function.
  it("responde 400 con un nivel que no está en el catálogo", async () => {
    const token = entrar(ADM);

    for (const nivel of ["N-D", "ASP", "D1", "D", "n-a", " N-A", 5, true]) {
      const res = await request(app)
        .put("/api/pagos/tarifas")
        .set("Authorization", `Bearer ${token}`)
        .send({ idFuncion: 1, nivel, anio: 2026, valor: 45000 });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        message:
          "El nivel debe ser uno de: D-1, D-2, I, L, N-A, N-ASP, N-B, N-C.",
      });
    }
    expect(pagos.funcionAmbito).not.toHaveBeenCalled();
    expect(pagos.guardarTarifa).not.toHaveBeenCalled();
  });

  // S4: a cancha function can only be paid by one of the six categories.
  it("responde 400 cuando una función de cancha llega sin nivel", async () => {
    const token = entrar(ADM);

    for (const body of [
      { idFuncion: 1, anio: 2026, valor: 45000 },
      { idFuncion: 1, nivel: "", anio: 2026, valor: 45000 },
      { idFuncion: 1, nivel: null, anio: 2026, valor: 45000 },
    ]) {
      const res = await request(app)
        .put("/api/pagos/tarifas")
        .set("Authorization", `Bearer ${token}`)
        .send(body);

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        message: "El nivel es obligatorio para las funciones de cancha.",
      });
    }
    expect(pagos.guardarTarifa).not.toHaveBeenCalled();
  });

  // S4: an ORGANIZACION function is paid by campeonato alone, never by category.
  it("responde 400 cuando una función de organización llega con nivel", async () => {
    pagos.funcionAmbito.mockResolvedValue("ORGANIZACION");
    const token = entrar(ADM);

    const res = await request(app)
      .put("/api/pagos/tarifas")
      .set("Authorization", `Bearer ${token}`)
      .send({ idFuncion: 10, nivel: "N-A", anio: 2026, valor: 45000 });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      message: "El nivel debe estar vacío para las funciones de organización.",
    });
    expect(pagos.guardarTarifa).not.toHaveBeenCalled();
  });

  // S4: una tarifa por defecto exige un año entero entre 2000 y 2100.
  it("responde 400 cuando falta el año o no es un entero entre 2000 y 2100", async () => {
    const token = entrar(ADM);

    for (const body of [
      { idFuncion: 1, nivel: "N-A", valor: 45000 },
      { idCampeonato: 0, idFuncion: 1, nivel: "N-A", valor: 45000, anio: null },
      { idFuncion: 1, nivel: "N-A", valor: 45000, anio: "" },
      { idFuncion: 1, nivel: "N-A", valor: 45000, anio: 1999 },
      { idFuncion: 1, nivel: "N-A", valor: 45000, anio: 2101 },
      { idFuncion: 1, nivel: "N-A", valor: 45000, anio: 2026.5 },
      { idFuncion: 1, nivel: "N-A", valor: 45000, anio: "2026.5" },
      { idFuncion: 1, nivel: "N-A", valor: 45000, anio: "abc" },
      { idFuncion: 1, nivel: "N-A", valor: 45000, anio: true },
    ]) {
      const res = await request(app)
        .put("/api/pagos/tarifas")
        .set("Authorization", `Bearer ${token}`)
        .send(body);

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        message: "El año debe ser un número entero entre 2000 y 2100.",
      });
    }
    expect(pagos.funcionAmbito).not.toHaveBeenCalled();
    expect(pagos.guardarTarifa).not.toHaveBeenCalled();
  });

  it("responde 400 con campeonato o función inválidos", async () => {
    const token = entrar(ADM);

    // Shape failures are rejected before touching the model.
    for (const body of [
      { valor: 45000 },
      { idFuncion: 0, valor: 45000 },
      { idFuncion: -2, valor: 45000 },
      { idFuncion: "abc", valor: 45000 },
      { idFuncion: 1.5, valor: 45000 },
      { idCampeonato: -1, idFuncion: 1, valor: 45000 },
      { idCampeonato: "x", idFuncion: 1, valor: 45000 },
    ]) {
      const res = await request(app)
        .put("/api/pagos/tarifas")
        .set("Authorization", `Bearer ${token}`)
        .send(body);

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: "Campeonato o función inválidos." });
    }

    // A function that does not exist in arbitros_funciones is invalid too.
    pagos.funcionAmbito.mockResolvedValue(null);
    const inexistente = await request(app)
      .put("/api/pagos/tarifas")
      .set("Authorization", `Bearer ${token}`)
      .send({ idFuncion: 99, anio: 2026, valor: 45000 });

    expect(inexistente.status).toBe(400);
    expect(inexistente.body).toEqual({ message: "Campeonato o función inválidos." });
    expect(pagos.guardarTarifa).not.toHaveBeenCalled();
  });

  it("responde 400 con un valor que no es un entero", async () => {
    const token = entrar(ADM);

    for (const valor of [-1, -0.5, 12.345, 45000.5, "45000.5", "abc", "", null, "  ", 1e13]) {
      const res = await request(app)
        .put("/api/pagos/tarifas")
        .set("Authorization", `Bearer ${token}`)
        .send({ idFuncion: 1, anio: 2026, valor });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        message: "El valor debe ser un número entero mayor o igual a 0.",
      });
    }
    expect(pagos.guardarTarifa).not.toHaveBeenCalled();
  });

  it("acepta un valor entero enviado como texto", async () => {
    const token = entrar(ADM);
    pagos.guardarTarifa.mockResolvedValue(
      tarifa({ idCampeonato: 0, anio: 2026, valor: 45000 }),
    );

    const res = await request(app)
      .put("/api/pagos/tarifas")
      .set("Authorization", `Bearer ${token}`)
      .send({ idFuncion: 1, nivel: "N-A", anio: 2026, valor: "45000" });

    expect(res.status).toBe(201);
    expect(pagos.guardarTarifa).toHaveBeenCalledWith(
      expect.objectContaining({ valor: 45000, nivel: "N-A", anio: 2026 }),
    );
  });
});

describe("GET /api/pagos/pendientes", () => {
  it("devuelve el array plano de pendientes con su origen de tarifa", async () => {
    pagos.listarPendientes.mockResolvedValue([
      pendiente({ idPartidosArbitro: 42 }),
      pendiente({
        idPartidosArbitro: 43,
        valor: null,
        origenTarifa: null,
        funcionCodigo: "L1",
      }),
    ]);
    const token = entrar(CNT);

    const res = await request(app)
      .get("/api/pagos/pendientes")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(res.body[0]).toEqual(pendiente({ idPartidosArbitro: 42 }));
    expect(res.body[0].estado).toBe("PENDIENTE");
    expect(res.body[1].valor).toBeNull();
    expect(res.body[1].origenTarifa).toBeNull();
    expect(pagos.listarPendientes).toHaveBeenCalledWith({
      desde: null,
      hasta: null,
      idCampeonato: null,
      idEmpleado: null,
    });
  });

  it("traslada los filtros válidos al modelo", async () => {
    const token = entrar(GER);

    const res = await request(app)
      .get("/api/pagos/pendientes")
      .query({ desde: "2026-11-01", hasta: "2026-11-30", idCampeonato: 26, idEmpleado: 9 })
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(pagos.listarPendientes).toHaveBeenCalledWith({
      desde: "2026-11-01",
      hasta: "2026-11-30",
      idCampeonato: 26,
      idEmpleado: 9,
    });

    // A real leap day must still pass the round-trip check.
    await request(app)
      .get("/api/pagos/pendientes")
      .query({ desde: "2024-02-29" })
      .set("Authorization", `Bearer ${token}`);

    expect(pagos.listarPendientes).toHaveBeenCalledWith({
      desde: "2024-02-29",
      hasta: null,
      idCampeonato: null,
      idEmpleado: null,
    });
  });

  it("responde 400 con una fecha del calendario inexistente", async () => {
    const token = entrar(CNT);

    // A well-formed date that does not exist must not be silently rolled over to
    // the next month (2026-02-30 -> 2026-03-02, 2026-04-31 -> 2026-05-01).
    for (const query of [{ desde: "2026-02-30" }, { hasta: "2026-04-31" }]) {
      const res = await request(app)
        .get("/api/pagos/pendientes")
        .query(query)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        message: "Las fechas deben tener formato YYYY-MM-DD",
      });
    }
    expect(pagos.listarPendientes).not.toHaveBeenCalled();
  });

  it("responde 400 cuando un filtro llega repetido y por lo tanto es un array", async () => {
    const token = entrar(CNT);

    // Express hands a repeated query parameter as an array: coercing it would turn
    // a malformed request into a 500 instead of the documented 400.
    for (const path of [
      "/api/pagos/pendientes?desde=2026-11-01&desde=2026-11-02",
      "/api/pagos/pendientes?idEmpleado=10&idEmpleado=11",
    ]) {
      const res = await request(app)
        .get(path)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
    }
    expect(pagos.listarPendientes).not.toHaveBeenCalled();
  });

  it("responde 400 con un rango de fechas invertido", async () => {
    const token = entrar(CNT);

    const res = await request(app)
      .get("/api/pagos/pendientes")
      .query({ desde: "2026-11-30", hasta: "2026-11-01" })
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: "El rango de fechas está invertido" });
    expect(pagos.listarPendientes).not.toHaveBeenCalled();
  });

  it("responde 400 con una fecha malformada o un id no positivo", async () => {
    const token = entrar(CNT);

    const consultas = [
      { desde: "30-11-2026" },
      { hasta: "2026-13-01" },
      { idCampeonato: 0 },
      { idEmpleado: -9 },
    ];

    for (const query of consultas) {
      const res = await request(app)
        .get("/api/pagos/pendientes")
        .query(query)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
    }
    expect(pagos.listarPendientes).not.toHaveBeenCalled();
  });
});

describe("GET /api/pagos", () => {
  it("devuelve los reportes y conserva la fila cuya designación ya no existe", async () => {
    const huerfano = pago({
      idPago: 8,
      idPartidosArbitro: null,
      estado: "PAGADO",
      fechaPago: "2026-12-01 09:00:00",
    });
    pagos.listarPagos.mockResolvedValue([huerfano, pago({ idPago: 7 })]);
    const token = entrar(GER);

    const res = await request(app)
      .get("/api/pagos")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(res.body[0].idPartidosArbitro).toBeNull();
    expect(res.body[0].idPago).toBe(8);
    expect(res.body[0].estado).toBe("PAGADO");
    expect(res.body[0].fechaPago).toBe("2026-12-01 09:00:00");
    expect(pagos.listarPagos).toHaveBeenCalledWith({
      desde: null,
      hasta: null,
      idCampeonato: null,
      idEmpleado: null,
      estado: null,
    });
  });

  it("traslada el filtro de estado", async () => {
    const token = entrar(ADM);

    await request(app)
      .get("/api/pagos")
      .query({ estado: "PAGADO" })
      .set("Authorization", `Bearer ${token}`);

    expect(pagos.listarPagos).toHaveBeenCalledWith({
      desde: null,
      hasta: null,
      idCampeonato: null,
      idEmpleado: null,
      estado: "PAGADO",
    });
  });

  it("responde 400 con un estado desconocido", async () => {
    const token = entrar(ADM);

    const res = await request(app)
      .get("/api/pagos")
      .query({ estado: "PENDIENTE" })
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      message: "estado debe ser uno de: REPORTADO, PAGADO",
    });
    expect(pagos.listarPagos).not.toHaveBeenCalled();
  });

  it("responde 400 con una fecha del calendario inexistente", async () => {
    const token = entrar(ADM);

    const res = await request(app)
      .get("/api/pagos")
      .query({ hasta: "2026-04-31" })
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      message: "Las fechas deben tener formato YYYY-MM-DD",
    });
    expect(pagos.listarPagos).not.toHaveBeenCalled();
  });

  it("responde 500 con el mensaje interno ante un fallo inesperado", async () => {
    pagos.listarPagos.mockRejectedValue(new Error("db caída"));
    const token = entrar(ADM);

    const res = await request(app)
      .get("/api/pagos")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: "Error interno del servidor" });
  });
});

describe("PATCH /api/pagos/actuaciones/:idPartidosArbitro/reporte", () => {
  it("reporta el pago y devuelve el registro guardado", async () => {
    pagos.reportar.mockResolvedValue(pago({ idPago: 7, estado: "REPORTADO" }));
    const token = entrar(CNT);

    const res = await request(app)
      .patch("/api/pagos/actuaciones/42/reporte")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.idPago).toBe(7);
    expect(res.body.estado).toBe("REPORTADO");
    expect(res.body.fechaReporte).toBe("2026-11-30 08:00:00");
    expect(pagos.reportar).toHaveBeenCalledWith(42);
  });

  it("responde 400 con un id de actuación inválido", async () => {
    const token = entrar(CNT);

    const res = await request(app)
      .patch("/api/pagos/actuaciones/0/reporte")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: "idPartidosArbitro inválido" });
    expect(pagos.reportar).not.toHaveBeenCalled();
  });

  it("responde 404 cuando la actuación no existe", async () => {
    pagos.reportar.mockRejectedValue(falla("ACTUACION_NO_ENCONTRADA"));
    const token = entrar(CNT);

    const res = await request(app)
      .patch("/api/pagos/actuaciones/42/reporte")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: "Actuación no encontrada." });
  });

  it("responde 409 cuando el partido no fue jugado o no hubo actuante", async () => {
    pagos.reportar.mockRejectedValue(falla("NO_PAGABLE"));
    const token = entrar(CNT);

    const res = await request(app)
      .patch("/api/pagos/actuaciones/42/reporte")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      message: "Sólo se paga lo que el árbitro actuó en un partido jugado.",
    });
  });

  it("responde 409 al intentar re-reportar un pago ya pagado", async () => {
    pagos.reportar.mockRejectedValue(falla("YA_PAGADO"));
    const token = entrar(ADM);

    const res = await request(app)
      .patch("/api/pagos/actuaciones/42/reporte")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ message: "El pago ya está registrado como pagado." });
  });

  it("responde 422 cuando no hay tarifa definida", async () => {
    pagos.reportar.mockRejectedValue(
      falla("SIN_TARIFA", { funcionCodigo: "L1", idCampeonato: 26 }),
    );
    const token = entrar(CNT);

    const res = await request(app)
      .patch("/api/pagos/actuaciones/42/reporte")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(422);
    expect(res.body).toEqual({
      message:
        "No hay tarifa definida para la función L1 ni para el campeonato 26.",
    });
  });
});

describe("PATCH /api/pagos/:idPago/pago", () => {
  it("marca pagado un reporte y fija la fecha de pago", async () => {
    pagos.marcarPagado.mockResolvedValue(
      pago({ estado: "PAGADO", fechaPago: "2026-12-01 09:00:00" }),
    );
    const token = entrar(CNT);

    const res = await request(app)
      .patch("/api/pagos/7/pago")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.estado).toBe("PAGADO");
    expect(res.body.fechaPago).toBe("2026-12-01 09:00:00");
    expect(pagos.marcarPagado).toHaveBeenCalledWith(7);
  });

  it("es idempotente: un pago ya pagado conserva su fecha de pago", async () => {
    const yaPagado = pago({ estado: "PAGADO", fechaPago: "2026-12-01 09:00:00" });
    pagos.marcarPagado.mockResolvedValue(yaPagado);
    const token = entrar(ADM);

    const primera = await request(app)
      .patch("/api/pagos/7/pago")
      .set("Authorization", `Bearer ${token}`);
    const segunda = await request(app)
      .patch("/api/pagos/7/pago")
      .set("Authorization", `Bearer ${token}`);

    expect(primera.status).toBe(200);
    expect(segunda.status).toBe(200);
    expect(segunda.body).toEqual(primera.body);
    expect(segunda.body.fechaPago).toBe("2026-12-01 09:00:00");
  });

  it("responde 404 cuando el pago no existe", async () => {
    pagos.marcarPagado.mockRejectedValue(falla("PAGO_NO_ENCONTRADO"));
    const token = entrar(CNT);

    const res = await request(app)
      .patch("/api/pagos/404/pago")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: "Pago no encontrado." });
  });

  it("responde 409 cuando todavía no hay reporte", async () => {
    pagos.marcarPagado.mockRejectedValue(falla("NO_REPORTADO"));
    const token = entrar(CNT);

    const res = await request(app)
      .patch("/api/pagos/7/pago")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ message: "Primero hay que reportar el pago." });
  });

  it("responde 400 con un id de pago inválido", async () => {
    const token = entrar(CNT);

    const res = await request(app)
      .patch("/api/pagos/abc/pago")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: "idPago inválido" });
    expect(pagos.marcarPagado).not.toHaveBeenCalled();
  });
});
