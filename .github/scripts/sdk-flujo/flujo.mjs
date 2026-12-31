// Operaciones del flujo de publicación en DEV, sobre las piezas de ../sdk-dev y el archivo privado.
// No sube nada a la web: deja en `entrega` la copia que hay que subir, ya releída del archivo.
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  comprobar, detener, leerPublicacion, preparar as formar, volver as formarVuelta,
} from '../sdk-dev/publicacion.mjs';
import { FORMATO } from '../sdk-dev/rutas.mjs';
import { verificar as cotejarWeb } from '../sdk-dev/verificacion.mjs';
import { exigirVersiones } from './admision.mjs';
import { comprimir, esId, extraer } from './archivo.mjs';

const NUMERO = /^[1-9]\d{0,19}$/;
// Portada en `/` y en `/index.html`; ni la configuración ni una ruta inexistente responden.
const ESTADOS_RAIZ = [200, 200, 404, 404];
// Lo que puede durar una copia en caché (300 s), con margen.
const CADUCIDAD_MS = 330_000;

async function recuperar(archivo, id, destino) {
  extraer(await archivo.leerPublicacion(id), destino);
  comprobar({ publicacion: destino, id });
}

// Archiva y vuelve a leer: lo que se sube es lo que ha quedado archivado.
async function archivar(archivo, id, publicacion, relectura) {
  await archivo.guardarPublicacion(id, comprimir(publicacion));
  await recuperar(archivo, id, relectura);
}

function describir(publicacion, operacion, { ejecucion, intento }) {
  const { id, datos: { anterior, revision, alias } } = leerPublicacion(publicacion);
  return { operacion, id, anterior, revision, alias, ejecucion, intento };
}

function exigirEjecucion({ ejecucion, intento }) {
  if (!NUMERO.test(ejecucion) || !NUMERO.test(intento)) detener('ejecucion', 'no_valida');
}

function contarPerdidas(desde, hasta) {
  const rutas = (publicacion) => leerPublicacion(publicacion).datos.inventario.map(({ ruta }) => ruta);
  const quedan = new Set(rutas(hasta));
  return rutas(desde).filter((ruta) => !quedan.has(ruta)).length;
}

// Todo lo que se podía pedir en una publicación se puede pedir en la que la sustituye.
function exigirSinPerdidas(desde, hasta, paso) {
  const n = contarPerdidas(desde, hasta);
  if (n > 0) detener(paso, 'perderia_rutas', [{ clase: 'perderia_rutas', n }]);
}

const caducidad = (ahora) => new Date(ahora() + CADUCIDAD_MS).toISOString();

// Espera lo que falte para que caduque lo anterior a la última publicación. Dice si ha hecho falta.
async function esperarCaducidad({ noAntes }, { ahora, esperar }) {
  const falta = Date.parse(noAntes) - ahora();
  if (falta > CADUCIDAD_MS) detener('estado', 'instante_no_valido');
  if (falta > 0) await esperar(falta);
  return falta > 0;
}

// Una publicación que retira rutas no empieza mientras quede en caché un shell que aún pueda pedirlas.
async function esperarTurno(puntero, { desde, hasta }, medios) {
  if (contarPerdidas(desde, hasta) > 0) await esperarCaducidad(puntero, medios);
}

// Las de un formato anterior llevan otra configuración: se vuelve a ellas o desde ellas, pero no se suben más.
const enFormatoVigente = (publicacion) => leerPublicacion(publicacion).datos.formato === FORMATO;

// Lo que ha salido de la última compilación, sin lo que se conserva de otra anterior.
function loteCompilado(publicacion) {
  const { lote, widgetConservados } = leerPublicacion(publicacion).datos;
  return lote.filter(({ ruta }) => !widgetConservados.includes(ruta));
}

/**
 * Compara la web con una publicación. `anterior` es aquella sobre la que se preparó: añade la comprobación
 * de que las rutas retiradas ya no responden.
 */
export async function verificar({ entrega, anterior, url }, { solicitar }) {
  const resultado = await cotejarWeb({ publicacion: entrega, anterior, url, solicitar });
  return { ...resultado, ok: resultado.ok && isDeepStrictEqual(resultado.ausencias.estados, ESTADOS_RAIZ) };
}

// Una web que no sirve la vigente tiene otro publicador, o no es la que se cree. Recién publicada puede ser una
// copia en caché: solo entonces se espera y se mira otra vez.
async function exigirServida(entrega, { url, puntero }, medios) {
  const sirve = async () => (await verificar({ entrega, url }, medios)).ok;
  if (await sirve()) return;
  if (!await esperarCaducidad(puntero, medios) || !await sirve()) detener('web', 'no_sirve_la_vigente');
}

// La vuelta a la vigente, por si la candidata se sirve y falla. Parte de la candidata, así que conserva sus
// versiones y recursos. Se archiva antes de subir nada: si no se puede formar, no se publica.
async function prepararRecuperacion(archivo, { entrega, vigente, trabajo }) {
  const salida = join(trabajo, 'recuperacion');
  const { id } = formarVuelta({ anterior: entrega, elegida: vigente, salida });
  exigirSinPerdidas(entrega, salida, 'recuperacion');
  await archivar(archivo, id, salida, join(trabajo, 'recuperacion-releida'));
  return id;
}

// Archiva la candidata, la deja lista en `entrega` y la anota antes de que nadie pueda subirla.
// `vigente` es la carpeta a la que habría que volver, o null si la candidata ya es una recuperación.
async function proponer(archivo, { id, salida, entrega, vigente, trabajo, operacion, puntero, ...ejecucion }) {
  await archivar(archivo, id, salida, entrega);
  const recuperacion = vigente === null ? null : await prepararRecuperacion(archivo, { entrega, vigente, trabajo });
  await archivo.anotarCandidata({ ...describir(entrega, operacion, ejecucion), recuperacion });
  await archivo.moverPuntero({ vigente: puntero.vigente, candidata: id, noAntes: puntero.noAntes }, puntero.etag);
  return recuperacion;
}

/**
 * Publica sobre la vigente lo que dejó admitir() en `compilado`. `fuentes` es la carpeta packages del commit.
 * Carpetas: `trabajo` existe y está vacía; `entrega` no existe.
 * Devuelve {subir, ...}: con subir a false no hay nada que publicar y no se ha movido nada.
 */
export async function publicar({ trabajo, entrega, compilado, fuentes, revision, url, ...ejecucion }, medios) {
  const { archivo, leerPunta } = medios;
  exigirEjecucion(ejecucion);
  exigirVersiones(compilado, fuentes);
  const puntero = await archivo.leerPuntero();
  if (puntero.candidata !== null) detener('estado', 'candidata_pendiente');
  const vigente = join(trabajo, 'anterior');
  const salida = join(trabajo, 'candidata');
  await recuperar(archivo, puntero.vigente, vigente);
  await exigirServida(vigente, { url, puntero }, medios); // también si luego no hay cambios
  // Vuelve a revisar el contenido: solo admite dudas en lo que ya está publicado igual.
  const resumen = formar({ anterior: vigente, paquetes: join(compilado, 'packages'), revision, salida });
  const sinCambios = enFormatoVigente(vigente) && isDeepStrictEqual(loteCompilado(salida), loteCompilado(vigente));
  if (sinCambios) return { subir: false, id: puntero.vigente };

  await esperarTurno(puntero, { desde: vigente, hasta: salida }, medios);
  // Lo último antes de proponer: un commit que ya no es la punta lo publica la ejecución del siguiente.
  if (await leerPunta() !== revision) return { subir: false, superada: true, id: puntero.vigente };
  const recuperacion = await proponer(archivo,
    { id: resumen.id, salida, entrega, vigente, trabajo, operacion: 'publicar', puntero, ...ejecucion });
  return { subir: true, ...resumen, recuperacion };
}

/**
 * Vuelve al lote de una publicación aceptada, sin compilar. Si hay una candidata pendiente se da por servida:
 * la vuelta parte de ella y tiene que conservar todas sus rutas.
 */
export async function volver({ trabajo, entrega, elegida, ...ejecucion }, medios) {
  const { archivo } = medios;
  exigirEjecucion(ejecucion);
  if (!esId(elegida)) detener('elegida', 'id_no_valido');
  await archivo.exigirAceptada(elegida);
  const puntero = await archivo.leerPuntero();
  const pendiente = puntero.candidata !== null;
  const base = puntero.candidata ?? puntero.vigente;
  const anterior = join(trabajo, 'anterior');
  const salida = join(trabajo, 'candidata');
  const deElegida = base === elegida ? anterior : join(trabajo, 'elegida');
  await recuperar(archivo, base, anterior);
  if (base !== elegida) await recuperar(archivo, elegida, deElegida);
  const resumen = formarVuelta({ anterior, elegida: deElegida, salida });
  if (pendiente) exigirSinPerdidas(anterior, salida, 'vuelta');
  await esperarTurno(puntero, { desde: anterior, hasta: salida }, medios);
  const vigente = pendiente ? null : anterior;
  const recuperacion = await proponer(archivo,
    { id: resumen.id, salida, entrega, vigente, trabajo, operacion: 'volver', puntero, ...ejecucion });
  return { subir: true, ...resumen, recuperacion };
}

/**
 * Recupera la candidata pendiente para subirla otra vez, tal como se archivó. Si es de un formato anterior se
 * rechaza sin dejar nada en `entrega`: de ella solo se sale con volver().
 */
export async function continuar({ trabajo, entrega }, { archivo }) {
  const { candidata } = await archivo.leerPuntero();
  if (candidata === null) detener('estado', 'sin_candidata');
  const pendiente = join(trabajo, 'candidata');
  await recuperar(archivo, candidata, pendiente);
  if (!enFormatoVigente(pendiente)) detener('candidata', 'formato_anterior');
  await recuperar(archivo, candidata, entrega);
  await recuperar(archivo, leerPublicacion(entrega).datos.anterior, join(trabajo, 'anterior'));
  return { subir: true, ...comprobar({ publicacion: entrega, id: candidata }) };
}

/**
 * Da por vigente la candidata. Solo se llama después de verificarla en la web. Anota desde cuándo se pueden
 * retirar rutas: lo respeta la publicación siguiente, aunque esta ejecución se corte después.
 */
export async function aceptar({ entrega, operacion, ...ejecucion }, { archivo, ahora }) {
  exigirEjecucion(ejecucion);
  if (!enFormatoVigente(entrega)) detener('candidata', 'formato_anterior');
  const registro = describir(entrega, operacion, ejecucion);
  const puntero = await archivo.leerPuntero();
  if (puntero.candidata !== registro.id) detener('estado', 'no_es_la_candidata');
  await archivo.anotarAceptada(registro);
  await archivo.moverPuntero({ vigente: registro.id, candidata: null, noAntes: caducidad(ahora) }, puntero.etag);
  return { id: registro.id };
}

/** Primera publicación del archivo, ya servida y comprobada. No forma parte del flujo. */
export async function sembrar({ publicacion, id, trabajo }, { archivo, ahora }) {
  const resumen = comprobar({ publicacion, id });
  if (resumen.tipo !== 'inicial') detener('semilla', 'no_es_inicial');
  await archivar(archivo, id, publicacion, join(trabajo, 'relectura'));
  await archivo.anotarAceptada(describir(publicacion, 'sembrar', { ejecucion: null, intento: null }));
  await archivo.crearPuntero({ vigente: id, noAntes: caducidad(ahora) });
  return { ...resumen, lote: leerPublicacion(publicacion).datos.lote.length };
}
