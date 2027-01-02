import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app.js";

// Módulo Evidencias (ADM/GER/REV): campeonatos y partidos Jugado de SISCAMP,
// revisión por anexo y descarga del anexo en modo consulta. Los modelos de
// evidencias se sustituyen por dobles; el bloque final usa el modelo REAL
// sobre un pool falso para fijar la derivación del estado del reporte.
const { evidencias, usuarios, pool } = vi.hoisted(() => ({
  evidencias: {
    listarPorPartido: vi.fn(),
    upsertEvidencia: vi.fn(),
    getReporte: vi.fn(),
    tienePagoEnPlanilla: vi.fn(),
    crearReporte: vi.fn(),
    revisarReporte: vi.fn(),
    revisarEvidencia: vi.fn(),
    derivarEstadoReporte: vi.fn(),
    getReportesDeCampeonato: vi.fn(),
    reenviarReporte: vi.fn(),
    getArchivo: vi.fn(),
    getPartidoInfo: vi.fn(),
    resultadoSubido: vi.fn(),
    getActuante: vi.fn(),
  },
  usuarios: {
    getById: vi.fn(),
    getRoleCodes: vi.fn(),
    getEmpleadoIdsPorRoles: vi.fn(),
  },
  pool: { pitar: vi.fn(), siscamp: vi.fn(), execute: vi.fn() },
}));

vi.mock("../models/evidencia.js", async () => {
  const actual = await vi.importActual("../models/evidencia.js");
  return { EvidenciaModel: evidencias, TIPOS_EVIDENCIA: actual.TIPOS_EVIDENCIA };
});
vi.mock("../models/usuario.js", () => ({ UsuarioModel: usuarios }));
vi.mock("../models/notificacion.js", () => ({
  NotificacionModel: { create: vi.fn() },
}));
vi.mock("../services/pushService.js", () => ({
  sendPushToEmployee: vi.fn(),
}));
vi.mock("../config/db.js", () => ({
  db: {
    pitar: { query: pool.pitar, execute: pool.execute },
    siscamp: { query: pool.siscamp, execute: vi.fn() },
  },
}));

const { EvidenciaModel: EvidenciaModelReal } = await vi.importActual(
  "../models/evidencia.js",
);

const DENY_MESSAGE = "No tiene permisos para realizar esta acción";

const ADM = { id: 1, username: "admin", id_empleado: null, activo: 1 };
const GER = { id: 2, username: "ger2", id_empleado: 2, activo: 1 };
const REV = { id: 11, username: "rev11", id_empleado: 11, activo: 1 };
const ARB = { id: 9, username: "arb9", id_empleado: 9, activo: 1 };

const entrar = (user, roles) => {
  usuarios.getById.mockResolvedValue(user);
  usuarios.getRoleCodes.mockResolvedValue(roles);
  return jwt.sign({ id: user.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
};

const BASE = "/api/partidos/26/MAYM01/evidencias";

const getCampeonatos = (token) =>
  request(app)
    .get("/api/evidencias/campeonatos?activo=1")
    .set("Authorization", `Bearer ${token}`);

const getPartidosJugados = (token, id = "26") =>
  request(app)
    .get(`/api/evidencias/campeonatos/${id}/partidos`)
    .set("Authorization", `Bearer ${token}`);

const revisarAnexo = (token, tipo, body) =>
  request(app)
    .patch(`${BASE}/${tipo}/revision`)
    .set("Authorization", `Bearer ${token}`)
    .send(body);

const getArchivo = (token, tipo) =>
  request(app)
    .get(`${BASE}/${tipo}/archivo`)
    .set("Authorization", `Bearer ${token}`);

beforeEach(() => {
  vi.clearAllMocks();
  evidencias.getReporte.mockResolvedValue({ id: 1, estado: "EnRevision" });
  evidencias.tienePagoEnPlanilla.mockResolvedValue(false);
  evidencias.getReportesDeCampeonato.mockResolvedValue([]);
  evidencias.getArchivo.mockResolvedValue(undefined);
  evidencias.revisarEvidencia.mockResolvedValue(null);
  pool.siscamp.mockResolvedValue([[], []]);
  pool.pitar.mockResolvedValue([[], []]);
  pool.execute.mockResolvedValue([{ affectedRows: 1 }]);
});

describe("módulo Evidencias — campeonatos y partidos Jugado", () => {
  it("un REV lista los campeonatos activos", async () => {
    pool.siscamp.mockResolvedValueOnce([
      [
        {
          id: 26,
          nombre: "Mayores 2026",
          activo: 1,
          lugar: "Coliseo",
          fecha_inicio: "2026-01-10",
          fecha_fin: "2026-11-30",
        },
      ],
      [],
    ]);
    const token = entrar(REV, ["REV"]);

    const res = await getCampeonatos(token);

    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      {
        id: 26,
        nombre: "Mayores 2026",
        activo: true,
        lugar: "Coliseo",
        fecha_inicio: "2026-01-10",
        fecha_fin: "2026-11-30",
      },
    ]);
    const [sql, params] = pool.siscamp.mock.calls[0];
    expect(sql.replace(/\s+/g, " ")).toContain("WHERE Activo = 'S'");
    expect(params).toBeUndefined();
  });

  it("un ADM lista sólo los partidos Jugado del campeonato", async () => {
    const jugado = {
      id_campeonato: 26,
      codigo: "MAYM01",
      numero: 1,
      fecha: "2026-12-05",
      hora: "18:00:00",
      lugar: "Coliseo",
      categoria: "Mayores",
      rama: "Mixto",
      equipo_1: "Azul",
      equipo_2: "Rojo",
      estado: "Jugado",
    };
    pool.siscamp
      .mockResolvedValueOnce([[{ "1": 1 }], []])
      .mockResolvedValueOnce([[jugado], []]);
    evidencias.getReportesDeCampeonato.mockResolvedValue([
      { codigo_partido: "MAYM01", estado: "EnRevision" },
    ]);
    const token = entrar(ADM, ["ADM"]);

    const res = await getPartidosJugados(token);

    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ ...jugado, estado_evidencias: "EnRevision" }]);
    const [sqlPartidos, paramsPartidos] = pool.siscamp.mock.calls[1];
    const consulta = sqlPartidos.replace(/\s+/g, " ");
    expect(consulta).toContain("FROM v_partidos v");
    expect(consulta).toContain("v.Estado = 'Jugado'");
    expect(consulta).toContain("v.IdCamp = ?");
    expect(paramsPartidos).toEqual([26]);
  });

  it("el historial devuelve solo los partidos ya revisados (Aprobado o Rechazado)", async () => {
    const partido = (codigo) => ({ id_campeonato: 26, codigo, estado: "Jugado" });
    pool.siscamp
      .mockResolvedValueOnce([[{ "1": 1 }], []])
      .mockResolvedValueOnce([[partido("MAYM01"), partido("MAYM02"), partido("MAYM03")], []]);
    evidencias.getReportesDeCampeonato.mockResolvedValue([
      { codigo_partido: "MAYM01", estado: "EnRevision" },
      { codigo_partido: "MAYM02", estado: "Aprobado" },
      { codigo_partido: "MAYM03", estado: "Rechazado" },
    ]);
    const token = entrar(ADM, ["ADM"]);

    const cola = await getPartidosJugados(token);
    expect(cola.body.map((p) => [p.codigo, p.estado_evidencias])).toEqual([
      ["MAYM01", "EnRevision"],
    ]);

    pool.siscamp
      .mockResolvedValueOnce([[{ "1": 1 }], []])
      .mockResolvedValueOnce([[partido("MAYM01"), partido("MAYM02"), partido("MAYM03")], []]);

    const historial = await request(app)
      .get("/api/evidencias/campeonatos/26/partidos?estado=historial")
      .set("Authorization", `Bearer ${token}`);
    expect(historial.status).toBe(200);
    expect(historial.body.map((p) => [p.codigo, p.estado_evidencias])).toEqual([
      ["MAYM02", "Aprobado"],
      ["MAYM03", "Rechazado"],
    ]);
  });

  it("400 con id inválido y 404 si el campeonato no existe", async () => {
    const token = entrar(GER, ["GER"]);

    const invalido = await getPartidosJugados(token, "abc");
    expect(invalido.status).toBe(400);
    expect(invalido.body).toEqual({ message: "id de campeonato inválido" });
    expect(pool.siscamp).not.toHaveBeenCalled();

    const inexistente = await getPartidosJugados(token, "99");
    expect(inexistente.status).toBe(404);
    expect(inexistente.body).toEqual({ message: "Campeonato no encontrado" });
  });

  it("403 para un rol fuera de ADM/GER/REV", async () => {
    const token = entrar(ARB, ["ARB"]);

    const camps = await getCampeonatos(token);
    expect(camps.status).toBe(403);
    expect(camps.body).toEqual({ message: DENY_MESSAGE });

    const partidos = await getPartidosJugados(token);
    expect(partidos.status).toBe(403);
    expect(partidos.body).toEqual({ message: DENY_MESSAGE });
    expect(pool.siscamp).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/partidos/:id/:codigo/evidencias/:tipo/revision", () => {
  const anexoAprobado = {
    tipo: "PLANILLA",
    nombre_archivo: "planilla-26-MAYM01.pdf",
    fecha_subida: "2026-12-05 10:00:00",
    id_empleado_subio: 9,
    revisada: true,
    estado_revision: "Aprobado",
    bytes: 20,
    estadoReporte: "EnRevision",
  };

  it("un ADM, un GER y un REV aprueban o rechazan un anexo", async () => {
    evidencias.revisarEvidencia.mockResolvedValue(anexoAprobado);

    for (const [user, rol] of [
      [ADM, "ADM"],
      [GER, "GER"],
      [REV, "REV"],
    ]) {
      evidencias.revisarEvidencia.mockClear();
      const token = entrar(user, [rol]);

      const res = await revisarAnexo(token, "PLANILLA", { estado: "Aprobado" });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        tipo: "PLANILLA",
        estado_revision: "Aprobado",
        revisada: true,
        motivo_rechazo: null,
        estadoReporte: "EnRevision",
      });
      expect(evidencias.revisarEvidencia).toHaveBeenCalledWith({
        idCampeonato: 26,
        codigoPartido: "MAYM01",
        tipo: "PLANILLA",
        estado: "Aprobado",
        motivo: null,
      });
    }

    evidencias.revisarEvidencia.mockResolvedValue({
      ...anexoAprobado,
      tipo: "FOTO",
      estado_revision: "Rechazado",
      estadoReporte: "Rechazado",
    });
    const token = entrar(ADM, ["ADM"]);
    const rechazo = await revisarAnexo(token, "foto", {
      estado: "Rechazado",
      motivo: "La foto está borrosa",
    });
    expect(rechazo.status).toBe(200);
    expect(rechazo.body.estado_revision).toBe("Rechazado");
    expect(rechazo.body.estadoReporte).toBe("Rechazado");
    expect(evidencias.revisarEvidencia).toHaveBeenLastCalledWith({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
      tipo: "FOTO",
      estado: "Rechazado",
      motivo: "La foto está borrosa",
    });
  });

  it("rechazar exige motivo y el aprobado no se puede cambiar", async () => {
    const token = entrar(REV, ["REV"]);

    const sinMotivo = await revisarAnexo(token, "FOTO", { estado: "Rechazado" });
    expect(sinMotivo.status).toBe(400);
    expect(sinMotivo.body).toEqual({
      message: "El motivo del rechazo es obligatorio.",
    });

    const largo = await revisarAnexo(token, "FOTO", {
      estado: "Rechazado",
      motivo: "x".repeat(301),
    });
    expect(largo.status).toBe(400);
    expect(largo.body).toEqual({
      message: "El motivo del rechazo no puede superar 300 caracteres.",
    });

    evidencias.getReporte.mockResolvedValue({ id: 1, estado: "Aprobado" });
    const aprobado = await revisarAnexo(token, "FOTO", {
      estado: "Rechazado",
      motivo: "La foto está borrosa",
    });
    expect(aprobado.status).toBe(409);
    expect(aprobado.body).toEqual({
      message: "La revisión ya fue aprobada; no se puede cambiar.",
    });

    evidencias.getReporte.mockResolvedValue({ id: 1, estado: "Rechazado" });
    const devuelta = await revisarAnexo(token, "FOTO", { estado: "Aprobado" });
    expect(devuelta.status).toBe(409);
    expect(devuelta.body).toEqual({
      message: "La revisión fue devuelta a los actuantes; espera el reenvío.",
    });
    expect(evidencias.revisarEvidencia).not.toHaveBeenCalled();
  });

  it("403 para un rol fuera de ADM/GER/REV", async () => {
    const token = entrar(ARB, ["ARB"]);

    const res = await revisarAnexo(token, "PLANILLA", { estado: "Aprobado" });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ message: DENY_MESSAGE });
    expect(evidencias.revisarEvidencia).not.toHaveBeenCalled();
  });

  it("400 con tipo o estado fuera del catálogo", async () => {
    const token = entrar(ADM, ["ADM"]);

    const tipoMalo = await revisarAnexo(token, "RESULTADO", {
      estado: "Aprobado",
    });
    expect(tipoMalo.status).toBe(400);
    expect(tipoMalo.body).toEqual({
      message: "tipo de evidencia inválido (PLANILLA o FOTO)",
    });

    const estadoMalo = await revisarAnexo(token, "PLANILLA", {
      estado: "EnRevision",
    });
    expect(estadoMalo.status).toBe(400);
    expect(estadoMalo.body).toEqual({
      message: "estado de revisión inválido (Aprobado o Rechazado)",
    });
    expect(evidencias.getReporte).not.toHaveBeenCalled();
    expect(evidencias.revisarEvidencia).not.toHaveBeenCalled();
  });

  it("409 si el partido ya está en una planilla para pago", async () => {
    evidencias.tienePagoEnPlanilla.mockResolvedValue(true);
    const token = entrar(REV, ["REV"]);

    const res = await revisarAnexo(token, "FOTO", { estado: "Aprobado" });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      message:
        "El partido ya está en una planilla para pago; no se puede cambiar la revisión.",
    });
    expect(evidencias.revisarEvidencia).not.toHaveBeenCalled();
  });

  it("404 si el partido no tiene reporte o el anexo no está cargado", async () => {
    const token = entrar(ADM, ["ADM"]);

    evidencias.getReporte.mockResolvedValue(undefined);
    const sinReporte = await revisarAnexo(token, "PLANILLA", {
      estado: "Aprobado",
    });
    expect(sinReporte.status).toBe(404);
    expect(sinReporte.body).toEqual({
      message: "El partido no tiene reporte enviado para revisión.",
    });
    expect(evidencias.revisarEvidencia).not.toHaveBeenCalled();

    evidencias.getReporte.mockResolvedValue({ id: 1, estado: "EnRevision" });
  evidencias.tienePagoEnPlanilla.mockResolvedValue(false);
    evidencias.revisarEvidencia.mockResolvedValue(null);
    const sinAnexo = await revisarAnexo(token, "FOTO", {
      estado: "Aprobado",
    });
    expect(sinAnexo.status).toBe(404);
    expect(sinAnexo.body).toEqual({ message: "La evidencia no está cargada." });
  });
});

describe("GET /api/partidos/:id/:codigo/evidencias/:tipo/archivo", () => {
  it("devuelve la planilla como PDF y la foto como JPEG", async () => {
    const token = entrar(REV, ["REV"]);
    const pdf = Buffer.from("%PDF-1.4 contenido");
    evidencias.getArchivo.mockResolvedValueOnce({
      nombre_archivo: "planilla-26-MAYM01.pdf",
      archivo: pdf,
    });

    const planilla = await getArchivo(token, "PLANILLA");

    expect(planilla.status).toBe(200);
    expect(planilla.headers["content-type"]).toBe("application/pdf");
    expect(planilla.headers["content-disposition"]).toBe(
      'inline; filename="planilla-26-MAYM01.pdf"',
    );
    expect(planilla.headers["cache-control"]).toBe("private, no-store");
    expect(Buffer.compare(planilla.body, pdf)).toBe(0);
    expect(evidencias.getArchivo).toHaveBeenCalledWith({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
      tipo: "PLANILLA",
    });

    const jpeg = Buffer.from([0xff, 0xd8, 0xff]);
    evidencias.getArchivo.mockResolvedValueOnce({
      nombre_archivo: "foto-26-MAYM01.jpg",
      archivo: jpeg,
    });
    const foto = await getArchivo(token, "FOTO");
    expect(foto.status).toBe(200);
    expect(foto.headers["content-type"]).toBe("image/jpeg");
    expect(Buffer.compare(foto.body, jpeg)).toBe(0);
  });

  it("403 para un rol fuera de ADM/GER/REV, 400 tipo inválido y 404 sin cargar", async () => {
    const tokenArb = entrar(ARB, ["ARB"]);
    const prohibido = await getArchivo(tokenArb, "PLANILLA");
    expect(prohibido.status).toBe(403);
    expect(prohibido.body).toEqual({ message: DENY_MESSAGE });
    expect(evidencias.getArchivo).not.toHaveBeenCalled();

    const token = entrar(ADM, ["ADM"]);
    const tipoMalo = await getArchivo(token, "RESULTADO");
    expect(tipoMalo.status).toBe(400);
    expect(tipoMalo.body).toEqual({
      message: "tipo de evidencia inválido (PLANILLA o FOTO)",
    });

    evidencias.getArchivo.mockResolvedValue(undefined);
    const sinCargar = await getArchivo(token, "FOTO");
    expect(sinCargar.status).toBe(404);
    expect(sinCargar.body).toEqual({ message: "La evidencia no está cargada." });
  });
});

describe("modelo — revisión por anexo y descarga del archivo", () => {
  it("revisarEvidencia decide el anexo y deriva el estado del reporte", async () => {
    // Sólo la FOTO está cargada: al aprobarla, el reporte queda Aprobado.
    pool.pitar.mockResolvedValueOnce([
      [
        {
          tipo: "FOTO",
          nombre_archivo: "foto-26-MAYM01.jpg",
          fecha_subida: "2026-12-05 10:00:00",
          id_empleado_subio: 9,
          revisada: 0,
          estado_revision: "Pendiente",
          bytes: 100,
        },
      ],
      [],
    ]);

    const aprobado = await EvidenciaModelReal.revisarEvidencia({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
      tipo: "FOTO",
      estado: "Aprobado",
    });

    expect(aprobado.estado_revision).toBe("Aprobado");
    expect(aprobado.revisada).toBe(true);
    expect(aprobado.estadoReporte).toBe("Aprobado");
    const [sqlAnexo, paramsAnexo] = pool.execute.mock.calls[0];
    const consultaAnexo = sqlAnexo.replace(/\s+/g, " ");
    expect(consultaAnexo).toContain("UPDATE partido_evidencias");
    expect(consultaAnexo).toContain(
      "SET estado_revision = ?, revisada = 1, motivo_rechazo = ?",
    );
    expect(consultaAnexo).toContain("tipo = ?");
    expect(paramsAnexo).toEqual(["Aprobado", null, 26, "MAYM01", "FOTO"]);
    const [sqlReporte, paramsReporte] = pool.execute.mock.calls[1];
    expect(sqlReporte.replace(/\s+/g, " ")).toContain("UPDATE partido_reportes");
    expect(paramsReporte).toEqual(["Aprobado", "Aprobado", 26, "MAYM01"]);

    // Un anexo Rechazado manda: el reporte queda Rechazado aunque el otro esté Aprobado.
    pool.pitar.mockResolvedValueOnce([
      [
        {
          tipo: "PLANILLA",
          estado_revision: "Aprobado",
          revisada: 1,
        },
        {
          tipo: "FOTO",
          estado_revision: "Pendiente",
          revisada: 0,
        },
      ],
      [],
    ]);
    const rechazado = await EvidenciaModelReal.revisarEvidencia({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
      tipo: "FOTO",
      estado: "Rechazado",
    });
    expect(rechazado.estadoReporte).toBe("Rechazado");

    // Con un anexo pendiente el reporte sigue EnRevision.
    pool.pitar.mockResolvedValueOnce([
      [
        { tipo: "PLANILLA", estado_revision: "Pendiente", revisada: 0 },
        { tipo: "FOTO", estado_revision: "Pendiente", revisada: 0 },
      ],
      [],
    ]);
    const enRevision = await EvidenciaModelReal.revisarEvidencia({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
      tipo: "PLANILLA",
      estado: "Aprobado",
    });
    expect(enRevision.estadoReporte).toBe("EnRevision");
  });

  it("revisarEvidencia devuelve null si el anexo no está cargado", async () => {
    pool.pitar.mockResolvedValueOnce([
      [{ tipo: "PLANILLA", estado_revision: "Pendiente", revisada: 0 }],
      [],
    ]);

    const resultado = await EvidenciaModelReal.revisarEvidencia({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
      tipo: "FOTO",
      estado: "Aprobado",
    });

    expect(resultado).toBeNull();
    expect(pool.execute).not.toHaveBeenCalled();
  });

  it("getArchivo selecciona el BLOB del tipo pedido", async () => {
    pool.pitar.mockResolvedValueOnce([
      [{ nombre_archivo: "foto-26-MAYM01.jpg", archivo: Buffer.from([1, 2]) }],
      [],
    ]);

    const fila = await EvidenciaModelReal.getArchivo({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
      tipo: "FOTO",
    });

    expect(fila.nombre_archivo).toBe("foto-26-MAYM01.jpg");
    const [sql, params] = pool.pitar.mock.calls[0];
    const consulta = sql.replace(/\s+/g, " ");
    expect(consulta).toContain("SELECT nombre_archivo, archivo");
    expect(consulta).toContain("FROM partido_evidencias");
    expect(params).toEqual([26, "MAYM01", "FOTO"]);
  });
});
