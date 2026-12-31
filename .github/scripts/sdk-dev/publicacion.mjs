// Publicaciones de las bibliotecas en DEV: formarlas, comprobarlas y continuar desde ellas.
// Solo trabaja con carpetas locales: no publica, no usa red y no borra ni sobrescribe nada.
//
//   PUBLICACION/publicable/sitio/         lo que se sube, con su configuración y su portada
//   PUBLICACION/privado/publicacion.json  inventario, lote vigente y procedencia
//   PUBLICACION/trabajo/                  pasos intermedios
import { createHash } from 'node:crypto';
import {
  lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { actual } from './actual.mjs';
import { entregar } from './entregar.mjs';
import { comprobarFusion } from './integridad-fusion.mjs';
import { montar } from './montar.mjs';
import { politica } from './politica.mjs';
import { FORMATO, FORMATOS, configurar } from './rutas.mjs';

const TIPOS = ['inicial', 'nueva', 'vuelta'];
const CAMPOS = ['alias', 'anterior', 'formato', 'inventario', 'lote', 'revision', 'tipo', 'widgetConservados'];
const REVISION = /^[0-9a-f]{40}$/;
const HUELLA = /^[0-9a-f]{64}$/;
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[\dA-Za-z-]+(?:\.[\dA-Za-z-]+)*)?$/;

const CONFIGURACION = 'staticwebapp.config.json';
// Azure exige un index.html. Es el único contenido que admite negativas.mjs en la raíz.
const PORTADA = 'index.html';
const TEXTO_PORTADA = '<!-- SDK -->\n';

export const PAQUETES = [
  { carpeta: 'subscriptions', nombre: '@nevent/subscriptions', destinos: (v) => [`subs/v${v}`, 'subs/latest'] },
  { carpeta: 'chatbot', nombre: '@nevent/chatbot', destinos: (v) => [`chatbot/v${v}`, 'chatbot/latest'] },
  { carpeta: 'widget', nombre: '@nevent/widget', destinos: () => ['widget/v1'] },
];
// Ficheros con hash en el nombre: un shell que siga en caché aún puede pedir los de antes.
const ASSETS = 'widget/v1/assets/';

const MAX_JSON = 16 * 1024 * 1024;
// Los topes de mezcla.mjs y medir-http.mjs, que no los exportan. Aquí solo sirven para avisar.
const TOPE_FICHEROS = 2000;
const TOPE_BYTES = 60 * 1024 * 1024;

// Único error que sale de aquí: el paso, una clase y recuentos, sin rutas ni el error original.
export class PublicacionDetenida extends Error {
  constructor(paso, clase, fallos = []) {
    super(`publicación detenida en ${paso}: ${clase}`);
    this.name = 'PublicacionDetenida';
    this.paso = paso;
    this.clase = clase;
    this.fallos = fallos;
  }
}

export function detener(paso, clase, fallos) {
  throw new PublicacionDetenida(paso, clase, fallos);
}

// Ejecuta un paso y conserva de su error solo la clase y los recuentos.
export function dar(paso, accion) {
  try {
    return accion();
  } catch (error) {
    if (error instanceof PublicacionDetenida) throw error;
    const fallos = Array.isArray(error?.fallos) ? error.fallos.map(({ clase, n }) => ({ clase, n })) : [];
    const clase = typeof error?.clase === 'string' ? error.clase : fallos.length > 0 ? 'no_valido' : 'inesperado';
    return detener(typeof error?.paso === 'string' ? error.paso : paso, clase, fallos);
  }
}

const sha256 = (contenido) => createHash('sha256').update(contenido).digest('hex');

export function contar(lista) {
  const cuenta = new Map();
  for (const { clase, n } of lista) cuenta.set(clase, (cuenta.get(clase) ?? 0) + n);
  return [...cuenta].map(([clase, n]) => ({ clase, n }));
}

// ---- Disco ----

function exigirCarpeta(camino, paso) {
  let valida = false;
  try {
    valida = typeof camino === 'string' && isAbsolute(camino) && resolve(camino) === camino &&
      realpathSync(camino) === camino && lstatSync(camino).isDirectory();
  } catch {
    // no existe o no se puede leer
  }
  if (!valida) detener(paso, 'ubicacion_invalida');
}

function exigirSalida(salida, entradas) {
  if (typeof salida !== 'string' || !isAbsolute(salida) || resolve(salida) !== salida) {
    detener('salida', 'ubicacion_invalida');
  }
  exigirCarpeta(dirname(salida), 'salida');
  if (lstatSync(salida, { throwIfNoEntry: false }) !== undefined) detener('salida', 'ya_existe');
  if (entradas.some((entrada) => salida.startsWith(`${entrada}/`))) detener('salida', 'dentro_de_una_entrada');
}

function crearSalida(salida) {
  dar('salida', () => {
    for (const carpeta of [salida, ...['publicable', 'privado', 'trabajo'].map((c) => join(salida, c))]) {
      mkdirSync(carpeta, { mode: 0o700 });
    }
  });
}

// Rutas relativas de todos los ficheros. No sigue enlaces: los rechaza.
function listar(raiz, paso) {
  return dar(paso, () => {
    const rutas = [];
    const pendientes = [''];
    while (pendientes.length > 0) {
      const carpeta = pendientes.pop();
      for (const entrada of readdirSync(join(raiz, carpeta), { withFileTypes: true })) {
        const ruta = carpeta === '' ? entrada.name : `${carpeta}/${entrada.name}`;
        if (entrada.isDirectory()) pendientes.push(ruta);
        else if (entrada.isFile()) rutas.push(ruta);
        else detener(paso, 'tipo_no_admitido');
      }
    }
    return rutas;
  });
}

export function escribir(camino, contenido) {
  mkdirSync(dirname(camino), { recursive: true, mode: 0o700 });
  writeFileSync(camino, contenido, { flag: 'wx', mode: 0o600 });
}

function leerFichero(camino, paso) {
  return dar(paso, () => {
    const estado = lstatSync(camino, { throwIfNoEntry: false });
    if (!estado?.isFile()) detener(paso, 'fichero_ausente');
    if (estado.size > MAX_JSON) detener(paso, 'fichero_grande');
    return readFileSync(camino);
  });
}

function interpretar(contenido, paso) {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(contenido));
  } catch {
    return detener(paso, 'json_no_valido');
  }
}

export const leerJson = (camino, paso) => interpretar(leerFichero(camino, paso), paso);

// ---- Comprobación ----

// El sitio tiene exactamente los ficheros del inventario, la configuración que les da su formato y la portada.
function comprobarSitio(sitio, { formato, inventario, lote }) {
  const esperados = new Set([...inventario.map(({ ruta }) => ruta), CONFIGURACION, PORTADA]);
  const hallados = listar(sitio, 'sitio');
  const sobran = hallados.filter((ruta) => !esperados.has(ruta)).length;
  const faltan = esperados.size - (hallados.length - sobran);
  if (faltan + sobran > 0) {
    detener('sitio', 'ficheros_distintos',
      [{ clase: 'faltan', n: faltan }, { clase: 'sobran', n: sobran }].filter(({ n }) => n > 0));
  }
  // La misma forma que escribe montar.mjs.
  const configuracion = `${JSON.stringify(configurar(inventario, formato), null, 2)}\n`;
  if (!leerFichero(join(sitio, CONFIGURACION), 'sitio').equals(Buffer.from(configuracion))) {
    detener('sitio', 'configuracion_distinta');
  }
  if (!leerFichero(join(sitio, PORTADA), 'sitio').equals(Buffer.from(TEXTO_PORTADA))) {
    detener('sitio', 'portada_distinta');
  }
  // Comparado consigo mismo, comprueba los bytes de todos los ficheros y los manifiestos de SRI.
  const integridad = dar('sitio', () => comprobarFusion(inventario, sitio, inventario, lote));
  if (!integridad.ok) detener('sitio', 'no_integra', contar(integridad.fallos));
}

function comprobarManifiesto(datos) {
  const esObjeto = datos !== null && typeof datos === 'object' && !Array.isArray(datos);
  if (!esObjeto || !isDeepStrictEqual(Object.keys(datos).sort(), CAMPOS) || !FORMATOS.includes(datos.formato)) {
    detener('manifiesto', 'formato_desconocido');
  }
  const { tipo, revision, anterior, inventario, widgetConservados } = datos;
  const procedencia = TIPOS.includes(tipo) &&
    (revision === null || (typeof revision === 'string' && REVISION.test(revision))) &&
    (tipo === 'inicial' ? anterior === null : typeof anterior === 'string' && HUELLA.test(anterior));
  if (!procedencia) detener('manifiesto', 'procedencia_no_valida');

  // El lote y los alias se deducen otra vez del inventario: no basta con que consten.
  const { lote, alias } = dar('manifiesto', () => actual(inventario));
  if (!isDeepStrictEqual(lote, datos.lote) || !isDeepStrictEqual(alias, datos.alias)) {
    detener('manifiesto', 'lote_distinto');
  }
  const rutas = new Set(inventario.map(({ ruta }) => ruta));
  const conservados = Array.isArray(widgetConservados) && new Set(widgetConservados).size === widgetConservados.length &&
    widgetConservados.every((ruta) => rutas.has(ruta) && ruta.startsWith(ASSETS));
  if (!conservados) detener('manifiesto', 'conservados_no_validos');
}

/**
 * Lee y valida el manifiesto de una publicación, sin abrir su sitio. Con `idEsperado`, exige que sea esa.
 * Devuelve {id, datos, sitio}. El id es la huella del manifiesto, que contiene las de todos los ficheros.
 */
export function leerPublicacion(carpeta, idEsperado) {
  exigirCarpeta(carpeta, 'publicacion');
  const contenido = leerFichero(join(carpeta, 'privado/publicacion.json'), 'manifiesto');
  const id = sha256(contenido);
  if (idEsperado !== undefined && id !== idEsperado) detener('publicacion', 'otra_publicacion');
  const datos = interpretar(contenido, 'manifiesto');
  comprobarManifiesto(datos);
  return { id, datos, sitio: join(carpeta, 'publicable/sitio') };
}

function abrir(carpeta, idEsperado) {
  const publicacion = leerPublicacion(carpeta, idEsperado);
  exigirCarpeta(publicacion.sitio, 'sitio');
  // Junto al sitio no puede haber nada: es la carpeta desde la que se sube.
  if (!isDeepStrictEqual(readdirSync(dirname(publicacion.sitio)), ['sitio'])) detener('sitio', 'publicable_con_mas');
  comprobarSitio(publicacion.sitio, publicacion.datos);
  return publicacion;
}

function resumir({ id, datos: { tipo, revision, anterior, alias, inventario, widgetConservados } }) {
  const bytes = inventario.reduce((suma, ficha) => suma + ficha.bytes, 0);
  return {
    id, tipo, revision, anterior, alias,
    ficheros: inventario.length,
    bytes,
    widgetConservados: widgetConservados.length,
    margen: { ficheros: TOPE_FICHEROS - inventario.length, bytes: TOPE_BYTES - bytes },
  };
}

// ---- Formación ----

// Añade la portada, coloca el sitio, lo comprueba y escribe el manifiesto lo último: sin él no hay publicación.
// Siempre en el formato vigente, sea cual sea el de la publicación de la que se parte o a la que se vuelve.
function cerrar(salida, contenido) {
  const datos = { formato: FORMATO, ...contenido };
  const montado = join(salida, 'trabajo/sitio');
  dar('cierre', () => {
    escribir(join(montado, PORTADA), TEXTO_PORTADA);
    renameSync(montado, join(salida, 'publicable/sitio'));
  });
  comprobarSitio(join(salida, 'publicable/sitio'), datos);
  dar('cierre', () => escribir(join(salida, 'privado/publicacion.json'), `${JSON.stringify(datos, null, 2)}\n`));
  return resumir(leerPublicacion(salida));
}

function leerInventario(fichero) {
  const datos = leerJson(fichero, 'inventario');
  const lista = datos?.ok === true ? datos.inventario : datos;
  if (!Array.isArray(lista)) detener('inventario', 'forma_no_valida');
  return lista;
}

/** Forma la primera publicación con un sitio ya montado y el inventario aprobado de su origen. */
export function iniciar({ sitio, inventario: fichero, salida, revision = null }) {
  exigirCarpeta(sitio, 'sitio');
  exigirSalida(salida, [sitio]);
  if (revision !== null && !REVISION.test(revision)) detener('revision', 'no_valida');
  const leido = leerInventario(fichero);
  const inventario = dar('inventario', () => politica(leido)).sort((a, b) => (a.ruta < b.ruta ? -1 : 1));
  const { lote, alias } = dar('lote', () => actual(inventario));
  comprobarSitio(sitio, { formato: FORMATO, inventario, lote });

  crearSalida(salida);
  dar('montaje', () => montar(inventario, sitio, join(salida, 'trabajo/sitio')));
  return cerrar(salida, { tipo: 'inicial', revision, anterior: null, alias, inventario, lote, widgetConservados: [] });
}

/** Comprueba una publicación entera: manifiesto, conjunto exacto de ficheros, bytes, SRI y portada. */
export function comprobar({ publicacion, id }) {
  return resumir(abrir(publicacion, id));
}

// Lleva a la compilación los ficheros con hash del widget publicado que ella no trae. Solo una generación:
// los que la publicación anterior ya conservaba de otra no se arrastran más.
function conservarWidget(previa, compilacion) {
  const { inventario, widgetConservados } = previa.datos;
  const conservados = inventario.map(({ ruta }) => ruta).filter((ruta) =>
    ruta.startsWith(ASSETS) && !widgetConservados.includes(ruta) &&
    lstatSync(join(compilacion, ruta), { throwIfNoEntry: false }) === undefined);
  for (const ruta of conservados) escribir(join(compilacion, ruta), readFileSync(join(previa.sitio, ruta)));
  return conservados;
}

function continuar({ previa, salida, tipo, revision, aprobadas }) {
  const compilacion = join(salida, 'trabajo/compilacion');
  const widgetConservados = dar('widget', () => conservarWidget(previa, compilacion));
  const entrega = dar('entrega', () => {
    try {
      return entregar({
        historico: previa.datos.inventario,
        carpetaHistorico: previa.sitio,
        compilacion,
        destino: join(salida, 'trabajo/sitio'),
        aprobadas,
      });
    } catch (error) {
      if (Array.isArray(error?.revisables)) {
        escribir(join(salida, 'privado/revisables.json'), `${JSON.stringify(error.revisables, null, 2)}\n`);
      }
      throw error;
    }
  });
  const { inventario, lote, totales: { conservadas, nuevas, retiradas } } = entrega;
  // La entrega siguiente partirá de esto, así que su lote tiene que poder identificarse.
  const { alias } = dar('lote', () => {
    const vigente = actual(inventario);
    return isDeepStrictEqual(vigente.lote, lote) ? vigente : detener('lote', 'lote_distinto');
  });
  const resumen = cerrar(salida, { tipo, revision, anterior: previa.id, alias, inventario, lote, widgetConservados });
  return { ...resumen, cambios: { conservadas, nuevas, retiradas } };
}

export function leerPaquete(paquetes, { carpeta, nombre, destinos }) {
  const { name, version } = leerJson(join(paquetes, carpeta, 'package.json'), 'paquetes') ?? {};
  if (name !== nombre || typeof version !== 'string' || !VERSION.test(version)) {
    detener('paquetes', 'paquete_no_valido');
  }
  const dist = join(paquetes, carpeta, 'dist');
  exigirCarpeta(dist, 'paquetes');
  return { dist, rutas: listar(dist, 'paquetes'), destinos: destinos(version) };
}

/** Coloca en `carpeta` lo que devuelve leerPaquete(), en las rutas en que se sirve. */
export function disponer(compilados, carpeta) {
  for (const { dist, rutas, destinos } of compilados) {
    for (const ruta of rutas) {
      const contenido = readFileSync(join(dist, ruta));
      for (const destino of destinos) escribir(join(carpeta, destino, ruta), contenido);
    }
  }
}

/** Prepara la publicación siguiente con los tres dist ya compilados, sobre una publicación anterior. */
export function preparar({ anterior, paquetes, revision, salida, aprobadas: fichero }) {
  exigirCarpeta(paquetes, 'paquetes');
  exigirSalida(salida, [anterior, ...PAQUETES.map(({ carpeta }) => join(paquetes, carpeta, 'dist'))]);
  if (!REVISION.test(revision)) detener('revision', 'no_valida');
  const aprobadas = fichero === undefined ? [] : leerJson(fichero, 'aprobadas');
  if (!Array.isArray(aprobadas)) detener('aprobadas', 'forma_no_valida');
  const compilados = PAQUETES.map((paquete) => leerPaquete(paquetes, paquete));
  const previa = abrir(anterior);

  crearSalida(salida);
  dar('compilacion', () => disponer(compilados, join(salida, 'trabajo/compilacion')));
  return continuar({ previa, salida, tipo: 'nueva', revision, aprobadas });
}

/** Prepara, sin compilar, una publicación que vuelve al lote de otra ya archivada. */
export function volver({ anterior, elegida, salida }) {
  exigirSalida(salida, [anterior, elegida]);
  const previa = abrir(anterior);
  const origen = abrir(elegida);

  crearSalida(salida);
  const ajenos = new Set(origen.datos.widgetConservados);
  dar('compilacion', () => {
    for (const { ruta } of origen.datos.lote) {
      if (ajenos.has(ruta)) continue;
      escribir(join(salida, 'trabajo/compilacion', ruta), readFileSync(join(origen.sitio, ruta)));
    }
  });
  // Las dudas de la elegida ya se aprobaron cuando se publicó, con las mismas rutas y huellas.
  const { revision, inventario: aprobadas } = origen.datos;
  return continuar({ previa, salida, tipo: 'vuelta', revision, aprobadas });
}
