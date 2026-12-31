// Genera staticwebapp.config.json para las bibliotecas públicas a partir de su inventario.
// No lee disco ni red. Si el inventario no encaja con lo que se va a fijar, falla sin dar nombres.
import { comparar } from './cotejar.mjs';

const INMUTABLE = 'public, max-age=31536000, immutable';
const CORTA = 'public, max-age=300';

// Gana la primera coincidencia: lo concreto va antes que lo general.
const REGLAS = [
  { prefijo: 'chatbot/latest/locales/', cache: INMUTABLE, cors: '*' },
  { prefijo: 'chatbot/latest/', cache: CORTA, cors: '*' },
  { prefijo: 'chatbot/', cache: INMUTABLE, cors: '*' }, // versiones
  { prefijo: 'subs/latest/', cache: CORTA, cors: '' },
  { prefijo: 'subs/', cache: INMUTABLE, cors: '' }, // versiones
  { prefijo: 'widget/v1/', cache: CORTA, cors: '' },
];

const JAVASCRIPT = ['text/javascript', 'application/javascript', 'application/x-javascript'];

// Tipos fijados en destino y los que se aceptan en origen.
const FIJOS = new Map([
  ['.js', { destino: 'text/javascript', origen: JAVASCRIPT }],
  // Excepción conocida: el origen sirve los .cjs como binario.
  ['.cjs', { destino: 'text/javascript', origen: [...JAVASCRIPT, 'binary/octet-stream'] }],
  ['.json', { destino: 'application/json', origen: ['application/json'] }],
  ['.html', { destino: 'text/html', origen: ['text/html'] }],
  ['.css', { destino: 'text/css', origen: ['text/css'] }],
]);
// El resto (.map, .ts, .txt, .woff, .woff2) conserva el tipo de origen si es único y pasivo.
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;
const ACTIVO = /javascript|ecmascript|html|xml|css/;

const CONFIGURACION = 'staticwebapp.config.json';

/** El formato de toda publicación que se forme, también al volver a otra anterior. */
export const FORMATO = 2;
/** Los que se saben leer. Lo archivado se comprueba con la configuración de su formato, que ya no cambia. */
export const FORMATOS = [1, FORMATO];
/** Strict-Transport-Security desde el formato 2. Sin él, Azure pone el suyo, que alcanza a los subdominios. */
export const HTTPS_SOLO_AQUI = 'max-age=10886400';

const extensionDe = (ruta) => ruta.slice(ruta.lastIndexOf('.'));
// Solo se toleran espacios alrededor de las comas y en los extremos.
const normalizarCache = (valor) => valor.split(',').map((parte) => parte.trim()).join(', ');

function fallar(fallos) {
  const resumen = fallos.map(({ clase, n }) => `${clase}=${n}`).join(', ');
  const error = new Error(`inventario no publicable: ${resumen}`);
  error.fallos = fallos;
  throw error;
}

function comprobarInventario(inventario) {
  // Comparado consigo mismo solo puede fallar por inválido o incompleto, y cuenta cada caso dos veces.
  const { ok, fallos } = comparar(inventario, inventario);
  if (!ok) fallar(fallos.map(({ clase, n }) => ({ clase, n: Math.ceil(n / 2) })));
}

/**
 * Devuelve {routes, mimeTypes}. Lanza un Error con `fallos: [{clase, n}]`, sin rutas ni valores,
 * si el inventario no es válido o no coincide con las cabeceras que se van a publicar.
 */
export function generar(inventario) {
  comprobarInventario(inventario);

  const cuenta = new Map();
  const anotar = (clase) => cuenta.set(clase, (cuenta.get(clase) ?? 0) + 1);
  const tiposPorExtension = new Map();

  for (const { ruta, tipo, cache, cors } of inventario) {
    const segmentos = ruta.split('/');
    if (segmentos.some((s) => s.startsWith('.'))) anotar('ruta_oculta');
    // Un fichero con este nombre podría tomarse como configuración del sitio.
    if (segmentos.at(-1).toLowerCase() === CONFIGURACION) anotar('ruta_reservada');

    // cotejar.mjs ya garantiza uno de los tres prefijos, así que siempre hay regla.
    const regla = REGLAS.find(({ prefijo }) => ruta.startsWith(prefijo));
    if (normalizarCache(cache) !== regla.cache) anotar('cache_divergente');
    if (cors !== regla.cors) anotar('cors_divergente');

    const extension = extensionDe(ruta);
    const fijo = FIJOS.get(extension);
    const esperado = fijo ? fijo.origen.includes(tipo) : MIME.test(tipo) && !ACTIVO.test(tipo);
    if (!esperado) anotar('mime_inesperado');
    if (!tiposPorExtension.has(extension)) tiposPorExtension.set(extension, new Set());
    tiposPorExtension.get(extension).add(tipo);
  }
  for (const [extension, tipos] of tiposPorExtension) {
    if (!FIJOS.has(extension) && tipos.size > 1) anotar('mime_discordante');
  }
  if (cuenta.size > 0) fallar([...cuenta].map(([clase, n]) => ({ clase, n })));

  return {
    routes: REGLAS.map(({ prefijo, cache, cors }) => ({
      route: `/${prefijo}*`,
      headers: {
        'Cache-Control': cache,
        ...(cors === '' ? {} : { 'Access-Control-Allow-Origin': cors }),
      },
    })),
    // Solo las extensiones presentes, en orden alfabético.
    mimeTypes: Object.fromEntries(
      [...tiposPorExtension.keys()].sort().map((extension) => [
        extension,
        FIJOS.get(extension)?.destino ?? [...tiposPorExtension.get(extension)][0],
      ]),
    ),
  };
}

/**
 * Devuelve la configuración completa del sitio en una publicación de ese formato. En el 1 es la de generar();
 * el 2 le añade Strict-Transport-Security solo para el propio dominio.
 */
export function configurar(inventario, formato) {
  if (!FORMATOS.includes(formato)) throw new Error('formato desconocido');
  const base = generar(inventario);
  if (formato === 1) return base;
  return { globalHeaders: { 'Strict-Transport-Security': HTTPS_SOLO_AQUI }, ...base };
}
