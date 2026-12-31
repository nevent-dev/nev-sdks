// Hace el inventario de la carpeta de una entrega: subs, chatbot y widget.
// Solo lee. Las reglas de rutas, versiones, latest, caché, CORS y tipos las aplica fusionar.mjs.
import { createHash } from 'node:crypto';
import {
  closeSync, constants, fstatSync, lstatSync, opendirSync, openSync, readSync, realpathSync,
} from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fusionar } from './fusionar.mjs';

const MAX_ENTRADAS = 10_000; // ficheros y carpetas
const MAX_FICHERO = 32n * 1024n * 1024n;
const MAX_TOTAL = 256n * 1024n * 1024n;
const TROZO = 64 * 1024;
const LECTURA = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const HUELLA_PROVISIONAL = '0'.repeat(64);

const INMUTABLE = 'public, max-age=31536000, immutable';
const CORTA = 'public, max-age=300';
const TIPOS = new Map([
  ['.js', 'text/javascript'],
  ['.cjs', 'text/javascript'],
  ['.json', 'application/json'],
  ['.html', 'text/html'],
  ['.css', 'text/css'],
  // Estos cinco son los de lo ya publicado; con otros, fusionar() lo rechaza.
  ['.map', 'binary/octet-stream'],
  ['.ts', 'text/vnd.trolltech.linguist'],
  ['.txt', 'text/plain'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
]);

// Único error que sale de aquí: una clase fija y, como mucho, recuentos.
class InventarioDetenido extends Error {
  constructor(clase, fallos) {
    super(`inventario detenido: ${clase}`);
    this.name = 'InventarioDetenido';
    this.clase = clase;
    if (fallos !== undefined) this.fallos = fallos;
  }
}

function detener(clase, fallos) {
  throw new InventarioDetenido(clase, fallos);
}

const estadoDe = (camino) => lstatSync(camino, { bigint: true });

function comprobarCarpeta(carpeta) {
  let valida = false;
  try {
    valida =
      typeof carpeta === 'string' &&
      isAbsolute(carpeta) &&
      resolve(carpeta) === carpeta &&
      realpathSync(carpeta) === carpeta && // sin enlaces en ningún tramo
      estadoDe(carpeta).isDirectory();
  } catch {
    // no existe o no se puede leer
  }
  if (!valida) detener('ubicacion_invalida');
}

// Recorre la carpeta sin abrir ningún fichero ni seguir enlaces.
function listar(raiz) {
  const ficheros = [];
  const pendientes = [''];
  let entradas = 0;
  let total = 0n;
  while (pendientes.length > 0) {
    const carpeta = pendientes.pop();
    const directorio = opendirSync(join(raiz, carpeta));
    let vacia = true;
    try {
      for (let entrada = directorio.readSync(); entrada !== null; entrada = directorio.readSync()) {
        vacia = false;
        entradas += 1;
        if (entradas > MAX_ENTRADAS) detener('limite');
        const ruta = carpeta === '' ? entrada.name : `${carpeta}/${entrada.name}`;
        const estado = estadoDe(join(raiz, ruta));
        if (estado.isDirectory()) {
          pendientes.push(ruta);
        } else if (estado.isFile()) {
          total += estado.size;
          if (estado.size > MAX_FICHERO || total > MAX_TOTAL) detener('limite');
          ficheros.push({ ruta, estado });
        } else {
          detener(estado.isSymbolicLink() ? 'enlace' : 'tipo_no_admitido');
        }
      }
    } finally {
      directorio.closeSync();
    }
    // Una carpeta vacía no saldría en el inventario y pasaría inadvertida.
    if (vacia) detener('carpeta_vacia');
  }
  return ficheros;
}

// La política es la de rutas.mjs. Si dejara de coincidir, la validación fallaría.
function describir({ ruta, estado }, sha256) {
  const corta = /^(?:(?:subs|chatbot)\/latest|widget)\//.test(ruta) && !ruta.startsWith('chatbot/latest/locales/');
  return {
    ruta,
    bytes: Number(estado.size),
    sha256,
    tipo: TIPOS.get(ruta.slice(ruta.lastIndexOf('.'))) ?? '',
    cache: corta ? CORTA : INMUTABLE,
    cors: ruta.startsWith('chatbot/') ? '*' : '',
  };
}

// Fusionar la entrega consigo misma aplica todas sus reglas y devuelve el mismo inventario, ordenado.
function validar(inventario) {
  try {
    return fusionar(inventario, inventario).inventario;
  } catch (error) {
    const fallos = Array.isArray(error?.fallos) ? error.fallos.map(({ clase, n }) => ({ clase, n })) : [];
    return detener('lote_no_valido', fallos);
  }
}

const sinCambios = (a, b) =>
  ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].every((campo) => a[campo] === b[campo]);

// Calcula la huella por trozos: el fichero nunca está entero en memoria.
function calcularHuella(camino, previo, trozo) {
  const descriptor = openSync(camino, LECTURA);
  try {
    if (!sinCambios(fstatSync(descriptor, { bigint: true }), previo)) detener('cambiado');
    const huella = createHash('sha256');
    let leidos = 0n;
    for (;;) {
      const n = readSync(descriptor, trozo, 0, trozo.length, null);
      if (n === 0) break;
      leidos += BigInt(n);
      if (leidos > previo.size) detener('cambiado');
      huella.update(trozo.subarray(0, n));
    }
    const final = fstatSync(descriptor, { bigint: true });
    if (leidos !== previo.size || !sinCambios(final, previo)) detener('cambiado');
    return huella.digest('hex');
  } finally {
    closeSync(descriptor);
  }
}

/**
 * Devuelve [{ruta, bytes, sha256, tipo, cache, cors}] ordenado por ruta.
 * `carpeta` es absoluta y contiene solo una entrega completa. Lanza un error con `clase`; si es
 * "lote_no_valido", también `fallos: [{clase, n}]`. Nunca incluye rutas ni valores.
 */
export function inventariar(carpeta) {
  try {
    comprobarCarpeta(carpeta);
    const ficheros = listar(carpeta);
    // Primero nombres, tamaños y estructura: con una carpeta equivocada no se lee ningún contenido.
    validar(ficheros.map((fichero) => describir(fichero, HUELLA_PROVISIONAL)));

    const trozo = Buffer.allocUnsafe(TROZO);
    return validar(ficheros.map((fichero) =>
      describir(fichero, calcularHuella(join(carpeta, fichero.ruta), fichero.estado, trozo))));
  } catch (error) {
    throw error instanceof InventarioDetenido ? error : new InventarioDetenido('ilegible');
  }
}
