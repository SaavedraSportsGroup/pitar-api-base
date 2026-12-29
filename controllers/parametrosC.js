import { ParametrosModel } from "../models/parametros.js";
import { UbicacionModel } from "../models/ubicacion.js";
import { construirNivelesArbitro } from "../utils/nivelArbitral.js";

export class ParametrosController {
  static getParametros = async (req, res) => {
    try {
      const roles = (await ParametrosModel.getRoles()) || [];
      const generos = (await ParametrosModel.getTablasCodigos("GENEROS")) || [];
      const tiposDocumento =
        (await ParametrosModel.getTablasCodigos("TIPO_DOCUMENTO")) || [];
      const anexosTipos =
        (await ParametrosModel.getTablasCodigos("ANEXOS_TIPOS")) || [];
      const tiposSangre =
        (await ParametrosModel.getTablasCodigos("TIPO_SANGRE")) || [];
      const rh = (await ParametrosModel.getTablasCodigos("RH")) || [];
      const tiposCuenta =
        (await ParametrosModel.getTablasCodigos("TIPO_CUENTA")) || [];
      const arbitrosCategoria =
        (await ParametrosModel.getTablasCodigos("ARBITROS_CATEGORIA")) || [];
      const arbitrosNivel =
        (await ParametrosModel.getTablasCodigos("ARBITROS_NIVEL")) || [];
      const arbitrosEspecialidad =
        (await ParametrosModel.getTablasCodigos("ARBITROS_ESPECIALIDAD")) || [];
      // Opciones del dropdown «Nivel-rango» (alta de árbitro y ascenso): los
      // 8 niveles válidos con su categoría/rango de base y su etiqueta.
      const nivelesArbitro = construirNivelesArbitro(
        arbitrosCategoria,
        arbitrosNivel,
      );
      const data = {
        roles,
        generos,
        tiposDocumento,
        anexosTipos,
        tiposSangre,
        rh,
        tiposCuenta,
        arbitrosCategoria,
        arbitrosNivel,
        arbitrosEspecialidad,
        nivelesArbitro,
      };
      res.status(200).json(data);
    } catch (error) {
      console.error("Error en getParametros:", error);
      res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  // Un solo payload con los dos catálogos (~1.155 filas) para que el formulario
  // haga la cascada departamento -> municipio sin pedidos por cambio; el
  // cliente lo cachea por sesión.
  static getUbicaciones = async (req, res) => {
    try {
      const departamentos = (await UbicacionModel.getDepartamentos()) || [];
      const municipios = (await UbicacionModel.getMunicipios()) || [];
      res.status(200).json({ departamentos, municipios });
    } catch (error) {
      console.error("Error en getUbicaciones:", error);
      res.status(500).json({ message: "Error interno del servidor" });
    }
  };

  static getBancos = async (req, res) => {
    try {
      const bancos = (await UbicacionModel.getBancos()) || [];
      res.status(200).json(bancos);
    } catch (error) {
      console.error("Error en getBancos:", error);
      res.status(500).json({ message: "Error interno del servidor" });
    }
  };
}
