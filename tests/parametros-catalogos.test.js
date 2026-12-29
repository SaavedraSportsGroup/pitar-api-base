import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app.js";

// Catálogos de ubicación y bancos (DIVIPOLA + Superfinanciera). Los modelos se
// sustituyen: lo que se verifica es el contrato HTTP (forma del payload, códigos
// y mensajes), no el SQL.
const { ubicacion, parametros, usuarios } = vi.hoisted(() => ({
  ubicacion: {
    getDepartamentos: vi.fn(),
    getMunicipios: vi.fn(),
    getBancos: vi.fn(),
  },
  parametros: { getRoles: vi.fn(), getTablasCodigos: vi.fn() },
  usuarios: { getById: vi.fn(), getRoleCodes: vi.fn() },
}));

vi.mock("../models/ubicacion.js", () => ({ UbicacionModel: ubicacion }));
vi.mock("../models/parametros.js", () => ({ ParametrosModel: parametros }));
vi.mock("../models/usuario.js", () => ({ UsuarioModel: usuarios }));

const ADM = { id: 1, username: "admin", id_empleado: null, activo: 1, roles: ["ADM"] };

const entrar = () => {
  usuarios.getById.mockResolvedValue(ADM);
  usuarios.getRoleCodes.mockResolvedValue(ADM.roles);
  return jwt.sign({ id: ADM.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
};

beforeEach(() => {
  vi.clearAllMocks();
  ubicacion.getDepartamentos.mockResolvedValue([]);
  ubicacion.getMunicipios.mockResolvedValue([]);
  ubicacion.getBancos.mockResolvedValue([]);
});

describe("GET /api/parametros/ubicaciones", () => {
  it("rechaza una petición sin token", async () => {
    const res = await request(app).get("/api/parametros/ubicaciones");

    expect(res.status).toBe(401);
    expect(ubicacion.getDepartamentos).not.toHaveBeenCalled();
  });

  it("devuelve departamentos y municipios en un solo payload con la forma del contrato", async () => {
    ubicacion.getDepartamentos.mockResolvedValue([
      { id: 1, codigo: "05", nombre: "ANTIOQUIA" },
      { id: 2, codigo: "11", nombre: "BOGOTÁ, D.C." },
    ]);
    ubicacion.getMunicipios.mockResolvedValue([
      { id: 501, codigo: "05001", nombre: "MEDELLÍN", codigo_departamento: "05" },
      { id: 502, codigo: "11001", nombre: "BOGOTÁ, D.C.", codigo_departamento: "11" },
    ]);
    const token = entrar();

    const res = await request(app)
      .get("/api/parametros/ubicaciones")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      departamentos: [
        { id: 1, codigo: "05", nombre: "ANTIOQUIA" },
        { id: 2, codigo: "11", nombre: "BOGOTÁ, D.C." },
      ],
      municipios: [
        { id: 501, codigo: "05001", nombre: "MEDELLÍN", codigo_departamento: "05" },
        { id: 502, codigo: "11001", nombre: "BOGOTÁ, D.C.", codigo_departamento: "11" },
      ],
    });
    // La cascada del formulario necesita ambos catálogos en una sola respuesta:
    // ningún pedido depende del otro.
    expect(ubicacion.getDepartamentos).toHaveBeenCalledTimes(1);
    expect(ubicacion.getMunicipios).toHaveBeenCalledTimes(1);
  });

  it("responde 500 cuando falla el catálogo de departamentos", async () => {
    ubicacion.getDepartamentos.mockRejectedValue(new Error("sin conexión"));
    const token = entrar();

    const res = await request(app)
      .get("/api/parametros/ubicaciones")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: "Error interno del servidor" });
  });

  it("responde 500 cuando falla el catálogo de municipios", async () => {
    ubicacion.getMunicipios.mockRejectedValue(new Error("sin conexión"));
    const token = entrar();

    const res = await request(app)
      .get("/api/parametros/ubicaciones")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: "Error interno del servidor" });
  });
});

describe("GET /api/parametros/bancos", () => {
  it("rechaza una petición sin token", async () => {
    const res = await request(app).get("/api/parametros/bancos");

    expect(res.status).toBe(401);
    expect(ubicacion.getBancos).not.toHaveBeenCalled();
  });

  it("devuelve el catálogo de bancos como arreglo plano con id, codigo y nombre", async () => {
    ubicacion.getBancos.mockResolvedValue([
      { id: 24, codigo: "BANCOLOMBIA", nombre: "Bancolombia" },
      { id: 25, codigo: "BANCO_DE_BOGOTA", nombre: "Banco de Bogotá" },
    ]);
    const token = entrar();

    const res = await request(app)
      .get("/api/parametros/bancos")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toEqual([
      { id: 24, codigo: "BANCOLOMBIA", nombre: "Bancolombia" },
      { id: 25, codigo: "BANCO_DE_BOGOTA", nombre: "Banco de Bogotá" },
    ]);
  });

  it("responde 500 cuando falla el catálogo", async () => {
    ubicacion.getBancos.mockRejectedValue(new Error("sin conexión"));
    const token = entrar();

    const res = await request(app)
      .get("/api/parametros/bancos")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: "Error interno del servidor" });
  });
});

describe("GET /api/parametros (comportamiento previo)", () => {
  it("sigue devolviendo los catálogos de tablas_codigos y roles", async () => {
    parametros.getRoles.mockResolvedValue([{ id: 1, codigo: "ADM" }]);
    parametros.getTablasCodigos.mockImplementation(async (tabla) => [
      { tabla, codigo: "X" },
    ]);
    const token = entrar();

    const res = await request(app)
      .get("/api/parametros")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.roles).toEqual([{ id: 1, codigo: "ADM" }]);
    expect(res.body.generos).toEqual([{ tabla: "GENEROS", codigo: "X" }]);
    // Diez catálogos previos + `nivelesArbitro` (opciones del dropdown
    // nivel-rango derivadas de ARBITROS_CATEGORIA/ARBITROS_NIVEL).
    expect(Object.keys(res.body)).toHaveLength(11);
    expect(res.body).toHaveProperty("nivelesArbitro");
    expect(Array.isArray(res.body.nivelesArbitro)).toBe(true);
  });
});
