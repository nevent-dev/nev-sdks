// Forma una carpeta nueva con los ficheros del inventario, tomados de lo ya
// publicado o del lote nuevo. No ejecuta nada, no borra y no modifica los orígenes.
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

const MAX_ARCHIVOS = 2000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL = 60 * 1024 * 1024;
const MAX_RUTA = 512;
const CAMPOS = "bytes,cache,cors,ruta,sha256,tipo";
const RUTA = /^(?:subs|chatbot|widget)\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/;
const SHA256 = /^[0-9a-f]{64}$/;

class ErrorMezcla extends Error {
  constructor(clase, indice = -1) {
    super(clase);
    this.name = "ErrorMezcla";
    this.clase = clase;
    this.indice = indice;
    this.stack = `ErrorMezcla: ${clase}`; // la original lleva rutas locales
  }
}

function validar(inventario) {
  if (!Array.isArray(inventario) || inventario.length === 0 || inventario.length > MAX_ARCHIVOS) {
    throw new ErrorMezcla("inventario_invalido");
  }
  const rutas = new Set();
  let total = 0;
  return Array.from(inventario, (ficha, i) => {
    if (ficha === null || typeof ficha !== "object" || Object.keys(ficha).sort().join() !== CAMPOS) {
      throw new ErrorMezcla("ficha_invalida", i);
    }
    const { ruta, bytes, sha256, tipo, cache, cors } = ficha;
    if (typeof ruta !== "string" || ruta.length > MAX_RUTA || !RUTA.test(ruta) ||
        !Number.isSafeInteger(bytes) || bytes < 0 || typeof sha256 !== "string" || !SHA256.test(sha256) ||
        ![tipo, cache, cors].every((v) => typeof v === "string")) {
      throw new ErrorMezcla("ficha_invalida", i);
    }
    if (rutas.has(ruta)) throw new ErrorMezcla("ruta_repetida", i);
    rutas.add(ruta);
    total += bytes;
    if (bytes > MAX_BYTES || total > MAX_TOTAL) throw new ErrorMezcla("limite_excedido", i);
    return { ruta, bytes, sha256 };
  });
}

const estado = (camino) => {
  if (typeof camino !== "string" || camino.includes("\0") || !isAbsolute(camino) || resolve(camino) !== camino) {
    throw new ErrorMezcla("carpeta_invalida");
  }
  return lstatSync(camino, { throwIfNoEntry: false });
};

function abrir(carpeta) {
  if (!estado(carpeta)?.isDirectory()) throw new ErrorMezcla("carpeta_invalida");
  return realpathSync.native(carpeta);
}

function reservar(intermedio) {
  if (estado(intermedio) !== undefined) throw new ErrorMezcla("intermedio_existente");
  const padre = abrir(dirname(intermedio));
  // En una carpeta general, como /tmp, otro usuario podría interponerse.
  if ((lstatSync(padre).mode & 0o002) !== 0) throw new ErrorMezcla("carpeta_invalida");
  return join(padre, basename(intermedio));
}

function contiene(a, b) {
  const paso = relative(a, b);
  return paso !== ".." && !paso.startsWith("../");
}

// El contenido, solo si es un fichero regular, sin enlaces y con los bytes esperados.
function leer(raiz, { ruta, bytes, sha256 }) {
  const camino = join(raiz, ruta);
  let fd;
  try {
    const previo = lstatSync(camino);
    // La ruta real descarta carpetas enlazadas y mayúsculas distintas en un Mac.
    if (!previo.isFile() || previo.nlink !== 1 || previo.size !== bytes || realpathSync.native(camino) !== camino) {
      return null;
    }
    fd = openSync(camino, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const abierto = fstatSync(fd);
    if (abierto.ino !== previo.ino || abierto.dev !== previo.dev) return null;
    const datos = Buffer.alloc(bytes + 1); // un byte más, para notar si ha crecido
    let leidos = 0;
    while (leidos < datos.length) {
      const n = readSync(fd, datos, leidos, datos.length - leidos, null);
      if (n === 0) break;
      leidos += n;
    }
    const contenido = datos.subarray(0, leidos);
    return leidos === bytes && createHash("sha256").update(contenido).digest("hex") === sha256 ? contenido : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function escribir(raiz, ficha, contenido) {
  const camino = join(raiz, ficha.ruta);
  mkdirSync(dirname(camino), { recursive: true, mode: 0o700 });
  writeFileSync(camino, contenido, { flag: "wx", mode: 0o600 });
  return leer(raiz, ficha) !== null;
}

function preparar(inventario, anterior, lote, intermedio) {
  const fichas = validar(inventario);
  const origenes = [abrir(anterior), abrir(lote)];
  const destino = reservar(intermedio);
  const carpetas = [...origenes, destino];
  if (carpetas.some((a, i) => carpetas.some((b, j) => i !== j && contiene(a, b)))) {
    throw new ErrorMezcla("carpetas_no_disjuntas");
  }

  // Se lee todo antes de crear nada: si falta un fichero, no queda carpeta a medias.
  const resultado = { n: fichas.length, bytes: 0, delAnterior: 0, delLote: 0 };
  const contenidos = fichas.map((ficha, i) => {
    const previo = leer(origenes[0], ficha);
    const contenido = previo ?? leer(origenes[1], ficha);
    if (contenido === null) throw new ErrorMezcla("sin_origen_valido", i);
    resultado[previo === null ? "delLote" : "delAnterior"]++;
    resultado.bytes += ficha.bytes;
    return contenido;
  });

  let indice = -1;
  try {
    mkdirSync(destino, { mode: 0o700 }); // falla si ha aparecido entretanto
    for (indice = 0; indice < fichas.length; indice++) {
      if (!escribir(destino, fichas[indice], contenidos[indice])) throw new ErrorMezcla("escritura", indice);
    }
  } catch {
    throw new ErrorMezcla("escritura", indice);
  }
  return resultado;
}

export function mezclar(inventario, anterior, lote, intermedio) {
  try {
    return preparar(inventario, anterior, lote, intermedio);
  } catch (error) {
    throw error instanceof ErrorMezcla ? error : new ErrorMezcla("imprevisto");
  }
}
