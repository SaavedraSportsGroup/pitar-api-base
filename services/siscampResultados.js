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

export const construirUrlResultados = ({
  idCampeonato,
  idCat,
  idGrupo,
  codigo,
}) => {
  const base = process.env.SISCAMP_RESULTADOS_URL || BASE_POR_DEFECTO;
  const url = new URL(base);
  const secreto = process.env.SISCAMP_REF_SECRET;
  const entero = (valor) => {
    const n = Number(valor);
    return Number.isInteger(n) && n > 0 ? n : null;
  };

  if (typeof secreto === "string" && secreto.length >= 32) {
    const payload = { v: 1, c: entero(idCampeonato) };
    const t = entero(idCat);
    const g = entero(idGrupo);
    if (t) payload.t = t;
    if (t && g) payload.g = g;
    if (typeof codigo === "string" && /^[A-Za-z0-9_-]{1,20}$/.test(codigo)) {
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
