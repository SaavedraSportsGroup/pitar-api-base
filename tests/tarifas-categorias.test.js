import { describe, it, expect } from "vitest";
import { componerCategorias } from "../models/pago.js";

// Filas tal como salen de `tablas_codigos` (catálogo vivo). Van desordenadas a
// propósito: la composición ordena por código de categoría y de nivel.
const CATEGORIAS = [
  { codigo: "N", descripcion: "Nacional" },
  { codigo: "D", descripcion: "Departamental" },
  { codigo: "L", descripcion: "Local" },
  { codigo: "I", descripcion: "Internacional" },
];

const NIVELES = [
  { codigo: "B", descripcion: "B", valor_auxiliar: "N" },
  { codigo: "D2", descripcion: "Nivel 2", valor_auxiliar: "D" },
  { codigo: "ASP", descripcion: "Aspirante C", valor_auxiliar: "N" },
  { codigo: "D1", descripcion: "Nivel 1", valor_auxiliar: "D" },
  { codigo: "A", descripcion: "A", valor_auxiliar: "N" },
  { codigo: "C", descripcion: "C", valor_auxiliar: "N" },
];

describe("componerCategorias", () => {
  it("deriva las ocho categorías del catálogo con su clave y su etiqueta", () => {
    expect(componerCategorias(CATEGORIAS, NIVELES)).toEqual([
      { nivel: "D-1", nombre: "Departamental Nivel 1" },
      { nivel: "D-2", nombre: "Departamental Nivel 2" },
      { nivel: "I", nombre: "Internacional" },
      { nivel: "L", nombre: "Local" },
      { nivel: "N-A", nombre: "Nacional A" },
      { nivel: "N-ASP", nombre: "Nacional Aspirante C" },
      { nivel: "N-B", nombre: "Nacional B" },
      { nivel: "N-C", nombre: "Nacional C" },
    ]);
  });

  it("quita del nivel el prefijo de la categoría sólo cuando lo lleva", () => {
    const claves = componerCategorias(CATEGORIAS, NIVELES).map((c) => c.nivel);

    // D + D1 → D-1 (se quita la D del nivel); N + ASP → N-ASP (no se toca).
    expect(claves).toContain("D-1");
    expect(claves).toContain("N-ASP");
    expect(claves).not.toContain("D-D1");
  });

  it("una categoría sin niveles vale por sí misma", () => {
    const solas = componerCategorias(
      [{ codigo: "I", descripcion: "Internacional" }],
      NIVELES,
    );

    expect(solas).toEqual([{ nivel: "I", nombre: "Internacional" }]);
  });

  it("sólo toma los niveles cuyo valor_auxiliar es el código de la categoría", () => {
    const soloNacional = componerCategorias(
      [{ codigo: "N", descripcion: "Nacional" }],
      NIVELES,
    );

    expect(soloNacional.map((c) => c.nivel)).toEqual([
      "N-A",
      "N-ASP",
      "N-B",
      "N-C",
    ]);
  });
});
