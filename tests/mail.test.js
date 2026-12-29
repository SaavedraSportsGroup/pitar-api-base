// config/mail.js was the only module the suite never executed: every test that
// touched it replaced it with a double. These tests mock the library instead
// (nodemailer) and run the real module, so the config parsing and the
// never-throw contract are exercised for real.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const nodemailer = vi.hoisted(() => ({
  createTransport: vi.fn(),
}));

vi.mock("nodemailer", () => ({ default: nodemailer }));

import {
  sendWelcomeEmail,
  sendDesignacionEmail,
  sendResetPasswordEmail,
} from "../config/mail.js";

const ENV = [
  "MAIL_HOST",
  "MAIL_USER",
  "MAIL_PASS",
  "MAIL_PORT",
  "MAIL_SECURE",
  "MAIL_FROM",
];

let originales;
let sendMail;

beforeEach(() => {
  originales = Object.fromEntries(ENV.map((clave) => [clave, process.env[clave]]));
  sendMail = vi.fn().mockResolvedValue({ messageId: "abc123" });
  nodemailer.createTransport.mockReset();
  nodemailer.createTransport.mockReturnValue({ sendMail });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  for (const clave of ENV) {
    if (originales[clave] === undefined) delete process.env[clave];
    else process.env[clave] = originales[clave];
  }
  vi.restoreAllMocks();
});

const configurarSmtp = () => {
  process.env.MAIL_HOST = "smtp.ejemplo.test";
  process.env.MAIL_USER = "no-reply@ejemplo.test";
  process.env.MAIL_PASS = "secreto";
  process.env.MAIL_PORT = "2525";
  process.env.MAIL_SECURE = "true";
  process.env.MAIL_FROM = "PITAR <no-reply@ejemplo.test>";
};

const sinSmtp = () => {
  process.env.MAIL_HOST = "";
  process.env.MAIL_USER = "";
};

describe("mail: sin SMTP configurado no envía y no rompe", () => {
  it("los tres remitentes devuelven null y avisan, sin crear transporte", async () => {
    sinSmtp();

    const bienvenida = await sendWelcomeEmail({
      to: "arbitro@ejemplo.test",
      nombre: "Ana Pérez",
      username: "ARB001",
      password: "Temporal1",
    });
    const designacion = await sendDesignacionEmail({
      to: "arbitro@ejemplo.test",
      nombre: "Ana",
      codigoPartido: "MAYM01",
      funcion: "R1",
      fecha: "2026-12-01",
      hora: "07:00",
      lugar: "Coliseo",
      equipos: "A vs B",
    });
    const reset = await sendResetPasswordEmail({
      to: "arbitro@ejemplo.test",
      username: "ARB001",
      link: "https://pitar.test/reset/abc",
    });

    expect([bienvenida, designacion, reset]).toEqual([null, null, null]);
    expect(nodemailer.createTransport).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledTimes(3);
  });
});

describe("mail: con SMTP configurado", () => {
  it("crea el transporte con los valores del entorno y usa MAIL_FROM", async () => {
    configurarSmtp();

    const info = await sendWelcomeEmail({
      to: "arbitro@ejemplo.test",
      nombre: "Ana Pérez",
      username: "ARB001",
      password: "Temporal1",
    });

    expect(nodemailer.createTransport).toHaveBeenCalledWith({
      host: "smtp.ejemplo.test",
      port: 2525,
      secure: true,
      auth: { user: "no-reply@ejemplo.test", pass: "secreto" },
    });
    expect(info).toEqual({ messageId: "abc123" });
    expect(sendMail).toHaveBeenCalledTimes(1);

    const correo = sendMail.mock.calls[0][0];
    expect(correo.from).toBe("PITAR <no-reply@ejemplo.test>");
    expect(correo.to).toBe("arbitro@ejemplo.test");
    // Lo que un usuario no puede perder: su usuario y la clave temporal.
    expect(correo.html).toContain("ARB001");
    expect(correo.html).toContain("Temporal1");
    // El saludo usa el nombre del empleado (como la plantilla de designación) y no el usuario.
    expect(correo.html).toContain("<p>Hola Ana Pérez,</p>");
    expect(correo.html).not.toContain("Hola ARB001");
    // Credenciales en lista, con el mismo formato que la designación.
    expect(correo.html).toMatch(/<li><strong>Usuario:<\/strong> ARB001<\/li>/);
    expect(correo.html).toMatch(/<li><strong>Contraseña temporal:<\/strong> Temporal1<\/li>/);
  });

  it("sin MAIL_FROM el remitente es MAIL_USER y el puerto cae en 587", async () => {
    configurarSmtp();
    delete process.env.MAIL_FROM;
    delete process.env.MAIL_PORT;
    delete process.env.MAIL_SECURE;

    await sendResetPasswordEmail({
      to: "arbitro@ejemplo.test",
      username: "ARB001",
      link: "https://pitar.test/reset/abc",
    });

    expect(nodemailer.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        port: 587,
        secure: false,
        auth: { user: "no-reply@ejemplo.test", pass: "secreto" },
      }),
    );
    const correo = sendMail.mock.calls[0][0];
    expect(correo.from).toBe("no-reply@ejemplo.test");
    expect(correo.html).toContain("https://pitar.test/reset/abc");
  });

  it("la designación lleva código, función, fecha, hora, lugar y equipos", async () => {
    configurarSmtp();

    await sendDesignacionEmail({
      to: "arbitro@ejemplo.test",
      nombre: "Ana Pérez",
      codigoPartido: "MAYM01",
      funcion: "R1",
      fecha: "2026-12-01",
      hora: "07:00",
      lugar: "Coliseo Municipal",
      equipos: "Tigres vs Leones",
    });

    const correo = sendMail.mock.calls[0][0];
    expect(correo.subject).toContain("MAYM01");
    for (const dato of [
      "Ana Pérez",
      "R1",
      "2026-12-01",
      "07:00",
      "Coliseo Municipal",
      "Tigres vs Leones",
    ]) {
      expect(correo.html).toContain(dato);
    }
  });
});

describe("mail: el envío nunca interrumpe la operación", () => {
  it("si el SMTP falla, el remitente resuelve null y registra el error", async () => {
    configurarSmtp();
    sendMail.mockRejectedValue(new Error("Connection timeout"));

    const info = await sendWelcomeEmail({
      to: "arbitro@ejemplo.test",
      nombre: "Ana Pérez",
      username: "ARB001",
      password: "Temporal1",
    });

    expect(info).toBeNull();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("arbitro@ejemplo.test"),
      "Connection timeout",
    );
  });

  it("un rechazo no deja promesas sueltas en designación ni en reset", async () => {
    configurarSmtp();
    sendMail.mockRejectedValue(new Error("ECONNREFUSED"));

    await expect(
      sendDesignacionEmail({
        to: "arbitro@ejemplo.test",
        nombre: "Ana",
        codigoPartido: "MAYM01",
        funcion: "R1",
        fecha: "2026-12-01",
        hora: "07:00",
        lugar: "Coliseo",
        equipos: "A vs B",
      }),
    ).resolves.toBeNull();
    await expect(
      sendResetPasswordEmail({
        to: "arbitro@ejemplo.test",
        username: "ARB001",
        link: "https://pitar.test/reset/abc",
      }),
    ).resolves.toBeNull();
    expect(console.error).toHaveBeenCalledTimes(2);
  });
});
