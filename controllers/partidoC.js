import { CampeonatoModel } from "../models/campeonato.js";
import { DesignacionModel } from "../models/designacion.js";

const RE_FECHA = /^\d{4}-\d{2}-\d{2}$/;
// "HH:MM" / "HH:MM:SS" with a real hour and minute: 25:99 is a 400, not an
// empty window.
const RE_HORA = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

// Normalize "HH:MM" / "HH:MM:SS" to a lexicographically comparable "HH:MM:SS"
// (same convention as controllers/disponibilidadC.js).
const normalizeHora = (hora) => (hora.length === 5 ? `${hora}:00` : hora);

// Key of one match inside the pending-functions Map returned by the model:
// `codigo` alone is NOT unique in SISCAMP (composite PK with the campeonato).
const clavePartido = (partido) => `${partido.id_campeonato}:${partido.codigo}`;

// Contract order: hora ascendente, luego campeonato, luego número de partido.
const compararPartidos = (a, b) =>
  String(a.hora ?? "").localeCompare(String(b.hora ?? "")) ||
  String(a.campeonato ?? "").localeCompare(String(b.campeonato ?? "")) ||
  Number(a.numero) - Number(b.numero);

export class PartidoController {
  // GET /api/partidos/pendientes?fecha=YYYY-MM-DD&hora_inicio=HH:MM&hora_fin=HH:MM
  //
  // Matches of the ACTIVE competitions, state `Programado`, whose start time
  // falls inside the half-open window [hora_inicio, hora_fin), that still have
  // at least one `arbitros_funciones` function uncovered. Matches and
  // competitions are read from SISCAMP and the designations from PITAR; the two
  // pools cannot be joined, so both sources are merged here.
  // Payload: [{ id_campeonato, campeonato, codigo, numero, fecha, hora, lugar,
  //             categoria, rama, equipo_1, equipo_2, estado,
  //             funciones_pendientes: [{ id_funcion, codigo, nombre }],
  //             misFunciones: [{ id, id_funcion, codigo, nombre }] }]
  // Con `id_empleado` también se incluyen los partidos donde ese empleado ya
  // tiene una designación aunque no queden funciones pendientes.
  // ordered by hora, campeonato, numero. Roles ADM/GER/SUP guard the route.
  static pendientes = async (req, res) => {
    try {
      const { fecha, hora_inicio, hora_fin, id_empleado } = req.query;

      if (
        typeof fecha !== "string" ||
        !fecha ||
        typeof hora_inicio !== "string" ||
        !hora_inicio ||
        typeof hora_fin !== "string" ||
        !hora_fin
      ) {
        return res.status(400).json({
          message: "fecha, hora_inicio y hora_fin son obligatorios",
        });
      }
      if (!RE_FECHA.test(fecha)) {
        return res
          .status(400)
          .json({ message: "fecha debe tener el formato YYYY-MM-DD" });
      }
      if (!RE_HORA.test(hora_inicio)) {
        return res.status(400).json({
          message: "hora_inicio debe tener el formato HH:MM o HH:MM:SS",
        });
      }
      if (!RE_HORA.test(hora_fin)) {
        return res.status(400).json({
          message: "hora_fin debe tener el formato HH:MM o HH:MM:SS",
        });
      }

      const horaInicio = normalizeHora(hora_inicio);
      const horaFin = normalizeHora(hora_fin);
      if (horaInicio >= horaFin) {
        return res
          .status(400)
          .json({ message: "hora_inicio debe ser anterior a hora_fin" });
      }

      // `id_empleado` es opcional: con él se muestran también los partidos
      // que ese empleado ya tiene asignados en la franja.
      let idEmpleado = null;
      if (id_empleado !== undefined && id_empleado !== "") {
        if (
          typeof id_empleado !== "string" ||
          !/^\d+$/.test(id_empleado) ||
          Number(id_empleado) <= 0
        ) {
          return res.status(400).json({
            message: "id_empleado debe ser un número entero positivo",
          });
        }
        idEmpleado = Number(id_empleado);
      }

      const partidos = await CampeonatoModel.partidosEnVentana({
        fecha,
        horaInicio,
        horaFin,
      });
      const funcionesPendientes =
        await DesignacionModel.funcionesPendientesPorPartido(partidos);
      const misFunciones = idEmpleado
        ? await DesignacionModel.misFuncionesPorPartido(partidos, idEmpleado)
        : new Map();

      const items = partidos
        .map((partido) => ({
          ...partido,
          funciones_pendientes: funcionesPendientes.get(clavePartido(partido)) ?? [],
          misFunciones: misFunciones.get(clavePartido(partido)) ?? [],
        }))
        .filter(
          (partido) =>
            partido.funciones_pendientes.length > 0 ||
            partido.misFunciones.length > 0,
        )
        .sort(compararPartidos);

      return res.json(items);
    } catch (error) {
      console.log("Error al obtener los partidos pendientes.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };
}
