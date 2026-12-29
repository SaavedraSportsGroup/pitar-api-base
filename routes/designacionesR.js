import { Router } from "express";
import { DesignacionController } from "../controllers/designacionC.js";
import { AuthMiddleware } from "../middlewares/authM.js";
import { requireRole } from "../middlewares/roleM.js";

// Same audience as /api/disponibilidad: the whole Partidos/Disponibilidad
// module roles can consult. ADM/GER/SUP manage ANY employee's view; an ARB-only
// user sees ONLY their own `id_empleado` (req.user.id_empleado).
const canReadDesignaciones = requireRole("ADM", "GER", "SUP", "ARB");

const PRIVILEGED_CODES = ["ADM", "GER", "SUP"];
const DENY_MESSAGE = "No tiene permisos para realizar esta acción";

const forbidden = (res) => res.status(403).json({ message: DENY_MESSAGE });

const isPrivileged = (req) =>
  Array.isArray(req.user?.roleCodes) &&
  req.user.roleCodes.some((code) => PRIVILEGED_CODES.includes(code));

const ownsEmpleado = (req, idEmpleado) =>
  idEmpleado != null &&
  req.user?.id_empleado != null &&
  String(idEmpleado) === String(req.user.id_empleado);

// The consulted employee comes from the URL param: non-privileged users must
// own it. Fail-closed: missing user, missing roles, or null id_empleado → 403.
const requireOwnEmpleadoParam = (paramName) => (req, res, next) => {
  if (!req.user) return forbidden(res);
  if (isPrivileged(req)) return next();
  if (ownsEmpleado(req, req.params[paramName])) return next();
  return forbidden(res);
};

const designacionesRouter = Router();

// PATCH /api/designaciones/:id/confirmacion
// Body: { estado: "Confirmado" | "Pendiente" }. El propio árbitro designado
// confirma; ADM/GER revierte. La propiedad de la designación se verifica en el
// controlador contra req.user.id_empleado (aquí no hay :idEmpleado en la URL).
designacionesRouter.patch(
  "/:id/confirmacion",
  AuthMiddleware,
  requireRole("ARB", "ADM", "GER"),
  DesignacionController.confirmacion,
);

// PATCH /api/designaciones/:id/funcion
// Body: { id_funcion }. Mueve la asignación del árbitro a otra función del
// mismo partido; sólo antes de la fecha/hora del partido. Mismos roles que
// asignan designaciones (ADM/GER/SUP).
designacionesRouter.patch(
  "/:id/funcion",
  AuthMiddleware,
  requireRole("ADM", "GER", "SUP"),
  DesignacionController.cambiarFuncion,
);

// GET /api/designaciones/empleado/:idEmpleado
// The employee's own designations (as designated referee) with partido data.
designacionesRouter.get(
  "/empleado/:idEmpleado",
  AuthMiddleware,
  canReadDesignaciones,
  requireOwnEmpleadoParam("idEmpleado"),
  DesignacionController.listarPorEmpleado,
);

export default designacionesRouter;