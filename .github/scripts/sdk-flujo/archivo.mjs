// Archivo privado de publicaciones en Azure Blob Storage. Solo lee, añade blobs que no existen y mueve el
// puntero con su ETag: no sabe borrar ni reemplazar versiones. Ante cualquier duda se detiene, sin repetir.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { detener } from '../sdk-dev/publicacion.mjs';

const VERSIONES = 'sdk-versiones';
const ESTADO = 'sdk-estado';
const PUNTERO = 'actual.json';
const FORMATO = 1;

const VERSION_API = '2021-12-02';
const CUENTA = /^[a-z0-9]{3,24}$/;
const ACCESO = /^[\w.~+/-]+=*$/;
const HUELLA = /^[0-9a-f]{64}$/;
const MAX_BYTES = 128 * 1024 * 1024;
const PLAZO_MS = 5 * 60_000; // por petición, cuerpo incluido

export const esId = (valor) => typeof valor === 'string' && HUELLA.test(valor);

function claseDe(estado) {
  if (estado === 401 || estado === 403) return 'denegado';
  if (estado === 404) return 'no_existe';
  if (estado === 409 || estado === 412) return 'condicion_no_cumplida';
  return 'estado_inesperado';
}

function interpretar(contenido) {
  try {
    return JSON.parse(contenido.toString('utf8'));
  } catch {
    return detener('archivo', 'json_no_valido');
  }
}

export const serializar = (datos) => Buffer.from(`${JSON.stringify(datos, null, 2)}\n`);

function esInstante(valor) {
  const fecha = new Date(typeof valor === 'string' ? valor : NaN);
  return !Number.isNaN(fecha.getTime()) && fecha.toISOString() === valor;
}

function comprobarPuntero(datos) {
  const valido = datos !== null && typeof datos === 'object' &&
    Object.keys(datos).sort().join() === 'candidata,formato,noAntes,vigente' && datos.formato === FORMATO &&
    esId(datos.vigente) && (datos.candidata === null || esId(datos.candidata)) && datos.candidata !== datos.vigente &&
    esInstante(datos.noAntes);
  if (!valido) detener('estado', 'puntero_no_valido');
}

/**
 * - cuenta: nombre de la cuenta de almacenamiento, sin dominio.
 * - acceso: token de Azure para el almacenamiento.
 * - solicitar: como fetch.
 */
export function abrirArchivo({ cuenta, acceso, solicitar }) {
  // El token solo puede salir hacia una cuenta de almacenamiento de Azure.
  if (typeof cuenta !== 'string' || !CUENTA.test(cuenta)) detener('archivo', 'cuenta_no_valida');
  if (typeof acceso !== 'string' || !ACCESO.test(acceso)) detener('archivo', 'acceso_no_valido');

  // Devuelve {estado, etag, contenido}. El error original llevaría la dirección.
  async function pedir(method, contenedor, nombre, cabeceras = {}, body = undefined) {
    try {
      const respuesta = await solicitar(`https://${cuenta}.blob.core.windows.net/${contenedor}/${nombre}`, {
        method,
        headers: {
          Authorization: `Bearer ${acceso}`,
          'x-ms-version': VERSION_API,
          'x-ms-date': new Date().toUTCString(),
          ...cabeceras,
        },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(PLAZO_MS),
      });
      return {
        estado: respuesta.status,
        etag: respuesta.headers.get('etag'),
        contenido: Buffer.from(await respuesta.arrayBuffer()),
      };
    } catch {
      return detener('archivo', 'sin_respuesta');
    }
  }

  async function leer(contenedor, nombre) {
    const { estado, etag, contenido } = await pedir('GET', contenedor, nombre);
    if (estado === 404) return null;
    if (estado !== 200) detener('archivo', claseDe(estado));
    if (contenido.length > MAX_BYTES) detener('archivo', 'demasiado_grande');
    return { etag, contenido };
  }

  // Cada blob se escribe con una sola petición (Put Blob), sin bloques que confirmar después.
  async function poner(contenedor, nombre, contenido, condicion) {
    const { estado } = await pedir('PUT', contenedor, nombre,
      { 'x-ms-blob-type': 'BlockBlob', 'Content-Type': 'application/octet-stream', ...condicion }, contenido);
    if (estado !== 201) detener('archivo', claseDe(estado));
  }

  // Devuelve false si ya estaba. Quien llama decide si lo que hay sirve.
  async function crear(nombre, contenido) {
    if (contenido.length > MAX_BYTES) detener('archivo', 'demasiado_grande');
    if (await leer(VERSIONES, nombre) !== null) return false;
    await poner(VERSIONES, nombre, contenido, { 'If-None-Match': '*' });
    return true;
  }

  // Un registro por ejecución e intento, que no se puede repetir.
  async function anotarEjecucion(estado, datos) {
    const nombre = `${estado}s/${datos.id}-${datos.ejecucion}-${datos.intento}.json`;
    if (!await crear(nombre, serializar({ formato: FORMATO, estado, ...datos }))) detener('archivo', 'registro_repetido');
  }

  return {
    /** Archiva una publicación. Si su id ya estaba, no la toca: al recuperarla se comprueba entera. */
    guardarPublicacion: (id, comprimido) => crear(`publicaciones/${id}.tar.gz`, comprimido),
    async leerPublicacion(id) {
      const hallada = await leer(VERSIONES, `publicaciones/${id}.tar.gz`);
      return hallada === null ? detener('archivo', 'publicacion_ausente') : hallada.contenido;
    },

    anotarCandidata: (datos) => anotarEjecucion('candidata', datos),
    /** La primera anotación vale: aceptar otra vez la misma publicación no la cambia. */
    anotarAceptada: (datos) =>
      crear(`aceptadas/${datos.id}.json`, serializar({ formato: FORMATO, estado: 'aceptada', ...datos })),
    async exigirAceptada(id) {
      const hallada = await leer(VERSIONES, `aceptadas/${id}.json`);
      if (hallada === null) detener('archivo', 'no_aceptada');
      const { formato, estado, id: anotado } = interpretar(hallada.contenido) ?? {};
      if (formato !== FORMATO || estado !== 'aceptada' || anotado !== id) detener('archivo', 'registro_no_valido');
    },

    async leerPuntero() {
      const hallado = await leer(ESTADO, PUNTERO);
      if (hallado === null) detener('estado', 'puntero_ausente');
      if (!hallado.etag) detener('estado', 'sin_etag');
      const datos = interpretar(hallado.contenido);
      comprobarPuntero(datos);
      const { vigente, candidata, noAntes } = datos;
      return { vigente, candidata, noAntes, etag: hallado.etag };
    },
    moverPuntero({ vigente, candidata, noAntes }, etag) {
      const datos = { formato: FORMATO, vigente, candidata, noAntes };
      comprobarPuntero(datos);
      return poner(ESTADO, PUNTERO, serializar(datos), { 'If-Match': etag });
    },
    /** Solo para la semilla: falla si ya hay puntero. */
    crearPuntero({ vigente, noAntes }) {
      const datos = { formato: FORMATO, vigente, candidata: null, noAntes };
      comprobarPuntero(datos);
      return poner(ESTADO, PUNTERO, serializar(datos), { 'If-None-Match': '*' });
    },
  };
}

// ---- Compresión ----

function ejecutarTar(argumentos, input) {
  const { status, stdout } = spawnSync('tar', argumentos, {
    input,
    maxBuffer: MAX_BYTES,
    stdio: ['pipe', 'pipe', 'ignore'],
    // Sin esto, tar añade en macOS ficheros con los atributos del Finder.
    env: { PATH: process.env.PATH, COPYFILE_DISABLE: '1' },
  });
  if (status !== 0) detener('archivo', 'tar_fallido');
  return stdout;
}

/** Comprime lo que se archiva de una publicación, sin su carpeta de trabajo. */
export const comprimir = (publicacion) => ejecutarTar(['-czf', '-', '-C', publicacion, 'publicable', 'privado']);

/** Extrae en una carpeta que no existe. Quien llama comprueba después el contenido. */
export function extraer(comprimido, destino) {
  try {
    mkdirSync(destino, { mode: 0o700 });
  } catch {
    detener('archivo', 'destino_no_valido');
  }
  ejecutarTar(['-xzf', '-', '-C', destino], comprimido);
}
