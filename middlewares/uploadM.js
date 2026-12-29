import multer from "multer";
import sharp from "sharp";

/**
 * File-upload middleware for employee annexes.
 *
 * Annexes are stored as MEDIUMBLOB in `empleados_anexos.archivo_anexo`, so the
 * file is kept in memory and handed to the model as a Buffer (no disk writes).
 * Only PDF files up to 1 MB are accepted.
 */

export const ALLOWED_ANEXO_MIME = "application/pdf";
export const MAX_ANEXO_SIZE = 1 * 1024 * 1024; // 1 MB in bytes

// Employee photo (`empleados.foto`, MEDIUMBLOB). Stored in memory and handed to
// the model as a Buffer, same as annexes; only common image types are accepted.
export const ALLOWED_FOTO_MIMES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
];
export const MAX_FOTO_SIZE = 1 * 1024 * 1024; // 1 MB in bytes

// Lado máximo de la foto almacenada y calidad de re-codificación: el cliente
// declara `image/jpeg` (pitar-app/src/utils/photoUrl.js), así que el contenido
// guardado se alinea con ese tipo.
export const FOTO_LADO_MAXIMO = 512;
export const FOTO_JPEG_CALIDAD = 82;

// Evidencias de actuación por partido (`partido_evidencias.archivo`): el
// archivo guardado nunca supera 1 MB. Las imágenes pueden llegar más grandes
// (hasta 10 MB) y se comprimen en la API; el PDF de la planilla tiene 1 MB
// como límite de entrada.
export const MAX_EVIDENCIA_SIZE = 1 * 1024 * 1024; // 1 MB
export const MAX_EVIDENCIA_ENTRADA = 10 * 1024 * 1024; // 10 MB
export const EVIDENCIA_FOTO_LADO_MAXIMO = 1024;

/**
 * Redimensiona la foto a un máximo de 512x512 conservando la proporción y la
 * re-codifica a JPEG antes de guardarla.
 *
 * Contrato never-throw: si el procesamiento falla (buffer corrupto, formato
 * inesperado, memoria) se devuelve el buffer original y el error queda en
 * consola. Un fallo de la imagen nunca rompe el guardado del expediente.
 *
 * @param {Buffer} buffer
 * @returns {Promise<Buffer>}
 */
export const redimensionarFoto = async (buffer) => {
  try {
    const redimensionada = await sharp(buffer)
      .resize({
        width: FOTO_LADO_MAXIMO,
        height: FOTO_LADO_MAXIMO,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: FOTO_JPEG_CALIDAD })
      .toBuffer();

    // Re-codificar un PNG chico puede pesar MÁS que el original: en ese caso se
    // conserva el original, siempre que ya esté dentro de los límites.
    if (redimensionada.length <= buffer.length) return redimensionada;

    const { width = 0, height = 0 } = await sharp(buffer).metadata();
    if (width <= FOTO_LADO_MAXIMO && height <= FOTO_LADO_MAXIMO) return buffer;
    return redimensionada;
  } catch (error) {
    console.error(
      "No se pudo redimensionar la foto; se guarda el original:",
      error.message,
    );
    return buffer;
  }
};

const storage = multer.memoryStorage();

// Reject anything that is not a PDF with a clear, user-facing message.
const fileFilter = (req, file, cb) => {
  if (file.mimetype === ALLOWED_ANEXO_MIME) {
    return cb(null, true);
  }
  return cb(new Error("Solo se permiten archivos PDF"));
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_ANEXO_SIZE },
});

const uploadSingleAnexo = upload.single("archivo");

// Reject anything that is not a supported image type.
const fotoFileFilter = (req, file, cb) => {
  if (ALLOWED_FOTO_MIMES.includes(file.mimetype)) {
    return cb(null, true);
  }
  return cb(new Error("Solo se permiten imágenes JPG, PNG, WEBP o GIF"));
};

const uploadFotoMulter = multer({
  storage: multer.memoryStorage(),
  fileFilter: fotoFileFilter,
  limits: { fileSize: MAX_FOTO_SIZE },
}).single("foto");
/**
 * Translate an upload failure into a JSON response instead of letting the raw
 * error bubble up (which would crash the request with an HTML 500).
 *
 * - Oversized files -> 413 Payload Too Large
 * - Any other upload error (wrong type, unexpected field, ...) -> 400
 *
 * @param {Error} err
 * @param {import("express").Response} res
 * @returns {import("express").Response}
 */
export const handleUploadError = (
  err,
  res,
  sizeMessage = "El archivo supera el límite de 1 MB",
) => {
  if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ message: sizeMessage });
  }
  return res
    .status(400)
    .json({ message: err.message || "Error al procesar el archivo" });
};

/**
 * Ready-to-use middleware: parses a single PDF from the `archivo` field into
 * `req.file` (in-memory) and maps any upload error to JSON.
 *
 * @type {import("express").RequestHandler}
 */
export const uploadAnexo = (req, res, next) => {
  uploadSingleAnexo(req, res, (err) => {
    if (err) {
      return handleUploadError(err, res);
    }
    if (!req.file) {
      return res
        .status(400)
        .json({ message: "El archivo PDF es obligatorio" });
    }
    return next();
  });
};

/**
 * Ready-to-use middleware for the employee photo: parses a single image from the
 * `foto` field into `req.file` (in-memory) and maps any upload error to JSON.
 *
 * The photo is OPTIONAL: a PATCH may update other fields without replacing the
 * image, so a missing file is not an error.
 *
 * @type {import("express").RequestHandler}
 */
export const uploadFoto = (req, res, next) => {
  uploadFotoMulter(req, res, (err) => {
    if (err) {
      return handleUploadError(err, res, "La imagen supera el límite de 1 MB");
    }
    return next();
  });
};

/**
 * Comprime la foto de una evidencia de actuación a JPEG de máximo 1024 px por
 * lado hasta que pese como máximo 1 MB, bajando calidad y luego dimensiones.
 *
 * @param {Buffer} buffer
 * @returns {Promise<Buffer>}
 */
export const comprimirFotoEvidencia = async (buffer) => {
  const intentos = [
    { lado: 1024, calidad: 82 },
    { lado: 1024, calidad: 70 },
    { lado: 1024, calidad: 58 },
    { lado: 800, calidad: 70 },
    { lado: 800, calidad: 58 },
    { lado: 640, calidad: 55 },
  ];
  for (const intento of intentos) {
    const salida = await sharp(buffer)
      .rotate()
      .resize({
        width: intento.lado,
        height: intento.lado,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: intento.calidad })
      .toBuffer();
    if (salida.length <= MAX_EVIDENCIA_SIZE) return salida;
  }
  throw new Error("La imagen supera el límite de 1 MB");
};

// Las evidencias no filtran MIME en multer: `tipo` llega en el mismo
// multipart y el controlador valida el tipo real del archivo.
const uploadEvidenciaMulter = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_EVIDENCIA_ENTRADA },
}).single("archivo");

/**
 * Parsea el archivo de una evidencia desde el campo `archivo` (en memoria) y
 * traduce cualquier fallo de multer a JSON.
 *
 * @type {import("express").RequestHandler}
 */
export const uploadEvidencia = (req, res, next) => {
  uploadEvidenciaMulter(req, res, (err) => {
    if (err) {
      return handleUploadError(
        err,
        res,
        "El archivo supera el límite permitido",
      );
    }
    if (!req.file) {
      return res.status(400).json({ message: "El archivo es obligatorio" });
    }
    return next();
  });
};
