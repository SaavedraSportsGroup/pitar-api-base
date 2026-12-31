import { describe, it, expect, vi, beforeEach } from "vitest";

// El rol ADM no se asigna: sólo existe un ADM y es la cuenta ADMIN, que no se
// administra desde el módulo Usuarios. La API lo rechaza aunque el cliente
// mande el código.

const usuarioModel = vi.hoisted(() => ({
  getById: vi.fn(),
  getRoleCodes: vi.fn(),
  esCuentaAdmin: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
}));
const mail = vi.hoisted(() => ({ sendWelcomeEmail: vi.fn() }));

vi.mock("../models/usuario.js", () => ({ UsuarioModel: usuarioModel }));
vi.mock("../config/mail.js", () => mail);

import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app.js";

const ADM = { id: 9, username: "GERENTE", id_empleado: null, activo: 1, roles: ["ADM"] };

const entrar = () => {
  usuarioModel.getById.mockResolvedValue(ADM);
  usuarioModel.getRoleCodes.mockResolvedValue(ADM.roles);
  return jwt.sign({ id: ADM.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
};

const alta = {
  nombres: "Ana María",
  apellidos: "Pérez Gil",
  tipoDocumento: "CC",
  documento: "1020304050",
  email: "ana@ejemplo.test",
  roles: ["ADM"],
};

beforeEach(() => {
  vi.clearAllMocks();
  usuarioModel.esCuentaAdmin.mockResolvedValue(false);
  usuarioModel.create.mockResolvedValue({
    username: "ANPE123",
    email: alta.email,
    temporaryPassword: "Temporal1",
    message: "Usuario creado",
  });
  mail.sendWelcomeEmail.mockResolvedValue({});
});

describe("rol ADM fuera del listado asignable", () => {
  it("POST /api/usuarios con roles ADM responde 400 y no crea el usuario", async () => {
    const token = entrar();

    const res = await request(app)
      .post("/api/usuarios")
      .set("Authorization", `Bearer ${token}`)
      .send(alta);

    expect(res.status).toBe(400);
    expect(res.body.message).toBe(
      "Rol inválido. Valores permitidos: GER, SUP, ARB, CNT, REV",
    );
    expect(usuarioModel.create).not.toHaveBeenCalled();
  });

  it("PUT /api/usuarios/:id con roles ADM responde 400 y no guarda", async () => {
    const token = entrar();

    const res = await request(app)
      .put("/api/usuarios/5")
      .set("Authorization", `Bearer ${token}`)
      .send({ email: "x@y.test", activo: 1, roles: ["ARB", "ADM"] });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe("El rol ADM no se puede asignar.");
    expect(usuarioModel.update).not.toHaveBeenCalled();
  });

  it("el resto de roles sigue asignándose", async () => {
    usuarioModel.create.mockResolvedValue({
      username: "ANPE123",
      email: alta.email,
      temporaryPassword: "Temporal1",
      message: "Usuario creado",
    });
    const token = entrar();

    const res = await request(app)
      .post("/api/usuarios")
      .set("Authorization", `Bearer ${token}`)
      .send({ ...alta, roles: ["GER"] });

    expect(res.status).toBe(200);
    expect(usuarioModel.create).toHaveBeenCalledTimes(1);
  });
});
