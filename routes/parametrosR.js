import { Router } from "express";
import { AuthMiddleware } from "../middlewares/authM.js";
import { ParametrosController } from "../controllers/parametrosC.js";

const parametrosRouter = Router();

// Rutas fijas primero, y sin comodines después: cualquier ruta nueva tiene que
// quedar antes de un `/:param` que pudiera capturarla.
parametrosRouter.get(
  "/ubicaciones",
  AuthMiddleware,
  ParametrosController.getUbicaciones,
);
parametrosRouter.get("/bancos", AuthMiddleware, ParametrosController.getBancos);

parametrosRouter.get("/", AuthMiddleware, ParametrosController.getParametros);

export default parametrosRouter;
