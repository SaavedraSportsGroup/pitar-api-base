import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app.js";

// Se sustituyen los modelos y el correo: la suite verifica el disparador y el
// contrato never-throw del controlador, no el SQL ni el SMTP.
const { designaciones, campeonatos, notificaciones, usuarios, mail } = vi.hoisted(() => ({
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
    listarPorPartido: vi.fn(),
    listarPorEmpleado: vi.fn(),
    empleadoExiste: vi.fn(),
    getById: vi.fn(),
    existeAsignacionDeEmpleadoEnPartido: vi.fn(),
    cambiarFuncion: vi.fn(),
  },
  campeonatos: { partidoProgramadoExiste: vi.fn(), partidoExiste: vi.fn() },
  notificaciones: { create: vi.fn(), listarPorEmpleado: vi.fn() },
  usuarios: { getById: vi.fn(), getRoleCodes: vi.fn() },
  mail: { sendDesignacionEmail: vi.fn() },
}));

vi.mock("../models/designacion.js", () => ({ DesignacionModel: designaciones }));
vi.mock("../models/campeonato.js", () => ({ CampeonatoModel: campeonatos }));
vi.mock("../models/notificacion.js", () => ({ NotificacionModel: notificaciones }));
vi.mock("../models/usuario.js", () => ({ UsuarioModel: usuarios }));
vi.mock("../config/mail.js", () => ({ sendDesignacionEmail: mail.sendDesignacionEmail }));

const ADM = { id: 1, username: "admin", id_empleado: null, activo: 1, roles: ["ADM"] };

const PARTIDO = {
  fecha: "2099-12-05",
  hora: "08:00:00",
  lugar: "Coliseo El Salitre",
  equipo_1: "Bogotá A",
  equipo_2: "Valle C",
};

const FILA = {
  id: 1,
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
};

const URL_PARTIDO = "/api/campeonatos/26/partidos/MAYM42/arbitros";

const entrar = () => {
  usuarios.getById.mockResolvedValue(ADM);
  usuarios.getRoleCodes.mockResolvedValue(ADM.roles);
  return jwt.sign({ id: ADM.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
};

// La notificación se dispara sin esperar la respuesta. Todas sus esperas son
// promesas ya resueltas, así que un solo giro de macrotarea las alcanza: no hace
// falta un tiempo fijo.
const esperarDisparo = () => new Promise((resolve) => setImmediate(resolve));

const crear = (token) =>
  request(app)
    .post(URL_PARTIDO)
    .set("Authorization", `Bearer ${token}`)
    .send({ id_funcion: 1, id_arbitro_des: 9 });

const cambiar = (token, body) =>
  request(app)
    .put(`${URL_PARTIDO}/1`)
    .set("Authorization", `Bearer ${token}`)
    .send(body);

const quitar = (token) =>
  request(app)
    .delete(`${URL_PARTIDO}/1`)
    .set("Authorization", `Bearer ${token}`);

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
  notificaciones.create.mockResolvedValue({ id: 1 });
  mail.sendDesignacionEmail.mockResolvedValue({ accepted: ["jhon@example.com"] });
});

describe("POST designación", () => {
  it("crea la notificación in-app del designado y mantiene el correo", async () => {
    const token = entrar();

    const res = await crear(token);
    await esperarDisparo();

    expect(res.status).toBe(201);
    expect(res.body).toEqual(FILA);
    expect(notificaciones.create).toHaveBeenCalledTimes(1);
    expect(notificaciones.create).toHaveBeenCalledWith({
      idEmpleado: 9,
      tipo: "designacion_asignada",
      titulo: "Nueva designación",
      mensaje:
        "Te designaron como R1 (Primer árbitro) para el partido MAYM42 del 05/12/2099 08:00 en Coliseo El Salitre.",
      idCampeonato: 26,
      codigoPartido: "MAYM42",
    });
    expect(mail.sendDesignacionEmail).toHaveBeenCalledTimes(1);
    expect(mail.sendDesignacionEmail.mock.calls[0][0].to).toBe("jhon@example.com");
  });

  it("un fallo al insertar la notificación no cambia la respuesta", async () => {
    notificaciones.create.mockRejectedValue(new Error("tabla ausente"));
    const token = entrar();

    const res = await crear(token);
    await esperarDisparo();

    expect(res.status).toBe(201);
    expect(res.body).toEqual(FILA);
    expect(mail.sendDesignacionEmail).toHaveBeenCalledTimes(1);
  });

  it("sin correo del designado igual crea la notificación in-app", async () => {
    designaciones.create.mockResolvedValue({ ...FILA, des_email: null });
    const token = entrar();

    const res = await crear(token);
    await esperarDisparo();

    expect(res.status).toBe(201);
    expect(notificaciones.create).toHaveBeenCalledTimes(1);
    expect(mail.sendDesignacionEmail).not.toHaveBeenCalled();
  });
});

describe("PUT designación", () => {
  it("al cambiar el designado avisa al entrante como designacion_cambiada", async () => {
    designaciones.getPorFuncion.mockResolvedValue({ ...FILA, id_arbitro_des: 7 });
    designaciones.update.mockResolvedValue({ ...FILA, id_arbitro_des: 9 });
    const token = entrar();

    const res = await cambiar(token, { id_arbitro_des: 9 });
    await esperarDisparo();

    expect(res.status).toBe(200);
    expect(notificaciones.create).toHaveBeenCalledTimes(1);
    expect(notificaciones.create.mock.calls[0][0]).toMatchObject({
      idEmpleado: 9,
      tipo: "designacion_cambiada",
      titulo: "Designación actualizada",
    });
  });

  it("editar sólo quién actuó no notifica", async () => {
    designaciones.getPorFuncion.mockResolvedValue({ ...FILA, id_arbitro_act: null });
    designaciones.update.mockResolvedValue({ ...FILA, id_arbitro_act: 4 });
    const token = entrar();

    const res = await cambiar(token, { id_arbitro_act: 4 });
    await esperarDisparo();

    expect(res.status).toBe(200);
    expect(notificaciones.create).not.toHaveBeenCalled();
    expect(mail.sendDesignacionEmail).not.toHaveBeenCalled();
  });
});

describe("DELETE designación", () => {
  it("quitar la designación no notifica", async () => {
    designaciones.getPorFuncion.mockResolvedValue(FILA);
    designaciones.remove.mockResolvedValue(1);
    const token = entrar();

    const res = await quitar(token);
    await esperarDisparo();

    expect(res.status).toBe(200);
    expect(notificaciones.create).not.toHaveBeenCalled();
  });
});
