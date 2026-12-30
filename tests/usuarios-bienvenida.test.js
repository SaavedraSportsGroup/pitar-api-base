import { describe, it, expect, vi, beforeEach } from "vitest";

const usuarioModel = vi.hoisted(() => ({ create: vi.fn() }));
const mail = vi.hoisted(() => ({ sendWelcomeEmail: vi.fn() }));

vi.mock("../models/usuario.js", () => ({ UsuarioModel: usuarioModel }));
vi.mock("../config/mail.js", () => mail);

import { UsuarioController } from "../controllers/usuariosC.js";

const respuesta = () => {
  const res = { statusCode: 200, body: null };
  res.status = (codigo) => {
    res.statusCode = codigo;
    return res;
  };
  res.json = (body) => {
    res.body = body;
    return res;
  };
  return res;
};

beforeEach(() => {
  vi.clearAllMocks();
  usuarioModel.create.mockResolvedValue({
    username: "JUPE123",
    email: "juan@ejemplo.test",
    temporaryPassword: "Temporal1",
    message: "Usuario creado",
  });
  mail.sendWelcomeEmail.mockResolvedValue({});
});

describe("alta de usuario: correo de bienvenida", () => {
  it("saluda con el nombre completo del empleado y no con el nombre de usuario", async () => {
    const res = respuesta();

    await UsuarioController.create(
      {
        body: {
          nombres: "Juan",
          apellidos: "Pérez",
          tipoDocumento: "CC",
          documento: "123",
          email: "juan@ejemplo.test",
          roles: ["ARB"],
          nivel: { categoria: "N", rango: "A" },
        },
      },
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(mail.sendWelcomeEmail).toHaveBeenCalledWith({
      to: "juan@ejemplo.test",
      nombre: "Juan Pérez",
      username: "JUPE123",
      password: "Temporal1",
    });
  });
});

describe("alta de usuario: nivel-rango del árbitro", () => {
  const base = {
    nombres: "Juan",
    apellidos: "Pérez",
    tipoDocumento: "CC",
    documento: "123",
    email: "juan@ejemplo.test",
  };

  it("exige nivel-rango cuando el alta incluye el rol ARB", async () => {
    const res = respuesta();

    await UsuarioController.create(
      { body: { ...base, roles: ["ARB"] } },
      res,
    );

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      message: "El nivel-rango es obligatorio para árbitros",
    });
    expect(usuarioModel.create).not.toHaveBeenCalled();
  });

  it("rechaza un combo de nivel inexistente (D-A)", async () => {
    const res = respuesta();

    await UsuarioController.create(
      { body: { ...base, roles: ["ARB"], nivel: { categoria: "D", rango: "A" } } },
      res,
    );

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ message: "Nivel-rango inválido" });
    expect(usuarioModel.create).not.toHaveBeenCalled();
  });

  it("pasa el nivel normalizado al modelo cuando el usuario es árbitro", async () => {
    const res = respuesta();

    await UsuarioController.create(
      { body: { ...base, roles: ["ARB"], nivel: { categoria: "d", rango: "d1" } } },
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(usuarioModel.create.mock.calls[0].slice(6)).toEqual([
      { categoria: "D", rango: "D1" },
      null,
    ]);
  });

  it("no pide ni escribe nivel cuando el alta no tiene rol ARB (S7)", async () => {
    const res = respuesta();

    await UsuarioController.create(
      {
        body: {
          ...base,
          roles: ["ADM"],
          nivel: { categoria: "N", rango: "A" },
        },
      },
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(usuarioModel.create.mock.calls[0].slice(6)).toEqual([null, null]);
  });
});

describe("alta de usuario: documento duplicado", () => {
  it("responde 409 y no 500 cuando la BD rechaza por ER_DUP_ENTRY", async () => {
    usuarioModel.create.mockRejectedValue(
      Object.assign(new Error("Duplicate entry '123' for key 'documento'"), {
        errno: 1062,
        code: "ER_DUP_ENTRY",
      }),
    );
    const res = respuesta();

    await UsuarioController.create(
      {
        body: {
          nombres: "Juan",
          apellidos: "Pérez",
          tipoDocumento: "CC",
          documento: "123",
          email: "juan@ejemplo.test",
          roles: ["ADM"],
        },
      },
      res,
    );

    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({ message: "El documento ya existe." });
  });
});
