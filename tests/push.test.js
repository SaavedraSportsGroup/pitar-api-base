import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app.js";

// Los modelos se sustituyen: se verifica el contrato HTTP de /api/push
// (códigos, mensajes, auth, validación y propiedad), no el SQL.
const { suscripciones, usuarios } = vi.hoisted(() => ({
  suscripciones: {
    listarPorEmpleado: vi.fn(),
    upsert: vi.fn(),
    eliminar: vi.fn(),
    eliminarPorEndpoint: vi.fn(),
  },
  usuarios: { getById: vi.fn(), getRoleCodes: vi.fn() },
}));

vi.mock("../models/pushSuscripcion.js", () => ({
  PushSuscripcionModel: suscripciones,
}));
vi.mock("../models/usuario.js", () => ({ UsuarioModel: usuarios }));

const ARB = { id: 5, username: "JHCÁ893", id_empleado: 9, activo: 1, roles: ["ARB"] };
const ADM = { id: 1, username: "admin", id_empleado: null, activo: 1, roles: ["ADM"] };
// Usuario distinto del empleado para detectar confusión entre id y id_empleado.
const GER = { id: 2, username: "GER", id_empleado: 77, activo: 1, roles: ["GER"] };

const VAPID = {
  VAPID_PUBLIC_KEY: "clave-publica-prueba",
  VAPID_PRIVATE_KEY: "clave-privada-prueba",
  VAPID_SUBJECT: "mailto:push@example.com",
};

const SUSCRIPCION = {
  endpoint: "https://fcm.googleapis.com/fcm/send/abc",
  keys: { p256dh: "p256dh-clave", auth: "auth-clave" },
};

const entrar = (usuario) => {
  usuarios.getById.mockResolvedValue(usuario);
  usuarios.getRoleCodes.mockResolvedValue(usuario.roles);
  return jwt.sign({ id: usuario.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
};

const conToken = (metodo, ruta, token) =>
  request(app)[metodo](ruta).set("Authorization", `Bearer ${token}`);

let envOriginal;

beforeEach(() => {
  vi.clearAllMocks();
  envOriginal = {
    VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY,
    VAPID_SUBJECT: process.env.VAPID_SUBJECT,
  };
  Object.assign(process.env, VAPID);
  suscripciones.listarPorEmpleado.mockResolvedValue([]);
  suscripciones.upsert.mockResolvedValue({ affectedRows: 1 });
  suscripciones.eliminar.mockResolvedValue(1);
});

afterEach(() => {
  Object.assign(process.env, envOriginal);
});

describe("auth de /api/push", () => {
  it("rechaza sin token en los cuatro endpoints", async () => {
    const casos = [
      request(app).get("/api/push/clave-publica"),
      request(app).get("/api/push/suscripciones"),
      request(app).post("/api/push/suscripciones").send(SUSCRIPCION),
      request(app).delete("/api/push/suscripciones").send({ endpoint: SUSCRIPCION.endpoint }),
    ];

    for (const res of await Promise.all(casos)) {
      expect(res.status).toBe(401);
      expect(res.body.authenticated).toBe(false);
    }
    expect(suscripciones.upsert).not.toHaveBeenCalled();
    expect(suscripciones.eliminar).not.toHaveBeenCalled();
  });
});

describe("GET /api/push/suscripciones", () => {
  it("informa suscrito y los endpoints cuando el empleado tiene filas", async () => {
    const token = entrar(ARB);
    suscripciones.listarPorEmpleado.mockResolvedValue([
      { endpoint: SUSCRIPCION.endpoint },
      { endpoint: "https://fcm.googleapis.com/fcm/send/otro" },
    ]);

    const res = await conToken("get", "/api/push/suscripciones", token);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      suscrito: true,
      endpoints: [SUSCRIPCION.endpoint, "https://fcm.googleapis.com/fcm/send/otro"],
    });
    expect(suscripciones.listarPorEmpleado).toHaveBeenCalledWith(ARB.id_empleado);
  });

  it("informa no suscrito cuando el empleado no tiene filas", async () => {
    const token = entrar(ARB);
    suscripciones.listarPorEmpleado.mockResolvedValue([]);

    const res = await conToken("get", "/api/push/suscripciones", token);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ suscrito: false, endpoints: [] });
  });

  it("un usuario sin empleado asociado recibe suscrito false sin consultar el modelo", async () => {
    const token = entrar(ADM);

    const res = await conToken("get", "/api/push/suscripciones", token);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ suscrito: false, endpoints: [] });
    expect(suscripciones.listarPorEmpleado).not.toHaveBeenCalled();
  });

  it("responde 500 cuando el modelo falla", async () => {
    const token = entrar(ARB);
    suscripciones.listarPorEmpleado.mockRejectedValue(new Error("boom"));

    const res = await conToken("get", "/api/push/suscripciones", token);

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: "Error interno del servidor" });
  });
});

describe("GET /api/push/clave-publica", () => {
  it("devuelve la clave pública VAPID configurada", async () => {
    const token = entrar(ARB);

    const res = await conToken("get", "/api/push/clave-publica", token);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ publicKey: VAPID.VAPID_PUBLIC_KEY });
  });

  it("responde 503 si falta cualquiera de las tres variables VAPID", async () => {
    const token = entrar(ARB);

    for (const variable of Object.keys(VAPID)) {
      const respaldo = process.env[variable];
      delete process.env[variable];

      const res = await conToken("get", "/api/push/clave-publica", token);

      expect(res.status).toBe(503);
      expect(res.body).toEqual({
        message: "Las notificaciones push no están configuradas.",
      });
      process.env[variable] = respaldo;
    }
  });
});

describe("POST /api/push/suscripciones", () => {
  it("rechaza bodies inválidos sin tocar el modelo", async () => {
    const token = entrar(ARB);
    const invalidos = [
      {},
      { endpoint: "", keys: SUSCRIPCION.keys },
      { endpoint: "https://x", keys: {} },
      { endpoint: "https://x", keys: { p256dh: "k" } },
      { endpoint: "https://x", keys: { p256dh: "", auth: "a" } },
      { endpoint: 123, keys: SUSCRIPCION.keys },
    ];

    for (const body of invalidos) {
      const res = await conToken("post", "/api/push/suscripciones", token).send(body);

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: "Suscripción inválida." });
    }
    expect(suscripciones.upsert).not.toHaveBeenCalled();
  });

  it("solo acepta endpoints de servicios push conocidos (evita SSRF)", async () => {
    const token = entrar(ARB);
    const permitidos = [
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://jmt17.google.com/fcm/send/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://web.push.apple.com/abc",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
    ];

    for (const endpoint of permitidos) {
      const res = await conToken("post", "/api/push/suscripciones", token).send({
        endpoint,
        keys: SUSCRIPCION.keys,
      });
      expect(res.status, endpoint).toBe(201);
    }

    suscripciones.upsert.mockClear();
    const rechazados = [
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://127.0.0.1/push",
      "https://localhost/push",
      "https://169.254.169.254/latest/meta-data",
      "https://fcm.googleapis.com.evil.example/abc",
      "https://jmt17.google.com/otra-ruta",
      "https://evil.example/fcm/send/abc",
      "https://fcm.googleapis.com:8443/fcm/send/abc",
      "https://user:pass@fcm.googleapis.com/fcm/send/abc",
      "https://interno.example/push",
    ];

    for (const endpoint of rechazados) {
      const res = await conToken("post", "/api/push/suscripciones", token).send({
        endpoint,
        keys: SUSCRIPCION.keys,
      });
      expect(res.status, endpoint).toBe(400);
      expect(res.body, endpoint).toEqual({
        message: "Suscripción inválida.",
      });
    }
    expect(suscripciones.upsert).not.toHaveBeenCalled();
  });

  it("un usuario sin empleado asociado recibe 400", async () => {
    const token = entrar(ADM);

    const res = await conToken("post", "/api/push/suscripciones", token).send(
      SUSCRIPCION,
    );

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: "El usuario no tiene empleado asociado." });
    expect(suscripciones.upsert).not.toHaveBeenCalled();
  });

  it("registra la suscripción con el id_empleado de la sesión y responde 201", async () => {
    const token = entrar(GER);

    const res = await conToken("post", "/api/push/suscripciones", token).send(
      SUSCRIPCION,
    );

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ message: "Suscripción registrada." });
    expect(suscripciones.upsert).toHaveBeenCalledTimes(1);
    expect(suscripciones.upsert).toHaveBeenCalledWith({
      idEmpleado: 77,
      endpoint: SUSCRIPCION.endpoint,
      p256dh: SUSCRIPCION.keys.p256dh,
      auth: SUSCRIPCION.keys.auth,
    });
  });

  it("acepta también la cookie authToken", async () => {
    const token = entrar(ARB);

    const res = await request(app)
      .post("/api/push/suscripciones")
      .set("Cookie", [`authToken=${token}`])
      .send(SUSCRIPCION);

    expect(res.status).toBe(201);
    expect(suscripciones.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ idEmpleado: 9 }),
    );
  });
});

describe("DELETE /api/push/suscripciones", () => {
  it("rechaza un body sin endpoint", async () => {
    const token = entrar(ARB);

    for (const body of [{}, { endpoint: "" }, { endpoint: 42 }]) {
      const res = await conToken("delete", "/api/push/suscripciones", token).send(body);

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: "Suscripción inválida." });
    }
    expect(suscripciones.eliminar).not.toHaveBeenCalled();
  });

  it("borra sólo con el id_empleado de la sesión y responde 200 idempotente", async () => {
    suscripciones.eliminar.mockResolvedValue(0);
    const token = entrar(GER);

    const res = await conToken("delete", "/api/push/suscripciones", token).send({
      endpoint: SUSCRIPCION.endpoint,
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: "Suscripción eliminada." });
    expect(suscripciones.eliminar).toHaveBeenCalledWith({
      endpoint: SUSCRIPCION.endpoint,
      idEmpleado: 77,
    });
  });

  it("un usuario sin empleado no puede borrar filas y recibe 200 idempotente", async () => {
    const token = entrar(ADM);

    const res = await conToken("delete", "/api/push/suscripciones", token).send({
      endpoint: SUSCRIPCION.endpoint,
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: "Suscripción eliminada." });
    expect(suscripciones.eliminar).not.toHaveBeenCalled();
  });

  it("responde 500 cuando el modelo falla", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    suscripciones.eliminar.mockRejectedValue(new Error("db caída"));
    const token = entrar(ARB);

    const res = await conToken("delete", "/api/push/suscripciones", token).send({
      endpoint: SUSCRIPCION.endpoint,
    });

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: "Error interno del servidor" });
  });
});
