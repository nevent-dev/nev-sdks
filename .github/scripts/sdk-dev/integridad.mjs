// Comprueba los sri-hashes.json de las bibliotecas estáticas contra los bytes del
// disco. Solo lee los ficheros del inventario, dentro de origen, y no los ejecuta.
// El resultado lleva clases, índices y recuentos: nunca rutas, contenido ni errores.
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";

const MAX_ARCHIVOS = 2000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL = 60 * 1024 * 1024;
const MAX_RUTA = 512;
const SIN_INDICE = -1;

const CAMPOS = "bytes,cache,cors,ruta,sha256,tipo";
const MANIFIESTO = "sri-hashes.json";
const RELATIVA = /^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/;
const PREFIJO = /^(?:subs|chatbot|widget)\/./;
const VERSION = /^((?:subs|chatbot)\/(?:latest|v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[\dA-Za-z-]+(?:\.[\dA-Za-z-]+)*)?))\/(.+)$/;
const DISTRIBUIBLE = /\.(?:js|cjs|css)$/i;
const SHA256 = /^[0-9a-f]{64}$/;
const SRI = /^sha384-[A-Za-z0-9+/]{64}$/; // 48 bytes: 64 caracteres, sin relleno
const INSTANTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

class Fallo extends Error {
  constructor(clase) {
    super(clase);
    this.clase = clase;
  }
}

const sriDe = (datos) => `sha384-${createHash("sha384").update(datos).digest("base64")}`;
const esObjeto = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function abrirRaiz(origen) {
  if (typeof origen !== "string" || !isAbsolute(origen) || !lstatSync(origen).isDirectory()) {
    throw new Fallo("origen_invalido");
  }
  return realpathSync.native(origen);
}

function validarFicha(ficha, rutas) {
  if (!esObjeto(ficha) || Object.keys(ficha).sort().join() !== CAMPOS) throw new Fallo("ficha_invalida");
  const { ruta, bytes, sha256, tipo, cache, cors } = ficha;
  if (typeof ruta !== "string" || ruta.length > MAX_RUTA || !PREFIJO.test(ruta) || !RELATIVA.test(ruta) ||
      !Number.isSafeInteger(bytes) || bytes < 0 ||
      typeof sha256 !== "string" || !SHA256.test(sha256) ||
      ![tipo, cache, cors].every((v) => typeof v === "string")) {
    throw new Fallo("ficha_invalida");
  }
  if (rutas.has(ruta)) throw new Fallo("ruta_repetida");
  rutas.add(ruta);
  return { ruta, bytes, sha256 };
}

function leer(raiz, { ruta, bytes, sha256 }) {
  const camino = join(raiz, ruta);
  const previo = lstatSync(camino);
  if (previo.isSymbolicLink()) throw new Fallo("enlace_o_escape");
  if (!previo.isFile()) throw new Fallo("no_regular");
  // La ruta real solo coincide si ninguna carpeta intermedia es un enlace y si
  // mayúsculas y minúsculas son las del disco, también en un Mac.
  if (previo.nlink !== 1 || realpathSync.native(camino) !== camino) throw new Fallo("enlace_o_escape");
  if (previo.size !== bytes) throw new Fallo("datos_corruptos");

  const fd = openSync(camino, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const abierto = fstatSync(fd);
    if (!abierto.isFile() || abierto.ino !== previo.ino || abierto.dev !== previo.dev) throw new Fallo("lectura");
    const datos = Buffer.alloc(bytes + 1); // un byte más, para notar si ha crecido
    let leidos = 0;
    while (leidos < datos.length) {
      const n = readSync(fd, datos, leidos, datos.length - leidos, null);
      if (n === 0) break;
      leidos += n;
    }
    const contenido = datos.subarray(0, leidos);
    if (leidos !== bytes || createHash("sha256").update(contenido).digest("hex") !== sha256) {
      throw new Fallo("datos_corruptos");
    }
    return contenido;
  } finally {
    closeSync(fd);
  }
}

function instanteValido(v) {
  if (typeof v !== "string" || !INSTANTE.test(v)) return false;
  const fecha = new Date(v);
  // La vuelta a texto descarta fechas como el 30 de febrero.
  return !Number.isNaN(fecha.getTime()) && fecha.toISOString().slice(0, 19) === v.slice(0, 19);
}

// Devuelve ruta relativa -> SRI, o null si la forma no es exactamente la acordada.
function leerManifiesto(contenido) {
  let texto;
  let json;
  try {
    texto = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(contenido);
    json = JSON.parse(texto);
  } catch {
    return null;
  }
  if (!esObjeto(json) || Object.keys(json).sort().join() !== "files,generated") return null;
  if (!esObjeto(json.files) || !instanteValido(json.generated)) return null;
  const entradas = Object.entries(json.files);
  if (!entradas.every(([ruta, sri]) => RELATIVA.test(ruta) && typeof sri === "string" && SRI.test(sri))) return null;
  // Ninguna cadena válida lleva espacios ni escapes, así que solo difiere si hay
  // claves repetidas, que JSON.parse ocultaría quedándose con la última.
  if (texto.replace(/\s/g, "") !== JSON.stringify(json)) return null;
  return new Map(entradas);
}

export function comprobarSRI(inventario, origen) {
  const fallos = [];
  const avisos = [];
  const conteos = { total: 0, excluidos: 0, versiones: 0, conManifiesto: 0, verificados: 0 };
  const fallar = (clase, indice, n = 1) => fallos.push({ clase, indice, n });
  const claseDe = (error) => (error instanceof Fallo ? error.clase : "lectura");
  const ordenar = (lista) => lista.sort((a, b) => a.indice - b.indice || (a.clase < b.clase ? -1 : 1));
  const cerrar = () => ({ ok: fallos.length === 0, ...conteos, fallos: ordenar(fallos), avisos: ordenar(avisos) });

  if (!Array.isArray(inventario) || inventario.length === 0 || inventario.length > MAX_ARCHIVOS) {
    fallar("inventario_invalido", SIN_INDICE);
    return cerrar();
  }
  conteos.total = inventario.length;
  let raiz;
  try {
    raiz = abrirRaiz(origen);
  } catch {
    fallar("origen_invalido", SIN_INDICE);
    return cerrar();
  }

  const versiones = new Map();
  const rutas = new Set();
  let acumulado = 0;
  for (let i = 0; i < inventario.length; i++) {
    let ficha;
    try {
      ficha = validarFicha(inventario[i], rutas);
    } catch (error) {
      fallar(claseDe(error), i);
      continue;
    }
    if (ficha.ruta.startsWith("widget/")) {
      conteos.excluidos++; // no lleva SRI: no se abre
      continue;
    }
    const partes = VERSION.exec(ficha.ruta);
    if (partes === null) {
      fallar("version_desconocida", i);
      continue;
    }
    const [, base, relativa] = partes;
    if (!versiones.has(base)) versiones.set(base, { primero: i, manifiesto: null, archivos: new Map() });
    const version = versiones.get(base);

    let contenido = null;
    try {
      acumulado += ficha.bytes;
      if (ficha.bytes > MAX_BYTES || acumulado > MAX_TOTAL) throw new Fallo("limite_excedido");
      contenido = leer(raiz, ficha);
    } catch (error) {
      fallar(claseDe(error), i);
    }
    // Lo que no se pudo leer sigue constando, para no darlo además por ausente.
    if (relativa === MANIFIESTO) version.manifiesto = { indice: i, contenido };
    else version.archivos.set(relativa, { indice: i, sri: contenido === null ? null : sriDe(contenido) });
  }

  conteos.versiones = versiones.size;
  if (versiones.size === 0 && fallos.length === 0) fallar("sin_versiones", SIN_INDICE);

  for (const [base, { primero, manifiesto, archivos }] of versiones) {
    if (manifiesto === null) {
      try {
        // Solo se mira si existe; al no estar inventariado, no se abre.
        const existe = lstatSync(join(raiz, base, MANIFIESTO), { throwIfNoEntry: false }) !== undefined;
        if (existe) fallar("manifiesto_sin_inventariar", primero);
        else if (base.endsWith("/latest")) fallar("latest_sin_manifiesto", primero);
        else avisos.push({ clase: "version_sin_manifiesto", indice: primero, n: 1 });
      } catch {
        fallar("lectura", primero);
      }
      continue;
    }
    conteos.conManifiesto++;
    if (manifiesto.contenido === null) continue; // su fallo de lectura ya consta
    const entradas = leerManifiesto(manifiesto.contenido);
    if (entradas === null) {
      fallar("forma_invalida", manifiesto.indice);
      continue;
    }

    let ausentes = 0;
    for (const [relativa, esperado] of entradas) {
      const archivo = archivos.get(relativa);
      if (!archivo) ausentes++;
      else if (archivo.sri === esperado) conteos.verificados++;
      else if (archivo.sri !== null) fallar("discrepancia_sri", archivo.indice);
    }
    if (ausentes > 0) fallar("entrada_sin_fichero", manifiesto.indice, ausentes);
    for (const [relativa, { indice }] of archivos) {
      if (DISTRIBUIBLE.test(relativa) && !entradas.has(relativa)) fallar("fichero_sin_entrada", indice);
    }
  }
  return cerrar();
}
