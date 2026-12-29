import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app.js";

// Reglas 4.11: una sola asignación por árbitro y partido, y no se asigna ni se
// cambia nada una vez cumplida la fecha y hora del partido. Los modelos se
// sustituyen: aquí se verifica el contrato del controlador (códigos, mensajes
// verbatim y que no se escriba nada cuando la regla rechaza).
const { designaciones, campeonatos, notificaciones, usuarios, mail } = vi.hoisted(
  () => ({
    designaciones: {
      funcionExiste: vi.fn(),
      arbitroAsignable: vi.fn(),
      arbitroDisponibleParaPartido: vi.fn(),
      datosPartido: vi.fn(),
      getPorFuncion: vi.fn(),
      getById: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      cambiarFuncion: vi.fn(),
      existeAsignacionDeEmpleadoEnPartido: vi.fn(),
      franjaQueCubre: vi.fn(),
      setEstadoFranja: vi.fn(),
      franjaCubiertaPorDesignacion: vi.fn(),
    },
    campeonatos: { partidoProgramadoExiste: vi.fn(), partidoExiste: vi.fn() },
    notificaciones: { create: vi.fn(), listarPorEmpleado: vi.fn() },
    usuarios: { getById: vi.fn(), getRoleCodes: vi.fn() },
    mail: { sendDesignacionEmail: vi.fn() },
  }),
);

vi.mock("../models/designacion.js", () => ({ DesignacionModel: designaciones }));
vi.mock("../models/campeonato.js", () => ({ CampeonatoModel: campeonatos }));
vi.mock("../models/notificacion.js", () => ({ NotificacionModel: notificaciones }));
vi.mock("../models/usuario.js", () => ({ UsuarioModel: usuarios }));
vi.mock("../config/mail.js", () => ({
  sendDesignacionEmail: mail.sendDesignacionEmail,
}));

const ADM = { id: 1, username: "admin", id_empleado: null, activo: 1, roles: ["ADM"] };
const ARB = { id: 5, username: "JHCÁ893", id_empleado: 9, activo: 1, roles: ["ARB"] };

const PARTIDO_FUTURO = {
  fecha: "2099-12-05",
  hora: "08:00:00",
  lugar: "Coliseo El Salitre",
  equipo_1: "Bogotá A",
  equipo_2: "Valle C",
};

const PARTIDO_CUMPLIDO = {
  ...PARTIDO_FUTURO,
  fecha: "2020-12-05",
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

const FILA_R2 = {
  ...FILA,
  id_funcion: 2,
  funcion_codigo: "R2",
  funcion_nombre: "Segundo árbitro",
};

const URL_PARTIDO = "/api/campeonatos/26/partidos/MAYM42/arbitros";
const URL_FUNCION = "/api/designaciones/44/funcion";

const entrar = (usuario = ADM) => {
  usuarios.getById.mockResolvedValue(usuario);
  usuarios.getRoleCodes.mockResolvedValue(usuario.roles);
  return jwt.sign({ id: usuario.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
};

// La notificación se dispara sin esperar la respuesta y todas sus esperas son
// promesas ya resueltas: un giro de macrotarea alcanza.
const esperarDisparo = () => new Promise((resolve) => setImmediate(resolve));

const crear = (token) =>
  request(app)
    .post(URL_PARTIDO)
    .set("Authorization", `Bearer ${token}`)
    .send({ id_funcion: 1, id_arbitro_des: 9 });

const cambiarDesignado = (token, body) =>
  request(app)
    .put(`${URL_PARTIDO}/1`)
    .set("Authorization", `Bearer ${token}`)
    .send(body);

const cambiarFuncion = (token, body) =>
  request(app)
    .patch(URL_FUNCION)
    .set("Authorization", `Bearer ${token}`)
    .send(body);

beforeEach(() => {
  vi.clearAllMocks();
  campeonatos.partidoProgramadoExiste.mockResolvedValue(true);
  designaciones.funcionExiste.mockResolvedValue(true);
  designaciones.arbitroAsignable.mockResolvedValue(true);
  designaciones.arbitroDisponibleParaPartido.mockResolvedValue(true);
  designaciones.datosPartido.mockResolvedValue(PARTIDO_FUTURO);
  designaciones.getPorFuncion.mockResolvedValue(null);
  designaciones.existeAsignacionDeEmpleadoEnPartido.mockResolvedValue(false);
  designaciones.getById.mockResolvedValue(FILA);
  designaciones.create.mockResolvedValue(FILA);
  designaciones.update.mockResolvedValue(FILA);
  designaciones.cambiarFuncion.mockResolvedValue(FILA_R2);
  designaciones.franjaQueCubre.mockResolvedValue(null);
  notificaciones.create.mockResolvedValue({ id: 1 });
  mail.sendDesignacionEmail.mockResolvedValue({ accepted: ["jhon@example.com"] });
});

describe("POST designación: una asignación por partido", () => {
  it("rechaza con 409 si el árbitro ya tiene una asignación en el partido", async () => {
    designaciones.existeAsignacionDeEmpleadoEnPartido.mockResolvedValue(true);
    const token = entrar();

    const res = await crear(token);

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      message: "El árbitro ya tiene una asignación en este partido.",
    });
    expect(designaciones.existeAsignacionDeEmpleadoEnPartido).toHaveBeenCalledWith({
      idCampeonato: 26,
      codigoPartido: "MAYM42",
      idEmpleado: 9,
    });
    expect(designaciones.create).not.toHaveBeenCalled();
  });

  it("rechaza con 409 si el partido ya cumplió su fecha y hora", async () => {
    designaciones.datosPartido.mockResolvedValue(PARTIDO_CUMPLIDO);
    const token = entrar();

    const res = await crear(token);

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      message: "El partido ya cumplió su fecha y hora; no se pueden asignar árbitros.",
    });
    expect(designaciones.create).not.toHaveBeenCalled();
  });

  it("crea con 201 cuando el partido es futuro y el árbitro no tiene asignación", async () => {
    const token = entrar();

    const res = await crear(token);

    expect(res.status).toBe(201);
    expect(designaciones.create).toHaveBeenCalledTimes(1);
  });
});

describe("PUT designación: la regla vale para toda escritura", () => {
  it("rechaza con 409 si el nuevo designado ya tiene otra asignación en el partido", async () => {
    designaciones.getPorFuncion.mockResolvedValue({ ...FILA, id_arbitro_des: 7 });
    designaciones.existeAsignacionDeEmpleadoEnPartido.mockResolvedValue(true);
    const token = entrar();

    const res = await cambiarDesignado(token, { id_arbitro_des: 9 });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      message: "El árbitro ya tiene una asignación en este partido.",
    });
    expect(designaciones.existeAsignacionDeEmpleadoEnPartido).toHaveBeenCalledWith({
      idCampeonato: 26,
      codigoPartido: "MAYM42",
      idEmpleado: 9,
      excluirId: 44,
    });
    expect(designaciones.update).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/designaciones/:id/funcion", () => {
  it("cambia la función antes del partido y avisa designacion_cambiada", async () => {
    const token = entrar();

    const res = await cambiarFuncion(token, { id_funcion: 2 });
    await esperarDisparo();

    expect(res.status).toBe(200);
    expect(res.body).toEqual(FILA_R2);
    expect(designaciones.cambiarFuncion).toHaveBeenCalledWith({
      id: 44,
      idFuncion: 2,
    });
    expect(notificaciones.create).toHaveBeenCalledTimes(1);
    expect(notificaciones.create).toHaveBeenCalledWith({
      idEmpleado: 9,
      tipo: "designacion_cambiada",
      titulo: "Designación actualizada",
      mensaje:
        "Ahora arbitrás como R2 (Segundo árbitro) el partido MAYM42 del 05/12/2099 08:00 en Coliseo El Salitre.",
      idCampeonato: 26,
      codigoPartido: "MAYM42",
    });
  });

  it("rechaza con 409 si el partido ya cumplió su fecha y hora, sin escribir ni avisar", async () => {
    designaciones.datosPartido.mockResolvedValue(PARTIDO_CUMPLIDO);
    const token = entrar();

    const res = await cambiarFuncion(token, { id_funcion: 2 });
    await esperarDisparo();

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      message: "El partido ya cumplió su fecha y hora; no se puede cambiar la asignación.",
    });
    expect(designaciones.cambiarFuncion).not.toHaveBeenCalled();
    expect(notificaciones.create).not.toHaveBeenCalled();
  });

  it("rechaza con 409 si la función destino ya está cubierta por otro árbitro", async () => {
    designaciones.getPorFuncion.mockResolvedValue({ ...FILA_R2, id: 45, id_arbitro_des: 8 });
    const token = entrar();

    const res = await cambiarFuncion(token, { id_funcion: 2 });
    await esperarDisparo();

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      message: "Ya existe una designación para esta función en el partido",
    });
    expect(designaciones.getPorFuncion).toHaveBeenCalledWith({
      idCampeonato: 26,
      codigoPartido: "MAYM42",
      idFuncion: 2,
    });
    expect(designaciones.cambiarFuncion).not.toHaveBeenCalled();
    expect(notificaciones.create).not.toHaveBeenCalled();
  });

  it("valida el id y el id_funcion", async () => {
    const token = entrar();

    const idMalo = await request(app)
      .patch("/api/designaciones/abc/funcion")
      .set("Authorization", `Bearer ${token}`)
      .send({ id_funcion: 2 });

    expect(idMalo.status).toBe(400);
    expect(idMalo.body).toEqual({ message: "id de designación inválido" });

    const funcionMala = await cambiarFuncion(token, { id_funcion: "x" });

    expect(funcionMala.status).toBe(400);
    expect(funcionMala.body).toEqual({
      message: "id_funcion es obligatorio y debe ser un entero positivo",
    });
  });

  it("devuelve 404 si la designación no existe", async () => {
    designaciones.getById.mockResolvedValue(undefined);
    const token = entrar();

    const res = await cambiarFuncion(token, { id_funcion: 2 });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: "Designación no encontrada" });
  });

  it("devuelve 400 si no se pudo leer la fecha/hora del partido", async () => {
    designaciones.datosPartido.mockResolvedValue(undefined);
    const token = entrar();

    const res = await cambiarFuncion(token, { id_funcion: 2 });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      message: "No se pudo leer la fecha/hora del partido",
    });
    expect(designaciones.cambiarFuncion).not.toHaveBeenCalled();
  });

  it("devuelve 400 si la función no existe en el catálogo", async () => {
    designaciones.funcionExiste.mockResolvedValue(false);
    const token = entrar();

    const res = await cambiarFuncion(token, { id_funcion: 99 });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: "Función no encontrada" });
    expect(designaciones.cambiarFuncion).not.toHaveBeenCalled();
  });

  it("un árbitro no puede cambiar funciones (403)", async () => {
    const token = entrar(ARB);

    const res = await cambiarFuncion(token, { id_funcion: 2 });

    expect(res.status).toBe(403);
    expect(designaciones.cambiarFuncion).not.toHaveBeenCalled();
  });
});
