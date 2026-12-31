import { Router } from "express";
import { CampeonatoController } from "../controllers/campeonatoC.js";
import { AuthMiddleware } from "../middlewares/authM.js";
import { requireRole } from "../middlewares/roleM.js";

// Evidencias module (ADM/GER/REV): competition selector and the played
// matches of a competition (SISCAMP read-only). The attachment endpoints live
// under /api/partidos/:idCampeonato/:codigo/evidencias because the evidence
// belongs to the match.
const canReviewEvidencias = requireRole("ADM", "GER", "REV");

const evidenciaRouter = Router();

evidenciaRouter.get(
  "/campeonatos",
  AuthMiddleware,
  canReviewEvidencias,
  CampeonatoController.getAll,
);
evidenciaRouter.get(
  "/campeonatos/:id/partidos",
  AuthMiddleware,
  canReviewEvidencias,
  CampeonatoController.getPartidosJugados,
);

export default evidenciaRouter;
