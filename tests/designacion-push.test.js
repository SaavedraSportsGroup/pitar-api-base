import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app.js";

// Se sustituyen los modelos, el correo y el servicio de push: se verifica que
// cada alta de notificación (los tres caminos) dispara el push con el mismo
// título/mensaje, que DELETE no lo hace y que un fallo de push no rompe la
// respuesta ni el correo.
const { designaciones, campeonatos, notificaciones, usuarios, mail, push } =
  vi.hoisted(() => ({
    designaciones: {
      funcionExiste: vi.fn(),
      arbitroAsignable: vi.fn(),
      arbitroDisponibleParaPartido: vi.fn(),
      datosPartido: vi.fn(),
      getPorFuncion: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      franjaQueCubre: vi.fn(),
      setEstadoFranja: vi.fn(),
      franjaCubiertaPorDesignacion: vi.fn(),
      getById: vi.fn(),
      setConfirmacion: vi.fn(),
      existeAsignacionDeEmpleadoEnPartido: vi.fn(),
      cambiarFuncion: vi.fn(),
    },
    campeonatos: { partidoProgramadoExiste: vi.fn(), partidoExiste: vi.fn() },
    notificaciones: { create: vi.fn() },
    usuarios: {
      getById: vi.fn(),
      getRoleCodes: vi.fn(),
      getEmpleadoIdsPorRoles: vi.fn(),
    },
    mail: { sendDesignacionEmail: vi.fn() },
    push: { sendPushToEmployee: vi.fn() },
  }));

vi.mock("../models/designacion.js", () => ({ DesignacionModel: designaciones }));
vi.mock("../models/campeonato.js", () => ({ CampeonatoModel: campeonatos }));
vi.mock("../models/notificacion.js", () => ({ NotificacionModel: notificaciones }));
vi.mock("../models/usuario.js", () => ({ UsuarioModel: usuarios }));
vi.mock("../config/mail.js", () => ({
  sendDesignacionEmail: mail.sendDesignacionEmail,
}));
vi.mock("../services/pushService.js", () => ({
  sendPushToEmployee: push.sendPushToEmployee,
}));

const ADM = { id: 1, username: "admin", id_empleado: null, activo: 1, roles: ["ADM"] };
const ARB = { id: 5, username: "JHCÁ893", id_empleado: 9, activo: 1, roles: ["ARB"] };

const PARTIDO = {
  fecha: "2099-12-05",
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

const URL_PARTIDO = "/api/campeonatos/26/partidos/MAYM42/arbitros";

const entrar = (usuario = ADM) => {
  usuarios.getById.mockResolvedValue(usuario);
  usuarios.getRoleCodes.mockResolvedValue(usuario.roles);
  return jwt.sign({ id: usuario.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
};

const esperarDisparo = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  vi.clearAllMocks();
  campeonatos.partidoProgramadoExiste.mockResolvedValue(true);
  designaciones.funcionExiste.mockResolvedValue(true);
  designaciones.arbitroAsignable.mockResolvedValue(true);
  designaciones.arbitroDisponibleParaPartido.mockResolvedValue(true);
  designaciones.datosPartido.mockResolvedValue(PARTIDO);
  designaciones.getPorFuncion.mockResolvedValue(null);
  designaciones.existeAsignacionDeEmpleadoEnPartido.mockResolvedValue(false);
  designaciones.create.mockResolvedValue(FILA);
  designaciones.franjaQueCubre.mockResolvedValue(null);
  designaciones.getById.mockResolvedValue(FILA);
  designaciones.setConfirmacion.mockResolvedValue({
    ...FILA,
    estado_confirmacion: "Confirmado",
  });
  notificaciones.create.mockResolvedValue({ id: 42 });
  usuarios.getEmpleadoIdsPorRoles.mockResolvedValue([1]);
  mail.sendDesignacionEmail.mockResolvedValue({ accepted: ["jhon@example.com"] });
  push.sendPushToEmployee.mockResolvedValue(undefined);
});

describe("disparo de push al crear notificaciones", () => {
  it("POST designación (designacion_asignada) envía push con el mismo texto", async () => {
    const token = entrar();

    const res = await request(app)
      .post(URL_PARTIDO)
      .set("Authorization", `Bearer ${token}`)
      .send({ id_funcion: 1, id_arbitro_des: 9 });
    await esperarDisparo();

    expect(res.status).toBe(201);
    expect(notificaciones.create).toHaveBeenCalledTimes(1);
    expect(push.sendPushToEmployee).toHaveBeenCalledTimes(1);
    expect(push.sendPushToEmployee).toHaveBeenCalledWith({
      idEmpleado: 9,
      id: 42,
      titulo: "Nueva designación",
      mensaje:
        "Te designaron como R1 (Primer árbitro) para el partido MAYM42 del 05/12/2099 08:00 en Coliseo El Salitre.",
    });
    expect(mail.sendDesignacionEmail).toHaveBeenCalledTimes(1);
  });

  it("PUT designación (designacion_cambiada) envía push al entrante", async () => {
    designaciones.getPorFuncion.mockResolvedValue({ ...FILA, id_arbitro_des: 7 });
    designaciones.update.mockResolvedValue({ ...FILA, id_arbitro_des: 9 });
    notificaciones.create.mockResolvedValue({ id: 43 });
    const token = entrar();

    const res = await request(app)
      .put(`${URL_PARTIDO}/1`)
      .set("Authorization", `Bearer ${token}`)
      .send({ id_arbitro_des: 9 });
    await esperarDisparo();

    expect(res.status).toBe(200);
    expect(push.sendPushToEmployee).toHaveBeenCalledTimes(1);
    expect(push.sendPushToEmployee).toHaveBeenCalledWith({
      idEmpleado: 9,
      id: 43,
      titulo: "Designación actualizada",
      mensaje:
        "Ahora arbitrás como R1 (Primer árbitro) el partido MAYM42 del 05/12/2099 08:00 en Coliseo El Salitre.",
    });
  });

  it("PATCH confirmación (designacion_confirmada) envía push a cada destinatario", async () => {
    usuarios.getEmpleadoIdsPorRoles.mockResolvedValue([1, 7]);
    notificaciones.create
      .mockResolvedValueOnce({ id: 50 })
      .mockResolvedValueOnce({ id: 51 });
    const token = entrar(ARB);
    designaciones.getById.mockResolvedValue({
      ...FILA,
      id_arbitro_des: 9,
    });
    // El usuario ARB tiene id_empleado 9, igual que el designado.
    const res = await request(app)
      .patch("/api/designaciones/44/confirmacion")
      .set("Authorization", `Bearer ${token}`)
      .send({ estado: "Confirmado" });
    await esperarDisparo();

    expect(res.status).toBe(200);
    expect(notificaciones.create).toHaveBeenCalledTimes(2);
    expect(push.sendPushToEmployee).toHaveBeenCalledTimes(2);
    const mensaje =
      "Jhon Fredy Cárdenas Pérez confirmó el partido MAYM42 del 05/12/2099 como R1 (Primer árbitro).";
    expect(push.sendPushToEmployee).toHaveBeenCalledWith({
      idEmpleado: 1,
      id: 50,
      titulo: "Designación confirmada",
      mensaje,
    });
    expect(push.sendPushToEmployee).toHaveBeenCalledWith({
      idEmpleado: 7,
      id: 51,
      titulo: "Designación confirmada",
      mensaje,
    });
  });

  it("DELETE designación no crea notificación ni envía push", async () => {
    designaciones.getPorFuncion.mockResolvedValue(FILA);
    designaciones.remove.mockResolvedValue(1);
    const token = entrar();

    const res = await request(app)
      .delete(`${URL_PARTIDO}/1`)
      .set("Authorization", `Bearer ${token}`);
    await esperarDisparo();

    expect(res.status).toBe(200);
    expect(notificaciones.create).not.toHaveBeenCalled();
    expect(push.sendPushToEmployee).not.toHaveBeenCalled();
  });

  it("si falla el alta de la notificación no envía push", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    notificaciones.create.mockRejectedValue(new Error("tabla ausente"));
    const token = entrar();

    const res = await request(app)
      .post(URL_PARTIDO)
      .set("Authorization", `Bearer ${token}`)
      .send({ id_funcion: 1, id_arbitro_des: 9 });
    await esperarDisparo();

    expect(res.status).toBe(201);
    expect(push.sendPushToEmployee).not.toHaveBeenCalled();
    expect(mail.sendDesignacionEmail).toHaveBeenCalledTimes(1);
  });

  it("un rechazo del push no cambia la respuesta ni el correo", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    push.sendPushToEmployee.mockRejectedValue(new Error("push caído"));
    const token = entrar();

    const res = await request(app)
      .post(URL_PARTIDO)
      .set("Authorization", `Bearer ${token}`)
      .send({ id_funcion: 1, id_arbitro_des: 9 });
    await esperarDisparo();

    expect(res.status).toBe(201);
    expect(res.body).toEqual(FILA);
    expect(mail.sendDesignacionEmail).toHaveBeenCalledTimes(1);
  });
});
