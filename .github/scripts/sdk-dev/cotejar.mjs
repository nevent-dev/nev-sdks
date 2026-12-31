// Coteja dos inventarios de las bibliotecas servidas por CDN: rutas, bytes y huellas.
// No valida cabeceras, no accede a nada externo y solo devuelve recuentos por clase.

const CAMPOS = ['ruta', 'bytes', 'sha256', 'tipo', 'cache', 'cors'];
const CABECERAS = ['tipo', 'cache', 'cors'];

const OBLIGATORIAS = [
  'subs/latest/nevent-subscriptions.js',
  'subs/latest/nevent-subscriptions.umd.cjs',
  'chatbot/latest/nevent-chatbot.js',
  'chatbot/latest/nevent-chatbot.umd.cjs',
  'widget/v1/loader.js',
  'widget/v1/shell.html',
];

// Orden fijo de las clases en la salida.
const CLASES = [
  'lista_invalida',
  'entrada_invalida',
  'ruta_invalida',
  'bytes_invalidos',
  'huella_invalida',
  'ruta_duplicada',
  'ruta_ambigua',
  'obligatoria_ausente',
  'obligatoria_vacia',
  'faltante',
  'extra',
  'bytes_distintos',
  'huella_distinta',
];

const MAX_RUTA = 1024;
const SEGMENTO = /^[A-Za-z0-9._-]+$/;
const FICHERO = /^.+\.(?:js|cjs|json|map|ts|txt|css|html|woff|woff2)$/;
const HUELLA = /^[0-9a-f]{64}$/;
// vN, o v y un semver con sufijo opcional. El "+" de semver no está entre los caracteres admitidos.
const NUMERO = '(?:0|[1-9]\\d*)';
const SUFIJO = `(?:${NUMERO}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const VERSION = new RegExp(
  `^v${NUMERO}(?:\\.${NUMERO}\\.${NUMERO}(?:-${SUFIJO}(?:\\.${SUFIJO})*)?)?$`,
);

const PREFIJOS = new Map([
  ['subs', (version) => version === 'latest' || VERSION.test(version)],
  ['chatbot', (version) => version === 'latest' || VERSION.test(version)],
  ['widget', (version) => version === 'v1'],
]);

function rutaValida(ruta) {
  if (typeof ruta !== 'string' || ruta.length > MAX_RUTA) return false;
  const segmentos = ruta.split('/');
  // Un segmento vacío, "." o "..", o con punto final puede ser otro nombre de la misma ruta.
  if (!segmentos.every((s) => SEGMENTO.test(s) && !s.includes('..') && !s.endsWith('.'))) return false;
  const [producto, version, ...resto] = segmentos;
  return resto.length > 0 && PREFIJOS.get(producto)?.(version) === true && FICHERO.test(resto.at(-1));
}

// Copia los seis campos de un objeto simple, sin ejecutar accesores; null si no tiene esa forma.
function leerEntrada(entrada) {
  if (typeof entrada !== 'object' || entrada === null) return null;
  const prototipo = Object.getPrototypeOf(entrada);
  if (prototipo !== Object.prototype && prototipo !== null) return null;
  const propios = Object.getOwnPropertyDescriptors(entrada);
  if (Reflect.ownKeys(propios).length !== CAMPOS.length) return null;
  const datos = {};
  for (const campo of CAMPOS) {
    if (!Object.hasOwn(propios, campo) || !Object.hasOwn(propios[campo], 'value')) return null;
    datos[campo] = propios[campo].value;
  }
  return CABECERAS.every((campo) => typeof datos[campo] === 'string') ? datos : null;
}

// Mapa de ruta a {bytes, sha256}, o a null si la ruta vale pero sus datos no se pueden comparar.
function leerLista(lista, anotar) {
  const mapa = new Map();
  for (const entrada of lista) {
    const datos = leerEntrada(entrada);
    if (datos === null) {
      anotar('entrada_invalida');
      continue;
    }
    const { ruta, bytes, sha256 } = datos;
    if (!rutaValida(ruta)) {
      anotar('ruta_invalida');
      continue;
    }
    const bytesValidos = Number.isSafeInteger(bytes) && bytes >= 0;
    const huellaValida = typeof sha256 === 'string' && HUELLA.test(sha256);
    if (!bytesValidos) anotar('bytes_invalidos');
    if (!huellaValida) anotar('huella_invalida');
    const repetida = mapa.has(ruta);
    if (repetida) anotar('ruta_duplicada');
    mapa.set(ruta, bytesValidos && huellaValida && !repetida ? { bytes, sha256 } : null);
  }
  return mapa;
}

// Rutas que solo difieren en mayúsculas, o que usan como carpeta la ruta de otro fichero.
function anotarAmbiguas(mapa, anotar) {
  const rutas = [...mapa.keys()].map((ruta) => ruta.toLowerCase());
  const todas = new Set(rutas);
  const vistas = new Set();
  for (const ruta of rutas) {
    const segmentos = ruta.split('/');
    const bajoUnFichero = segmentos.some((_, i) => i > 0 && todas.has(segmentos.slice(0, i).join('/')));
    if (vistas.has(ruta) || bajoUnFichero) anotar('ruta_ambigua');
    vistas.add(ruta);
  }
}

function anotarObligatorias(mapa, anotar) {
  for (const ruta of OBLIGATORIAS) {
    if (!mapa.has(ruta)) anotar('obligatoria_ausente');
    else if (mapa.get(ruta)?.bytes === 0) anotar('obligatoria_vacia');
  }
}

function cotejar(antes, despues, anotar) {
  const listas = [antes, despues];
  const noListas = listas.filter((lista) => !Array.isArray(lista));
  if (noListas.length > 0) {
    noListas.forEach(() => anotar('lista_invalida'));
    return 0;
  }

  const [previo, nuevo] = listas.map((lista) => {
    const mapa = leerLista(lista, anotar);
    anotarAmbiguas(mapa, anotar);
    anotarObligatorias(mapa, anotar);
    return mapa;
  });

  let total = 0;
  for (const [ruta, a] of previo) {
    if (!nuevo.has(ruta)) {
      anotar('faltante');
      continue;
    }
    const d = nuevo.get(ruta);
    if (a === null || d === null) continue; // ya anotado al leer
    total += 1;
    if (a.bytes !== d.bytes) anotar('bytes_distintos');
    if (a.sha256 !== d.sha256) anotar('huella_distinta');
  }
  for (const ruta of nuevo.keys()) {
    if (!previo.has(ruta)) anotar('extra');
  }
  return total;
}

/**
 * Compara dos inventarios de {ruta, bytes, sha256, tipo, cache, cors}.
 * Devuelve {ok, total, fallos: [{clase, n}]}. `total` son las rutas válidas en los dos lados cuyos
 * bytes y huella se han comparado, coincidan o no. Nunca lanza ni devuelve rutas o valores.
 */
export function comparar(antes, despues) {
  let cuenta = new Map();
  const anotar = (clase) => cuenta.set(clase, (cuenta.get(clase) ?? 0) + 1);
  let total = 0;
  try {
    total = cotejar(antes, despues, anotar);
  } catch {
    // Objetos que fallan al leerse, como un Proxy hostil: no se copia el error.
    cuenta = new Map([['entrada_invalida', 1]]);
  }
  const fallos = CLASES.filter((clase) => cuenta.has(clase)).map((clase) => ({ clase, n: cuenta.get(clase) }));
  return { ok: fallos.length === 0, total, fallos };
}
