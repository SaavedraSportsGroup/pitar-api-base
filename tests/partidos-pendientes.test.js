import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app.js";

// Suite de la designación rápida (S5/S6): partidos de campeonatos activos que
// todavía tienen funciones de árbitro sin cubrir dentro de una franja.
// Los modelos se sustituyen por dobles para el contrato HTTP (400 en español,
// 403 por rol, payload y orden). Los dos bloques finales usan los modelos
// REALES sobre un pool falso, que es donde vive el cálculo de funciones
// pendientes y la ventana [hora_inicio, hora_fin) enviada a MySQL. Ningún test
// abre una conexión.
const { campeonatos, designaciones, usuarios, pool } = vi.hoisted(() => ({
  campeonatos: { partidosEnVentana: vi.fn() },
  designaciones: {
    funcionesPendientesPorPartido: vi.fn(),
    misFuncionesPorPartido: vi.fn(),
  },
  usuarios: { getById: vi.fn(), getRoleCodes: vi.fn() },
  pool: { pitar: vi.fn(), siscamp: vi.fn() },
}));

vi.mock("../models/campeonato.js", () => ({ CampeonatoModel: campeonatos }));
vi.mock("../models/designacion.js", () => ({ DesignacionModel: designaciones }));
vi.mock("../models/usuario.js", () => ({ UsuarioModel: usuarios }));
vi.mock("../config/db.js", () => ({
  db: {
    pitar: { query: pool.pitar, execute: vi.fn() },
    siscamp: { query: pool.siscamp, execute: vi.fn() },
  },
}));

// Modelos reales (sin doble) alimentados por el pool falso.
const { CampeonatoModel } = await vi.importActual("../models/campeonato.js");
const { DesignacionModel } = await vi.importActual("../models/designacion.js");

const DENY_MESSAGE = "No tiene permisos para realizar esta acción";

const ADM = { id: 1, username: "admin", id_empleado: null, activo: 1 };
const GER = { id: 2, username: "GER", id_empleado: 77, activo: 1 };
const ARB = { id: 9, username: "JHCÁ893", id_empleado: 9, activo: 1 };

const entrar = (user, roles) => {
  usuarios.getById.mockResolvedValue(user);
  usuarios.getRoleCodes.mockResolvedValue(roles);
  return jwt.sign({ id: user.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
};

const URL_PENDIENTES = "/api/partidos/pendientes";
const VENTANA = "fecha=2026-12-05&hora_inicio=08:00&hora_fin=12:00";

const listar = (token, query = `?${VENTANA}`) =>
  request(app)
    .get(`${URL_PENDIENTES}${query}`)
    .set("Authorization", `Bearer ${token}`);

// Proyección de BASE_PARTIDOS (v_partidos) + nombre del campeonato.
const partido = (extra = {}) => ({
  id_campeonato: 26,
  campeonato: "Campeonato Nacional",
  codigo: "MAYM42",
  numero: 42,
  fecha: "2026-12-05",
  hora: "08:30:00",
  lugar: "Coliseo El Salitre",
  categoria: "Mayores",
  rama: "Mixta",
  equipo_1: "Bogotá A",
  equipo_2: "Valle C",
  estado: "Programado",
  ...extra,
});

const R1 = { id_funcion: 1, codigo: "R1", nombre: "Primer árbitro" };
const AN = { id_funcion: 2, codigo: "AN", nombre: "Anotador" };
const M3 = { id_funcion: 3, codigo: "M3", nombre: "Mesa 3" };

// El modelo entrega las pendientes indexadas por la llave compuesta
// (campeonato + código), porque `codigo` no es único en SISCAMP.
const pendientes = (entradas) => new Map(Object.entries(entradas));

beforeEach(() => {
  vi.clearAllMocks();
  campeonatos.partidosEnVentana.mockResolvedValue([]);
  designaciones.funcionesPendientesPorPartido.mockResolvedValue(new Map());
  designaciones.misFuncionesPorPartido.mockResolvedValue(new Map());
});

describe("GET /api/partidos/pendientes — ventana y funciones pendientes", () => {
  it("devuelve el partido que empieza dentro de la ventana y pide la ventana normalizada", async () => {
    campeonatos.partidosEnVentana.mockResolvedValue([partido()]);
    designaciones.funcionesPendientesPorPartido.mockResolvedValue(
      pendientes({ "26:MAYM42": [R1] }),
    );
    const token = entrar(ADM, ["ADM"]);

    const res = await listar(token);

    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { ...partido(), funciones_pendientes: [R1], misFunciones: [] },
    ]);
    expect(campeonatos.partidosEnVentana).toHaveBeenCalledWith({
      fecha: "2026-12-05",
      horaInicio: "08:00:00",
      horaFin: "12:00:00",
    });
  });

  it("excluye el partido que ya tiene todas las funciones asignadas", async () => {
    campeonatos.partidosEnVentana.mockResolvedValue([
      partido(),
      partido({ codigo: "MAYM43", numero: 43 }),
    ]);
    designaciones.funcionesPendientesPorPartido.mockResolvedValue(
      pendientes({ "26:MAYM42": [R1, AN], "26:MAYM43": [] }),
    );
    const token = entrar(ADM, ["ADM"]);

    const res = await listar(token);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].codigo).toBe("MAYM42");
  });

  it("lista exactamente las funciones pendientes de cada partido", async () => {
    campeonatos.partidosEnVentana.mockResolvedValue([partido()]);
    designaciones.funcionesPendientesPorPartido.mockResolvedValue(
      pendientes({ "26:MAYM42": [R1, M3] }),
    );
    const token = entrar(ADM, ["ADM"]);

    const res = await listar(token);

    expect(res.status).toBe(200);
    expect(res.body[0].funciones_pendientes).toEqual([R1, M3]);
  });

  it("ordena por hora, luego campeonato y luego número de partido", async () => {
    campeonatos.partidosEnVentana.mockResolvedValue([
      partido({ codigo: "Z1", hora: "10:00:00", campeonato: "Zeta", numero: 5 }),
      partido({ codigo: "B7", hora: "08:30:00", campeonato: "Beta", numero: 7 }),
      partido({ codigo: "B3", hora: "08:30:00", campeonato: "Beta", numero: 3 }),
      partido({ codigo: "A9", hora: "08:30:00", campeonato: "Alfa", numero: 9 }),
    ]);
    designaciones.funcionesPendientesPorPartido.mockResolvedValue(
      pendientes({
        "26:Z1": [R1],
        "26:B7": [R1],
        "26:B3": [R1],
        "26:A9": [R1],
      }),
    );
    const token = entrar(ADM, ["ADM"]);

    const res = await listar(token);

    expect(res.status).toBe(200);
    expect(res.body.map((p) => p.codigo)).toEqual(["A9", "B3", "B7", "Z1"]);
  });

  it("acepta horas HH:MM:SS y no las altera", async () => {
    const token = entrar(ADM, ["ADM"]);

    const res = await listar(
      token,
      "?fecha=2026-12-05&hora_inicio=08:00:00&hora_fin=12:00:00",
    );

    expect(res.status).toBe(200);
    expect(campeonatos.partidosEnVentana).toHaveBeenCalledWith({
      fecha: "2026-12-05",
      horaInicio: "08:00:00",
      horaFin: "12:00:00",
    });
  });

  it("un rol asignador (GER) también puede listar", async () => {
    const token = entrar(GER, ["GER"]);

    const res = await listar(token);

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});

describe("GET /api/partidos/pendientes — partidos ya asignados al empleado", () => {
  it("rechaza id_empleado inválido sin consultar los modelos", async () => {
    const token = entrar(ADM, ["ADM"]);

    for (const malo of ["abc", "0", "-3", "1.5"]) {
      const res = await listar(token, `?${VENTANA}&id_empleado=${malo}`);

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        message: "id_empleado debe ser un número entero positivo",
      });
    }
    expect(campeonatos.partidosEnVentana).not.toHaveBeenCalled();
  });

  it("incluye un partido sin funciones pendientes si el empleado ya está designado", async () => {
    const RR = { id_funcion: 3, codigo: "RR", nombre: "Relojero" };
    campeonatos.partidosEnVentana.mockResolvedValue([
      partido(),
      partido({ codigo: "MAYM43", numero: 43 }),
    ]);
    designaciones.funcionesPendientesPorPartido.mockResolvedValue(
      pendientes({ "26:MAYM42": [R1], "26:MAYM43": [] }),
    );
    designaciones.misFuncionesPorPartido.mockResolvedValue(
      pendientes({ "26:MAYM43": [RR] }),
    );
    const token = entrar(ADM, ["ADM"]);

    const res = await listar(token, `?${VENTANA}&id_empleado=9`);

    expect(res.status).toBe(200);
    expect(res.body.map((p) => p.codigo)).toEqual(["MAYM42", "MAYM43"]);
    const asignado = res.body.find((p) => p.codigo === "MAYM43");
    expect(asignado.funciones_pendientes).toEqual([]);
    expect(asignado.misFunciones).toEqual([RR]);
    const otro = res.body.find((p) => p.codigo === "MAYM42");
    expect(otro.misFunciones).toEqual([]);
  });

  it("sin id_empleado no consulta las funciones ya asignadas al empleado", async () => {
    campeonatos.partidosEnVentana.mockResolvedValue([partido()]);
    designaciones.funcionesPendientesPorPartido.mockResolvedValue(
      pendientes({ "26:MAYM42": [R1] }),
    );
    const token = entrar(ADM, ["ADM"]);

    const res = await listar(token);

    expect(res.status).toBe(200);
    expect(designaciones.misFuncionesPorPartido).not.toHaveBeenCalled();
    expect(res.body[0].misFunciones).toEqual([]);
  });
});

describe("GET /api/partidos/pendientes — validación 400", () => {
  const casos = [
    {
      nombre: "sin parámetros",
      query: "",
      message: "fecha, hora_inicio y hora_fin son obligatorios",
    },
    {
      nombre: "sin fecha",
      query: "hora_inicio=08:00&hora_fin=12:00",
      message: "fecha, hora_inicio y hora_fin son obligatorios",
    },
    {
      nombre: "fecha con formato inválido",
      query: "fecha=05/12/2026&hora_inicio=08:00&hora_fin=12:00",
      message: "fecha debe tener el formato YYYY-MM-DD",
    },
    {
      nombre: "hora_inicio inválida",
      query: "fecha=2026-12-05&hora_inicio=8%3A00&hora_fin=12:00",
      message: "hora_inicio debe tener el formato HH:MM o HH:MM:SS",
    },
    {
      nombre: "hora_fin inválida",
      query: "fecha=2026-12-05&hora_inicio=08:00&hora_fin=mediodia",
      message: "hora_fin debe tener el formato HH:MM o HH:MM:SS",
    },
    {
      nombre: "hora fuera de rango",
      query: "fecha=2026-12-05&hora_inicio=25%3A00&hora_fin=12:00",
      message: "hora_inicio debe tener el formato HH:MM o HH:MM:SS",
    },
    {
      nombre: "hora_inicio posterior a hora_fin",
      query: "fecha=2026-12-05&hora_inicio=12:00&hora_fin=08:00",
      message: "hora_inicio debe ser anterior a hora_fin",
    },
    {
      nombre: "hora_inicio igual a hora_fin",
      query: "fecha=2026-12-05&hora_inicio=08:00&hora_fin=08:00",
      message: "hora_inicio debe ser anterior a hora_fin",
    },
  ];

  for (const caso of casos) {
    it(`responde 400 con mensaje en español: ${caso.nombre}`, async () => {
      const token = entrar(ADM, ["ADM"]);

      const res = await listar(token, caso.query ? `?${caso.query}` : "");

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: caso.message });
      // Una petición rechazada no consulta ningún modelo.
      expect(campeonatos.partidosEnVentana).not.toHaveBeenCalled();
      expect(designaciones.funcionesPendientesPorPartido).not.toHaveBeenCalled();
    });
  }
});

describe("GET /api/partidos/pendientes — roles", () => {
  it("rechaza un rol que no puede asignar (ARB) sin consultar los modelos", async () => {
    const token = entrar(ARB, ["ARB"]);

    const res = await listar(token);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ message: DENY_MESSAGE });
    expect(campeonatos.partidosEnVentana).not.toHaveBeenCalled();
    expect(designaciones.funcionesPendientesPorPartido).not.toHaveBeenCalled();
  });

  it("exige autenticación", async () => {
    const res = await request(app).get(`${URL_PENDIENTES}?${VENTANA}`);

    expect(res.status).toBe(401);
  });
});

describe("modelo — ventana [hora_inicio, hora_fin) de SISCAMP", () => {
  it("incluye el inicio y excluye el fin de la franja", async () => {
    pool.siscamp.mockResolvedValue([[partido()], []]);

    const filas = await CampeonatoModel.partidosEnVentana({
      fecha: "2026-12-05",
      horaInicio: "08:00:00",
      horaFin: "12:00:00",
    });

    expect(filas).toEqual([partido()]);

    const [sql, params] = pool.siscamp.mock.calls[0];
    const consulta = sql.replace(/\s+/g, " ");
    expect(params).toEqual(["2026-12-05", "08:00:00", "12:00:00"]);
    expect(consulta).toContain("Fecha = ?");
    expect(consulta).toContain("Hora >= ?");
    expect(consulta).toContain("Hora < ?");
    expect(consulta).not.toContain("Hora <= ?");
    expect(consulta).toContain("Estado = 'Programado'");
    expect(consulta).toContain("Activo = 'S'");
    // Regresión: `IdCamp` y `Lugar` existen en v_partidos y en campeonatos;
    // toda la proyección tiene que ir calificada con el alias de la vista.
    expect(consulta).toContain("v.IdCamp AS id_campeonato");
    expect(consulta).toContain("v.Lugar AS lugar");
    expect(consulta).toMatch(/FROM v_partidos v JOIN campeonatos c ON c\.IdCamp = v\.IdCamp/);
    expect(consulta).not.toMatch(/(^|\s)IdCamp AS id_campeonato/);
    expect(consulta).not.toMatch(/(^|\s)Lugar AS lugar/);
  });
});

// PRESERVE: `partidosDe` (GET /api/campeonatos/:id/partidos, no tocado por
// S5) comparte la proyección de v_partidos que este cambio separó en
// CAMPOS_PARTIDOS; se fija que su SQL siga siendo el mismo.
describe("PRESERVE — consulta de partidos de un campeonato", () => {
  it("mantiene la proyección y el filtro de partidosDe", async () => {
    const fila = partido({ campeonato: undefined });
    pool.siscamp.mockResolvedValue([[fila], []]);

    const filas = await CampeonatoModel.partidosDe(26);

    expect(filas).toEqual([fila]);
    const [sql, params] = pool.siscamp.mock.calls[0];
    const consulta = sql.replace(/\s+/g, " ").trim();
    expect(params).toEqual([26]);
    expect(consulta).toContain(
      "FROM v_partidos v WHERE v.IdCamp = ? AND v.Estado = 'Programado' ORDER BY v.Numero ASC",
    );
    for (const columna of [
      "v.IdCamp AS id_campeonato",
      "v.Codigo AS codigo",
      "v.Numero AS numero",
      "DATE_FORMAT(v.Fecha, '%Y-%m-%d') AS fecha",
      "TIME_FORMAT(v.Hora, '%H:%i:%s') AS hora",
      "v.Lugar AS lugar",
      "v.Categoria AS categoria",
      "v.Rama AS rama",
      "v.equipo_1 AS equipo_1",
      "v.equipo_2 AS equipo_2",
      "v.Estado AS estado",
    ]) {
      expect(consulta).toContain(columna);
    }
    // El nombre del campeonato sólo lo agrega el listado de pendientes.
    expect(consulta).not.toContain("Nomcamp");
  });
});

describe("modelo — funciones pendientes contra el catálogo completo", () => {  // Catálogo de 3 funciones: el partido con las 3 asignadas queda sin
  // pendientes y el que solo tiene una asignada muestra exactamente las 2
  // restantes. Si la API usara una lista fija de 9 funciones, este caso fallaría.
  const CATALOGO = [
    { id: 1, codigo: "R1", nombre: "Primer árbitro" },
    { id: 2, codigo: "AN", nombre: "Anotador" },
    { id: 3, codigo: "M3", nombre: "Mesa 3" },
  ];

  const ASIGNADAS = [
    { id_campeonato: 26, codigo_partido: "MAYM42", id_funcion: 1 },
    { id_campeonato: 26, codigo_partido: "MAYM42", id_funcion: 2 },
    { id_campeonato: 26, codigo_partido: "MAYM42", id_funcion: 3 },
    { id_campeonato: 26, codigo_partido: "MAYM43", id_funcion: 2 },
  ];

  const responderSegunTabla = () =>
    pool.pitar.mockImplementation((sql) =>
      Promise.resolve(
        sql.replace(/\s+/g, " ").includes("FROM arbitros_funciones")
          ? [CATALOGO, []]
          : [ASIGNADAS, []],
      ),
    );

  it("descuenta las asignadas y conserva el orden del catálogo", async () => {
    responderSegunTabla();

    const mapa = await DesignacionModel.funcionesPendientesPorPartido([
      { id_campeonato: 26, codigo: "MAYM42" },
      { id_campeonato: 26, codigo: "MAYM43" },
    ]);

    expect(mapa.get("26:MAYM42")).toEqual([]);
    expect(mapa.get("26:MAYM43")).toEqual([
      { id_funcion: 1, codigo: "R1", nombre: "Primer árbitro" },
      { id_funcion: 3, codigo: "M3", nombre: "Mesa 3" },
    ]);
  });

  it("consulta las asignadas por la llave compuesta (campeonato + código)", async () => {
    responderSegunTabla();

    await DesignacionModel.funcionesPendientesPorPartido([
      { id_campeonato: 26, codigo: "MAYM42" },
      { id_campeonato: 27, codigo: "MAYM42" },
    ]);

    const [, params] = pool.pitar.mock.calls.find(([sql]) =>
      sql.includes("partidos_arbitros"),
    );
    expect(params).toEqual([26, "MAYM42", 27, "MAYM42"]);
  });

  it("sin partidos no consulta la base", async () => {
    const mapa = await DesignacionModel.funcionesPendientesPorPartido([]);

    expect(mapa.size).toBe(0);
    expect(pool.pitar).not.toHaveBeenCalled();
  });

  it("misFuncionesPorPartido agrupa por partido las funciones del empleado", async () => {
    pool.pitar.mockResolvedValue([
      [
        {
          id_campeonato: 26,
          codigo_partido: "MAYM42",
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
      { id_funcion: 3, codigo: "RR", nombre: "Relojero" },
    ]);
    const [sql, params] = pool.pitar.mock.calls[0];
    expect(sql.replace(/\s+/g, " ")).toContain("id_arbitro_des = ?");
    expect(params).toEqual([26, "MAYM42", 9]);
  });

  it("misFuncionesPorPartido sin partidos no consulta la base", async () => {
    const mapa = await DesignacionModel.misFuncionesPorPartido([], 9);

    expect(mapa.size).toBe(0);
    expect(pool.pitar).not.toHaveBeenCalled();
  });
});
