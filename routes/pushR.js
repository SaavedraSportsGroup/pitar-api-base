import { Router } from "express";
import { PushController } from "../controllers/pushC.js";
import { AuthMiddleware } from "../middlewares/authM.js";

// Web Push subscriptions: same auth gate as /api/notificaciones. The controller
// scopes every operation to req.user.id_empleado, so no role gate is needed.
const pushRouter = Router();

pushRouter.get("/clave-publica", AuthMiddleware, PushController.clavePublica);
pushRouter.get("/suscripciones", AuthMiddleware, PushController.listar);
pushRouter.post("/suscripciones", AuthMiddleware, PushController.suscribir);
pushRouter.delete("/suscripciones", AuthMiddleware, PushController.eliminar);

export default pushRouter;
