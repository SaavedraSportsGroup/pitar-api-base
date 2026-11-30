import { Router } from "express";
import { NotificacionController } from "../controllers/notificacionC.js";
import { AuthMiddleware } from "../middlewares/authM.js";

// In-app tray: every authenticated user reads and updates only their own notices
// (the controller scopes every query to req.user.id_empleado), so no role gate is
// needed on top of authentication.
const notificacionesRouter = Router();

// The literal segments are declared before the /:id route.
notificacionesRouter.get("/", AuthMiddleware, NotificacionController.listar);
notificacionesRouter.get(
  "/no-leidas",
  AuthMiddleware,
  NotificacionController.noLeidas,
);
notificacionesRouter.patch(
  "/leidas",
  AuthMiddleware,
  NotificacionController.marcarTodas,
);
notificacionesRouter.patch(
  "/:id/leida",
  AuthMiddleware,
  NotificacionController.marcarLeida,
);

export default notificacionesRouter;
