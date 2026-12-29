import { ActuacionModel } from "../models/actuacion.js";
import { PagoModel } from "../models/pago.js";

const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;
const ESTADOS_PAGO = ["REPORTADO", "PAGADO"];

// The date is accepted only when it round-trips through `YYYY-MM-DD`: `new Date`
// happily rolls a non-existent calendar date over (2026-02-30 becomes 2026-03-02,
// 2026-04-31 becomes 2026-05-01), so the parsed components must match the input.
// The value is parsed without a zone suffix, i.e. in local time, and read back the
// same way. An empty value means "sin filtro".
const fechaValida = (valor) => {
  if (valor == null || valor === "") return null;
  // A repeated query parameter arrives as an array; it is not a date.
  if (typeof valor !== "string") return undefined;
  if (!FECHA_RE.test(valor)) return undefined;
  const d = new Date(`${valor}T00:00:00`);
  if (Number.isNaN(d.getTime())) return undefined;
  const [anio, mes, dia] = valor.split("-").map(Number);
  const existe =
    d.getFullYear() === anio && d.getMonth() + 1 === mes && d.getDate() === dia;
  return existe ? valor : undefined;
};

const enteroPositivo = (raw) => {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
};

// Payments are whole pesos: the value is an integer between 0 and the largest
// integer a DECIMAL(12,2) can hold. Decimals are rejected instead of being
// silently rounded (S8). Strings are accepted only when they carry a plain
// value: "abc", "" and " " are not numbers.
const VALOR_MAXIMO = 9999999999;

const esValorValido = (n) =>
  Number.isInteger(n) && n >= 0 && n <= VALOR_MAXIMO;

const valorTarifa = (raw) => {
  if (typeof raw === "number") return esValorValido(raw) ? raw : null;
  if (typeof raw !== "string") return null;
  const texto = raw.trim();
  if (texto === "") return null;
  const n = Number(texto);
  return esValorValido(n) ? n : null;
};

// Optional filters shared by S9 and S10. Returns `{ error }` with the message to
// answer, or `{ filtros }` ready for the model.
const leerFiltros = (query) => {
  const desde = fechaValida(query.desde);
  const hasta = fechaValida(query.hasta);
  if (desde === undefined || hasta === undefined) {
    return { error: "Las fechas deben tener formato YYYY-MM-DD" };
  }
  if (desde && hasta && desde > hasta) {
    return { error: "El rango de fechas está invertido" };
  }

  let idCampeonato = null;
  if (query.idCampeonato != null && query.idCampeonato !== "") {
    idCampeonato = enteroPositivo(query.idCampeonato);
    if (!idCampeonato) return { error: "idCampeonato inválido" };
  }

  let idEmpleado = null;
  if (query.idEmpleado != null && query.idEmpleado !== "") {
    idEmpleado = enteroPositivo(query.idEmpleado);
    if (!idEmpleado) return { error: "idEmpleado inválido" };
  }

  return { filtros: { desde, hasta, idCampeonato, idEmpleado } };
};

// Expected business outcomes the model signals by code (S11). Anything else is an
// unexpected failure: it keeps the generic 500 and is logged.
const RESPUESTAS = new Map([
  ["ACTUACION_NO_ENCONTRADA", { estado: 404, message: "Actuación no encontrada." }],
  ["PAGO_NO_ENCONTRADO", { estado: 404, message: "Pago no encontrado." }],
  [
    "NO_PAGABLE",
    {
      estado: 409,
      message: "Sólo se paga lo que el árbitro actuó en un partido jugado.",
    },
  ],
  ["YA_PAGADO", { estado: 409, message: "El pago ya está registrado como pagado." }],
  ["NO_REPORTADO", { estado: 409, message: "Primero hay que reportar el pago." }],
]);

const responderError = (res, error, contexto) => {
  // The 422 message names the function code and the campeonato the caller asked
  // about, so it is built from the failure instead of the table.
  if (error?.code === "SIN_TARIFA") {
    return res.status(422).json({
      message: `No hay tarifa definida para la función ${error.funcionCodigo} ni para el campeonato ${error.idCampeonato}.`,
    });
  }

  const respuesta = RESPUESTAS.get(error?.code);
  if (respuesta) {
    return res.status(respuesta.estado).json({ message: respuesta.message });
  }

  console.error(contexto, error);
  return res.status(500).json({ message: "Error interno del servidor" });
};

export class PagoController {
  // GET /api/pagos/tarifas
  static listarTarifas = async (req, res) => {
    try {
      return res.json(await PagoModel.listarTarifas());
    } catch (error) {
      return responderError(res, error, "Error al listar tarifas de pago.");
    }
  };

  // PUT /api/pagos/tarifas
  static guardarTarifa = async (req, res) => {
    try {
      const idFuncion = enteroPositivo(req.body?.idFuncion);
      // `id_campeonato = 0` is the documented default-value sentinel (S2), so an
      // omitted, null or zero campeonato all mean "default".
      const crudo = req.body?.idCampeonato;
      const idCampeonato = crudo == null || crudo === "" ? 0 : Number(crudo);

      if (
        !idFuncion ||
        !Number.isInteger(idCampeonato) ||
        idCampeonato < 0
      ) {
        return res
          .status(400)
          .json({ message: "Campeonato o función inválidos." });
      }

      // S4: la tarifa por defecto (`id_campeonato = 0`) exige el año, que debe
      // ser un entero entre 2000 y 2100; la de un campeonato lo ignora y se
      // guarda siempre con `anio = 0`.
      let anio = 0;
      if (idCampeonato === 0) {
        anio = Number(req.body?.anio);
        if (
          req.body?.anio == null ||
          req.body?.anio === "" ||
          !Number.isInteger(anio) ||
          anio < 2000 ||
          anio > 2100
        ) {
          return res.status(400).json({
            message: "El año debe ser un número entero entre 2000 y 2100.",
          });
        }
      }

      const valor = valorTarifa(req.body?.valor);
      if (valor == null) {
        return res.status(400).json({
          message:
            "El valor debe ser un número entero mayor o igual a 0.",
        });
      }

      // S4/S12: los niveles válidos son los del catálogo vivo (`tablas_codigos`),
      // no una constante; el nivel vacío se admite porque las funciones de
      // ORGANIZACION (DC/CA/PA) no llevan categoría (S1).
      const nivel = req.body?.nivel ?? "";
      const categorias = await PagoModel.categoriasTarifa();
      const niveles = categorias.map((categoria) => categoria.nivel);
      if (typeof nivel !== "string" || !["", ...niveles].includes(nivel)) {
        return res.status(400).json({
          message: `El nivel debe ser uno de: ${niveles.join(", ")}.`,
        });
      }

      // The campeonato lives in SISCAMP (no local table), so only the function
      // can be checked against the catalogue; its ambito decides which level
      // combinations are valid.
      const ambito = await PagoModel.funcionAmbito(idFuncion);
      if (!ambito) {
        return res
          .status(400)
          .json({ message: "Campeonato o función inválidos." });
      }
      if (ambito === "PARTIDO" && nivel === "") {
        return res.status(400).json({
          message: "El nivel es obligatorio para las funciones de cancha.",
        });
      }
      if (ambito === "ORGANIZACION" && nivel !== "") {
        return res.status(400).json({
          message:
            "El nivel debe estar vacío para las funciones de organización.",
        });
      }

      return res
        .status(201)
        .json(
          await PagoModel.guardarTarifa({
            idCampeonato,
            idFuncion,
            nivel,
            anio,
            valor,
          }),
        );
    } catch (error) {
      return responderError(res, error, "Error al guardar la tarifa de pago.");
    }
  };

  // GET /api/pagos/pendientes
  static listarPendientes = async (req, res) => {
    try {
      const { error, filtros } = leerFiltros(req.query);
      if (error) return res.status(400).json({ message: error });

      return res.json(await PagoModel.listarPendientes(filtros));
    } catch (error) {
      return responderError(res, error, "Error al listar pagos pendientes.");
    }
  };

  // GET /api/pagos
  static listarPagos = async (req, res) => {
    try {
      const { error, filtros } = leerFiltros(req.query);
      if (error) return res.status(400).json({ message: error });

      const crudo = req.query.estado;
      let estado = null;
      if (crudo != null && crudo !== "") {
        if (!ESTADOS_PAGO.includes(crudo)) {
          return res.status(400).json({
            message: `estado debe ser uno de: ${ESTADOS_PAGO.join(", ")}`,
          });
        }
        estado = crudo;
      }

      return res.json(await PagoModel.listarPagos({ ...filtros, estado }));
    } catch (error) {
      return responderError(res, error, "Error al listar reportes de pago.");
    }
  };

  // GET /api/pagos/empleado/:idEmpleado
  static listarPorEmpleado = async (req, res) => {
    try {
      const idEmpleado = enteroPositivo(req.params.idEmpleado);
      if (!idEmpleado) {
        return res.status(400).json({ message: "idEmpleado inválido" });
      }

      if (!(await ActuacionModel.empleadoExiste(idEmpleado))) {
        return res.status(404).json({ message: "Empleado no encontrado" });
      }

      return res.json(await PagoModel.listarPorEmpleado(idEmpleado));
    } catch (error) {
      return responderError(
        res,
        error,
        "Error al listar los pagos del empleado.",
      );
    }
  };

  // PATCH /api/pagos/actuaciones/:idPartidosArbitro/reporte
  static reportar = async (req, res) => {
    try {
      const idPartidosArbitro = enteroPositivo(req.params.idPartidosArbitro);
      if (!idPartidosArbitro) {
        return res.status(400).json({ message: "idPartidosArbitro inválido" });
      }

      return res.json(await PagoModel.reportar(idPartidosArbitro));
    } catch (error) {
      return responderError(res, error, "Error al reportar el pago.");
    }
  };

  // PATCH /api/pagos/:idPago/pago
  static marcarPagado = async (req, res) => {
    try {
      const idPago = enteroPositivo(req.params.idPago);
      if (!idPago) {
        return res.status(400).json({ message: "idPago inválido" });
      }

      return res.json(await PagoModel.marcarPagado(idPago));
    } catch (error) {
      return responderError(res, error, "Error al marcar el pago como pagado.");
    }
  };
}
