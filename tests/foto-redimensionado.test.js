import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import sharp from "sharp";
import app from "../app.js";
import { MAX_FOTO_SIZE } from "../middlewares/uploadM.js";

// Redimensionado de la foto en servidor. El modelo se sustituye: se verifica el
// buffer que llega a guardarse (JPEG de máximo 512x512) y el contrato
// never-throw, no la columna MEDIUMBLOB.
const { empleados, usuarios } = vi.hoisted(() => ({
  empleados: {
    getById: vi.fn(),
    updateEmpleado: vi.fn(),
  },
  usuarios: { getById: vi.fn(), getRoleCodes: vi.fn() },
}));

vi.mock("../models/empleado.js", () => ({
  EmpleadoModel: empleados,
  TIPOS_ANEXO: ["DNI", "RUT", "CCB"],
}));
vi.mock("../models/usuario.js", () => ({ UsuarioModel: usuarios }));

const ADM = { id: 1, username: "admin", id_empleado: null, activo: 1, roles: ["ADM"] };

const entrar = () => {
  usuarios.getById.mockResolvedValue(ADM);
  usuarios.getRoleCodes.mockResolvedValue(ADM.roles);
  return jwt.sign({ id: ADM.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
};

// Dos fotos sintéticas y deterministas: una "foto grande" (ruido, JPEG de alta
// calidad) y una PNG con degradado, para probar la re-codificación.
const fotoGrande = async () => {
  const width = 800;
  const height = 600;
  const raw = Buffer.alloc(width * height * 3);
  let semilla = 42;
  for (let i = 0; i < raw.length; i++) {
    semilla = (semilla * 1103515245 + 12345) & 0x7fffffff;
    raw[i] = (semilla >> 16) & 255;
  }
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 100 })
    .toBuffer();
};

const fotoPng = async () => {
  const width = 900;
  const height = 600;
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 3;
      raw[offset] = x & 255;
      raw[offset + 1] = y & 255;
      raw[offset + 2] = (x + y) & 255;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
};

const subirFoto = (token, buffer, nombre, tipo) =>
  request(app)
    .patch("/api/empleados/5")
    .set("Authorization", `Bearer ${token}`)
    .attach("foto", buffer, { filename: nombre, contentType: tipo });

const bufferGuardado = () => empleados.updateEmpleado.mock.calls[0][1].foto;

beforeEach(() => {
  vi.clearAllMocks();
  empleados.updateEmpleado.mockResolvedValue({
    message: "Información básica actualizada exitosamente",
    rows: { affectedRows: 1 },
  });
});

describe("PATCH /api/empleados/:id con foto", () => {
  it("reduce una imagen grande a un JPEG de 512 como máximo", async () => {
    const original = await fotoGrande();
    expect(original.length).toBeLessThan(MAX_FOTO_SIZE);
    const token = entrar();

    const res = await subirFoto(token, original, "foto.jpg", "image/jpeg");

    expect(res.status).toBe(200);
    const guardado = bufferGuardado();
    expect(Buffer.isBuffer(guardado)).toBe(true);
    // JPEG: la foto se guarda como image/jpeg, que es lo que el cliente declara.
    expect(guardado.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(guardado.length).toBeLessThan(original.length);
    const meta = await sharp(guardado).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBe(512);
    expect(meta.height).toBe(384);
  });

  it("re-codifica a JPEG una PNG conservando la proporción", async () => {
    const original = await fotoPng();
    const token = entrar();

    const res = await subirFoto(token, original, "foto.png", "image/png");

    expect(res.status).toBe(200);
    const meta = await sharp(bufferGuardado()).metadata();
    expect(meta.format).toBe("jpeg");
    expect(meta.width).toBe(512);
    expect(meta.height).toBe(341);
  });

  it("guarda el buffer original sin lanzar cuando el procesamiento falla", async () => {
    const original = Buffer.from("esto no es una imagen");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const token = entrar();

    const res = await subirFoto(token, original, "foto.jpg", "image/jpeg");

    expect(res.status).toBe(200);
    expect(bufferGuardado()).toEqual(original);
    expect(errorSpy).toHaveBeenCalled();
  });

  it("conserva la foto almacenada cuando la petición no envía imagen", async () => {
    const token = entrar();

    const res = await request(app)
      .patch("/api/empleados/5")
      .set("Authorization", `Bearer ${token}`)
      .field("telefono", "3001234567");

    expect(res.status).toBe(200);
    expect("foto" in empleados.updateEmpleado.mock.calls[0][1]).toBe(false);
  });

  it("limpia la foto cuando el cliente pide eliminarla", async () => {
    const token = entrar();

    const res = await request(app)
      .patch("/api/empleados/5")
      .set("Authorization", `Bearer ${token}`)
      .field("eliminar_foto", "1");

    expect(res.status).toBe(200);
    expect(bufferGuardado()).toBeNull();
  });

  it("sigue rechazando una imagen de más de 1 MB con 413", async () => {
    const enorme = Buffer.alloc(MAX_FOTO_SIZE + 1024, 1);
    const token = entrar();

    const res = await subirFoto(token, enorme, "foto.jpg", "image/jpeg");

    expect(res.status).toBe(413);
    expect(res.body).toEqual({ message: "La imagen supera el límite de 1 MB" });
    expect(empleados.updateEmpleado).not.toHaveBeenCalled();
  });
});
