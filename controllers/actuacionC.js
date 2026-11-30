import { ActuacionModel } from "../models/actuacion.js";

const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;

const fechaValida = (valor) => {
  if (valor == null || valor === "") return null;
  if (!FECHA_RE.test(valor)) return undefined;
  const d = new Date(`${valor}T00:00:00`);
  return Number.isNaN(d.getTime()) ? undefined : valor;
};

export class ActuacionController {
  // GET /api/actuaciones/empleado/:idEmpleado?desde&hasta&idCampeonato
  static listarPorEmpleado = async (req, res) => {
    try {
      const idEmpleado = Number(req.params.idEmpleado);
      if (!Number.isInteger(idEmpleado) || idEmpleado <= 0) {
        return res.status(400).json({ message: "idEmpleado inválido" });
      }

      const desde = fechaValida(req.query.desde);
      const hasta = fechaValida(req.query.hasta);
      if (desde === undefined || hasta === undefined) {
        return res
          .status(400)
          .json({ message: "Las fechas deben tener formato YYYY-MM-DD" });
      }
      if (desde && hasta && desde > hasta) {
        return res
          .status(400)
          .json({ message: "El rango de fechas está invertido" });
      }

      let idCampeonato = null;
      if (req.query.idCampeonato != null && req.query.idCampeonato !== "") {
        idCampeonato = Number(req.query.idCampeonato);
        if (!Number.isInteger(idCampeonato) || idCampeonato <= 0) {
          return res.status(400).json({ message: "idCampeonato inválido" });
        }
      }

      if (!(await ActuacionModel.empleadoExiste(idEmpleado))) {
        return res.status(404).json({ message: "Empleado no encontrado" });
      }

      const actuaciones = await ActuacionModel.listarPorEmpleado({
        idEmpleado,
        desde,
        hasta,
        idCampeonato,
      });

      // Mismo contrato que los demás GET: un array plano.
      res.json(actuaciones);
    } catch (error) {
      console.error("Error al listar actuaciones:", error);
      res.status(500).json({ message: "Error interno del servidor" });
    }
  };
}
