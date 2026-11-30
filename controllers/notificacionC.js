import { NotificacionModel } from "../models/notificacion.js";

// Every route answers for the caller's OWN employee record (req.user.id_empleado,
// projected by v_usuarios). A user without an employee row has no notices, so the
// set is empty instead of a 403: a forbidden badge would break the sidebar for
// privileged accounts that carry no employee record.
const propio = (req) =>
  req.user?.id_empleado == null ? null : Number(req.user.id_empleado);

const invalidId = (raw) => {
  const n = Number(raw);
  return !Number.isInteger(n) || n <= 0;
};

const noEncontrada = "Notificación no encontrada";

export class NotificacionController {
  // GET /api/notificaciones
  static listar = async (req, res) => {
    try {
      const idEmpleado = propio(req);
      if (!idEmpleado) return res.json([]);
      return res.json(await NotificacionModel.listarPorEmpleado(idEmpleado));
    } catch (error) {
      console.log("Error al obtener notificaciones.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // GET /api/notificaciones/no-leidas
  static noLeidas = async (req, res) => {
    try {
      const idEmpleado = propio(req);
      if (!idEmpleado) return res.json({ total: 0 });
      return res.json({ total: await NotificacionModel.contarNoLeidas(idEmpleado) });
    } catch (error) {
      console.log("Error al contar notificaciones no leídas.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // PATCH /api/notificaciones/:id/leida
  static marcarLeida = async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (invalidId(id)) {
        return res.status(400).json({ message: "id de notificación inválido" });
      }

      const idEmpleado = propio(req);
      if (!idEmpleado) return res.status(404).json({ message: noEncontrada });

      const fila = await NotificacionModel.marcarLeida({ id, idEmpleado });
      if (!fila) return res.status(404).json({ message: noEncontrada });

      return res.json(fila);
    } catch (error) {
      console.log("Error al marcar la notificación como leída.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // PATCH /api/notificaciones/leidas
  static marcarTodas = async (req, res) => {
    try {
      const idEmpleado = propio(req);
      if (!idEmpleado) return res.json({ actualizadas: 0 });
      const actualizadas = await NotificacionModel.marcarTodasLeidas(idEmpleado);
      return res.json({ actualizadas });
    } catch (error) {
      console.log("Error al marcar todas las notificaciones como leídas.", error);
      return res.status(500).json({ message: "Error interno del servidor" });
    }
  };
}
