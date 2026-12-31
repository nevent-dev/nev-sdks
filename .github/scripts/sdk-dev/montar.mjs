// Prepara una carpeta local de entrega para Azure Static Web Apps a partir de un inventario aprobado.
// No publica, no usa red y nunca borra ni sobrescribe: tras un error, lo creado se queda como está.
import { createHash } from 'node:crypto';
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync,
  readFileSync, readdirSync, realpathSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { FORMATO, configurar } from './rutas.mjs';

const CONFIGURACION = 'staticwebapp.config.json';
const LECTURA = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const PERMISOS_CARPETA = 0o700;
const PERMISOS_FICHERO = 0o600;

// Único error que sale de aquí: una clase fija, sin nombres, valores ni el error original.
class MontajeDetenido extends Error {
  constructor(clase, fallos) {
    super(`montaje detenido: ${clase}`);
    this.name = 'MontajeDetenido';
    this.clase = clase;
    this.destinoCreado = false;
    if (fallos !== undefined) this.fallos = fallos;
  }
}

function detener(clase, fallos) {
  throw new MontajeDetenido(clase, fallos);
}

// Ejecuta un paso y cambia cualquier error del sistema, que llevaría rutas, por una clase.
function intentar(clase, paso) {
  try {
    return paso();
  } catch (error) {
    if (error instanceof MontajeDetenido) throw error;
    return detener(clase);
  }
}

const sha256 = (contenido) => createHash('sha256').update(contenido).digest('hex');
const estadoDe = (camino) => lstatSync(camino, { bigint: true });
const mismoObjeto = (a, b) => a.dev === b.dev && a.ino === b.ino;
const permisosDe = (estado) => Number(estado.mode & 0o777n);

// ---- Preparación, sin tocar el disco ----

function redactarConfiguracion(inventario) {
  try {
    return Buffer.from(`${JSON.stringify(configurar(inventario, FORMATO), null, 2)}\n`, 'utf8');
  } catch (error) {
    const fallos = Array.isArray(error?.fallos) ? error.fallos.map(({ clase, n }) => ({ clase, n })) : [];
    return detener('inventario', fallos);
  }
}

// Todas las carpetas intermedias, con las que contienen a otras por delante.
function carpetasDe(ficheros) {
  const carpetas = new Set();
  for (const { ruta } of ficheros) {
    const partes = ruta.split('/');
    for (let i = 1; i < partes.length; i++) carpetas.add(partes.slice(0, i).join('/'));
  }
  // En un disco que no distingue mayúsculas, dos de estas carpetas serían la misma.
  if (new Set([...carpetas].map((c) => c.toLowerCase())).size !== carpetas.size) {
    detener('carpetas_ambiguas');
  }
  return [...carpetas].sort();
}

// ---- Ubicaciones ----

function comprobarUbicaciones(origen, destino) {
  for (const camino of [origen, destino]) {
    if (typeof camino !== 'string' || !isAbsolute(camino) || resolve(camino) !== camino) {
      detener('ubicacion_invalida');
    }
  }
  const padre = dirname(destino);
  // Ni las carpetas dadas ni las que las contienen pueden ser enlaces.
  if (realpathSync(origen) !== origen || realpathSync(padre) !== padre) detener('ubicacion_invalida');
  const raiz = estadoDe(origen);
  if (!raiz.isDirectory() || !estadoDe(padre).isDirectory()) detener('ubicacion_invalida');

  if (lstatSync(destino, { throwIfNoEntry: false }) !== undefined) detener('destino_existe');
  // Se compara por identidad en disco, no por texto. El origen no puede estar en un destino que no existe.
  for (let carpeta = padre; ; carpeta = dirname(carpeta)) {
    if (mismoObjeto(estadoDe(carpeta), raiz)) detener('cruce_de_carpetas');
    if (dirname(carpeta) === carpeta) return;
  }
}

// ---- Lectura comprobada ----

// Lee un fichero normal sin seguir enlaces y exige el tamaño y la huella esperados.
function leerComprobado(camino, { bytes, sha256: huella }, lado) {
  const previo = estadoDe(camino);
  if (!previo.isFile()) detener(`${lado}_tipo`);
  const descriptor = openSync(camino, LECTURA);
  try {
    const estado = fstatSync(descriptor, { bigint: true });
    if (!estado.isFile() || !mismoObjeto(estado, previo)) detener(`${lado}_cambiado`);
    if (estado.size !== BigInt(bytes)) detener(`${lado}_tamano`);
    const contenido = readFileSync(descriptor);
    if (contenido.length !== bytes) detener(`${lado}_tamano`);
    if (sha256(contenido) !== huella) detener(`${lado}_huella`);
    return { contenido, estado };
  } finally {
    closeSync(descriptor);
  }
}

// Recorre la ruta parte a parte: nombre exacto, también en mayúsculas, y carpetas que no sean enlaces.
function leerOrigen(origen, fichero) {
  return intentar('origen_ilegible', () => {
    const partes = fichero.ruta.split('/');
    let camino = origen;
    partes.forEach((parte, i) => {
      if (!readdirSync(camino).includes(parte)) detener('origen_ausente');
      camino = join(camino, parte);
      if (i < partes.length - 1 && !estadoDe(camino).isDirectory()) detener('origen_tipo');
    });
    return leerComprobado(camino, fichero, 'origen').contenido;
  });
}

// ---- Comprobación final ----

function comprobarDestino(destino, creada, carpetas, ficheros) {
  const raiz = estadoDe(destino);
  if (!raiz.isDirectory() || !mismoObjeto(raiz, creada)) detener('destino_cambiado');
  if (permisosDe(raiz) !== PERMISOS_CARPETA) detener('destino_permisos');

  const halladas = [];
  const hallados = [];
  const pendientes = [''];
  while (pendientes.length > 0) {
    const carpeta = pendientes.pop();
    for (const nombre of readdirSync(join(destino, carpeta))) {
      const ruta = carpeta === '' ? nombre : `${carpeta}/${nombre}`;
      const estado = estadoDe(join(destino, ruta));
      if (estado.isDirectory()) {
        if (permisosDe(estado) !== PERMISOS_CARPETA) detener('destino_permisos');
        halladas.push(ruta);
        pendientes.push(ruta);
      } else if (estado.isFile()) {
        hallados.push(ruta);
      } else {
        detener('destino_tipo');
      }
    }
  }
  const iguales = (a, b) => a.length === b.length && a.every((ruta) => b.includes(ruta));
  if (!iguales(halladas, carpetas) || !iguales(hallados, ficheros.map((f) => f.ruta))) {
    detener('destino_distinto');
  }

  for (const fichero of ficheros) {
    const { estado } = leerComprobado(join(destino, fichero.ruta), fichero, 'destino');
    if (permisosDe(estado) !== PERMISOS_FICHERO || estado.nlink !== 1n) detener('destino_permisos');
  }
}

/**
 * Crea `destino` con los ficheros del inventario, copiados de `origen`, y la configuración del formato vigente.
 * Devuelve {n, bytes, sha256Config}: n y bytes son los del inventario, sin contar la configuración.
 * Lanza un error con `clase` y `destinoCreado`; con clase "inventario", también `fallos`.
 */
export function montar(inventario, origen, destino) {
  let creado = false;
  try {
    const config = redactarConfiguracion(inventario);
    const sha256Config = sha256(config);
    const ficheros = inventario.map(({ ruta, bytes, sha256: huella }) => ({ ruta, bytes, sha256: huella }));
    const carpetas = carpetasDe(ficheros);
    intentar('ubicacion_invalida', () => comprobarUbicaciones(origen, destino));

    // Primera comprobación: todo el origen, antes de crear nada.
    for (const fichero of ficheros) leerOrigen(origen, fichero);

    const escribir = (paso) => intentar('destino_escritura', paso);
    const creada = escribir(() => {
      mkdirSync(destino, { mode: PERMISOS_CARPETA });
      creado = true;
      return estadoDe(destino);
    });
    const guardar = (ruta, contenido) => escribir(() =>
      writeFileSync(join(destino, ruta), contenido, { flag: 'wx', mode: PERMISOS_FICHERO }));
    for (const carpeta of carpetas) {
      escribir(() => mkdirSync(join(destino, carpeta), { mode: PERMISOS_CARPETA }));
    }
    // Se escriben los mismos bytes que se acaban de comprobar. La configuración va la última.
    for (const fichero of ficheros) guardar(fichero.ruta, leerOrigen(origen, fichero));
    guardar(CONFIGURACION, config);

    const esperados = [...ficheros, { ruta: CONFIGURACION, bytes: config.length, sha256: sha256Config }];
    intentar('destino_ilegible', () => comprobarDestino(destino, creada, carpetas, esperados));

    return {
      n: ficheros.length,
      bytes: ficheros.reduce((suma, { bytes }) => suma + bytes, 0),
      sha256Config,
    };
  } catch (error) {
    const cierre = error instanceof MontajeDetenido ? error : new MontajeDetenido('inesperado');
    cierre.destinoCreado = creado;
    throw cierre;
  }
}
