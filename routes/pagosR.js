import { Router } from "express";
import { PagoController } from "../controllers/pagoC.js";
import { AuthMiddleware } from "../middlewares/authM.js";
import { requireRole } from "../middlewares/roleM.js";

// Fase 8 privilege set (S5). The read audience includes the Contador, so it is
// wider than the one /api/actuaciones uses (ADM/GER/SUP); only ADM and CNT
// operate (tariffs, report, mark as paid), and ARB sees nothing but its own
// payments.
const canReadPagos = requireRole("ADM", "GER", "SUP", "CNT");
const canReadPagoEmpleado = requireRole("ADM", "GER", "SUP", "CNT", "ARB");
const canManagePagos = requireRole("ADM", "CNT");

const PRIVILEGED_CODES = ["ADM", "GER", "SUP", "CNT"];
const DENY_MESSAGE = "No tiene permisos para realizar esta acción";

const forbidden = (res) => res.status(403).json({ message: DENY_MESSAGE });

const isPrivileged = (req) =>
  Array.isArray(req.user?.roleCodes) &&
  req.user.roleCodes.some((code) => PRIVILEGED_CODES.includes(code));

const ownsEmpleado = (req, idEmpleado) =>
  idEmpleado != null &&
  req.user?.id_empleado != null &&
  String(idEmpleado) === String(req.user.id_empleado);

// Same property guard as routes/actuacionesR.js, with the pagos privilege set
// (CNT included): ARB may only read its own `id_empleado`. Fail-closed: no user,
// no roles or no id_empleado → 403.
const requireOwnEmpleadoParam = (paramName) => (req, res, next) => {
  if (!req.user) return forbidden(res);
  if (isPrivileged(req)) return next();
  if (ownsEmpleado(req, req.params[paramName])) return next();
  return forbidden(res);
};

const pagosRouter = Router();

// Literal segments are declared before the parameterised ones.
pagosRouter.get("/tarifas", AuthMiddleware, canReadPagos, PagoController.listarTarifas);
pagosRouter.put("/tarifas", AuthMiddleware, canManagePagos, PagoController.guardarTarifa);
pagosRouter.get("/pendientes", AuthMiddleware, canReadPagos, PagoController.listarPendientes);
pagosRouter.get("/empleado/:idEmpleado", AuthMiddleware, canReadPagoEmpleado, requireOwnEmpleadoParam("idEmpleado"), PagoController.listarPorEmpleado);
pagosRouter.get("/", AuthMiddleware, canReadPagos, PagoController.listarPagos);
pagosRouter.get("/habilitados", AuthMiddleware, canReadPagos, PagoController.listarHabilitados);

// Planilla para pago: agrupa los partidos a pagar en una fecha y cierra con
// pago total o parcial; el CNT marca después lo que realmente se pagó.
pagosRouter.get("/planillas", AuthMiddleware, canReadPagos, PagoController.listarPlanillas);
pagosRouter.post("/planillas", AuthMiddleware, canManagePagos, PagoController.crearPlanilla);
pagosRouter.get("/planillas/:idPlanilla", AuthMiddleware, canReadPagos, PagoController.getPlanilla);
pagosRouter.get("/planillas/:idPlanilla/archivo", AuthMiddleware, canReadPagos, PagoController.descargarPlanilla);
pagosRouter.patch("/planillas/:idPlanilla/pago-total", AuthMiddleware, canManagePagos, PagoController.pagoTotalPlanilla);
pagosRouter.patch("/planillas/:idPlanilla/pago-parcial", AuthMiddleware, canManagePagos, PagoController.pagoParcialPlanilla);
pagosRouter.patch("/planillas/:idPlanilla/anular", AuthMiddleware, canManagePagos, PagoController.anularPlanilla);

export default pagosRouter;
