import crypto from "crypto";

/**
 * Enlace a la pantalla de resultados de SISCAMP (`partido-terminado.php`).
 *
 * El formato del token `r` replica `ref_encode()` de
 * `siscamp_new/includes/ref.php`: `base64url(JSON).base64url(HMAC-SHA256(body))`
 * sobre el cuerpo ya codificado, con payload `{v, c, t?, g?, p?}`. Sólo se
 * firma cuando hay secreto compartido (`SISCAMP_REF_SECRET`, >= 32 caracteres);
 * sin secreto se usa la ruta legacy por parámetros.
 */

const BASE_POR_DEFECTO = "http://localhost/siscamp_new/partido-terminado.php";

// Vigencia del pase de acceso (`?acceso=`), en segundos. SISCAMP rechaza más de 300.
const TTL_ACCESO = 120;
const ROLES_ACCESO = ["ADM", "GER", "ARB"];

const b64url = (buffer) =>
  Buffer.from(buffer)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

export const firmarTokenRef = (payload, secreto) => {
  const body = b64url(Buffer.from(JSON.stringify(payload), "utf8"));
  const firma = crypto.createHmac("sha256", secreto).update(body).digest();
  return `${body}.${b64url(firma)}`;
};

// El pase `acceso` usa el mismo formato de firma que el token `r`, con otro
// payload y otro secreto (`SISCAMP_SSO_SECRET`). Ver siscamp docs/SSO_PARTIDO.md.
export const firmarTokenAcceso = firmarTokenRef;

export const construirUrlResultados = ({
  idCampeonato,
  idCat,
  idGrupo,
  codigo,
  rol,
  arbitro,
}) => {
  const base = process.env.SISCAMP_RESULTADOS_URL || BASE_POR_DEFECTO;
  const url = new URL(base);
  const secreto = process.env.SISCAMP_REF_SECRET;
  const entero = (valor) => {
    const n = Number(valor);
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  const codigoValido =
    typeof codigo === "string" && /^[A-Za-z0-9_-]{1,20}$/.test(codigo);

  // Pase de acceso: el token ES el permiso, SISCAMP no revalida designaciones.
  const secretoSso = process.env.SISCAMP_SSO_SECRET;
  const arbitroSso = typeof arbitro === "string" ? arbitro.trim() : "";
  if (
    typeof secretoSso === "string" &&
    secretoSso.length >= 32 &&
    entero(idCampeonato) &&
    codigoValido &&
    ROLES_ACCESO.includes(rol) &&
    (rol !== "ARB" || arbitroSso.length > 0)
  ) {
    const payload = {
      v: 1,
      c: entero(idCampeonato),
      p: codigo,
      rol,
      exp: Math.floor(Date.now() / 1000) + TTL_ACCESO,
    };
    if (rol === "ARB") payload.a = arbitroSso;
    url.searchParams.set("acceso", firmarTokenAcceso(payload, secretoSso));
  }

  if (typeof secreto === "string" && secreto.length >= 32) {
    const payload = { v: 1, c: entero(idCampeonato) };
    const t = entero(idCat);
    const g = entero(idGrupo);
    if (t) payload.t = t;
    if (t && g) payload.g = g;
    if (codigoValido) {
      payload.p = codigo;
    }
    url.searchParams.set("r", firmarTokenRef(payload, secreto));
    return url.toString();
  }

  if (codigo != null) url.searchParams.set("codPartido", String(codigo));
  if (idCampeonato != null) url.searchParams.set("idCamp", String(idCampeonato));
  if (idCat != null) url.searchParams.set("idCat", String(idCat));
  if (idGrupo != null) url.searchParams.set("idGrupo", String(idGrupo));
  url.searchParams.set("quick", "1");
  return url.toString();
};
