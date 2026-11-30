import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app.js";

// Los modelos se sustituyen: lo que se verifica es el contrato HTTP (códigos,
// cuerpo y propiedad), no el SQL.
const { notificaciones } = vi.hoisted(() => ({
  notificaciones: {
    listarPorEmpleado: vi.fn(),
    contarNoLeidas: vi.fn(),
    marcarLeida: vi.fn(),
    marcarTodasLeidas: vi.fn(),
    create: vi.fn(),
  },
}));

const { usuarios } = vi.hoisted(() => ({
  usuarios: { getById: vi.fn(), getRoleCodes: vi.fn() },
}));

vi.mock("../models/notificacion.js", () => ({ NotificacionModel: notificaciones }));
vi.mock("../models/usuario.js", () => ({ UsuarioModel: usuarios }));

// v_usuarios proyecta id_empleado; el administrador no tiene ficha de empleado.
const ARB = { id: 9, username: "JHCÁ893", id_empleado: 9, activo: 1, roles: ["ARB"] };
const ADM = { id: 1, username: "admin", id_empleado: null, activo: 1, roles: ["ADM"] };
// Con id de usuario distinto del id de empleado, una implementación que se
// equivoque de campo deja de pasar desapercibida.
const GER = { id: 2, username: "GER", id_empleado: 77, activo: 1, roles: ["GER"] };

const entrar = (usuario) => {
  usuarios.getById.mockResolvedValue(usuario);
  usuarios.getRoleCodes.mockResolvedValue(usuario.roles);
  return jwt.sign({ id: usuario.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
};

const aviso = (overrides = {}) => ({
  id: 1,
  id_empleado: 9,
  tipo: "designacion_asignada",
  titulo: "Nueva designación",
  mensaje: "Te designaron como R1 (Primer árbitro) para el partido MAYM42.",
  id_campeonato: 26,
  codigo_partido: "MAYM42",
  leida: false,
  fecha_creacion: "2026-11-30 08:00:00",
  fecha_lectura: null,
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  notificaciones.listarPorEmpleado.mockResolvedValue([]);
  notificaciones.contarNoLeidas.mockResolvedValue(0);
  notificaciones.marcarTodasLeidas.mockResolvedValue(0);
});

describe("GET /api/notificaciones", () => {
  it("rechaza una petición sin token", async () => {
    const res = await request(app).get("/api/notificaciones");

    expect(res.status).toBe(401);
    expect(notificaciones.listarPorEmpleado).not.toHaveBeenCalled();
  });

  it("devuelve la lista propia acotada al empleado de la sesión", async () => {
    notificaciones.listarPorEmpleado.mockResolvedValue([aviso({ id: 2 }), aviso({ id: 1 })]);
    const token = entrar(ARB);

    const res = await request(app)
      .get("/api/notificaciones")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(res.body[0].leida).toBe(false);
    expect(notificaciones.listarPorEmpleado).toHaveBeenCalledWith(9);
  });

  it("un usuario sin ficha de empleado recibe un conjunto vacío, no un 403", async () => {
    const token = entrar(ADM);

    const res = await request(app)
      .get("/api/notificaciones")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
    expect(notificaciones.listarPorEmpleado).not.toHaveBeenCalled();
  });

  it("responde 500 con el mensaje interno cuando el modelo falla", async () => {
    notificaciones.listarPorEmpleado.mockRejectedValue(new Error("db caída"));
    const token = entrar(ARB);

    const res = await request(app)
      .get("/api/notificaciones")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: "Error interno del servidor" });
  });
});

describe("GET /api/notificaciones/no-leidas", () => {
  it("devuelve el contador del badge", async () => {
    notificaciones.contarNoLeidas.mockResolvedValue(3);
    const token = entrar(ARB);

    const res = await request(app)
      .get("/api/notificaciones/no-leidas")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ total: 3 });
    expect(notificaciones.contarNoLeidas).toHaveBeenCalledWith(9);
  });

  it("sin ficha de empleado el contador es 0", async () => {
    const token = entrar(ADM);

    const res = await request(app)
      .get("/api/notificaciones/no-leidas")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ total: 0 });
    expect(notificaciones.contarNoLeidas).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/notificaciones/:id/leida", () => {
  it("marca leída una notificación propia", async () => {
    notificaciones.marcarLeida.mockResolvedValue(aviso({ id: 5, leida: true }));
    const token = entrar(ARB);

    const res = await request(app)
      .patch("/api/notificaciones/5/leida")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.leida).toBe(true);
    expect(notificaciones.marcarLeida).toHaveBeenCalledWith({ id: 5, idEmpleado: 9 });
  });

  it("responde 400 con un id que no es un entero positivo", async () => {
    const token = entrar(ARB);

    for (const id of ["abc", "0", "-3"]) {
      const res = await request(app)
        .patch(`/api/notificaciones/${id}/leida`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
    }
    expect(notificaciones.marcarLeida).not.toHaveBeenCalled();
  });

  it("responde 404 cuando la notificación no existe o es de otro empleado", async () => {
    notificaciones.marcarLeida.mockResolvedValue(undefined);
    const token = entrar(ARB);

    const res = await request(app)
      .patch("/api/notificaciones/77/leida")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: "Notificación no encontrada" });
  });
});

describe("alcance de la consulta", () => {
  it("usa id_empleado y no el id de usuario cuando difieren", async () => {
    notificaciones.marcarTodasLeidas.mockResolvedValue(2);
    const token = entrar(GER);

    await request(app).get("/api/notificaciones").set("Authorization", `Bearer ${token}`);
    await request(app)
      .get("/api/notificaciones/no-leidas")
      .set("Authorization", `Bearer ${token}`);
    await request(app)
      .patch("/api/notificaciones/leidas")
      .set("Authorization", `Bearer ${token}`);

    expect(notificaciones.listarPorEmpleado).toHaveBeenCalledWith(77);
    expect(notificaciones.contarNoLeidas).toHaveBeenCalledWith(77);
    expect(notificaciones.marcarTodasLeidas).toHaveBeenCalledWith(77);
  });

  it("sin ficha de empleado, marcar todas responde 0 sin tocar el modelo", async () => {
    const token = entrar(ADM);

    const res = await request(app)
      .patch("/api/notificaciones/leidas")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ actualizadas: 0 });
    expect(notificaciones.marcarTodasLeidas).not.toHaveBeenCalled();
  });

  it("sin ficha de empleado, marcar una responde 404 sin tocar el modelo", async () => {
    const token = entrar(ADM);

    const res = await request(app)
      .patch("/api/notificaciones/5/leida")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(notificaciones.marcarLeida).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/notificaciones/leidas", () => {
  it("marca todas las propias e informa cuántas cambió", async () => {
    notificaciones.marcarTodasLeidas.mockResolvedValue(4);
    const token = entrar(ARB);

    const res = await request(app)
      .patch("/api/notificaciones/leidas")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ actualizadas: 4 });
    expect(notificaciones.marcarTodasLeidas).toHaveBeenCalledWith(9);
  });
});
