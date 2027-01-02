import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import sharp from "sharp";
import app from "../app.js";

// Evidencias de actuación por partido (4.12): contrato HTTP del wizard
// (metadatos, carga con compresión, envío a revisión con aviso a REV y
// resultado de la revisión). Los modelos se sustituyen por dobles; el bloque
// final usa el modelo REAL sobre un pool falso para fijar el SQL que evita
// exponer el BLOB y las llaves compuestas.
const {
  evidencias,
  usuarios,
  notificaciones,
  push,
  pool,
} = vi.hoisted(() => ({
  evidencias: {
    listarPorPartido: vi.fn(),
    upsertEvidencia: vi.fn(),
    getArchivo: vi.fn(),
    getReporte: vi.fn(),
    tienePagoEnPlanilla: vi.fn(),
    crearReporte: vi.fn(),
    reenviarReporte: vi.fn(),
    revisarReporte: vi.fn(),
    getPartidoInfo: vi.fn(),
    resultadoSubido: vi.fn(),
    getActuante: vi.fn(),
  },
  usuarios: {
    getById: vi.fn(),
    getRoleCodes: vi.fn(),
    getEmpleadoIdsPorRoles: vi.fn(),
  },
  notificaciones: { create: vi.fn() },
  push: { sendPushToEmployee: vi.fn() },
  pool: { pitar: vi.fn(), siscamp: vi.fn(), execute: vi.fn() },
}));

vi.mock("../models/evidencia.js", async () => {
  const actual = await vi.importActual("../models/evidencia.js");
  return { EvidenciaModel: evidencias, TIPOS_EVIDENCIA: actual.TIPOS_EVIDENCIA };
});
vi.mock("../models/usuario.js", () => ({ UsuarioModel: usuarios }));
vi.mock("../models/notificacion.js", () => ({ NotificacionModel: notificaciones }));
vi.mock("../services/pushService.js", () => push);
vi.mock("../config/db.js", () => ({
  db: {
    pitar: { query: pool.pitar, execute: pool.execute },
    siscamp: { query: pool.siscamp, execute: vi.fn() },
  },
}));

const { EvidenciaModel: EvidenciaModelReal } = await vi.importActual(
  "../models/evidencia.js",
);
const { construirUrlResultados, firmarTokenRef } = await vi.importActual(
  "../services/siscampResultados.js",
);
const { comprimirFotoEvidencia, MAX_EVIDENCIA_SIZE } = await vi.importActual(
  "../middlewares/uploadM.js",
);

const DENY_MESSAGE = "No tiene permisos para realizar esta acción";

const ADM = { id: 1, username: "admin", id_empleado: null, activo: 1 };
const ARB = { id: 9, username: "arb9", id_empleado: 9, activo: 1 };
const ARB_OTRO = { id: 10, username: "arb10", id_empleado: 10, activo: 1 };
const REV = { id: 11, username: "rev11", id_empleado: 11, activo: 1 };

const entrar = (user, roles) => {
  usuarios.getById.mockResolvedValue(user);
  usuarios.getRoleCodes.mockResolvedValue(roles);
  return jwt.sign({ id: user.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
};

const PARTIDO = {
  id_campeonato: 26,
  codigo: "MAYM01",
  id_cat: 11,
  id_grupo: 190,
  fecha: "2026-12-05",
  estado: "Jugado",
};

const BASE = "/api/partidos/26/MAYM01/evidencias";

const listar = (token) =>
  request(app).get(BASE).set("Authorization", `Bearer ${token}`);

const subir = (token, tipo, contenido, mimetype, nombre) => {
  const req = request(app)
    .post(BASE)
    .set("Authorization", `Bearer ${token}`)
    .field("tipo", tipo);
  if (contenido) req.attach("archivo", contenido, { filename: nombre, contentType: mimetype });
  return req;
};

const enviarReporte = (token) =>
  request(app)
    .post(`${BASE}/reporte`)
    .set("Authorization", `Bearer ${token}`);

const revisar = (token, body) =>
  request(app)
    .patch(`${BASE}/revision`)
    .set("Authorization", `Bearer ${token}`)
    .send(body);

const esperarDisparo = () => new Promise((resolve) => setImmediate(resolve));

const PDF = Buffer.from("%PDF-1.4 contenido");
const PNG = null; // se genera en beforeEach

let pngChico;

beforeEach(async () => {
  vi.clearAllMocks();
  delete process.env.SISCAMP_REF_SECRET;
  delete process.env.SISCAMP_RESULTADOS_URL;
  // El .env local (cargado por config/db.js) no debe teñir la suite: cada
  // prueba decide si hay secreto SSO.
  delete process.env.SISCAMP_SSO_SECRET;
  evidencias.getPartidoInfo.mockResolvedValue(PARTIDO);
  evidencias.listarPorPartido.mockResolvedValue([]);
  evidencias.resultadoSubido.mockResolvedValue(false);
  evidencias.getReporte.mockResolvedValue(undefined);
  evidencias.getActuante.mockResolvedValue([]);
  evidencias.upsertEvidencia.mockImplementation(async (args) => ({
    tipo: args.tipo,
    nombre_archivo: args.nombreArchivo,
    fecha_subida: "2026-12-05 10:00:00",
    id_empleado_subio: args.idEmpleadoSubio,
    revisada: false,
    bytes: args.archivo.length,
  }));
  evidencias.crearReporte.mockResolvedValue({
    id: 1,
    id_campeonato: 26,
    codigo_partido: "MAYM01",
    estado: "EnRevision",
    fecha_envio: "2026-12-05 10:05:00",
  });
  evidencias.revisarReporte.mockResolvedValue({
    id: 1,
    estado: "Aprobado",
    fecha_revision: "2026-12-05 11:00:00",
  });
  notificaciones.create.mockResolvedValue({ id: 5 });
  usuarios.getEmpleadoIdsPorRoles.mockResolvedValue([11]);
  pngChico =
    pngChico ??
    (await sharp({
      create: { width: 8, height: 8, channels: 3, background: { r: 200, g: 10, b: 10 } },
    })
      .png()
      .toBuffer());
});

afterEach(() => {
  delete process.env.SISCAMP_REF_SECRET;
  delete process.env.SISCAMP_RESULTADOS_URL;
  delete process.env.SISCAMP_SSO_SECRET;
});

describe("GET /api/partidos/:id/partidos/:codigo/evidencias", () => {
  it("un ADM recibe el estado del wizard con ambos tipos y el enlace SISCAMP", async () => {
    evidencias.resultadoSubido.mockResolvedValue(true);
    evidencias.listarPorPartido.mockResolvedValue([
      {
        tipo: "PLANILLA",
        nombre_archivo: "planilla-26-MAYM01.pdf",
        fecha_subida: "2026-12-05 10:00:00",
        id_empleado_subio: 9,
        revisada: false,
        estado_revision: "Aprobado",
        motivo_rechazo: null,
        fecha_revision: null,
        bytes: 1200,
      },
    ]);
    const token = entrar(ADM, ["ADM"]);

    const res = await listar(token);

    expect(res.status).toBe(200);
    expect(res.body.resultadoSubido).toBe(true);
    expect(res.body.resultadosUrl).toBe(
      "http://localhost/siscamp_new/partido-terminado.php?codPartido=MAYM01&idCamp=26&idCat=11&idGrupo=190&quick=1",
    );
    expect(res.body.evidencias).toEqual([
      {
        tipo: "PLANILLA",
        cargada: true,
        nombre_archivo: "planilla-26-MAYM01.pdf",
        fecha_subida: "2026-12-05 10:00:00",
        id_empleado_subio: 9,
        revisada: false,
        estado_revision: "Aprobado",
        motivo_rechazo: null,
        fecha_revision: null,
        bytes: 1200,
      },
      {
        tipo: "FOTO",
        cargada: false,
        nombre_archivo: null,
        fecha_subida: null,
        id_empleado_subio: null,
        revisada: false,
        estado_revision: null,
        motivo_rechazo: null,
        fecha_revision: null,
        bytes: null,
      },
    ]);
    expect(res.body.reporteEnviado).toBe(false);
    expect(res.body.estadoRevision).toBeNull();
  });

  it("refleja el reporte enviado y su estado de revisión", async () => {
    evidencias.getReporte.mockResolvedValue({
      estado: "Rechazado",
      fecha_envio: "2026-12-05 10:05:00",
    });
    const token = entrar(ADM, ["ADM"]);

    const res = await listar(token);

    expect(res.status).toBe(200);
    expect(res.body.reporteEnviado).toBe(true);
    expect(res.body.fechaEnvio).toBe("2026-12-05 10:05:00");
    expect(res.body.estadoRevision).toBe("Rechazado");
  });

  it("un ARB actuante puede leer y uno que no actuó recibe 403", async () => {
    evidencias.getActuante.mockResolvedValue([
      { id: 1, id_arbitro_des: 9, id_arbitro_act: null, estado_confirmacion: "Pendiente" },
    ]);
    const token = entrar(ARB, ["ARB"]);

    const ok = await listar(token);
    expect(ok.status).toBe(200);
    expect(evidencias.getActuante).toHaveBeenCalledWith({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
      idEmpleado: 9,
    });

    evidencias.getActuante.mockResolvedValue([]);
    const tokenOtro = entrar(ARB_OTRO, ["ARB"]);
    const prohibido = await listar(tokenOtro);
    expect(prohibido.status).toBe(403);
    expect(prohibido.body).toEqual({ message: DENY_MESSAGE });
  });

  it("404 cuando el partido no existe en SISCAMP", async () => {
    evidencias.getPartidoInfo.mockResolvedValue(undefined);
    const token = entrar(ADM, ["ADM"]);

    const res = await listar(token);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: "Partido no encontrado" });
  });

  it("400 con campeonato o código inválidos", async () => {
    const token = entrar(ADM, ["ADM"]);

    const malo1 = await request(app)
      .get("/api/partidos/abc/MAYM01/evidencias")
      .set("Authorization", `Bearer ${token}`);
    expect(malo1.status).toBe(400);
    expect(malo1.body).toEqual({ message: "id de campeonato inválido" });

    const malo2 = await request(app)
      .get("/api/partidos/26/MAYM01XX/evidencias")
      .set("Authorization", `Bearer ${token}`);
    expect(malo2.status).toBe(400);
    expect(malo2.body).toEqual({ message: "código de partido inválido" });
    expect(evidencias.getPartidoInfo).not.toHaveBeenCalled();
  });

  it("exige autenticación", async () => {
    const res = await request(app).get(BASE);

    expect(res.status).toBe(401);
  });
});

describe("POST /api/partidos/:id/:codigo/evidencias", () => {
  it("un ARB actuante confirmado sube la planilla y el servidor asigna el nombre", async () => {
    evidencias.getActuante.mockResolvedValue([
      { id: 1, id_arbitro_des: 9, id_arbitro_act: null, estado_confirmacion: "Confirmado" },
    ]);
    const token = entrar(ARB, ["ARB"]);

    const res = await subir(token, "PLANILLA", PDF, "application/pdf", "scan.pdf");

    expect(res.status).toBe(201);
    expect(res.body.message).toBe("Evidencia cargada exitosamente");
    expect(res.body.evidencia).toMatchObject({
      tipo: "PLANILLA",
      cargada: true,
      nombre_archivo: "planilla-26-MAYM01.pdf",
    });
    const args = evidencias.upsertEvidencia.mock.calls[0][0];
    expect(args).toMatchObject({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
      tipo: "PLANILLA",
      nombreArchivo: "planilla-26-MAYM01.pdf",
      idEmpleadoSubio: 9,
    });
    expect(Buffer.isBuffer(args.archivo)).toBe(true);
  });

  it("un ADM sube sin ser actuante y la foto se guarda como JPEG", async () => {
    const token = entrar(ADM, ["ADM"]);

    const res = await subir(token, "FOTO", pngChico, "image/png", "foto.png");

    expect(res.status).toBe(201);
    expect(res.body.evidencia.nombre_archivo).toBe("foto-26-MAYM01.jpg");
    const args = evidencias.upsertEvidencia.mock.calls[0][0];
    expect(args.archivo[0]).toBe(0xff);
    expect(args.archivo[1]).toBe(0xd8);
    expect(evidencias.getActuante).not.toHaveBeenCalled();
  });

  it("rechaza un tipo fuera del catálogo (RESULTADO no se guarda acá)", async () => {
    const token = entrar(ADM, ["ADM"]);

    const res = await subir(token, "RESULTADO", PDF, "application/pdf", "r.pdf");

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      message: "tipo de evidencia inválido (PLANILLA o FOTO)",
    });
    expect(evidencias.upsertEvidencia).not.toHaveBeenCalled();
  });

  it("409 cuando el partido todavía no está Jugado", async () => {
    evidencias.getPartidoInfo.mockResolvedValue({ ...PARTIDO, estado: "Programado" });
    const token = entrar(ADM, ["ADM"]);

    const res = await subir(token, "PLANILLA", PDF, "application/pdf", "scan.pdf");

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      message: "El partido aún no está Jugado; no se pueden cargar evidencias.",
    });
    expect(evidencias.upsertEvidencia).not.toHaveBeenCalled();
  });

  it("403 para un ARB que no actuó o que no confirmó su designación", async () => {
    const token = entrar(ARB_OTRO, ["ARB"]);
    const ajeno = await subir(token, "PLANILLA", PDF, "application/pdf", "scan.pdf");
    expect(ajeno.status).toBe(403);

    evidencias.getActuante.mockResolvedValue([
      { id: 1, id_arbitro_des: 9, id_arbitro_act: null, estado_confirmacion: "Pendiente" },
    ]);
    const tokenArb = entrar(ARB, ["ARB"]);
    const pendiente = await subir(tokenArb, "PLANILLA", PDF, "application/pdf", "scan.pdf");
    expect(pendiente.status).toBe(403);
    expect(pendiente.body).toEqual({ message: DENY_MESSAGE });
    expect(evidencias.upsertEvidencia).not.toHaveBeenCalled();
  });

  it("409 bloqueado si el reporte ya fue enviado para revisión", async () => {
    evidencias.getReporte.mockResolvedValue({ id: 1, estado: "EnRevision" });
  evidencias.tienePagoEnPlanilla.mockResolvedValue(false);
    const token = entrar(ADM, ["ADM"]);

    const res = await subir(token, "PLANILLA", PDF, "application/pdf", "scan.pdf");

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      message:
        "El reporte de actuación ya fue enviado para revisión; no se pueden modificar las evidencias.",
    });
    expect(evidencias.upsertEvidencia).not.toHaveBeenCalled();
  });

  it("400 si falta el archivo o el PDF supera 1 MB", async () => {
    const token = entrar(ADM, ["ADM"]);

    const sinArchivo = await subir(token, "PLANILLA");
    expect(sinArchivo.status).toBe(400);
    expect(sinArchivo.body).toEqual({ message: "El archivo es obligatorio" });

    const grande = Buffer.alloc(MAX_EVIDENCIA_SIZE + 1, 0x41);
    const pesado = await subir(token, "PLANILLA", grande, "application/pdf", "scan.pdf");
    expect(pesado.status).toBe(413);
    expect(pesado.body).toEqual({
      message: "El archivo supera el límite de 1 MB",
    });
    expect(evidencias.upsertEvidencia).not.toHaveBeenCalled();
  });

  it("la planilla en imagen se guarda comprimida como JPEG", async () => {
    const token = entrar(ADM, ["ADM"]);

    const res = await subir(token, "PLANILLA", pngChico, "image/png", "scan.png");

    expect(res.status).toBe(201);
    expect(res.body.evidencia).toMatchObject({
      tipo: "PLANILLA",
      nombre_archivo: "planilla-26-MAYM01.jpg",
    });
    const args = evidencias.upsertEvidencia.mock.calls[0][0];
    expect(args.nombreArchivo).toBe("planilla-26-MAYM01.jpg");
    expect(args.archivo[0]).toBe(0xff);
    expect(args.archivo[1]).toBe(0xd8);
    expect(args.archivo.length).toBeLessThanOrEqual(MAX_EVIDENCIA_SIZE);
  });

  it("400 si la imagen no se puede procesar", async () => {
    const token = entrar(ADM, ["ADM"]);

    const res = await subir(
      token,
      "PLANILLA",
      Buffer.from("no es una imagen"),
      "image/png",
      "scan.png",
    );

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: "No se pudo procesar la imagen" });
    expect(evidencias.upsertEvidencia).not.toHaveBeenCalled();
  });

  it("400 con tipo de archivo que no corresponde al tipo de evidencia", async () => {
    const token = entrar(ADM, ["ADM"]);

    const planillaMala = await subir(
      token,
      "PLANILLA",
      Buffer.from("texto plano"),
      "text/plain",
      "scan.txt",
    );
    expect(planillaMala.status).toBe(400);
    expect(planillaMala.body).toEqual({
      message: "Solo se permiten archivos PDF o imágenes JPG, PNG, WEBP o GIF",
    });

    const fotoMala = await subir(token, "FOTO", PDF, "application/pdf", "f.pdf");
    expect(fotoMala.status).toBe(400);
    expect(fotoMala.body).toEqual({
      message: "Solo se permiten imágenes JPG, PNG, WEBP o GIF",
    });
    expect(evidencias.upsertEvidencia).not.toHaveBeenCalled();
  });
});

describe("devolución de la revisión — reemplazo del archivo rechazado y reenvío", () => {
  const planillaRechazada = {
    tipo: "PLANILLA",
    estado_revision: "Rechazado",
    motivo_rechazo: "La planilla no se lee",
    revisada: true,
  };
  const fotoAprobada = {
    tipo: "FOTO",
    estado_revision: "Aprobado",
    motivo_rechazo: null,
    revisada: true,
  };

  it("solo deja reemplazar el archivo rechazado y luego reenvía a revisión", async () => {
    evidencias.getReporte.mockResolvedValue({ id: 1, estado: "Rechazado" });
    evidencias.listarPorPartido.mockResolvedValue([
      planillaRechazada,
      fotoAprobada,
    ]);
    const token = entrar(ADM, ["ADM"]);

    const buena = await subir(
      token,
      "PLANILLA",
      pngChico,
      "image/png",
      "scan.png",
    );
    expect(buena.status).toBe(201);

    const aprobada = await subir(token, "FOTO", pngChico, "image/png", "f.png");
    expect(aprobada.status).toBe(409);
    expect(aprobada.body).toEqual({
      message: "Solo se pueden reemplazar los archivos devueltos por el revisor.",
    });

    // Reenvío con un archivo aún rechazado: 409 con el mensaje de corrección.
    evidencias.resultadoSubido.mockResolvedValue(true);
    const sinCorregir = await enviarReporte(token);
    expect(sinCorregir.status).toBe(409);
    expect(sinCorregir.body).toEqual({
      message: "Corrige los archivos devueltos antes de reenviar el reporte.",
    });

    evidencias.listarPorPartido.mockResolvedValue([
      { ...planillaRechazada, estado_revision: "Pendiente", motivo_rechazo: null },
      fotoAprobada,
    ]);
    evidencias.reenviarReporte.mockResolvedValue({
      id: 1,
      estado: "EnRevision",
    });
    const reenvio = await enviarReporte(token);
    expect(reenvio.status).toBe(201);
    expect(reenvio.body.message).toBe(
      "Reporte de actuación reenviado para revisión",
    );
    expect(evidencias.reenviarReporte).toHaveBeenCalledWith({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
      idEmpleadoEnvio: null,
    });
    expect(evidencias.crearReporte).not.toHaveBeenCalled();
  });
});

describe("GET /api/partidos/:id/:codigo/evidencias/:tipo/archivo", () => {
  it("sirve el archivo con el Content-Type del formato guardado", async () => {
    const token = entrar(ADM, ["ADM"]);

    evidencias.getArchivo.mockResolvedValue({
      nombre_archivo: "planilla-26-MAYM01.jpg",
      archivo: Buffer.from([0xff, 0xd8]),
    });
    const imagen = await request(app)
      .get(`${BASE}/PLANILLA/archivo`)
      .set("Authorization", `Bearer ${token}`);

    expect(imagen.status).toBe(200);
    expect(imagen.headers["content-type"]).toContain("image/jpeg");
    expect(imagen.headers["content-disposition"]).toContain(
      'filename="planilla-26-MAYM01.jpg"',
    );

    evidencias.getArchivo.mockResolvedValue({
      nombre_archivo: "planilla-26-MAYM01.pdf",
      archivo: PDF,
    });
    const pdf = await request(app)
      .get(`${BASE}/PLANILLA/archivo`)
      .set("Authorization", `Bearer ${token}`);

    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toContain("application/pdf");
    expect(pdf.headers["content-disposition"]).toContain(
      'filename="planilla-26-MAYM01.pdf"',
    );
  });

  it("el árbitro actuante confirmado lee el archivo y otro árbitro no", async () => {
    evidencias.getArchivo.mockResolvedValue({
      nombre_archivo: "planilla-26-MAYM01.jpg",
      archivo: Buffer.from([0xff, 0xd8]),
    });
    evidencias.getActuante.mockResolvedValue([
      { id: 1, id_arbitro_des: 9, id_arbitro_act: null, estado_confirmacion: "Confirmado" },
    ]);
    const token = entrar(ARB, ["ARB"]);

    const propio = await request(app)
      .get(`${BASE}/PLANILLA/archivo`)
      .set("Authorization", `Bearer ${token}`);

    expect(propio.status).toBe(200);
    expect(propio.headers["content-type"]).toContain("image/jpeg");

    evidencias.getActuante.mockResolvedValue([]);
    const ajeno = await request(app)
      .get(`${BASE}/PLANILLA/archivo`)
      .set("Authorization", `Bearer ${entrar(ARB_OTRO, ["ARB"])}`);

    expect(ajeno.status).toBe(403);
    expect(ajeno.body).toEqual({ message: DENY_MESSAGE });

    // Un actuante que todavía no confirmó su designación tampoco lee el archivo.
    evidencias.getActuante.mockResolvedValue([
      { id: 1, id_arbitro_des: 9, id_arbitro_act: null, estado_confirmacion: "Pendiente" },
    ]);
    const sinConfirmar = await request(app)
      .get(`${BASE}/PLANILLA/archivo`)
      .set("Authorization", `Bearer ${entrar(ARB, ["ARB"])}`);

    expect(sinConfirmar.status).toBe(403);
    expect(sinConfirmar.body).toEqual({ message: DENY_MESSAGE });
  });
});

describe("POST /api/partidos/:id/:codigo/evidencias/reporte", () => {
  const todas = [
    { tipo: "PLANILLA", nombre_archivo: "planilla-26-MAYM01.pdf" },
    { tipo: "FOTO", nombre_archivo: "foto-26-MAYM01.jpg" },
  ];

  it("envía el reporte con todas las evidencias y avisa a cada empleado REV", async () => {
    evidencias.resultadoSubido.mockResolvedValue(true);
    evidencias.listarPorPartido.mockResolvedValue(todas);
    usuarios.getEmpleadoIdsPorRoles.mockResolvedValue([11, 12]);
    const token = entrar(ADM, ["ADM"]);

    const res = await enviarReporte(token);
    await esperarDisparo();

    expect(res.status).toBe(201);
    expect(res.body.message).toBe("Reporte de actuación enviado para revisión");
    expect(res.body.reporte.estado).toBe("EnRevision");
    expect(evidencias.crearReporte).toHaveBeenCalledWith({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
      idEmpleadoEnvio: null,
    });
    expect(usuarios.getEmpleadoIdsPorRoles).toHaveBeenCalledWith(["REV"]);
    expect(notificaciones.create).toHaveBeenCalledTimes(2);
    expect(notificaciones.create).toHaveBeenCalledWith({
      idEmpleado: 11,
      tipo: "reporte_actuacion_enviado",
      titulo: "Reporte de actuación para revisión",
      mensaje:
        "Reporte de actuación del partido MAYM01 del 05/12/2026 enviado para revisión.",
      idCampeonato: 26,
      codigoPartido: "MAYM01",
    });
    expect(push.sendPushToEmployee).toHaveBeenCalledWith(
      expect.objectContaining({ idEmpleado: 11 }),
    );
  });

  it("un fallo al notificar no cambia la respuesta", async () => {
    evidencias.resultadoSubido.mockResolvedValue(true);
    evidencias.listarPorPartido.mockResolvedValue(todas);
    notificaciones.create.mockRejectedValue(new Error("tabla ausente"));
    const token = entrar(ADM, ["ADM"]);

    const res = await enviarReporte(token);
    await esperarDisparo();

    expect(res.status).toBe(201);
  });

  it("409 si falta alguna evidencia o el resultado de SISCAMP", async () => {
    evidencias.resultadoSubido.mockResolvedValue(true);
    evidencias.listarPorPartido.mockResolvedValue([todas[0]]);
    const token = entrar(ADM, ["ADM"]);

    const sinFoto = await enviarReporte(token);
    expect(sinFoto.status).toBe(409);
    expect(sinFoto.body).toEqual({
      message: "No se puede enviar el reporte hasta cargar todas las evidencias.",
    });

    evidencias.resultadoSubido.mockResolvedValue(false);
    evidencias.listarPorPartido.mockResolvedValue(todas);
    const sinResultado = await enviarReporte(token);
    expect(sinResultado.status).toBe(409);
    expect(evidencias.crearReporte).not.toHaveBeenCalled();
  });

  it("409 si el reporte ya fue enviado (idempotencia del bloqueo)", async () => {
    evidencias.resultadoSubido.mockResolvedValue(true);
    evidencias.listarPorPartido.mockResolvedValue(todas);
    evidencias.getReporte.mockResolvedValue({ id: 1, estado: "Revisado" });
    const token = entrar(ADM, ["ADM"]);

    const res = await enviarReporte(token);

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      message: "El reporte de actuación ya fue enviado para revisión.",
    });
    expect(evidencias.crearReporte).not.toHaveBeenCalled();
  });

  it("403 para un ARB no actuante y 409 si el partido no está Jugado", async () => {
    const tokenOtro = entrar(ARB_OTRO, ["ARB"]);
    const ajeno = await enviarReporte(tokenOtro);
    expect(ajeno.status).toBe(403);

    evidencias.getPartidoInfo.mockResolvedValue({ ...PARTIDO, estado: "Programado" });
    const token = entrar(ADM, ["ADM"]);
    const programado = await enviarReporte(token);
    expect(programado.status).toBe(409);
    expect(programado.body).toEqual({
      message: "El partido aún no está Jugado; no se puede enviar el reporte.",
    });
  });
});

describe("PATCH /api/partidos/:id/:codigo/evidencias/revision", () => {
  it("un REV aprueba o rechaza el reporte", async () => {
    evidencias.getReporte.mockResolvedValue({ id: 1, estado: "EnRevision" });
  evidencias.tienePagoEnPlanilla.mockResolvedValue(false);
    const token = entrar(REV, ["REV"]);

    const res = await revisar(token, {
      estado: "Rechazado",
      motivo: "La foto no se lee",
    });

    expect(res.status).toBe(200);
    expect(res.body.estado).toBe("Aprobado");
    expect(evidencias.revisarReporte).toHaveBeenCalledWith({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
      estado: "Rechazado",
      motivo: "La foto no se lee",
    });

    evidencias.revisarReporte.mockClear();
    const sinMotivo = await revisar(token, { estado: "Rechazado" });
    expect(sinMotivo.status).toBe(400);
    expect(sinMotivo.body).toEqual({
      message: "El motivo del rechazo es obligatorio.",
    });
    expect(evidencias.revisarReporte).not.toHaveBeenCalled();
  });

  it("400 con estado fuera del catálogo y 409 si ya fue revisado", async () => {
    const token = entrar(REV, ["REV"]);

    const malo = await revisar(token, { estado: "EnRevision" });
    expect(malo.status).toBe(400);
    expect(malo.body).toEqual({
      message: "estado de revisión inválido (Aprobado o Rechazado)",
    });
    expect(evidencias.getReporte).not.toHaveBeenCalled();

    evidencias.getReporte.mockResolvedValue({ id: 1, estado: "Aprobado" });
    const repetido = await revisar(token, { estado: "Rechazado", motivo: "x" });
    expect(repetido.status).toBe(409);
    expect(repetido.body).toEqual({
      message: "La revisión ya fue aprobada; no se puede cambiar.",
    });
    expect(evidencias.revisarReporte).not.toHaveBeenCalled();
  });

  it("404 cuando el partido no tiene reporte enviado", async () => {
    evidencias.getReporte.mockResolvedValue(undefined);
    const token = entrar(REV, ["REV"]);

    const res = await revisar(token, { estado: "Aprobado" });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      message: "El partido no tiene reporte enviado para revisión.",
    });
  });

  it("sólo el rol REV puede revisar", async () => {
    const token = entrar(ADM, ["ADM"]);

    const res = await revisar(token, { estado: "Aprobado" });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ message: DENY_MESSAGE });
    expect(evidencias.getReporte).not.toHaveBeenCalled();
  });
});

describe("servicio SISCAMP — enlace de resultados", () => {
  it("firma el token r con HMAC-SHA256 igual que ref_encode de SISCAMP", () => {
    const secreto = "s".repeat(40);
    const token = firmarTokenRef(
      { v: 1, c: 26, t: 11, g: 190, p: "MAYM01" },
      secreto,
    );
    const [body, firma] = token.split(".");
    expect(
      JSON.parse(Buffer.from(body.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString()),
    ).toEqual({ v: 1, c: 26, t: 11, g: 190, p: "MAYM01" });
    const esperada = crypto
      .createHmac("sha256", secreto)
      .update(body)
      .digest("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(firma).toBe(esperada);
  });

  it("con secreto usa ?r=<token>; sin secreto cae a los parámetros legacy", () => {
    process.env.SISCAMP_REF_SECRET = "k".repeat(32);
    const conToken = construirUrlResultados({
      idCampeonato: 26,
      idCat: 11,
      idGrupo: 190,
      codigo: "MAYM01",
    });
    expect(conToken).toContain("partido-terminado.php?r=");
    expect(conToken).not.toContain("quick=1");

    delete process.env.SISCAMP_REF_SECRET;
    process.env.SISCAMP_RESULTADOS_URL =
      "https://siscamp.saavedrasportsgroup.com/partido-terminado.php";
    const legacy = construirUrlResultados({
      idCampeonato: 26,
      idCat: 11,
      idGrupo: 190,
      codigo: "MAYM01",
    });
    expect(legacy).toBe(
      "https://siscamp.saavedrasportsgroup.com/partido-terminado.php?codPartido=MAYM01&idCamp=26&idCat=11&idGrupo=190&quick=1",
    );
  });
});

describe("pase SSO hacia SISCAMP (?acceso=)", () => {
  const verificar = (url) => {
    const token = new URL(url).searchParams.get("acceso");
    expect(token).toBeTruthy();
    const [body, firma] = token.split(".");
    const esperada = crypto
      .createHmac("sha256", process.env.SISCAMP_SSO_SECRET)
      .update(body)
      .digest("base64url");
    expect(firma).toBe(esperada);
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  };

  it("un ARB actuante recibe el pase con su identificador", async () => {
    process.env.SISCAMP_SSO_SECRET = "s".repeat(32);
    evidencias.getActuante.mockResolvedValue([
      { estado_confirmacion: "Confirmado" },
    ]);

    const res = await listar(entrar(ARB, ["ARB"]));

    expect(res.status).toBe(200);
    const payload = verificar(res.body.resultadosUrl);
    expect(payload).toMatchObject({
      v: 1,
      c: 26,
      p: "MAYM01",
      rol: "ARB",
      a: "arb9",
    });
    expect(payload.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
    expect(payload.exp).toBeLessThanOrEqual(
      Math.floor(Date.now() / 1000) + 300,
    );
  });

  it("un ADM recibe el pase sin identificador de árbitro", async () => {
    process.env.SISCAMP_SSO_SECRET = "s".repeat(32);

    const res = await listar(entrar(ADM, ["ADM"]));

    expect(res.status).toBe(200);
    const payload = verificar(res.body.resultadosUrl);
    expect(payload.rol).toBe("ADM");
    expect(payload).not.toHaveProperty("a");
  });
});

describe("compresión de la foto de evidencia — máximo 1 MB", () => {
  it("comprime una imagen ruidosa grande a JPEG de hasta 1024 px y ≤ 1 MB", async () => {
    const ancho = 1500;
    const alto = 1500;
    const ruido = crypto.randomBytes(ancho * alto * 3);
    const original = await sharp(ruido, {
      raw: { width: ancho, height: alto, channels: 3 },
    })
      .png()
      .toBuffer();
    expect(original.length).toBeGreaterThan(MAX_EVIDENCIA_SIZE);

    const salida = await comprimirFotoEvidencia(original);

    expect(salida.length).toBeLessThanOrEqual(MAX_EVIDENCIA_SIZE);
    const meta = await sharp(salida).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBeLessThanOrEqual(1024);
    expect(meta.height).toBeLessThanOrEqual(1024);
  });
});

describe("modelo — SQL de evidencias contra pool falso", () => {
  it("listarPorPartido proyecta metadatos sin seleccionar el BLOB", async () => {
    pool.pitar.mockResolvedValue([
      [
        {
          tipo: "FOTO",
          nombre_archivo: "foto-26-MAYM01.jpg",
          fecha_subida: "2026-12-05 10:00:00",
          id_empleado_subio: 9,
          revisada: 1,
          bytes: 100,
        },
      ],
      [],
    ]);

    const filas = await EvidenciaModelReal.listarPorPartido({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
    });

    expect(filas).toEqual([
      {
        tipo: "FOTO",
        nombre_archivo: "foto-26-MAYM01.jpg",
        fecha_subida: "2026-12-05 10:00:00",
        id_empleado_subio: 9,
        revisada: true,
        bytes: 100,
      },
    ]);
    const [sql, params] = pool.pitar.mock.calls[0];
    const consulta = sql.replace(/\s+/g, " ");
    expect(params).toEqual([26, "MAYM01"]);
    expect(consulta).toContain("OCTET_LENGTH(archivo) AS bytes");
    expect(consulta).not.toMatch(/SELECT[^]*\barchivo\b,/);
    expect(consulta).toContain("WHERE id_campeonato = ? AND codigo_partido = ?");
  });

  it("upsertEvidencia hace upsert por la clave única y limpia revisada", async () => {
    pool.execute.mockResolvedValue([{ affectedRows: 1 }]);
    pool.pitar.mockResolvedValue([
      [
        {
          tipo: "PLANILLA",
          nombre_archivo: "planilla-26-MAYM01.pdf",
          fecha_subida: "2026-12-05 10:00:00",
          id_empleado_subio: 9,
          revisada: 0,
          bytes: 3,
        },
      ],
      [],
    ]);

    const fila = await EvidenciaModelReal.upsertEvidencia({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
      tipo: "PLANILLA",
      nombreArchivo: "planilla-26-MAYM01.pdf",
      archivo: Buffer.from("abc"),
      idEmpleadoSubio: 9,
    });

    expect(fila.tipo).toBe("PLANILLA");
    expect(fila.revisada).toBe(false);
    const [sql, params] = pool.execute.mock.calls[0];
    const consulta = sql.replace(/\s+/g, " ");
    expect(consulta).toContain("INSERT INTO partido_evidencias");
    expect(consulta).toContain("ON DUPLICATE KEY UPDATE");
    expect(consulta).toContain("revisada = 0");
    expect(params.slice(0, 4)).toEqual([
      26,
      "MAYM01",
      "PLANILLA",
      "planilla-26-MAYM01.pdf",
    ]);
    expect(Buffer.isBuffer(params[4])).toBe(true);
    expect(params[5]).toBe(9);
  });

  it("getPartidoInfo y resultadoSubido leen SISCAMP en modo lectura", async () => {
    pool.siscamp
      .mockResolvedValueOnce([[PARTIDO], []])
      .mockResolvedValueOnce([[{ 1: 1 }], []])
      .mockResolvedValueOnce([[], []]);

    const partido = await EvidenciaModelReal.getPartidoInfo({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
    });
    expect(partido).toEqual(PARTIDO);
    const [sqlPartido, paramsPartido] = pool.siscamp.mock.calls[0];
    const consultaPartido = sqlPartido.replace(/\s+/g, " ");
    expect(consultaPartido).toContain("IdCat AS id_cat");
    expect(consultaPartido).toContain("IdGrupo AS id_grupo");
    expect(consultaPartido).toContain("FROM v_partidos");
    expect(paramsPartido).toEqual([26, "MAYM01"]);

    const subido = await EvidenciaModelReal.resultadoSubido({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
    });
    expect(subido).toBe(true);
    const [sqlRes, paramsRes] = pool.siscamp.mock.calls[1];
    expect(sqlRes.replace(/\s+/g, " ")).toContain(
      "FROM resultados_partidos WHERE id_campeonato = ? AND codigo_partido = ?",
    );
    expect(paramsRes).toEqual([26, "MAYM01"]);

    const sinSubir = await EvidenciaModelReal.resultadoSubido({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
    });
    expect(sinSubir).toBe(false);
  });

  it("getActuante busca por designado o por quien actuó", async () => {
    pool.pitar.mockResolvedValue([[{ id: 1 }], []]);

    await EvidenciaModelReal.getActuante({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
      idEmpleado: 9,
    });

    const [sql, params] = pool.pitar.mock.calls[0];
    const consulta = sql.replace(/\s+/g, " ");
    expect(consulta).toContain("(id_arbitro_des = ? OR id_arbitro_act = ?)");
    expect(params).toEqual([26, "MAYM01", 9, 9]);
  });

  it("revisarReporte marca revisada en las evidencias sólo si cambió el reporte", async () => {
    pool.execute.mockResolvedValueOnce([{ affectedRows: 0 }]);
    const nadie = await EvidenciaModelReal.revisarReporte({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
      estado: "Aprobado",
    });
    expect(nadie).toBeNull();
    expect(pool.execute).toHaveBeenCalledTimes(1);

    pool.execute.mockResolvedValueOnce([{ affectedRows: 1 }]);
    pool.pitar.mockResolvedValueOnce([[{ id: 1, estado: "Aprobado" }], []]);
    const actualizado = await EvidenciaModelReal.revisarReporte({
      idCampeonato: 26,
      codigoPartido: "MAYM01",
      estado: "Aprobado",
    });
    expect(actualizado.estado).toBe("Aprobado");
    const [sqlEvidencias, paramsEvidencias] = pool.execute.mock.calls[2];
    expect(sqlEvidencias.replace(/\s+/g, " ")).toContain(
      "UPDATE partido_evidencias SET revisada = 1, estado_revision = ?, motivo_rechazo = ?",
    );
    expect(paramsEvidencias).toEqual(["Aprobado", null, 26, "MAYM01"]);
  });
});

describe("estado de evidencias en Mis Partidos", () => {
  it("listarPorEmpleado expone el estado del reporte del partido", async () => {
    const { DesignacionModel } = await vi.importActual("../models/designacion.js");
    pool.pitar.mockResolvedValueOnce([
      [
        {
          id: 44,
          id_campeonato: 26,
          codigo_partido: "MAYM01",
          id_funcion: 1,
          funcion_codigo: "R1",
          funcion_nombre: "Primer árbitro",
          id_arbitro_des: 9,
          id_arbitro_act: null,
          estado_confirmacion: "Confirmado",
          estado_evidencias: "EnRevision",
        },
      ],
      [],
    ]);
    pool.siscamp.mockResolvedValueOnce([
      [
        {
          id_campeonato: 26,
          codigo_partido: "MAYM01",
          fecha: "2026-12-05",
          hora: "08:00:00",
          lugar: "Coliseo",
          equipo_1: "A",
          equipo_2: "B",
          categoria: "Mayores",
          rama: "Mixta",
          estado: "Jugado",
        },
      ],
      [],
    ]);

    const filas = await DesignacionModel.listarPorEmpleado(9);

    expect(filas[0].estado_evidencias).toBe("EnRevision");
    expect(filas[0].estado).toBe("Jugado");
    const [sql] = pool.pitar.mock.calls[0];
    const consulta = sql.replace(/\s+/g, " ");
    expect(consulta).toContain("LEFT JOIN partido_reportes pr");
    expect(consulta).toContain("pr.id_campeonato = pa.id_campeonato");
    expect(consulta).toContain("pr.estado AS estado_evidencias");
    // Estado de pago del partido: habilitado solo con evidencias aprobadas.
    expect(consulta).toContain("END AS estado_pago");
    expect(consulta).toContain("WHEN pr.estado <> 'Aprobado' THEN NULL");
    expect(consulta).toContain("THEN 'EN_PLANILLA'");
    expect(consulta).toContain("THEN 'PAGADO'");
    expect(consulta).toContain("af1.codigo = 'R1'");
    expect(consulta).toContain("THEN 'HABILITADO'");
  });

  it("el rol REV es asignable y destinatario de la notificación", async () => {
    const { UsuarioController } = await vi.importActual("../controllers/usuariosC.js");
    expect(UsuarioController.ROLES_VALIDOS).toContain("REV");
  });
});
