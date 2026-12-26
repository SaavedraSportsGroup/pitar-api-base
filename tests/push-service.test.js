import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Se sustituyen web-push y el modelo: se verifica el payload, el fan-out por
// suscripción, la limpieza en 404/410 y el contrato never-throw.
const { webpush, suscripciones } = vi.hoisted(() => ({
  webpush: { setVapidDetails: vi.fn(), sendNotification: vi.fn() },
  suscripciones: {
    listarPorEmpleado: vi.fn(),
    upsert: vi.fn(),
    eliminar: vi.fn(),
    eliminarPorEndpoint: vi.fn(),
  },
}));

vi.mock("web-push", () => ({
  setVapidDetails: webpush.setVapidDetails,
  sendNotification: webpush.sendNotification,
}));
vi.mock("../models/pushSuscripcion.js", () => ({
  PushSuscripcionModel: suscripciones,
}));

import { sendPushToEmployee, PUSH_CLICK_URL } from "../services/pushService.js";

const VAPID = {
  VAPID_PUBLIC_KEY: "clave-publica-prueba",
  VAPID_PRIVATE_KEY: "clave-privada-prueba",
  VAPID_SUBJECT: "mailto:push@example.com",
};

const NOTICACION = {
  idEmpleado: 9,
  id: 42,
  titulo: "Nueva designación",
  mensaje: "Te designaron como R1 (Primer árbitro) para el partido MAYM42.",
};

const SUB1 = {
  id: 1,
  id_empleado: 9,
  endpoint: "https://push.example.com/uno",
  p256dh: "p256dh-1",
  auth: "auth-1",
};
const SUB2 = {
  id: 2,
  id_empleado: 9,
  endpoint: "https://push.example.com/dos",
  p256dh: "p256dh-2",
  auth: "auth-2",
};

let envOriginal;

beforeEach(() => {
  vi.clearAllMocks();
  envOriginal = {
    VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY,
    VAPID_SUBJECT: process.env.VAPID_SUBJECT,
  };
  Object.assign(process.env, VAPID);
  suscripciones.listarPorEmpleado.mockResolvedValue([SUB1, SUB2]);
  suscripciones.eliminarPorEndpoint.mockResolvedValue(1);
  webpush.sendNotification.mockResolvedValue({ statusCode: 201 });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  Object.assign(process.env, envOriginal);
});

describe("sendPushToEmployee", () => {
  it("envía a cada suscripción del empleado con el payload de S2", async () => {
    await sendPushToEmployee(NOTICACION);

    expect(suscripciones.listarPorEmpleado).toHaveBeenCalledWith(9);
    expect(webpush.setVapidDetails).toHaveBeenCalledWith(
      VAPID.VAPID_SUBJECT,
      VAPID.VAPID_PUBLIC_KEY,
      VAPID.VAPID_PRIVATE_KEY,
    );
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
    const [destino, payload] = webpush.sendNotification.mock.calls[0];
    expect(destino).toEqual({
      endpoint: SUB1.endpoint,
      keys: { p256dh: SUB1.p256dh, auth: SUB1.auth },
    });
    expect(JSON.parse(payload)).toEqual({
      titulo: NOTICACION.titulo,
      mensaje: NOTICACION.mensaje,
      url: "/dashboard/mis-partidos",
      id: 42,
    });
    expect(PUSH_CLICK_URL).toBe("/dashboard/mis-partidos");
    expect(webpush.sendNotification.mock.calls[1][0].endpoint).toBe(SUB2.endpoint);
  });

  it("sin suscripciones no llama a web-push", async () => {
    suscripciones.listarPorEmpleado.mockResolvedValue([]);

    await sendPushToEmployee(NOTICACION);

    expect(webpush.sendNotification).not.toHaveBeenCalled();
    expect(webpush.setVapidDetails).not.toHaveBeenCalled();
  });

  it("elimina la suscripción cuando web-push responde 404 o 410", async () => {
    for (const statusCode of [404, 410]) {
      vi.clearAllMocks();
      suscripciones.listarPorEmpleado.mockResolvedValue([SUB1, SUB2]);
      suscripciones.eliminarPorEndpoint.mockResolvedValue(1);
      webpush.sendNotification.mockImplementation((destino) => {
        if (destino.endpoint === SUB1.endpoint) {
          return Promise.reject(Object.assign(new Error("no existe"), { statusCode }));
        }
        return Promise.resolve({ statusCode: 201 });
      });

      await sendPushToEmployee(NOTICACION);

      expect(suscripciones.eliminarPorEndpoint).toHaveBeenCalledTimes(1);
      expect(suscripciones.eliminarPorEndpoint).toHaveBeenCalledWith(SUB1.endpoint);
    }
  });

  it("un error distinto de 404/410 no borra la suscripción ni lanza", async () => {
    webpush.sendNotification.mockRejectedValue(
      Object.assign(new Error("servidor caído"), { statusCode: 500 }),
    );

    await expect(sendPushToEmployee(NOTICACION)).resolves.toBeUndefined();

    expect(suscripciones.eliminarPorEndpoint).not.toHaveBeenCalled();
  });

  it("sin las tres variables VAPID no consulta suscripciones ni envía", async () => {
    delete process.env.VAPID_PRIVATE_KEY;

    await expect(sendPushToEmployee(NOTICACION)).resolves.toBeUndefined();

    expect(suscripciones.listarPorEmpleado).not.toHaveBeenCalled();
    expect(webpush.sendNotification).not.toHaveBeenCalled();
  });

  it("si el modelo falla al listar, nunca lanza", async () => {
    suscripciones.listarPorEmpleado.mockRejectedValue(new Error("db caída"));

    await expect(sendPushToEmployee(NOTICACION)).resolves.toBeUndefined();

    expect(webpush.sendNotification).not.toHaveBeenCalled();
  });
});
