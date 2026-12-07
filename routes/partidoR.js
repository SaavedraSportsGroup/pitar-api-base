import { Router } from "express";
import { PartidoController } from "../controllers/partidoC.js";
import { AuthMiddleware } from "../middlewares/authM.js";
import { requireRole } from "../middlewares/roleM.js";

// Partidos module (SISCAMP read-only). Only the roles that can assign referees
// (ADM/GER/SUP) need this listing: it feeds the quick-designation modal of the
// availability calendar, which shows the matches still missing functions in an
// employee's time window.
const canAssign = requireRole("ADM", "GER", "SUP");

const partidoRouter = Router();

partidoRouter.get(
  "/pendientes",
  AuthMiddleware,
  canAssign,
  PartidoController.pendientes,
);

export default partidoRouter;
