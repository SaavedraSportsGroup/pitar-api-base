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
const canReadEvidencias = requireRole("ADM", "GER", "SUP", "ARB", "REV");
const canUploadEvidencias = requireRole("ADM", "GER", "ARB");
const canReviewEvidencias = requireRole("REV");
const canReviewAnexos = requireRole("ADM", "GER", "REV");
// El anexo lo leen los revisores y el árbitro: el controlador exige que el ARB
// sea actuante confirmado del partido.
const canLeerAnexo = requireRole("ADM", "GER", "REV", "ARB");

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
// Revisión por anexo (módulo Evidencias, ADM/GER/REV): decide PLANILLA o FOTO
// y el estado del reporte se deriva del conjunto de anexos.
partidoRouter.patch(
  "/:idCampeonato/:codigo/evidencias/:tipo/revision",
  AuthMiddleware,
  canReviewAnexos,
  EvidenciaController.revisarAnexo,
);
partidoRouter.get(
  "/:idCampeonato/:codigo/evidencias/:tipo/archivo",
  AuthMiddleware,
  canLeerAnexo,
  EvidenciaController.archivo,
);

export default partidoRouter;
