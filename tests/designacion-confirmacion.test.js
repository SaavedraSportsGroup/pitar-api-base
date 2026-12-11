import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app.js";

// Se sustituyen los modelos: la suite verifica el contrato del endpoint de
// confirmación (validaciones, permisos por rol y dueño, idempotencia y fan-out
// de la notificación), no el SQL.
const { designaciones, notificaciones, usuarios } = vi.hoisted(() => ({
  designaciones: {
    getById: vi.fn(),
    setConfirmacion: vi.fn(),
    datosPartido: vi.fn(),
  },
  notificaciones: { create: vi.fn() },
  usuarios: {
    getById: vi.fn(),
    getRoleCodes: vi.fn(),
    getEmpleadoIdsPorRoles: vi.fn(),
  },
}));

vi.mock("../models/designacion.js", () => ({ DesignacionModel: designaciones }));
vi.mock("../models/notificacion.js", () => ({ NotificacionModel: notificaciones }));
vi.mock("../models/usuario.js", () => ({ UsuarioModel: usuarios }));

// El árbitro designado (id_empleado 9) y un administrador sin ficha de empleado.
const ARB = { id: 5, username: "JHCÁ893", id_empleado: 9, activo: 1, roles: ["ARB"] };
const ARB_AJENO = { id: 6, username: "OTRO111", id_empleado: 11, activo: 1, roles: ["ARB"] };
const ADM = { id: 1, username: "admin", id_empleado: null, activo: 1, roles: ["ADM"] };

const PARTIDO = {
  fecha: "2026-12-05",
  hora: "08:00:00",
  lugar: "Coliseo El Salitre",
  equipo_1: "Bogotá A",
  equipo_2: "Valle C",
};

const FILA = {
  id: 44,
  id_campeonato: 26,
  codigo_partido: "MAYM42",
  id_funcion: 1,
  funcion_codigo: "R1",
  funcion_nombre: "Primer árbitro",
  id_arbitro_des: 9,
  des_codigo: "JHCÁ893",
  des_nombre: "Jhon Fredy Cárdenas Pérez",
  des_email: "jhon@example.com",
  id_arbitro_act: null,
  act_codigo: null,
  act_nombre: null,
  estado_confirmacion: "Pendiente",
};

const CONFIRMADA = { ...FILA, estado_confirmacion: "Confirmado" };

const entrar = (usuario = ARB) => {
  usuarios.getById.mockResolvedValue(usuario);
  usuarios.getRoleCodes.mockResolvedValue(usuario.roles);
  return jwt.sign({ id: usuario.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
};

// La notificación se dispara sin esperar la respuesta. Todas sus esperas son
// promesas ya resueltas, así que un solo giro de macrotarea las alcanza.
const esperarDisparo = () => new Promise((resolve) => setImmediate(resolve));

const confirmar = (token, id, body) =>
  request(app)
    .patch(`/api/designaciones/${id}/confirmacion`)
    .set("Authorization", `Bearer ${token}`)
    .send(body);

beforeEach(() => {
  vi.clearAllMocks();
  designaciones.getById.mockResolvedValue(FILA);
  designaciones.setConfirmacion.mockResolvedValue(CONFIRMADA);
  designaciones.datosPartido.mockResolvedValue(PARTIDO);
  notificaciones.create.mockResolvedValue({ id: 1 });
  usuarios.getEmpleadoIdsPorRoles.mockResolvedValue([1]);
});

describe("PATCH /api/designaciones/:id/confirmacion — validación", () => {
  it("rechaza un id que no es entero positivo", async () => {
    const token = entrar();

    const res = await confirmar(token, "abc", { estado: "Confirmado" });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: "id de designación inválido" });
    expect(designaciones.getById).not.toHaveBeenCalled();
  });

  it("rechaza un estado fuera del catálogo", async () => {
    const token = entrar();

    const res = await confirmar(token, 44, { estado: "Confirmadísimo" });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      message: "estado de confirmación inválido (Confirmado o Pendiente)",
    });
    expect(designaciones.getById).not.toHaveBeenCalled();
  });

  it("responde 404 cuando la designación no existe", async () => {
    designaciones.getById.mockResolvedValue(undefined);
    const token = entrar();

    const res = await confirmar(token, 44, { estado: "Confirmado" });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: "Designación no encontrada" });
    expect(designaciones.setConfirmacion).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/designaciones/:id/confirmacion — permisos", () => {
  it("un ARB no puede confirmar la designación de otro", async () => {
    const token = entrar(ARB_AJENO);

    const res = await confirmar(token, 44, { estado: "Confirmado" });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      message: "No tiene permisos para realizar esta acción",
    });
    expect(designaciones.setConfirmacion).not.toHaveBeenCalled();
  });

  it("un ARB no puede devolver su designación a Pendiente", async () => {
    designaciones.getById.mockResolvedValue(CONFIRMADA);
    const token = entrar();

    const res = await confirmar(token, 44, { estado: "Pendiente" });

    expect(res.status).toBe(403);
    expect(designaciones.setConfirmacion).not.toHaveBeenCalled();
  });

  it("un ADM no puede confirmar en nombre del árbitro", async () => {
    const token = entrar(ADM);

    const res = await confirmar(token, 44, { estado: "Confirmado" });

    expect(res.status).toBe(403);
    expect(designaciones.setConfirmacion).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/designaciones/:id/confirmacion — transiciones", () => {
  it("el árbitro designado confirma y avisa a cada empleado ADM/GER", async () => {
    usuarios.getEmpleadoIdsPorRoles.mockResolvedValue([1, 7]);
    const token = entrar();

    const res = await confirmar(token, 44, { estado: "Confirmado" });
    await esperarDisparo();

    expect(res.status).toBe(200);
    expect(res.body).toEqual(CONFIRMADA);
    expect(designaciones.setConfirmacion).toHaveBeenCalledWith({
      id: 44,
      estado: "Confirmado",
    });
    expect(usuarios.getEmpleadoIdsPorRoles).toHaveBeenCalledWith(["ADM", "GER"]);
    expect(notificaciones.create).toHaveBeenCalledTimes(2);
    expect(notificaciones.create).toHaveBeenCalledWith({
      idEmpleado: 1,
      tipo: "designacion_confirmada",
      titulo: "Designación confirmada",
      mensaje:
        "Jhon Fredy Cárdenas Pérez confirmó el partido MAYM42 del 05/12/2026 como R1 (Primer árbitro).",
      idCampeonato: 26,
      codigoPartido: "MAYM42",
    });
    expect(notificaciones.create).toHaveBeenCalledWith(
      expect.objectContaining({ idEmpleado: 7 }),
    );
  });

  it("un fallo al notificar no cambia la respuesta", async () => {
    notificaciones.create.mockRejectedValue(new Error("tabla ausente"));
    const token = entrar();

    const res = await confirmar(token, 44, { estado: "Confirmado" });
    await esperarDisparo();

    expect(res.status).toBe(200);
    expect(res.body).toEqual(CONFIRMADA);
  });

  it("confirmar dos veces no vuelve a escribir ni a notificar", async () => {
    designaciones.getById.mockResolvedValue(CONFIRMADA);
    const token = entrar();

    const res = await confirmar(token, 44, { estado: "Confirmado" });
    await esperarDisparo();

    expect(res.status).toBe(200);
    expect(res.body).toEqual(CONFIRMADA);
    expect(designaciones.setConfirmacion).not.toHaveBeenCalled();
    expect(notificaciones.create).not.toHaveBeenCalled();
  });

  it("un ADM devuelve a Pendiente sin generar notificación", async () => {
    designaciones.getById.mockResolvedValue(CONFIRMADA);
    designaciones.setConfirmacion.mockResolvedValue(FILA);
    const token = entrar(ADM);

    const res = await confirmar(token, 44, { estado: "Pendiente" });
    await esperarDisparo();

    expect(res.status).toBe(200);
    expect(res.body).toEqual(FILA);
    expect(designaciones.setConfirmacion).toHaveBeenCalledWith({
      id: 44,
      estado: "Pendiente",
    });
    expect(notificaciones.create).not.toHaveBeenCalled();
  });
});
