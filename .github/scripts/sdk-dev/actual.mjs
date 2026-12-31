// Extrae de un histórico la entrega que se sirve hoy, para poder volver a ella con fusionar().
// La identifica solo por contenido: la versión idéntica a latest, sea cual sea su número.
import { fusionar } from './fusionar.mjs';
import { politica } from './politica.mjs';

const PRODUCTOS = ['subs', 'chatbot'];
const WIDGET = 'widget/v1';
const MANIFIESTOS = new Set(['sri-hashes.json', 'sri-hashes.txt']);
const NINGUNO = new Set();

// Único error que sale de aquí: la fase y recuentos por clase, sin rutas ni valores.
class ActualDetenida extends Error {
  constructor(clase, fallos) {
    super(`entrega actual detenida en ${clase}: ${fallos.map((f) => `${f.clase}=${f.n}`).join(', ')}`);
    this.name = 'ActualDetenida';
    this.clase = clase;
    this.fallos = fallos;
  }
}

// Ejecuta un control ya existente y conserva solo sus recuentos.
function controlar(clase, control) {
  try {
    return control();
  } catch (error) {
    throw new ActualDetenida(clase, Array.isArray(error?.fallos)
      ? error.fallos.map(({ clase: motivo, n }) => ({ clase: motivo, n }))
      : [{ clase: 'inesperado', n: 1 }]);
  }
}

function comprobarInventario(inventario) {
  const normalizado = controlar('inventario', () => politica(inventario));
  const distintas = normalizado.filter(({ tipo, cache, cors }, i) =>
    tipo !== inventario[i].tipo || cache !== inventario[i].cache || cors !== inventario[i].cors).length;
  if (distintas > 0) throw new ActualDetenida('inventario', [{ clase: 'no_normalizado', n: distintas }]);
}

// "producto/version" => (ruta relativa => entrada)
function agrupar(inventario) {
  const carpetas = new Map();
  for (const entrada of inventario) {
    const [producto, version, ...resto] = entrada.ruta.split('/');
    const carpeta = `${producto}/${version}`;
    if (!carpetas.has(carpeta)) carpetas.set(carpeta, new Map());
    carpetas.get(carpeta).set(resto.join('/'), entrada);
  }
  return carpetas;
}

const iguales = (a, b) =>
  b !== undefined && a.bytes === b.bytes && a.sha256 === b.sha256 && a.tipo === b.tipo;

// Toda la versión está igual en latest, y a latest solo le sobran locales antiguos de chatbot.
function esLaServida(producto, version, latest, omitidos) {
  for (const [relativa, entrada] of version) {
    if (!omitidos.has(relativa) && !iguales(entrada, latest.get(relativa))) return false;
  }
  for (const relativa of latest.keys()) {
    const localeAntiguo = producto === 'chatbot' && relativa.startsWith('locales/');
    if (!version.has(relativa) && !omitidos.has(relativa) && !localeAntiguo) return false;
  }
  return true;
}

// Devuelve {version, ficheros} o, si no hay exactamente una coincidencia, {motivo}.
function identificar(producto, carpetas) {
  const alias = `${producto}/latest`;
  const latest = carpetas.get(alias); // existe: tiene ficheros obligatorios
  const versiones = [...carpetas].filter(([carpeta]) => carpeta.startsWith(`${producto}/`) && carpeta !== alias);
  const buscar = (omitidos) =>
    versiones.filter(([, version]) => esLaServida(producto, version, latest, omitidos));

  const servidas = buscar(NINGUNO);
  if (servidas.length === 1) {
    const [[carpeta, ficheros]] = servidas;
    return { version: carpeta.slice(producto.length + 1), ficheros, latest };
  }
  if (servidas.length > 1) return { motivo: 'version_ambigua' };
  if (versiones.length === 0) return { motivo: 'sin_versiones' };
  // Solo afina el motivo: aunque la diferencia esté en los manifiestos, se rechaza igual.
  return { motivo: buscar(MANIFIESTOS).length > 0 ? 'manifiestos_distintos' : 'version_no_identificada' };
}

/**
 * Recibe el histórico completo, ya pasado por politica(). Devuelve {lote, alias, restos}:
 * lote, la entrega servida hoy, ordenada por ruta; alias, {subs, chatbot} con sus versiones; y
 * restos, cuántos locales antiguos de chatbot/latest quedan fuera del lote.
 * Lanza un error con `clase` y `fallos: [{clase, n}]`, sin rutas ni valores.
 */
export function actual(inventario) {
  comprobarInventario(inventario);
  const carpetas = agrupar(inventario);

  const halladas = PRODUCTOS.map((producto) => identificar(producto, carpetas));
  const cuenta = new Map();
  for (const { motivo } of halladas) {
    if (motivo !== undefined) cuenta.set(motivo, (cuenta.get(motivo) ?? 0) + 1);
  }
  if (cuenta.size > 0) {
    throw new ActualDetenida('identificacion', [...cuenta].map(([clase, n]) => ({ clase, n })));
  }

  const entradas = halladas.flatMap(({ ficheros, latest }) => [
    ...ficheros.values(),
    ...[...latest].filter(([relativa]) => ficheros.has(relativa)).map(([, entrada]) => entrada),
  ]);
  const lote = [...entradas, ...carpetas.get(WIDGET).values()]
    .map((entrada) => ({ ...entrada }))
    .sort((a, b) => (a.ruta < b.ruta ? -1 : 1));

  // Prueba final con la función real: entregar hoy este lote no debe cambiar nada.
  const { nuevas, retiradas } = controlar('comprobacion', () => fusionar(inventario, lote));
  if (nuevas + retiradas > 0) {
    throw new ActualDetenida('comprobacion', [{ clase: 'fusion_con_cambios', n: nuevas + retiradas }]);
  }

  const [subs, chatbot] = halladas;
  return {
    lote,
    alias: { subs: subs.version, chatbot: chatbot.version },
    restos: chatbot.latest.size - chatbot.ficheros.size,
  };
}
