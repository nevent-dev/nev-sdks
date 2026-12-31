// Prepara y comprueba las publicaciones de las bibliotecas en DEV. Uso: node cli.mjs ORDEN --opcion valor…
// Las órdenes, sus opciones y lo que devuelven están en README.md. Node 22, sin paquetes ni credenciales.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PublicacionDetenida, comprobar, iniciar, preparar, volver } from './publicacion.mjs';
import { verificar } from './verificacion.mjs';

const HECHO = 0;
const RECHAZADO = 1;
const MAL_ESCRITA = 2;
const POR_APROBAR = 3;

const ORDENES = new Map([
  ['iniciar', { accion: iniciar, exige: ['sitio', 'inventario', 'salida'], admite: ['revision'] }],
  ['comprobar', { accion: comprobar, exige: ['publicacion'], admite: ['id'] }],
  ['preparar', { accion: preparar, exige: ['anterior', 'paquetes', 'revision', 'salida'], admite: ['aprobadas'] }],
  ['volver', { accion: volver, exige: ['anterior', 'elegida', 'salida'], admite: [] }],
  // La única con red.
  ['verificar', { accion: verificar, exige: ['publicacion', 'url'], admite: ['anterior'] }],
]);

function leerOpciones(argumentos, { exige, admite }) {
  const options = Object.fromEntries([...exige, ...admite].map((nombre) => [nombre, { type: 'string' }]));
  try {
    const opciones = { ...parseArgs({ args: argumentos, options, strict: true }).values };
    // Una variable sin definir llega vacía: no puede pasar por una opción que no se ha dado.
    const completas = exige.every((nombre) => opciones[nombre] !== undefined) && !Object.values(opciones).includes('');
    return completas ? opciones : null;
  } catch {
    return null; // el error original repite los argumentos
  }
}

/** Ejecuta una orden, escribe una sola línea JSON y devuelve el código de salida. */
export async function principal([orden, ...argumentos], { escribir, solicitar }) {
  const responder = (codigo, datos) => {
    escribir(JSON.stringify(datos));
    return codigo;
  };
  const definicion = ORDENES.get(orden);
  const opciones = definicion && leerOpciones(argumentos, definicion);
  if (!opciones) return responder(MAL_ESCRITA, { ok: false, clase: 'orden_mal_escrita' });

  try {
    const resultado = await definicion.accion(orden === 'verificar' ? { ...opciones, solicitar } : opciones);
    const datos = { ok: true, orden, ...resultado };
    return responder(datos.ok ? HECHO : RECHAZADO, datos);
  } catch (error) {
    const { paso, clase, fallos } = error instanceof PublicacionDetenida
      ? error
      : { paso: 'interno', clase: 'inesperado', fallos: [] };
    return responder(clase === 'sin_aprobar' ? POR_APROBAR : RECHAZADO, { ok: false, orden, paso, clase, fallos });
  }
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await principal(process.argv.slice(2), {
    escribir: (linea) => console.log(linea),
    solicitar: (url, opciones) => fetch(url, opciones),
  });
}
