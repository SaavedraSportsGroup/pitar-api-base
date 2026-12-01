import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app.js";

// Validación de los catálogos en el expediente del empleado. Los modelos se
// sustituyen: se verifica el contrato HTTP (400 con mensaje en español, 200 con
// un id válido) y el objeto que recibe el modelo, no el SQL.
const { empleados, ubicacion, usuarios } = vi.hoisted(() => ({
  empleados: {
    getById: vi.fn(),
    updateEmpleado: vi.fn(),
    updateEmpleadoFinanciero: vi.fn(),
  },
  ubicacion: {
    existeMunicipio: vi.fn(),
    existeBanco: vi.fn(),
  },
  usuarios: { getById: vi.fn(), getRoleCodes: vi.fn() },
}));

vi.mock("../models/empleado.js", () => ({
  EmpleadoModel: empleados,
  TIPOS_ANEXO: ["DNI", "RUT", "CCB"],
}));
vi.mock("../models/ubicacion.js", () => ({ UbicacionModel: ubicacion }));
vi.mock("../models/usuario.js", () => ({ UsuarioModel: usuarios }));

const ADM = { id: 1, username: "admin", id_empleado: null, activo: 1, roles: ["ADM"] };
const ACTUALIZADO = { message: "Información básica actualizada exitosamente", rows: { affectedRows: 1 } };

const entrar = () => {
  usuarios.getById.mockResolvedValue(ADM);
  usuarios.getRoleCodes.mockResolvedValue(ADM.roles);
  return jwt.sign({ id: ADM.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
};

const editarBase = (token, body) =>
  request(app)
    .patch("/api/empleados/5")
    .set("Authorization", `Bearer ${token}`)
    .send(body);

const editarFinanciero = (token, body) =>
  request(app)
    .patch("/api/empleados/5/financiero")
    .set("Authorization", `Bearer ${token}`)
    .send(body);

beforeEach(() => {
  vi.clearAllMocks();
  ubicacion.existeMunicipio.mockResolvedValue(true);
  ubicacion.existeBanco.mockResolvedValue(true);
  empleados.updateEmpleado.mockResolvedValue(ACTUALIZADO);
  empleados.updateEmpleadoFinanciero.mockResolvedValue({
    message: "Información financiera actualizada exitosamente",
    rows: { affectedRows: 1 },
  });
});

describe("PATCH /api/empleados/:id con id_municipio", () => {
  it("acepta un municipio existente y lo envía al modelo como entero", async () => {
    const token = entrar();

    const res = await editarBase(token, { id_municipio: "3" });

    expect(res.status).toBe(200);
    expect(ubicacion.existeMunicipio).toHaveBeenCalledWith(3);
    expect(empleados.updateEmpleado).toHaveBeenCalledWith(
      "5",
      expect.objectContaining({ id_municipio: 3 }),
    );
  });

  it("fuerza pais a Colombia ignorando el valor recibido", async () => {
    const token = entrar();

    const res = await editarBase(token, { pais: "Perú" });

    expect(res.status).toBe(200);
    expect(empleados.updateEmpleado).toHaveBeenCalledWith(
      "5",
      expect.objectContaining({ pais: "Colombia" }),
    );
  });

  it.each([["abc"], ["0"], ["-2"], ["1.5"], ["3abc"]])(
    "rechaza %s con 400 antes de tocar la base",
    async (invalido) => {
      const token = entrar();

      const res = await editarBase(token, { id_municipio: invalido });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        message: "El municipio debe ser un número entero positivo",
      });
      expect(empleados.updateEmpleado).not.toHaveBeenCalled();
    },
  );

  it("rechaza un municipio inexistente con 400 sin actualizar", async () => {
    ubicacion.existeMunicipio.mockResolvedValue(false);
    const token = entrar();

    const res = await editarBase(token, { id_municipio: 999999 });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      message: "El municipio seleccionado no existe",
    });
    expect(empleados.updateEmpleado).not.toHaveBeenCalled();
  });

  it("acepta null para limpiar el municipio", async () => {
    const token = entrar();

    const res = await editarBase(token, { id_municipio: null });

    expect(res.status).toBe(200);
    expect(ubicacion.existeMunicipio).not.toHaveBeenCalled();
    expect(empleados.updateEmpleado).toHaveBeenCalledWith(
      "5",
      expect.objectContaining({ id_municipio: null }),
    );
  });

  it("acepta el campo vacío del formulario como limpiar", async () => {
    const token = entrar();

    const res = await editarBase(token, { id_municipio: "" });

    expect(res.status).toBe(200);
    expect(empleados.updateEmpleado).toHaveBeenCalledWith(
      "5",
      expect.objectContaining({ id_municipio: null }),
    );
  });

  it("no toca id_municipio cuando el campo no viene", async () => {
    const token = entrar();

    const res = await editarBase(token, { telefono: "3001234567" });

    expect(res.status).toBe(200);
    const [, enviado] = empleados.updateEmpleado.mock.calls[0];
    expect("id_municipio" in enviado).toBe(false);
  });
});

describe("PATCH /api/empleados/:id/financiero con id_banco", () => {
  it("acepta un banco existente y lo envía al modelo como entero", async () => {
    const token = entrar();

    const res = await editarFinanciero(token, { id_banco: "7" });

    expect(res.status).toBe(200);
    expect(ubicacion.existeBanco).toHaveBeenCalledWith(7);
    expect(empleados.updateEmpleadoFinanciero).toHaveBeenCalledWith(
      "5",
      expect.objectContaining({ id_banco: 7 }),
    );
  });

  it.each([["abc"], ["0"], ["-2"], ["1.5"]])(
    "rechaza %s con 400 antes de tocar la base",
    async (invalido) => {
      const token = entrar();

      const res = await editarFinanciero(token, { id_banco: invalido });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        message: "El banco debe ser un número entero positivo",
      });
      expect(empleados.updateEmpleadoFinanciero).not.toHaveBeenCalled();
    },
  );

  it("rechaza un banco inexistente con 400 sin actualizar", async () => {
    ubicacion.existeBanco.mockResolvedValue(false);
    const token = entrar();

    const res = await editarFinanciero(token, { id_banco: 4242 });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: "El banco seleccionado no existe" });
    expect(empleados.updateEmpleadoFinanciero).not.toHaveBeenCalled();
  });

  it("acepta null para limpiar el banco", async () => {
    const token = entrar();

    const res = await editarFinanciero(token, { id_banco: null });

    expect(res.status).toBe(200);
    expect(ubicacion.existeBanco).not.toHaveBeenCalled();
    expect(empleados.updateEmpleadoFinanciero).toHaveBeenCalledWith(
      "5",
      expect.objectContaining({ id_banco: null }),
    );
  });

  it("no toca id_banco cuando el campo no viene", async () => {
    const token = entrar();

    const res = await editarFinanciero(token, { numero_cuenta: "000123" });

    expect(res.status).toBe(200);
    const [, enviado] = empleados.updateEmpleadoFinanciero.mock.calls[0];
    expect("id_banco" in enviado).toBe(false);
  });
});
