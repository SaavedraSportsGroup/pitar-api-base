import { Router } from "express";
import { ActuacionController } from "../controllers/actuacionC.js";
import { AuthMiddleware } from "../middlewares/authM.js";
import { requireRole } from "../middlewares/roleM.js";

// Misma audiencia que /api/designaciones: todo el módulo consulta. ADM/GER/SUP
// pueden ver a cualquier empleado; un usuario sólo-ARB ve únicamente el suyo
// (req.user.id_empleado).
const canReadActuaciones = requireRole("ADM", "GER", "SUP", "ARB");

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

// Fail-closed: sin usuario, sin roles o sin id_empleado → 403.
const requireOwnEmpleadoParam = (paramName) => (req, res, next) => {
  if (!req.user) return forbidden(res);
  if (isPrivileged(req)) return next();
  if (ownsEmpleado(req, req.params[paramName])) return next();
  return forbidden(res);
};

const actuacionesRouter = Router();

// GET /api/actuaciones/empleado/:idEmpleado
actuacionesRouter.get(
  "/empleado/:idEmpleado",
  AuthMiddleware,
  canReadActuaciones,
  requireOwnEmpleadoParam("idEmpleado"),
  ActuacionController.listarPorEmpleado,
);

export default actuacionesRouter;
