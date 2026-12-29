import { Router } from "express";
import { EmpleadoController } from "../controllers/empleadosC.js";
import { ArbitroNivelController } from "../controllers/arbitroNivelC.js";
import { AuthMiddleware } from "../middlewares/authM.js";
import { requireRole } from "../middlewares/roleM.js";
import {
  requireEmployeeAccess,
  requireSelfUser,
} from "../middlewares/empleadoAccessM.js";
import { uploadAnexo, uploadFoto } from "../middlewares/uploadM.js";

const canPromote = requireRole("ADM", "GER");

const empleadoRouter = Router();

empleadoRouter.get(
  "/:id",
  AuthMiddleware,
  requireEmployeeAccess,
  EmpleadoController.getById,
);
empleadoRouter.get(
  "/:id/id",
  AuthMiddleware,
  requireSelfUser,
  EmpleadoController.getEmpleadoId,
);
empleadoRouter.get(
  "/:id/anexos",
  AuthMiddleware,
  requireEmployeeAccess,
  EmpleadoController.getAnexosById,
);
empleadoRouter.get(
  "/:id/anexos/:tipo",
  AuthMiddleware,
  requireEmployeeAccess,
  EmpleadoController.getAnexoArchivo,
);

empleadoRouter.patch(
  "/:id",
  AuthMiddleware,
  requireEmployeeAccess,
  uploadFoto,
  EmpleadoController.updateEmpleado,
);
empleadoRouter.patch(
  "/:id/salud",
  AuthMiddleware,
  requireEmployeeAccess,
  EmpleadoController.updateEmpleadoSalud,
);
empleadoRouter.patch(
  "/:id/financiero",
  AuthMiddleware,
  requireEmployeeAccess,
  EmpleadoController.updateEmpleadoFinanciero,
);

empleadoRouter.post(
  "/:id/anexos",
  AuthMiddleware,
  requireEmployeeAccess,
  uploadAnexo,
  EmpleadoController.createAnexo,
);
empleadoRouter.delete(
  "/:id/anexos/:tipo",
  AuthMiddleware,
  requireEmployeeAccess,
  EmpleadoController.deleteAnexo,
);

// Nivel arbitral: perfil editable por el propio empleado o ADM/GER; el
// nivel-rango sólo cambia por el alta (POST /api/usuarios) o por un ascenso de
// ADM/GER. El certificado del curso usa el mismo patrón multipart de Anexos.
empleadoRouter.get(
  "/:id/nivel",
  AuthMiddleware,
  requireEmployeeAccess,
  ArbitroNivelController.getNivel,
);
empleadoRouter.patch(
  "/:id/nivel",
  AuthMiddleware,
  requireEmployeeAccess,
  ArbitroNivelController.updateNivel,
);
empleadoRouter.get(
  "/:id/nivel/certificado",
  AuthMiddleware,
  requireEmployeeAccess,
  ArbitroNivelController.getCertificadoArchivo,
);
empleadoRouter.post(
  "/:id/nivel/certificado",
  AuthMiddleware,
  requireEmployeeAccess,
  uploadAnexo,
  ArbitroNivelController.uploadCertificado,
);
empleadoRouter.delete(
  "/:id/nivel/certificado",
  AuthMiddleware,
  requireEmployeeAccess,
  ArbitroNivelController.deleteCertificado,
);
empleadoRouter.post(
  "/:id/ascensos",
  AuthMiddleware,
  requireEmployeeAccess,
  canPromote,
  ArbitroNivelController.registrarAscenso,
);

export default empleadoRouter;
