// Órdenes del flujo de publicación en DEV. Uso: node cli.mjs ORDEN --opcion valor… (README.md)
// La cuenta del archivo, el fichero con el token y la dirección de la web llegan por el entorno.
// Lo que se imprime puede acabar en un registro público: solo lleva clases, recuentos y versiones.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pausar } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PublicacionDetenida, detener } from '../sdk-dev/publicacion.mjs';
import { admitir } from './admision.mjs';
import { abrirArchivo } from './archivo.mjs';
import { aceptar, continuar, publicar, sembrar, verificar, volver } from './flujo.mjs';

const HECHO = 0;
const RECHAZADO = 1;
const MAL_ESCRITA = 2;

// Identifican lo archivado. Van solo a TRABAJO/detalle.json.
const RESERVADOS = new Set(['id', 'anterior', 'revision', 'recuperacion']);
const REPOSITORIO = /^[\w.-]+\/[\w.-]+$/;
const REVISION = /^[0-9a-f]{40}$/;
const PLAZO_MS = 30_000;

const EJECUCION = ['ejecucion', 'intento'];
const ORDENES = new Map([
  ['admitir', { accion: admitir, exige: ['paquetes', 'trabajo', 'salida'], admite: [], sinArchivo: true }],
  ['publicar', {
    accion: publicar,
    exige: ['trabajo', 'entrega', 'compilado', 'fuentes', 'revision', ...EJECUCION],
    admite: [],
  }],
  ['volver', { accion: volver, exige: ['trabajo', 'entrega', 'elegida', ...EJECUCION], admite: [] }],
  ['continuar', { accion: continuar, exige: ['trabajo', 'entrega'], admite: [] }],
  ['verificar', { accion: verificar, exige: ['entrega', 'anterior'], admite: [], sinArchivo: true }],
  ['aceptar', { accion: aceptar, exige: ['entrega', 'operacion', ...EJECUCION], admite: [] }],
  ['sembrar', { accion: sembrar, exige: ['publicacion', 'id', 'trabajo'], admite: [] }],
]);

function leerOpciones(argumentos, { exige, admite }) {
  const options = Object.fromEntries([...exige, ...admite].map((nombre) => [nombre, { type: 'string' }]));
  try {
    const opciones = { ...parseArgs({ args: argumentos, options, strict: true }).values };
    const completas = exige.every((nombre) => opciones[nombre] !== undefined) && !Object.values(opciones).includes('');
    return completas ? opciones : null;
  } catch {
    return null; // el error original repite los argumentos
  }
}

function leerAcceso(fichero) {
  try {
    return readFileSync(fichero, 'utf8').trim();
  } catch {
    return ''; // abrirArchivo lo rechaza
  }
}

// El último commit de development, que es la única rama que se publica.
async function leerPunta({ GITHUB_REPOSITORY: repositorio, GH_TOKEN: acceso }, solicitar) {
  if (!REPOSITORIO.test(repositorio ?? '') || !acceso) detener('punta', 'sin_acceso');
  let sha;
  try {
    const respuesta = await solicitar(`https://api.github.com/repos/${repositorio}/git/ref/heads/development`, {
      method: 'GET',
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${acceso}` },
      redirect: 'error',
      signal: AbortSignal.timeout(PLAZO_MS),
    });
    if (respuesta.status === 200) sha = (await respuesta.json())?.object?.sha;
  } catch {
    // Sin el error original, que llevaría la dirección.
  }
  return typeof sha === 'string' && REVISION.test(sha) ? sha : detener('punta', 'sin_respuesta');
}

const guardarDetalle = (trabajo, datos) =>
  writeFileSync(join(trabajo, 'detalle.json'), `${JSON.stringify(datos)}\n`, { flag: 'wx', mode: 0o600 });

/** Ejecuta una orden, escribe una sola línea JSON y devuelve el código de salida. */
export async function principal([orden, ...argumentos], { entorno, escribir, solicitar, ahora, esperar }) {
  const responder = (codigo, datos) => {
    escribir(JSON.stringify(Object.fromEntries(Object.entries(datos).filter(([campo]) => !RESERVADOS.has(campo)))));
    return codigo;
  };
  const definicion = ORDENES.get(orden);
  const opciones = definicion && leerOpciones(argumentos, definicion);
  if (!opciones) return responder(MAL_ESCRITA, { ok: false, clase: 'orden_mal_escrita' });

  try {
    const archivo = definicion.sinArchivo ? undefined : abrirArchivo({
      cuenta: entorno.SDK_ARCHIVO_CUENTA, acceso: leerAcceso(entorno.SDK_ARCHIVO_ACCESO), solicitar,
    });
    const medios = { archivo, solicitar, leerPunta: () => leerPunta(entorno, solicitar), ahora, esperar };
    const datos = { ok: true, orden, ...await definicion.accion({ url: entorno.SDK_WEB_URL, ...opciones }, medios) };
    if (opciones.trabajo !== undefined) guardarDetalle(opciones.trabajo, datos);
    return responder(datos.ok ? HECHO : RECHAZADO, datos);
  } catch (error) {
    const { paso, clase, fallos } = error instanceof PublicacionDetenida
      ? error
      : { paso: 'interno', clase: 'inesperado', fallos: [] };
    return responder(RECHAZADO, { ok: false, orden, paso, clase, fallos });
  }
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await principal(process.argv.slice(2), {
    entorno: process.env,
    escribir: (linea) => console.log(linea),
    solicitar: (url, opciones) => fetch(url, opciones),
    ahora: () => Date.now(),
    esperar: (ms) => pausar(ms),
  });
}
