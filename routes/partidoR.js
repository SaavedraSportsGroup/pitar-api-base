import { Router } from "express";
import { PartidoController } from "../controllers/partidoC.js";
import { EvidenciaController } from "../controllers/evidenciaC.js";
import { AuthMiddleware } from "../middlewares/authM.js";
import { requireRole } from "../middlewares/roleM.js";
import { uploadEvidencia } from "../middlewares/uploadM.js";

// Partidos module (SISCAMP read-only). Only the roles that can assign referees
// (ADM/GER/SUP) need this listing: it feeds the quick-designation modal of the
// availability calendar, which shows the matches still missing functions in an
// employee's time window.
const canAssign = requireRole("ADM", "GER", "SUP");
const canReadEvidencias = requireRole("ADM", "GER", "SUP", "ARB");
const canUploadEvidencias = requireRole("ADM", "GER", "ARB");
const canReviewEvidencias = requireRole("REV");

const partidoRouter = Router();

partidoRouter.get(
  "/pendientes",
  AuthMiddleware,
  canAssign,
  PartidoController.pendientes,
);

// Evidencias de actuación por partido (4.12). La pertenencia al partido
// (actuante designado o quien actuó) se verifica en el controlador.
partidoRouter.get(
  "/:idCampeonato/:codigo/evidencias",
  AuthMiddleware,
  canReadEvidencias,
  EvidenciaController.listar,
);
partidoRouter.post(
  "/:idCampeonato/:codigo/evidencias",
  AuthMiddleware,
  canUploadEvidencias,
  uploadEvidencia,
  EvidenciaController.subir,
);
partidoRouter.post(
  "/:idCampeonato/:codigo/evidencias/reporte",
  AuthMiddleware,
  canUploadEvidencias,
  EvidenciaController.enviarReporte,
);
partidoRouter.patch(
  "/:idCampeonato/:codigo/evidencias/revision",
  AuthMiddleware,
  canReviewEvidencias,
  EvidenciaController.revision,
);

export default partidoRouter;
