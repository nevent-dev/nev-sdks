// Equivalencia de Content-Type, Cache-Control y CORS entre dos copias de una CDN.
// Función pura. El resultado solo lleva clases y recuentos, nunca rutas ni valores.

const CAMPOS = "bytes,cache,cors,ruta,sha256,tipo";
// Relativa, ASCII visible, sin esquema, consulta, fragmento ni barra invertida.
const RUTA = /^(?!\/|[a-z][a-z\d+.-]*:)[^\x00-\x20\x7f-\uffff?#\\]+$/i;
const SHA256 = /^[0-9a-f]{64}$/;
const MIME = /^[a-z\d][a-z\d!#$&^_.+-]*\/[a-z\d][a-z\d!#$&^_.+-]*$/i;
const ORIGEN = /^https?:\/\/[a-z\d.-]+(?::\d+)?$/;
const DIRECTIVA = /[ \t]*([\w!#$%&'*+.^`|~-]+)(?:=([\w!#$%&'*+.^`|~-]+|"[^"\\]*"))?[ \t]*(,|$)/y;

const CON_SEGUNDOS = new Set(["max-age", "s-maxage", "stale-while-revalidate", "stale-if-error"]);
const SIN_VALOR = new Set([
  "public", "immutable", "no-store", "no-transform", "must-revalidate", "proxy-revalidate", "must-understand",
]);

const JAVASCRIPT = ["text/javascript", "application/javascript"];
const TIPOS = new Map([
  ["js", JAVASCRIPT], ["mjs", JAVASCRIPT], ["cjs", JAVASCRIPT],
  ["html", ["text/html"]], ["htm", ["text/html"]],
  ["css", ["text/css"]], ["json", ["application/json"]],
]);

const fichaValida = (f) =>
  f !== null && typeof f === "object" && Object.keys(f).sort().join() === CAMPOS &&
  typeof f.ruta === "string" && RUTA.test(f.ruta) &&
  Number.isSafeInteger(f.bytes) && f.bytes >= 0 &&
  typeof f.sha256 === "string" && SHA256.test(f.sha256) &&
  [f.tipo, f.cache, f.cors].every((v) => typeof v === "string");

const corsValido = (v) =>
  v === "" || v === "*" || (ORIGEN.test(v) && URL.canParse(v) && new URL(v).origin === v);

// Forma canónica sin orden ni espacios, o null si no se entiende entera.
function directivas(valor) {
  const vistas = new Map();
  DIRECTIVA.lastIndex = 0;
  let fin = false;
  while (!fin) {
    const m = DIRECTIVA.exec(valor);
    if (m === null) return null;
    const nombre = m[1].toLowerCase();
    const dato = m[2];
    if (vistas.has(nombre)) return null;
    if (CON_SEGUNDOS.has(nombre) && !/^\d+$/.test(dato ?? "")) return null;
    if (SIN_VALOR.has(nombre) && dato !== undefined) return null;
    vistas.set(nombre, dato === undefined ? nombre : `${nombre}=${dato}`);
    fin = m[3] === "";
  }
  return [...vistas.values()].sort().join(", ");
}

function falloDeTipo(ruta, antes, despues) {
  const extension = /\.([a-z\d]+)$/i.exec(ruta)?.[1].toLowerCase();
  const admitidos = TIPOS.get(extension);
  if (!admitidos) return antes === despues ? null : "tipo_cambiado";
  if (!admitidos.includes(despues)) return "tipo_destino_incorrecto";
  // Única corrección admitida: el .cjs que el origen sirve sin tipo útil.
  const corregido = extension === "cjs" && antes === "binary/octet-stream";
  return corregido || admitidos.includes(antes) ? null : "tipo_cambiado";
}

function indexar(fichas, anotar) {
  const porRuta = new Map();
  if (!Array.isArray(fichas)) {
    anotar("entrada_invalida");
    return porRuta;
  }
  if (fichas.length === 0) anotar("entrada_vacia");
  for (let i = 0; i < fichas.length; i++) {
    if (!fichaValida(fichas[i])) anotar("ficha_invalida");
    else if (porRuta.has(fichas[i].ruta)) anotar("ruta_repetida");
    else porRuta.set(fichas[i].ruta, fichas[i]);
  }
  return porRuta;
}

export function comparar(antes, despues) {
  const cuenta = new Map();
  const anotar = (clase) => cuenta.set(clase, (cuenta.get(clase) ?? 0) + 1);
  const cerrar = (total) => ({
    ok: cuenta.size === 0,
    total,
    fallos: [...cuenta.keys()].sort().map((clase) => ({ clase, n: cuenta.get(clase) })),
  });

  const origen = indexar(antes, anotar);
  const destino = indexar(despues, anotar);
  if (cuenta.size > 0) return cerrar(0);
  for (const ruta of origen.keys()) if (!destino.has(ruta)) anotar("ruta_perdida");
  for (const ruta of destino.keys()) if (!origen.has(ruta)) anotar("ruta_de_mas");
  if (cuenta.size > 0) return cerrar(0);

  let total = 0;
  for (const [ruta, a] of origen) {
    const b = destino.get(ruta);
    const cacheA = directivas(a.cache);
    const cacheB = directivas(b.cache);
    const tiposValidos = MIME.test(a.tipo) && MIME.test(b.tipo);
    const cachesValidas = cacheA !== null && cacheB !== null;
    const corsValidos = corsValido(a.cors) && corsValido(b.cors);
    if (!tiposValidos) anotar("tipo_invalido");
    if (!cachesValidas) anotar("cache_invalida");
    if (!corsValidos) anotar("cors_invalido");
    if (!tiposValidos || !cachesValidas || !corsValidos) continue;

    total++;
    const tipo = falloDeTipo(ruta, a.tipo.toLowerCase(), b.tipo.toLowerCase());
    if (tipo) anotar(tipo);
    if (cacheA !== cacheB) anotar("cache_cambiada");
    if (a.cors !== b.cors) anotar("cors_cambiado");
  }
  return cerrar(total);
}
