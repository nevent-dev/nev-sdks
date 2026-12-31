// Decide si sale lo compilado. El trabajo que compila no tiene secretos, pero su artefacto lo puede descargar
// cualquiera: solo sale entero, y con todos los ficheros previstos y sin indicios ni dudas. Si no, no sale nada.
//
//   COMPILADO/packages/<paquete>/{package.json,dist}
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { revisar } from '../sdk-dev/empaquetado.mjs';
import { inventariar } from '../sdk-dev/inventariar.mjs';
import { politica } from '../sdk-dev/politica.mjs';
import {
  PAQUETES, contar, dar, detener, disponer, escribir, leerJson, leerPaquete,
} from '../sdk-dev/publicacion.mjs';
import { serializar } from './archivo.mjs';

// Lo que emite hoy cada compilación. Un fichero de otro nombre detiene la entrega hasta añadirlo aquí.
const PREVISTOS = {
  subscriptions: /^(?:nevent-subscriptions\.(?:js|umd\.cjs)(?:\.map)?|sri-hashes\.(?:json|txt))$/,
  chatbot: /^(?:nevent-chatbot\.(?:js|umd\.cjs)(?:\.map)?|locales\/[\w-]+\.js(?:\.map)?|sri-hashes\.(?:json|txt))$/,
  widget: /^(?:loader\.js|shell\.html|assets\/[\w-][\w.-]*\.(?:js|css|woff2?))$/,
};
const DECLARACION = /^(?:[\w-]+\/)*[\w-][\w.-]*\.d\.ts(?:\.map)?$/;

function leerIdentidad(carpeta, paquete) {
  const { name, version } = leerJson(join(carpeta, paquete, 'package.json'), 'paquetes') ?? {};
  return { name, version };
}

function exigirPrevistos(compilados) {
  const n = compilados.flatMap(({ rutas }, i) => rutas.filter((ruta) =>
    !PREVISTOS[PAQUETES[i].carpeta].test(ruta) && !DECLARACION.test(ruta))).length;
  if (n > 0) detener('compilado', 'no_previsto', [{ clase: 'no_previsto', n }]);
}

/**
 * Copia lo compilado en `salida`, que no existe. `trabajo` existe y está vacía. Con cualquier indicio o duda se
 * detiene antes de crearla: del error solo salen clases y recuentos, sin decir en qué fichero están.
 */
export function admitir({ paquetes, trabajo, salida }) {
  const compilados = PAQUETES.map((paquete) => leerPaquete(paquetes, paquete));
  exigirPrevistos(compilados);
  const compilacion = join(trabajo, 'compilacion');
  const inventario = dar('compilado', () => {
    disponer(compilados, compilacion);
    return politica(inventariar(compilacion));
  });
  const { hallazgos, pendientes } = revisar(inventario, compilacion);
  if (hallazgos.length > 0) detener('compilado', 'no_publicable', contar(hallazgos));
  if (pendientes.length > 0) detener('compilado', 'sin_revisar', contar(pendientes));

  dar('salida', () => {
    mkdirSync(salida, { mode: 0o700 });
    for (const [i, { dist, rutas }] of compilados.entries()) {
      const { carpeta } = PAQUETES[i];
      escribir(join(salida, 'packages', carpeta, 'package.json'), serializar(leerIdentidad(paquetes, carpeta)));
      for (const ruta of rutas) {
        escribir(join(salida, 'packages', carpeta, 'dist', ruta), readFileSync(join(dist, ruta)));
      }
    }
  });
  return { ficheros: compilados.reduce((suma, { rutas }) => suma + rutas.length, 0) };
}

/** Exige que lo compilado diga las mismas versiones que el commit que se publica. */
export function exigirVersiones(compilado, fuentes) {
  const n = PAQUETES.filter(({ carpeta }) =>
    !isDeepStrictEqual(leerIdentidad(join(compilado, 'packages'), carpeta), leerIdentidad(fuentes, carpeta))).length;
  if (n > 0) detener('paquetes', 'version_distinta', [{ clase: 'version_distinta', n }]);
}
