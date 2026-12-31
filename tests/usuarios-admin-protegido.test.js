import { describe, it, expect, vi, beforeEach } from "vitest";

// La cuenta de administración (la única con rol ADM) no se expone en el
// listado/búsqueda de usuarios y la API rechaza modificarla o eliminarla,
// incluso para un ADM. El cambio de su propia contraseña sigue funcionando.

const { dbFake } = vi.hoisted(() => ({
  dbFake: { query: vi.fn(), execute: vi.fn() },
}));

const usuarioModel = vi.hoisted(() => ({
  getById: vi.fn(),
  getRoleCodes: vi.fn(),
  getAll: vi.fn(),
  esCuentaAdmin: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
  getUserCredentialsById: vi.fn(),
  verifyPassword: vi.fn(),
  updatePass: vi.fn(),
}));

vi.mock("../config/db.js", () => ({
  db: {
    pitar: { query: dbFake.query, execute: dbFake.execute },
    siscamp: { query: vi.fn(), execute: vi.fn() },
  },
}));
vi.mock("../models/usuario.js", () => ({ UsuarioModel: usuarioModel }));

import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app.js";
const { UsuarioModel } = await vi.importActual("../models/usuario.js");

const ADMIN = {
  id: 1,
  username: "ADMIN",
  id_empleado: null,
  activo: 1,
  roles: ["ADM"],
};
const OTRO_ADM = {
  id: 9,
  username: "OTROADM",
  id_empleado: 3,
  activo: 1,
  roles: ["ADM"],
};

const entrar = (quien) => {
  usuarioModel.getById.mockResolvedValue(quien);
  usuarioModel.getRoleCodes.mockResolvedValue(quien.roles);
  return jwt.sign({ id: quien.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
};

beforeEach(() => {
  vi.clearAllMocks();
  usuarioModel.esCuentaAdmin.mockResolvedValue(false);
});

describe("UsuarioModel.getAll: el listado excluye la cuenta con rol ADM", () => {
  it("sin búsqueda filtra por NOT EXISTS del rol ADM en v_usuarios_roles", async () => {
    dbFake.query.mockResolvedValue([[{ id: 2, username: "CARE891" }]]);

    await UsuarioModel.getAll();

    const [sql, params] = dbFake.query.mock.calls[0];
    expect(sql).toContain("FROM v_usuarios");
    expect(sql).toContain("NOT EXISTS");
    expect(sql).toMatch(/codigo_rol\s*=\s*'ADM'/);
    expect(sql).not.toMatch(/\bOR\b.*codigo_rol/i);
    expect(params).toEqual([]);
  });

  it("con búsqueda agrupa los LIKE entre paréntesis para que el ADM siga fuera", async () => {
    dbFake.query.mockResolvedValue([[]]);

    await UsuarioModel.getAll("ana");

    const [sql, params] = dbFake.query.mock.calls[0];
    expect(sql).toMatch(
      /NOT EXISTS[\s\S]*AND\s*\(\s*username LIKE \?\s+OR email LIKE \?\s+OR nombre LIKE \?\s*\)/i,
    );
    expect(params).toEqual(["%ana%", "%ana%", "%ana%"]);
  });

  it("esCuentaAdmin consulta v_usuarios_roles por el código ADM", async () => {
    dbFake.query.mockResolvedValue([[{ es_admin: 1 }]]);

    expect(await UsuarioModel.esCuentaAdmin(1)).toBe(true);
    const [sql, params] = dbFake.query.mock.calls[0];
    expect(sql).toContain("v_usuarios_roles");
    expect(sql).toMatch(/codigo_rol\s*=\s*'ADM'/);
    expect(params).toEqual([1]);

    dbFake.query.mockResolvedValue([[]]);
    expect(await UsuarioModel.esCuentaAdmin(2)).toBe(false);
  });
});

describe("la cuenta ADMIN no se puede controlar", () => {
  it("PUT /api/usuarios/:id sobre la cuenta ADM responde 403 sin guardar", async () => {
    usuarioModel.esCuentaAdmin.mockResolvedValue(true);
    const token = entrar(OTRO_ADM);

    const res = await request(app)
      .put("/api/usuarios/1")
      .set("Authorization", `Bearer ${token}`)
      .send({ email: "otro@ejemplo.test", activo: 1, roles: ["ARB"] });

    expect(res.status).toBe(403);
    expect(res.body.message).toBe("La cuenta ADMIN no se puede modificar.");
    expect(usuarioModel.update).not.toHaveBeenCalled();
  });

  it("DELETE /api/usuarios/:id sobre la cuenta ADM responde 403 sin borrar", async () => {
    usuarioModel.esCuentaAdmin.mockResolvedValue(true);
    const token = entrar(OTRO_ADM);

    const res = await request(app)
      .delete("/api/usuarios/1")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(403);
    expect(res.body.message).toBe("La cuenta ADMIN no se puede eliminar.");
    expect(usuarioModel.delete).not.toHaveBeenCalled();
  });

  it("otro ADM/GER no puede cambiar la contraseña de la cuenta ADMIN", async () => {
    usuarioModel.esCuentaAdmin.mockResolvedValue(true);
    const token = entrar(OTRO_ADM);

    const res = await request(app)
      .patch("/api/usuarios/pass/1")
      .set("Authorization", `Bearer ${token}`)
      .send({ password: "Nueva123" });

    expect(res.status).toBe(403);
    expect(res.body.message).toBe(
      "La cuenta ADMIN sólo puede cambiar su propia contraseña.",
    );
    expect(usuarioModel.updatePass).not.toHaveBeenCalled();
  });

  it("la propia cuenta ADMIN sí cambia su contraseña", async () => {
    usuarioModel.esCuentaAdmin.mockResolvedValue(true);
    usuarioModel.getUserCredentialsById.mockResolvedValue({ pass_hash: "hash" });
    usuarioModel.verifyPassword.mockResolvedValue(false);
    usuarioModel.updatePass.mockResolvedValue({ id: 1, message: "ok" });
    const token = entrar(ADMIN);

    const res = await request(app)
      .patch("/api/usuarios/pass/1")
      .set("Authorization", `Bearer ${token}`)
      .send({ password: "Nueva123" });

    expect(res.status).toBe(200);
    expect(usuarioModel.updatePass).toHaveBeenCalledWith("1", "Nueva123");
  });

  it("una cuenta normal sigue editándose sin cambios", async () => {
    usuarioModel.update.mockResolvedValue({ id: 5, email: "x@y.test" });
    const token = entrar(OTRO_ADM);

    const res = await request(app)
      .put("/api/usuarios/5")
      .set("Authorization", `Bearer ${token}`)
      .send({ email: "x@y.test", activo: 1, roles: ["ARB"] });

    expect(res.status).toBe(200);
    expect(usuarioModel.update).toHaveBeenCalledWith("5", "x@y.test", 1, ["ARB"]);
  });
});
