import ExcelJS from "exceljs";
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

const hoyLocal = () => {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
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
  ["PLANILLA_NO_ENCONTRADA", { estado: 404, message: "Planilla no encontrada." }],
  ["PLANILLA_CERRADA", { estado: 409, message: "La planilla ya está cerrada." }],
  [
    "NO_PAGADOS_VACIO",
    { estado: 400, message: "Debes seleccionar al menos un partido no pagado." },
  ],
  [
    "PARCIAL_SIN_PAGADOS",
    {
      estado: 400,
      message: "El pago parcial debe dejar al menos un partido pagado.",
    },
  ],
  [
    "NO_PAGADO_AJENO",
    { estado: 400, message: "El partido seleccionado no está en la planilla." },
  ],
]);

const responderError = (res, error, contexto) => {
  // The 422 message names the function code and the campeonato the caller asked
  // about, so it is built from the failure instead of the table.
  if (error?.code === "SIN_TARIFA") {
    return res.status(422).json({
      message: `No hay tarifa definida para la función ${error.funcionCodigo} ni para el campeonato ${error.idCampeonato}.`,
    });
  }

  if (error?.code === "PARTIDO_NO_HABILITADO") {
    return res.status(409).json({
      message: `El partido ${error.codigoPartido} no está habilitado para pago.`,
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

      const [pagos, habilitados] = await Promise.all([
        PagoModel.listarPorEmpleado(idEmpleado),
        PagoModel.listarPendientes({ idEmpleado }),
      ]);
      return res.json({ pagos, habilitados });
    } catch (error) {
      return responderError(
        res,
        error,
        "Error al listar los pagos del empleado.",
      );
    }
  };

  // GET /api/pagos/habilitados — partidos listos para pagar, agrupados por partido.
  static listarHabilitados = async (req, res) => {
    try {
      const { error, filtros } = leerFiltros(req.query);
      if (error) return res.status(400).json({ message: error });
      return res.json(await PagoModel.listarHabilitados(filtros));
    } catch (error) {
      return responderError(res, error, "Error al listar partidos habilitados.");
    }
  };

  // POST /api/pagos/planillas — crea la planilla Abierta con los partidos dados.
  static crearPlanilla = async (req, res) => {
    try {
      const fechaCruda = req.body?.fecha;
      const fechaPago =
        fechaCruda == null || fechaCruda === ""
          ? hoyLocal()
          : fechaValida(fechaCruda);
      if (fechaPago === undefined || fechaPago === null) {
        return res
          .status(400)
          .json({ message: "La fecha debe tener formato YYYY-MM-DD" });
      }

      const partidos = req.body?.partidos;
      if (!Array.isArray(partidos) || partidos.length === 0) {
        return res
          .status(400)
          .json({ message: "Debes seleccionar al menos un partido." });
      }
      const limpios = [];
      const vistos = new Set();
      for (const partido of partidos) {
        const idCampeonato = enteroPositivo(partido?.idCampeonato);
        const codigoPartido =
          typeof partido?.codigoPartido === "string"
            ? partido.codigoPartido.trim()
            : "";
        if (!idCampeonato || !codigoPartido || codigoPartido.length > 7) {
          return res
            .status(400)
            .json({ message: "Partido inválido en la planilla." });
        }
        const clave = `${idCampeonato}-${codigoPartido}`;
        if (vistos.has(clave)) {
          return res
            .status(400)
            .json({ message: "Hay partidos repetidos en la planilla." });
        }
        vistos.add(clave);
        limpios.push({ idCampeonato, codigoPartido });
      }

      const planilla = await PagoModel.crearPlanilla({
        fechaPago,
        idEmpleadoCrea: req.user?.id_empleado ?? null,
        partidos: limpios,
      });
      return res
        .status(201)
        .json({ message: "Planilla para pago creada", planilla });
    } catch (error) {
      return responderError(res, error, "Error al crear la planilla para pago.");
    }
  };

  // GET /api/pagos/planillas
  static listarPlanillas = async (req, res) => {
    try {
      return res.json(await PagoModel.listarPlanillas());
    } catch (error) {
      return responderError(res, error, "Error al listar planillas para pago.");
    }
  };

  // GET /api/pagos/planillas/:idPlanilla
  static getPlanilla = async (req, res) => {
    try {
      const idPlanilla = enteroPositivo(req.params.idPlanilla);
      if (!idPlanilla) {
        return res.status(400).json({ message: "idPlanilla inválido" });
      }
      const planilla = await PagoModel.getPlanilla(idPlanilla);
      if (!planilla) {
        return res.status(404).json({ message: "Planilla no encontrada." });
      }
      const detalle = await PagoModel.detallePlanilla(idPlanilla);
      return res.json({ planilla, detalle });
    } catch (error) {
      return responderError(res, error, "Error al consultar la planilla.");
    }
  };

  // GET /api/pagos/planillas/:idPlanilla/archivo — Excel de la planilla.
  static descargarPlanilla = async (req, res) => {
    try {
      const idPlanilla = enteroPositivo(req.params.idPlanilla);
      if (!idPlanilla) {
        return res.status(400).json({ message: "idPlanilla inválido" });
      }
      const planilla = await PagoModel.getPlanilla(idPlanilla);
      if (!planilla) {
        return res.status(404).json({ message: "Planilla no encontrada." });
      }
      const filas = await PagoModel.filasPlanillaPago(idPlanilla);

      const libro = new ExcelJS.Workbook();
      const hoja = libro.addWorksheet("Planilla");
      hoja.columns = [
        { header: "Campeonato", key: "campeonato", width: 28 },
        { header: "Partido", key: "codigoPartido", width: 12 },
        { header: "Fecha del partido", key: "fechaPartido", width: 16 },
        { header: "Función", key: "funcionCodigo", width: 10 },
        { header: "Árbitro", key: "empleadoNombre", width: 32 },
        { header: "Documento", key: "documento", width: 16 },
        { header: "Banco", key: "banco", width: 22 },
        { header: "Entidad", key: "entidadFinanciera", width: 22 },
        { header: "Tipo de cuenta", key: "tipoCuenta", width: 16 },
        { header: "Número de cuenta", key: "numeroCuenta", width: 22 },
        { header: "Valor", key: "valor", width: 14 },
      ];
      filas.forEach((fila) => hoja.addRow(fila));
      const total = filas.reduce((suma, fila) => suma + (fila.valor ?? 0), 0);
      const filaTotal = hoja.addRow({});
      filaTotal.getCell(10).value = "Total";
      filaTotal.getCell(11).value = total;

      const buffer = Buffer.from(await libro.xlsx.writeBuffer());
      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      );
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="planilla-pago-${planilla.idPlanilla}-${planilla.fechaPago}.xlsx"`,
      );
      res.setHeader("Cache-Control", "private, no-store");
      return res.send(buffer);
    } catch (error) {
      return responderError(res, error, "Error al generar el Excel de la planilla.");
    }
  };

  // PATCH /api/pagos/planillas/:idPlanilla/pago-total
  static pagoTotalPlanilla = async (req, res) => {
    try {
      const idPlanilla = enteroPositivo(req.params.idPlanilla);
      if (!idPlanilla) {
        return res.status(400).json({ message: "idPlanilla inválido" });
      }
      const planilla = await PagoModel.pagoTotalPlanilla(idPlanilla);
      return res.json({
        message: "Planilla pagada en su totalidad",
        planilla,
      });
    } catch (error) {
      return responderError(res, error, "Error al registrar el pago total.");
    }
  };

  // PATCH /api/pagos/planillas/:idPlanilla/pago-parcial { noPagados: [...] }
  static pagoParcialPlanilla = async (req, res) => {
    try {
      const idPlanilla = enteroPositivo(req.params.idPlanilla);
      if (!idPlanilla) {
        return res.status(400).json({ message: "idPlanilla inválido" });
      }
      const noPagados = req.body?.noPagados;
      if (!Array.isArray(noPagados) || noPagados.length === 0) {
        return res.status(400).json({
          message: "Debes seleccionar al menos un partido no pagado.",
        });
      }
      const limpios = [];
      for (const partido of noPagados) {
        const idCampeonato = enteroPositivo(partido?.idCampeonato);
        const codigoPartido =
          typeof partido?.codigoPartido === "string"
            ? partido.codigoPartido.trim()
            : "";
        if (!idCampeonato || !codigoPartido || codigoPartido.length > 7) {
          return res
            .status(400)
            .json({ message: "Partido inválido en la planilla." });
        }
        limpios.push({ idCampeonato, codigoPartido });
      }
      const planilla = await PagoModel.pagoParcialPlanilla(idPlanilla, limpios);
      return res.json({
        message: "Planilla cerrada con pago parcial",
        planilla,
      });
    } catch (error) {
      return responderError(res, error, "Error al registrar el pago parcial.");
    }
  };

  // PATCH /api/pagos/planillas/:idPlanilla/anular
  static anularPlanilla = async (req, res) => {
    try {
      const idPlanilla = enteroPositivo(req.params.idPlanilla);
      if (!idPlanilla) {
        return res.status(400).json({ message: "idPlanilla inválido" });
      }
      const anulada = await PagoModel.anularPlanilla(idPlanilla);
      return res.json({ message: "Planilla anulada", ...anulada });
    } catch (error) {
      return responderError(res, error, "Error al anular la planilla.");
    }
  };
}
