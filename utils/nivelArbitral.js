// Nivel arbitral: utilidades puras (sin base) para validar los combos
// categoría-rango de `arbitros_nivel` y componer las opciones que ofrecen los
// formularios.
//
// Combos válidos (catálogos ARBITROS_CATEGORIA / ARBITROS_NIVEL):
//   N + A|B|C|ASP  → claves N-A, N-B, N-C, N-ASP
//   D + D1|D2      → claves D-1, D-2
//   I, L           → sin rango
// Cualquier otro par (D-A, N-D1, …) no existe y se rechaza.
export const COMBOS_VALIDOS = Object.freeze({
  N: Object.freeze(["A", "B", "C", "ASP"]),
  D: Object.freeze(["D1", "D2"]),
  I: Object.freeze([]),
  L: Object.freeze([]),
});

const texto = (valor) =>
  valor == null ? null : String(valor).trim().toUpperCase() || null;

// Normaliza y valida el par categoría-rango. Devuelve `{ categoria, rango }`
// listo para persistir (rango null en I/L) o `null` cuando el combo no existe.
export const normalizarNivel = (categoria, rango) => {
  const cat = texto(categoria);
  if (!cat || !(cat in COMBOS_VALIDOS)) return null;
  const permitidos = COMBOS_VALIDOS[cat];
  const ran = texto(rango);
  if (permitidos.length === 0) {
    return ran ? null : { categoria: cat, rango: null };
  }
  if (!ran || !permitidos.includes(ran)) return null;
  return { categoria: cat, rango: ran };
};

// Niveles-rango que ofrecen los formularios (dropdown del alta y del ascenso):
// `[{ categoria, rango, clave, nombre }]` desde los catálogos, con la misma
// composición de clave que `componerCategorias` (models/pago.js): se quita el
// prefijo de la categoría del nivel cuando lo lleva (D + D1 → D-1).
export const construirNivelesArbitro = (categorias = [], niveles = []) => {
  const porCodigo = (a, b) => String(a.codigo).localeCompare(String(b.codigo));
  const filas = [];
  for (const categoria of [...(categorias || [])].sort(porCodigo)) {
    const subniveles = (niveles || [])
      .filter((n) => n.valor_auxiliar === categoria.codigo)
      .sort(porCodigo);
    if (subniveles.length === 0) {
      const nivel = normalizarNivel(categoria.codigo, null);
      if (nivel) {
        filas.push({
          ...nivel,
          clave: nivel.categoria,
          nombre: categoria.descripcion,
        });
      }
      continue;
    }
    for (const subnivel of subniveles) {
      const valido = normalizarNivel(categoria.codigo, subnivel.codigo);
      if (!valido) continue;
      const codigo = String(subnivel.codigo);
      const sufijo = codigo.startsWith(categoria.codigo)
        ? codigo.slice(categoria.codigo.length)
        : codigo;
      filas.push({
        ...valido,
        clave: `${valido.categoria}-${sufijo}`,
        nombre: `${categoria.descripcion} ${subnivel.descripcion}`,
      });
    }
  }
  return filas;
};
