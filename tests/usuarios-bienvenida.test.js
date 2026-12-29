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
