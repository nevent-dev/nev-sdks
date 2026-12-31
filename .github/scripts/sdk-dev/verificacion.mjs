// Compara lo que sirve una web con lo que dice una publicación. Solo hace GET, a través del `solicitar`
// inyectado, y nunca ejecuta lo recibido. Lo esperado sale del manifiesto, no de otra medición.
import { comparar as compararCabeceras } from './cabeceras.mjs';
import { comparar as compararContenido } from './cotejar.mjs';
import { medir } from './medir-http.mjs';
import { comprobarAusencias } from './negativas.mjs';
import { detener, leerPublicacion } from './publicacion.mjs';
import { HTTPS_SOLO_AQUI } from './rutas.mjs';

// Un servidor puede omitir CORS si la petición no trae Origin.
const ORIGIN = 'https://origen-sintetico.invalid';
const CERRADAS = [401, 403, 404];
const PLAZO_MS = 15_000;

// Un navegador atiende Strict-Transport-Security en cualquier respuesta, también en un 404: si viene, tiene que
// ser la exacta. Las repetidas llegan unidas por comas, así que el valor exacto descarta también las repeticiones.
function falloDeHttps(valor) {
  if (valor === HTTPS_SOLO_AQUI) return null;
  if (valor === null) return 'https_ausente';
  return valor.includes(',') ? 'https_repetido' : 'https_distinto';
}

// Envuelve `solicitar` para mirar esa cabecera en todas las respuestas, sin alterarlas. Azure no la pone en sus
// propios 404: solo ahí puede faltar, y solo si la dirección no está en `presentes`, las que tienen que responder.
function vigilarHttps(solicitar, presentes) {
  const cuenta = new Map();
  let total = 0;
  return {
    solicitar: async (direccion, opciones) => {
      const respuesta = await solicitar(direccion, opciones);
      const valor = respuesta.headers.get('strict-transport-security');
      const puedeFaltar = respuesta.status === 404 && !presentes.has(direccion);
      const clase = valor === null && puedeFaltar ? null : falloDeHttps(valor);
      total++;
      if (clase !== null) cuenta.set(clase, (cuenta.get(clase) ?? 0) + 1);
      return respuesta;
    },
    resumir: () => ({ total, fallos: [...cuenta].map(([clase, n]) => ({ clase, n })) }),
  };
}

// Las rutas que tenía la publicación anterior y ya no están no pueden seguir respondiendo.
async function comprobarRetiradas(url, rutas, solicitar) {
  const cuenta = new Map();
  for (const ruta of rutas) {
    let clase = 'sin_respuesta';
    try {
      const respuesta = await solicitar(`${url}/${ruta}`, {
        method: 'GET', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(PLAZO_MS),
      });
      clase = CERRADAS.includes(respuesta.status) ? null : 'sigue_publicada';
      await respuesta.body?.cancel();
    } catch {
      // Queda la clase que tuviera, sin el error original.
    }
    if (clase !== null) cuenta.set(clase, (cuenta.get(clase) ?? 0) + 1);
  }
  return { total: rutas.length, fallos: [...cuenta].map(([clase, n]) => ({ clase, n })) };
}

/**
 * - publicacion: carpeta de la publicación que se acaba de subir.
 * - url: `https://dominio`, sin puerto, ruta ni barra final.
 * - anterior: opcional, la publicación sobre la que se preparó. Añade la comprobación de rutas retiradas.
 *
 * Devuelve {ok, id, comprobados, contenido, cabeceras, ausencias, retiradas, https}, sin rutas ni direcciones.
 * `contenido` es null o el primer fallo, con el índice del fichero en el inventario del manifiesto.
 * `https` es null en el formato 1, que no fija Strict-Transport-Security. En los demás lo exige en todas las
 * respuestas, incluida la portada. Solo puede faltar en el 404 de una ruta que no debe existir.
 */
export async function verificar({ publicacion, url, anterior, solicitar: pedir }) {
  const { id, datos: { formato, anterior: idAnterior, inventario } } = leerPublicacion(publicacion);
  const previa = anterior === undefined ? null : leerPublicacion(anterior, idAnterior);

  const presentes = new Set(['', 'index.html', ...inventario.map(({ ruta }) => ruta)].map((ruta) => `${url}/${ruta}`));
  const vigilancia = formato === 1 ? null : vigilarHttps(pedir, presentes);
  const solicitar = vigilancia?.solicitar ?? pedir;
  const conOrigin = (direccion, opciones) => solicitar(direccion, { ...opciones, headers: { Origin: ORIGIN } });
  const medida = await medir(url, inventario.map(({ ruta, bytes, sha256 }) => ({ ruta, bytes, sha256 })), conOrigin);
  if (medida.clase === 'origen_invalido') detener('url', 'no_valida');

  const contenido = medida.ok ? null : { clase: medida.clase, indice: medida.indice };
  const cabeceras = medida.ok
    ? [compararContenido, compararCabeceras].flatMap((comparar) => comparar(inventario, medida.inventario).fallos)
    : [];
  const { estados, raizVacia, fallos } = await comprobarAusencias(url, solicitar);
  const publicadas = new Set(inventario.map(({ ruta }) => ruta));
  const retiradas = await comprobarRetiradas(
    url, (previa?.datos.inventario ?? []).map(({ ruta }) => ruta).filter((ruta) => !publicadas.has(ruta)), solicitar,
  );
  const https = vigilancia?.resumir() ?? null;
  return {
    ok: contenido === null &&
      [cabeceras, fallos, retiradas.fallos, https?.fallos ?? []].every((lista) => lista.length === 0),
    id,
    comprobados: medida.ok ? medida.inventario.length : 0,
    contenido,
    cabeceras,
    ausencias: { estados, raizVacia, fallos },
    retiradas,
    https,
  };
}
