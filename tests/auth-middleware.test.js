import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app.js";

// El AuthMiddleware es la puerta de toda la API: se ejercita de verdad (JWT
// firmado con el secreto de prueba) y sólo se sustituye la consulta de usuario.
const { usuarios, notificaciones } = vi.hoisted(() => ({
  usuarios: { getById: vi.fn(), getRoleCodes: vi.fn() },
  notificaciones: { contarNoLeidas: vi.fn() },
}));

vi.mock("../models/usuario.js", () => ({ UsuarioModel: usuarios }));
vi.mock("../models/notificacion.js", () => ({ NotificacionModel: notificaciones }));

const ACTIVO = { id: 9, username: "JHCÁ893", id_empleado: 9, activo: 1 };

const firmar = (payload, opciones = { expiresIn: "1h" }) =>
  jwt.sign(payload, process.env.JWT_SECRET, opciones);

// /api/notificaciones/no-leidas es la ruta más liviana que pasa por la puerta.
const pedir = (token) =>
  request(app)
    .get("/api/notificaciones/no-leidas")
    .set("Authorization", `Bearer ${token}`);

beforeEach(() => {
  vi.clearAllMocks();
  usuarios.getById.mockResolvedValue(ACTIVO);
  usuarios.getRoleCodes.mockResolvedValue(["ARB"]);
  notificaciones.contarNoLeidas.mockResolvedValue(0);
});

describe("AuthMiddleware", () => {
  it("deja pasar un token válido de un usuario activo", async () => {
    const res = await pedir(firmar({ id: 9 }));

    expect(res.status).toBe(200);
    expect(usuarios.getById).toHaveBeenCalledWith(9);
  });

  it("rechaza una petición sin token", async () => {
    const res = await request(app).get("/api/notificaciones/no-leidas");

    expect(res.status).toBe(401);
    expect(res.body.authenticated).toBe(false);
  });

  it("rechaza un token firmado con otro secreto", async () => {
    const res = await pedir(jwt.sign({ id: 9 }, "otro-secreto", { expiresIn: "1h" }));

    expect(res.status).toBe(401);
    expect(usuarios.getById).not.toHaveBeenCalled();
  });

  it("rechaza un token expirado", async () => {
    const res = await pedir(firmar({ id: 9 }, { expiresIn: "-1h" }));

    expect(res.status).toBe(401);
  });

  it("rechaza a un usuario que ya no existe", async () => {
    usuarios.getById.mockResolvedValue(undefined);

    const res = await pedir(firmar({ id: 9 }));

    expect(res.status).toBe(401);
  });

  it("rechaza a un usuario inactivo", async () => {
    usuarios.getById.mockResolvedValue({ ...ACTIVO, activo: 0 });

    const res = await pedir(firmar({ id: 9 }));

    expect(res.status).toBe(401);
    expect(res.body.message).toBe("Usuario no activo");
  });
});
