import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app.js";

// Nivel arbitral en la Hoja de Vida (4.11 no; 2.1): contrato HTTP de los
// endpoints nuevos. Los modelos se sustituyen; lo que se verifica son códigos,
// mensajes, quién puede cada cosa y qué se le pasa al modelo.
const { nivel, empleados, usuarios, parametros } = vi.hoisted(() => ({
  nivel: {
    getByEmpleado: vi.fn(),
    getHistorial: vi.fn(),
    upsertPerfil: vi.fn(),
    registrarAscenso: vi.fn(),
    upsertCertificado: vi.fn(),
    deleteCertificado: vi.fn(),
    getCertificado: vi.fn(),
  },
  empleados: { getById: vi.fn(), getEmpleadoId: vi.fn() },
  usuarios: { getById: vi.fn(), getRoleCodes: vi.fn() },
  parametros: { getRoles: vi.fn(), getTablasCodigos: vi.fn() },
}));

vi.mock("../models/arbitroNivel.js", () => ({ ArbitroNivelModel: nivel }));
vi.mock("../models/empleado.js", () => ({
  EmpleadoModel: empleados,
  TIPOS_ANEXO: ["DNI", "RUT", "CCB"],
}));
vi.mock("../models/usuario.js", () => ({ UsuarioModel: usuarios }));
vi.mock("../models/parametros.js", () => ({ ParametrosModel: parametros }));

const ADM = { id: 1, username: "admin", id_empleado: null, activo: 1, roles: ["ADM"] };
const ARB = { id: 5, username: "ANPE123", id_empleado: 9, activo: 1, roles: ["ARB"] };

const CATEGORIAS = [
  { codigo: "I", descripcion: "Internacional" },
  { codigo: "N", descripcion: "Nacional" },
  { codigo: "D", descripcion: "Departamental" },
  { codigo: "L", descripcion: "Local" },
];

const NIVELES_CATALOGO = [
  { codigo: "A", descripcion: "A", valor_auxiliar: "N" },
  { codigo: "B", descripcion: "B", valor_auxiliar: "N" },
  { codigo: "C", descripcion: "C", valor_auxiliar: "N" },
  { codigo: "ASP", descripcion: "Aspirante C", valor_auxiliar: "N" },
  { codigo: "D1", descripcion: "Nivel 1", valor_auxiliar: "D" },
  { codigo: "D2", descripcion: "Nivel 2", valor_auxiliar: "D" },
];

const FILA_NIVEL = {
  id_empleado: 9,
  categoria: "N",
  rango: "B",
  especialidad: "IV",
  fecha_inicio: "2026-01-15",
  fecha_ultimo_curso: "2026-11-20",
  fecha_registro: "2026-12-30 10:00:00",
  certificado_bytes: 1200,
};

const HISTORIAL = [
  {
    id: 2,
    categoria: "D",
    rango: "D1",
    fecha_registro: "2026-12-30 10:00:00",
    id_usuario_registro: 1,
    usuario_registro: "admin",
  },
  {
    id: 1,
    categoria: "N",
    rango: "B",
    fecha_registro: "2026-01-15 09:00:00",
    id_usuario_registro: 1,
    usuario_registro: "admin",
  },
];

const entrar = (usuario = ADM) => {
  usuarios.getById.mockResolvedValue(usuario);
  usuarios.getRoleCodes.mockResolvedValue(usuario.roles);
  return jwt.sign({ id: usuario.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
};

beforeEach(() => {
  vi.clearAllMocks();
  empleados.getById.mockResolvedValue({
    id_empleado: 9,
    id_usuario: 5,
    nombres: "Ana",
    apellidos: "Pérez",
  });
  parametros.getTablasCodigos.mockImplementation((tabla) => {
    if (tabla === "ARBITROS_ESPECIALIDAD") {
      return Promise.resolve([
        { codigo: "IV", descripcion: "Voleibol Piso" },
        { codigo: "BV", descripcion: "Voleibol Playa" },
      ]);
    }
    if (tabla === "ARBITROS_CATEGORIA") return Promise.resolve(CATEGORIAS);
    if (tabla === "ARBITROS_NIVEL") return Promise.resolve(NIVELES_CATALOGO);
    return Promise.resolve([]);
  });
  parametros.getRoles.mockResolvedValue([]);
  nivel.getByEmpleado.mockResolvedValue(FILA_NIVEL);
  nivel.getHistorial.mockResolvedValue(HISTORIAL);
  nivel.upsertPerfil.mockResolvedValue({
    message: "Nivel arbitral actualizado exitosamente",
    fieldsUpdated: ["especialidad"],
  });
  nivel.registrarAscenso.mockResolvedValue({});
  nivel.upsertCertificado.mockResolvedValue({});
  nivel.deleteCertificado.mockResolvedValue({ affectedRows: 1 });
  nivel.getCertificado.mockResolvedValue({
    certificado_curso: Buffer.from("%PDF-1.4"),
  });
});

describe("GET /api/empleados/:id/nivel", () => {
  it("devuelve el nivel vigente y el historial (ADM/GER ven cualquier ficha)", async () => {
    const token = entrar();

    const res = await request(app)
      .get("/api/empleados/9/nivel")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      nivel: {
        id_empleado: 9,
        categoria: "N",
        rango: "B",
        especialidad: "IV",
        fecha_inicio: "2026-01-15",
        fecha_ultimo_curso: "2026-11-20",
        fecha_registro: "2026-12-30 10:00:00",
        certificado: { cargado: true, bytes: 1200 },
      },
      historial: HISTORIAL,
    });
  });

  it("un árbitro lee su propia ficha y no la de otro empleado", async () => {
    const token = entrar(ARB);

    const propia = await request(app)
      .get("/api/empleados/9/nivel")
      .set("Authorization", `Bearer ${token}`);
    expect(propia.status).toBe(200);

    empleados.getById.mockResolvedValue({
      id_empleado: 10,
      id_usuario: 6,
    });
    const ajena = await request(app)
      .get("/api/empleados/10/nivel")
      .set("Authorization", `Bearer ${token}`);
    expect(ajena.status).toBe(403);
  });

  it("sin nivel ni historial devuelve null y lista vacía", async () => {
    nivel.getByEmpleado.mockResolvedValue(undefined);
    nivel.getHistorial.mockResolvedValue([]);
    const token = entrar();

    const res = await request(app)
      .get("/api/empleados/9/nivel")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ nivel: null, historial: [] });
  });
});

describe("PATCH /api/empleados/:id/nivel", () => {
  it("guarda los campos de perfil (el propio árbitro puede) sin tocar el nivel-rango", async () => {
    const token = entrar(ARB);

    const res = await request(app)
      .patch("/api/empleados/9/nivel")
      .set("Authorization", `Bearer ${token}`)
      .send({
        especialidad: "BV",
        fecha_inicio: "2026-02-01",
        fecha_ultimo_curso: "2026-12-01",
      });

    expect(res.status).toBe(200);
    expect(nivel.upsertPerfil).toHaveBeenCalledWith(9, {
      especialidad: "BV",
      fecha_inicio: "2026-02-01",
      fecha_ultimo_curso: "2026-12-01",
    });
  });

  it("rechaza con 400 si el cuerpo intenta cambiar categoria o rango (S2)", async () => {
    const token = entrar(ARB);

    const conCategoria = await request(app)
      .patch("/api/empleados/9/nivel")
      .set("Authorization", `Bearer ${token}`)
      .send({ categoria: "I", rango: null });
    expect(conCategoria.status).toBe(400);
    expect(conCategoria.body).toEqual({
      message: "El nivel-rango no se edita desde la hoja de vida",
    });

    const conRango = await request(app)
      .patch("/api/empleados/9/nivel")
      .set("Authorization", `Bearer ${token}`)
      .send({ rango: "A" });
    expect(conRango.status).toBe(400);
    expect(nivel.upsertPerfil).not.toHaveBeenCalled();
  });

  it("valida especialidad contra el catálogo y las fechas ISO", async () => {
    const token = entrar();

    const especialidadMala = await request(app)
      .patch("/api/empleados/9/nivel")
      .set("Authorization", `Bearer ${token}`)
      .send({ especialidad: "X" });
    expect(especialidadMala.status).toBe(400);
    expect(especialidadMala.body).toEqual({ message: "Especialidad inválida" });

    const fechaMala = await request(app)
      .patch("/api/empleados/9/nivel")
      .set("Authorization", `Bearer ${token}`)
      .send({ fecha_inicio: "2026-13-40" });
    expect(fechaMala.status).toBe(400);
    expect(fechaMala.body).toEqual({ message: "fecha_inicio inválida" });

    expect(nivel.upsertPerfil).not.toHaveBeenCalled();
  });
});

describe("POST /api/empleados/:id/ascensos", () => {
  it("ADM/GER registra cualquier combo válido y responde el nivel con su historial", async () => {
    const token = entrar();

    const res = await request(app)
      .post("/api/empleados/9/ascensos")
      .set("Authorization", `Bearer ${token}`)
      .send({ categoria: "D", rango: "D1" });

    expect(res.status).toBe(201);
    expect(res.body.message).toBe("Ascenso registrado exitosamente");
    expect(res.body.nivel.categoria).toBe("N");
    expect(res.body.historial).toEqual(HISTORIAL);
    expect(nivel.registrarAscenso).toHaveBeenCalledWith({
      idEmpleado: 9,
      categoria: "D",
      rango: "D1",
      idUsuarioRegistro: 1,
    });
  });

  it("acepta I/L sin rango y normaliza los códigos (flujo sin restricciones, S6)", async () => {
    const token = entrar();

    const res = await request(app)
      .post("/api/empleados/9/ascensos")
      .set("Authorization", `Bearer ${token}`)
      .send({ categoria: "l" });

    expect(res.status).toBe(201);
    expect(nivel.registrarAscenso).toHaveBeenCalledWith({
      idEmpleado: 9,
      categoria: "L",
      rango: null,
      idUsuarioRegistro: 1,
    });
  });

  it("rechaza con 400 un combo inexistente (D-A) sin escribir", async () => {
    const token = entrar();

    const res = await request(app)
      .post("/api/empleados/9/ascensos")
      .set("Authorization", `Bearer ${token}`)
      .send({ categoria: "D", rango: "A" });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: "Nivel-rango inválido" });
    expect(nivel.registrarAscenso).not.toHaveBeenCalled();
  });

  it("un árbitro no puede registrar ascensos (403)", async () => {
    const token = entrar(ARB);

    const res = await request(app)
      .post("/api/empleados/9/ascensos")
      .set("Authorization", `Bearer ${token}`)
      .send({ categoria: "I", rango: null });

    expect(res.status).toBe(403);
    expect(nivel.registrarAscenso).not.toHaveBeenCalled();
  });

  it("404 si el empleado no existe", async () => {
    empleados.getById.mockResolvedValue(undefined);
    const token = entrar();

    const res = await request(app)
      .post("/api/empleados/999/ascensos")
      .set("Authorization", `Bearer ${token}`)
      .send({ categoria: "I", rango: null });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: "Empleado no encontrado" });
  });
});

describe("certificado del curso", () => {
  it("sube el PDF al campo del certificado (ADM o el propio árbitro)", async () => {
    const token = entrar(ARB);

    const res = await request(app)
      .post("/api/empleados/9/nivel/certificado")
      .set("Authorization", `Bearer ${token}`)
      .attach("archivo", Buffer.from("%PDF-1.4"), {
        filename: "certificado.pdf",
        contentType: "application/pdf",
      });

    expect(res.status).toBe(201);
    expect(nivel.upsertCertificado).toHaveBeenCalledTimes(1);
    expect(nivel.upsertCertificado.mock.calls[0][0]).toBe(9);
    expect(Buffer.isBuffer(nivel.upsertCertificado.mock.calls[0][1])).toBe(true);
  });

  it("rechaza un archivo que no es PDF", async () => {
    const token = entrar();

    const res = await request(app)
      .post("/api/empleados/9/nivel/certificado")
      .set("Authorization", `Bearer ${token}`)
      .attach("archivo", Buffer.from("hola"), {
        filename: "nota.txt",
        contentType: "text/plain",
      });

    expect(res.status).toBe(400);
    expect(nivel.upsertCertificado).not.toHaveBeenCalled();
  });

  it("descarga el archivo y responde 404 cuando no hay certificado", async () => {
    const token = entrar();

    const res = await request(app)
      .get("/api/empleados/9/nivel/certificado")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("application/pdf");
    expect(Buffer.from(res.body).toString()).toBe("%PDF-1.4");

    nivel.getCertificado.mockResolvedValue({ certificado_curso: null });
    const vacio = await request(app)
      .get("/api/empleados/9/nivel/certificado")
      .set("Authorization", `Bearer ${token}`);
    expect(vacio.status).toBe(404);
    expect(vacio.body).toEqual({ message: "Certificado no encontrado" });
  });

  it("borra el certificado y responde 404 si no había ninguno", async () => {
    const token = entrar();

    const res = await request(app)
      .delete("/api/empleados/9/nivel/certificado")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(nivel.deleteCertificado).toHaveBeenCalledWith(9);

    nivel.deleteCertificado.mockResolvedValue({ affectedRows: 0 });
    const sinNada = await request(app)
      .delete("/api/empleados/9/nivel/certificado")
      .set("Authorization", `Bearer ${token}`);
    expect(sinNada.status).toBe(404);
    expect(sinNada.body).toEqual({ message: "Certificado no encontrado" });
  });
});

describe("GET /api/parametros publica nivelesArbitro", () => {
  it("compone los 8 niveles-rango desde los catálogos", async () => {
    const token = entrar();

    const res = await request(app)
      .get("/api/parametros")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.nivelesArbitro.map((n) => n.clave)).toEqual([
      "D-1",
      "D-2",
      "I",
      "L",
      "N-A",
      "N-ASP",
      "N-B",
      "N-C",
    ]);
    expect(res.body.nivelesArbitro.find((n) => n.clave === "N-A")).toEqual({
      categoria: "N",
      rango: "A",
      clave: "N-A",
      nombre: "Nacional A",
    });
  });
});
