// Control previo de ficheros estáticos que se van a publicar. Solo lee los del
// inventario, dentro de origen, y nunca los ejecuta. El resultado lleva clases,
// índices y recuentos: ni valores, ni rutas, ni líneas, ni errores originales.
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";

const MAX_ARCHIVOS = 2000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL = 60 * 1024 * 1024;
const MAX_RUTA = 512;
const SIN_INDICE = -1;

const CAMPOS = "bytes,cache,cors,ruta,sha256,tipo";
const RUTA = /^(?:subs|chatbot|widget)\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/;
const RUTA_ENTORNO = /(?:^|[\\/])\.env(?:\.[\w-]+){0,3}(?:\?.*)?$/;
const SHA256 = /^[0-9a-f]{64}$/;
const TEXTO = new Set(["js", "cjs", "mjs", "json", "map", "ts", "txt", "css", "html"]);
const FUENTES = new Map([
  ["woff", { firma: "wOFF", cabecera: 44, metadatos: 28, privados: 40 }],
  ["woff2", { firma: "wOF2", cabecera: 48, metadatos: 32, privados: 44 }],
]);

// Indicadores con formato propio: basta encontrarlos para no publicar.
// Todas las repeticiones están acotadas para que el coste no se dispare.
const HALLAZGOS = [
  ["clave_privada", /-----BEGIN (?:[A-Z0-9]{1,20} ){0,3}PRIVATE KEY(?: BLOCK)?-----(?:\\{0,8}[nr\s"'`+,]){0,64}(?:(?:Proc-Type|DEK-Info|Version|Comment):|[A-Za-z0-9+/]{40})/g],

  ["credencial_servicio", /(?:(?<![A-Za-z0-9+/])|(?<=\\[nrt]))(?:AKIA|ASIA)[A-Z2-7]{16}(?![A-Za-z0-9+/])/g], // AWS
  ["credencial_servicio", /(?:AccountKey=[A-Za-z0-9+/]{86}==|SharedAccessKey=[A-Za-z0-9+/]{43}=)/g], // Azure
  ["credencial_servicio", /(?<![\w~.-])[\w~.-]{3}\dQ~[\w~.-]{31,34}(?![\w~.-])/g], // Azure, secreto de aplicación
  ["credencial_servicio", /GOCSPX-[\w-]{28}/g], // Google OAuth
  ["credencial_servicio", /(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_\w{60,255}|glpat-[\w-]{20,255})/g],
  ["credencial_servicio", /xox[abeoprs]-[\w-]{10,255}/g], // Slack
  ["credencial_servicio", /hooks\.slack\.com\/services\/T\w{6,20}\/B\w{6,20}\/\w{20,64}/g],
  ["credencial_servicio", /(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{20,255}/g], // Stripe; pk_ es pública
  ["credencial_servicio", /whsec_[A-Za-z0-9+/]{32,255}/g],
  ["credencial_servicio", /SG\.[\w-]{22}\.[\w-]{43}/g], // SendGrid
  ["credencial_servicio", /npm_[A-Za-z0-9]{36}/g],
  ["credencial_servicio", /sk-(?:ant|proj|svcacct|admin)-[\w-]{40,255}/g], // proveedores de IA
  ["credencial_servicio", /pat-(?:na|eu)\d-[0-9a-f]{8}-[0-9a-f-]{27}/g], // HubSpot

  ["token_acceso", /eyJ[\w-]{10,4000}\.eyJ[\w-]{10,8000}\.[\w-]{20,2000}/g], // JWT firmado
  ["token_acceso", /\bBearer\s{1,4}(?!eyJ)(?=[\w.~+/-]{0,200}\d)[\w.~+/-]{20,2000}/g],

  ["url_con_contrasena", /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{1,20}:\/\/[^\s"'`<>/?#:@\\{}]{0,128}:(?!(?:pass|password|passwd|pwd|secret|x+|\*+)@)[^\s"'`<>/?#@\\{}]{1,256}@[a-z0-9[]/gi],
  ["url_firmada", /(?:[?&;]|u0026)(?:X-Amz-Signature=[0-9a-f]{64}|X-Goog-Signature=[0-9a-f]{64}|sig=[\w%+/-]{40}|Signature=[\w%+/~-]{27})/gi],

  ["ruta_local", /(?:(?<=:\/\/|\\[nrt])|(?<![\w./}-]))\/(?:Users\/(?!Shared\/)[\w.-]{1,64}\/|(?:private\/)?var\/folders\/)/g],
  ["ruta_local", /(?<![A-Za-z0-9])[a-z]:(?:\\{1,8}|\/)(?:Users|Documents and Settings)(?:\\{1,8}|\/)[^\\/\s"'`<>|:*?]{1,64}/gi],
];

// Indicios que también aparecen en código legítimo: los decide una persona.
const DUDAS = [
  ["clave_privada_dudosa", /-----BEGIN (?:[A-Z0-9]{1,20} ){0,3}PRIVATE KEY(?: BLOCK)?-----(?!(?:\\{0,8}[nr\s"'`+,]){0,64}(?:(?:Proc-Type|DEK-Info|Version|Comment):|[A-Za-z0-9+/]{40}))/g],
  ["clave_privada_dudosa", /LS0tLS1CRUdJTi[A-Za-z0-9+/]{40}/g], // "-----BEGIN " en base64
  ["clave_google_dudosa", /AIza[\w-]{35}/g], // puede ser pública por diseño
  ["credencial_dudosa", /(?:passw(?:or)?d|pwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|(?:access|auth|refresh)[_-]?token)["'`]?\s{0,8}[:=]\s{0,8}["'`](?=[^"'`\s]{0,200}\d)(?=[^"'`\s]{0,200}[a-z])[^"'`\s\\{}]{8,200}["'`]/gi],
  ["url_con_contrasena_dudosa", /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{1,20}:\/\/[^\s"'`<>/?#:@\\{}]{0,128}:(?:pass|password|passwd|pwd|secret|x{1,64}|\*{1,64})@[a-z0-9[]/gi],
  ["ruta_local_dudosa", /(?:(?<=:\/\/|\\[nrt])|(?<![\w./}-]))\/(?:home\/[\w.-]{1,64}|root)\/[\w.-]/g],
  ["entorno_dudoso", /(?<=["'`/\\])\.env(?:\.[\w-]{1,30}){0,3}(?=["'`?\s]|$)/g],
  ["entorno_dudoso", /(?:^[A-Z][A-Z0-9_]{2,60}=[^\r\n]{1,300}\r?\n){3}/gm], // líneas NOMBRE=valor seguidas
  ["mapa_incrustado", /sourceMappingURL=data:/g],
  ["dato_incrustado", /data:[\w.+/-]{0,100}(?:;[\w=.-]{1,60}){0,4};base64,[A-Za-z0-9+/_-]{64}/g],
  ["dato_incrustado", /(?<![A-Za-z0-9+/_-]|;base64,)[A-Za-z0-9+/_-]{2048,}/g],
];
const ES_HALLAZGO = new Set([...HALLAZGOS.map(([clase]) => clase), "fichero_entorno"]);

class Pendiente extends Error {
  constructor(clase) {
    super(clase);
    this.clase = clase;
  }
}

function abrirRaiz(origen) {
  if (typeof origen !== "string" || !isAbsolute(origen) || !lstatSync(origen).isDirectory()) {
    throw new Pendiente("origen_invalido");
  }
  return realpathSync.native(origen);
}

function validarFicha(ficha, rutas) {
  if (ficha === null || typeof ficha !== "object" || Object.keys(ficha).sort().join() !== CAMPOS) {
    throw new Pendiente("ficha_invalida");
  }
  const { ruta, bytes, sha256, tipo, cache, cors } = ficha;
  if (typeof ruta !== "string" || ruta.length > MAX_RUTA || !RUTA.test(ruta) ||
      !Number.isSafeInteger(bytes) || bytes < 0 ||
      typeof sha256 !== "string" || !SHA256.test(sha256) ||
      ![tipo, cache, cors].every((v) => typeof v === "string")) {
    throw new Pendiente("ficha_invalida");
  }
  if (rutas.has(ruta)) throw new Pendiente("ruta_repetida");
  rutas.add(ruta);
  if (bytes > MAX_BYTES) throw new Pendiente("tamano_excesivo");
  return { ruta, bytes, sha256 };
}

function leer(raiz, { ruta, bytes, sha256 }) {
  const camino = join(raiz, ruta);
  const previo = lstatSync(camino);
  if (previo.isSymbolicLink()) throw new Pendiente("enlace_o_escape");
  if (!previo.isFile()) throw new Pendiente("no_regular");
  // La ruta real solo coincide si ninguna carpeta intermedia es un enlace y si
  // mayúsculas y minúsculas son las del disco, también en un Mac.
  if (previo.nlink !== 1 || realpathSync.native(camino) !== camino) throw new Pendiente("enlace_o_escape");
  if (previo.size !== bytes) throw new Pendiente("tamano_distinto");

  const fd = openSync(camino, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const abierto = fstatSync(fd);
    if (!abierto.isFile() || abierto.ino !== previo.ino || abierto.dev !== previo.dev) throw new Pendiente("lectura");
    const datos = Buffer.alloc(bytes + 1); // un byte más, para notar si ha crecido
    let leidos = 0;
    while (leidos < datos.length) {
      const n = readSync(fd, datos, leidos, datos.length - leidos, null);
      if (n === 0) break;
      leidos += n;
    }
    if (leidos !== bytes) throw new Pendiente("tamano_distinto");
    const contenido = datos.subarray(0, bytes);
    if (createHash("sha256").update(contenido).digest("hex") !== sha256) throw new Pendiente("huella_distinta");
    return contenido;
  } finally {
    closeSync(fd);
  }
}

function revisarFuente(datos, { firma, cabecera, metadatos, privados }) {
  const normal = datos.length > cabecera && datos.toString("latin1", 0, 4) === firma &&
    datos.readUInt32BE(8) === datos.length && datos.readUInt16BE(12) > 0 && datos.readUInt16BE(14) === 0;
  if (!normal) throw new Pendiente("fuente_anomala");
  if (datos.readUInt32BE(metadatos) !== 0 || datos.readUInt32BE(privados) !== 0) {
    throw new Pendiente("fuente_con_datos");
  }
}

function contar(texto) {
  const cuenta = new Map();
  for (const [clase, patron] of [...HALLAZGOS, ...DUDAS]) {
    let n = 0;
    for (const _ of texto.matchAll(patron)) n++;
    if (n > 0) cuenta.set(clase, (cuenta.get(clase) ?? 0) + n);
  }
  return cuenta;
}

// Todas las claves y cadenas ya sin escapes, y cuántas fuentes de un mapa son de entorno.
function leerJson(texto) {
  const cadenas = [];
  let entornos = 0;
  const pila = [JSON.parse(texto)];
  while (pila.length > 0) {
    const valor = pila.pop();
    if (typeof valor === "string") cadenas.push(valor);
    else if (Array.isArray(valor)) for (const v of valor) pila.push(v);
    else if (valor !== null && typeof valor === "object") {
      for (const [clave, v] of Object.entries(valor)) {
        cadenas.push(clave);
        pila.push(v);
        if (clave === "sources" && Array.isArray(v)) {
          entornos += v.filter((s) => typeof s === "string" && RUTA_ENTORNO.test(s)).length;
        }
      }
    }
  }
  return { texto: cadenas.join("\n"), entornos };
}

function examinar(ruta, datos) {
  const extension = /\.([A-Za-z0-9]+)$/.exec(ruta)?.[1].toLowerCase();
  if (FUENTES.has(extension)) {
    revisarFuente(datos, FUENTES.get(extension));
    return new Map();
  }
  if (!TEXTO.has(extension)) throw new Pendiente("extension_inesperada");

  let texto;
  try {
    texto = new TextDecoder("utf-8", { fatal: true }).decode(datos);
  } catch {
    throw new Pendiente("opaco");
  }
  if (texto.includes("\0")) throw new Pendiente("opaco");

  const cuenta = contar(texto);
  if (extension === "json" || extension === "map") {
    let json;
    try {
      json = leerJson(texto);
    } catch {
      cuenta.set("json_invalido", 1);
      return cuenta;
    }
    // El mismo indicio suele verse en el texto y ya sin escapes: no se suma dos veces.
    for (const [clase, n] of contar(json.texto)) cuenta.set(clase, Math.max(n, cuenta.get(clase) ?? 0));
    if (json.entornos > 0) cuenta.set("fichero_entorno", json.entornos);
  }
  return cuenta;
}

export function revisar(inventario, origen) {
  const hallazgos = [];
  const pendientes = [];
  let revisados = 0;
  const anotar = (clase, indice, n = 1) =>
    (ES_HALLAZGO.has(clase) ? hallazgos : pendientes).push({ clase, indice, n });
  const cerrar = (total) => ({
    ok: hallazgos.length === 0 && pendientes.length === 0,
    total, revisados, hallazgos, pendientes,
  });

  if (!Array.isArray(inventario) || inventario.length === 0 || inventario.length > MAX_ARCHIVOS) {
    anotar("inventario_invalido", SIN_INDICE);
    return cerrar(0);
  }
  let raiz;
  try {
    raiz = abrirRaiz(origen);
  } catch {
    anotar("origen_invalido", SIN_INDICE);
    return cerrar(inventario.length);
  }

  const rutas = new Set();
  let acumulado = 0;
  for (let i = 0; i < inventario.length; i++) {
    try {
      const nombre = inventario[i]?.ruta;
      if (typeof nombre === "string" && nombre.length <= MAX_RUTA && RUTA_ENTORNO.test(nombre)) {
        anotar("fichero_entorno", i); // no hace falta abrirlo
        continue;
      }
      const ficha = validarFicha(inventario[i], rutas);
      acumulado += ficha.bytes;
      if (acumulado > MAX_TOTAL) throw new Pendiente("total_excesivo");
      const cuenta = examinar(ficha.ruta, leer(raiz, ficha));
      for (const [clase, n] of cuenta) anotar(clase, i, n);
      revisados++;
    } catch (error) {
      anotar(error instanceof Pendiente ? error.clase : "lectura", i);
    }
  }
  return cerrar(inventario.length);
}
