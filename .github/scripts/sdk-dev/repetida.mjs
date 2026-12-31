// Prepara una entrega que repite una versión publicada: comprueba que en sus manifiestos de SRI solo
// ha cambiado la fecha y sustituye esas entradas por las originales. Va antes de fusionar().
// No escribe nada: lee con las funciones recibidas y devuelve las copias que hay que hacer.
import { createHash } from 'node:crypto';

const PRODUCTOS = ['subs', 'chatbot'];
const JSON_SRI = 'sri-hashes.json';
const TXT_SRI = 'sri-hashes.txt';
const MANIFIESTOS = [JSON_SRI, TXT_SRI];
const MAXIMO = 2 * 1024 * 1024;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const FECHA_TXT = '# Generated: ';

// Único error que sale de aquí: una clase fija, sin rutas, valores ni el error original.
class RepeticionDetenida extends Error {
  constructor(clase) {
    super(`repetición detenida: ${clase}`);
    this.name = 'RepeticionDetenida';
    this.clase = clase;
  }
}

function detener(clase) {
  throw new RepeticionDetenida(clase);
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

const mismoContenido = (a, b) =>
  a !== undefined && b !== undefined && a.bytes === b.bytes && a.sha256 === b.sha256;

// ---- Lectura comprobada ----

function leerTexto(leer, { ruta, bytes, sha256 }, lado) {
  if (bytes > MAXIMO) detener('manifiesto_grande');
  let contenido;
  try {
    contenido = leer(ruta);
  } catch {
    detener(`lectura_${lado}`);
  }
  if (!Buffer.isBuffer(contenido)) detener(`lectura_${lado}`);
  if (contenido.length !== bytes || createHash('sha256').update(contenido).digest('hex') !== sha256) {
    detener('contenido_distinto');
  }
  try {
    // La marca inicial BOM no se descarta: así las comprobaciones siguientes la rechazan.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(contenido);
  } catch {
    return detener('manifiesto_no_valido');
  }
}

// ---- Manifiestos: se separa la fecha de todo lo demás ----

function fechaValida(fecha) {
  if (typeof fecha !== 'string' || !ISO.test(fecha)) return false;
  const instante = new Date(fecha);
  return !Number.isNaN(instante.getTime()) && instante.toISOString() === fecha;
}

const esObjeto = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

function separarJson(texto) {
  let datos;
  try {
    datos = JSON.parse(texto);
  } catch {
    detener('manifiesto_no_valido');
  }
  const formaValida =
    esObjeto(datos) &&
    Object.keys(datos).sort().join() === 'files,generated' &&
    esObjeto(datos.files) &&
    Object.keys(datos.files).length > 0 &&
    fechaValida(datos.generated);
  if (!formaValida) detener('manifiesto_no_valido');
  // La fecha aparece una sola vez, así que lo que la rodea es todo el resto del fichero.
  const resto = texto.split(datos.generated);
  if (resto.length !== 2) detener('manifiesto_no_valido');
  return { fecha: datos.generated, resto };
}

function separarTxt(texto) {
  const [cabecera, generado, ...lineas] = texto.split('\n');
  const formaValida =
    /^# SRI Hashes for \S/.test(cabecera) &&
    generado?.startsWith(FECHA_TXT) &&
    fechaValida(generado.slice(FECHA_TXT.length)) &&
    lineas.length > 0;
  if (!formaValida) detener('manifiesto_no_valido');
  return { fecha: generado.slice(FECHA_TXT.length), resto: [cabecera, ...lineas] };
}

// Lee los dos manifiestos de una carpeta y exige la misma fecha en ambos.
function leerPareja(leer, carpeta, lado) {
  const json = separarJson(leerTexto(leer, carpeta.get(JSON_SRI), lado));
  const txt = separarTxt(leerTexto(leer, carpeta.get(TXT_SRI), lado));
  if (json.fecha !== txt.fecha) detener('fechas_distintas');
  return [json.resto, txt.resto];
}

const mismoResto = (a, b) => a.length === b.length && a.every((parte, i) => parte === b[i]);

// ---- Condiciones para reutilizar ----

function comprobarVersion(publicada, version, latest) {
  const mismosFicheros =
    publicada.size === version.size && [...publicada.keys()].every((relativa) => version.has(relativa));
  if (!mismosFicheros || !MANIFIESTOS.every((nombre) => version.has(nombre))) detener('version_cambiada');
  for (const [relativa, entrada] of version) {
    if (!MANIFIESTOS.includes(relativa) && !mismoContenido(publicada.get(relativa), entrada)) {
      detener('version_cambiada');
    }
    // latest también se va a sustituir: si no es la misma entrega, se ocultaría la diferencia.
    if (!mismoContenido(latest?.get(relativa), entrada)) detener('alias_distinto');
  }
}

function comprobarManifiestos(publicada, version, latest, leerAnterior, leerLote) {
  const originales = leerPareja(leerAnterior, publicada, 'anterior');
  for (const carpeta of [version, latest]) {
    const recientes = leerPareja(leerLote, carpeta, 'lote');
    if (!recientes.every((resto, i) => mismoResto(resto, originales[i]))) detener('manifiesto_cambiado');
  }
}

function preparar(anterior, lote, leerAnterior, leerLote) {
  const previo = agrupar(anterior);
  const nuevo = agrupar(lote);
  const sustitutas = new Map(); // ruta del lote => entrada publicada
  const copias = [];

  for (const producto of PRODUCTOS) {
    const alias = `${producto}/latest`;
    const versiones = [...nuevo.keys()].filter((c) => c.startsWith(`${producto}/`) && c !== alias);
    if (versiones.length !== 1) detener('versiones_inesperadas');
    const [carpeta] = versiones;
    const publicada = previo.get(carpeta);
    if (publicada === undefined) continue; // versión nueva

    const version = nuevo.get(carpeta);
    const cambian = MANIFIESTOS.some((nombre) =>
      (publicada.has(nombre) || version.has(nombre)) && !mismoContenido(publicada.get(nombre), version.get(nombre)));
    if (!cambian) continue; // los ficheros del lote ya son los exactos

    const latest = nuevo.get(alias);
    comprobarVersion(publicada, version, latest);
    comprobarManifiestos(publicada, version, latest, leerAnterior, leerLote);

    for (const nombre of MANIFIESTOS) {
      const { ruta: desde, bytes, sha256 } = publicada.get(nombre);
      for (const hasta of [`${carpeta}/${nombre}`, `${alias}/${nombre}`]) {
        sustitutas.set(hasta, { bytes, sha256 });
        copias.push({ desde, hasta, bytes, sha256 });
      }
    }
  }
  return { lote: lote.map((entrada) => ({ ...entrada, ...sustitutas.get(entrada.ruta) })), copias };
}

/**
 * Recibe los mismos inventarios que fusionar(), ya validados, y dos funciones ruta => Buffer.
 * Devuelve {lote, copias}: una copia del lote con los manifiestos publicados donde proceda, y
 * [{desde, hasta, bytes, sha256}], con `desde` en lo publicado y `hasta` en la carpeta nueva.
 * Lanza un error con `clase`, sin rutas ni valores.
 */
export function reutilizar(anterior, lote, leerAnterior, leerLote) {
  try {
    return preparar(anterior, lote, leerAnterior, leerLote);
  } catch (error) {
    throw error instanceof RepeticionDetenida ? error : new RepeticionDetenida('inesperado');
  }
}
