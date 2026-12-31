// Prepara en una carpeta nueva la entrega completa de las bibliotecas: lo publicado más una compilación.
// Une las piezas ya probadas, sin repetir su lógica. No publica, no usa red y no borra ni sobrescribe nada.
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { revisar } from './empaquetado.mjs';
import { fusionar } from './fusionar.mjs';
import { comprobarFusion } from './integridad-fusion.mjs';
import { inventariar } from './inventariar.mjs';
import { mezclar } from './mezcla-copias.mjs';
import { montar } from './montar.mjs';
import { politica } from './politica.mjs';
import { reutilizar } from './repetida.mjs';

// Pendientes que revisar() anota después de haber comprobado tamaño y huella.
const COMPROBADOS = new Set(['opaco', 'fuente_anomala', 'fuente_con_datos']);

// Único error que sale de aquí: el paso, una clase y recuentos, sin rutas ni el error original.
class EntregaDetenida extends Error {
  constructor(paso, clase, fallos = []) {
    super(`entrega detenida en ${paso}: ${clase}`);
    this.name = 'EntregaDetenida';
    this.paso = paso;
    this.clase = clase;
    this.fallos = fallos;
  }
}

function dar(paso, accion) {
  try {
    return accion();
  } catch (error) {
    if (error instanceof EntregaDetenida) throw error;
    const fallos = Array.isArray(error?.fallos) ? error.fallos.map(({ clase, n }) => ({ clase, n })) : [];
    const clase = typeof error?.clase === 'string' ? error.clase : fallos.length > 0 ? 'no_valido' : 'inesperado';
    throw new EntregaDetenida(paso, clase, fallos);
  }
}

function contar(lista) {
  const cuenta = new Map();
  for (const { clase, n } of lista) cuenta.set(clase, (cuenta.get(clase) ?? 0) + n);
  return [...cuenta].map(([clase, n]) => ({ clase, n }));
}

const lector = (carpeta) => (ruta) => readFileSync(join(carpeta, ruta));

// revisar() cuenta como revisado, o como uno de los COMPROBADOS, cada fichero con la huella esperada.
function exigirHuellas(paso, inventario, control) {
  const leidos = control.revisados + control.pendientes.filter(({ clase }) => COMPROBADOS.has(clase)).length;
  const n = inventario.length - leidos;
  if (n !== 0) throw new EntregaDetenida(paso, 'sin_verificar', [{ clase: 'sin_verificar', n }]);
}

function comprobarDestino(destino) {
  const valido = typeof destino === 'string' && isAbsolute(destino) && resolve(destino) === destino &&
    realpathSync(dirname(destino)) === dirname(destino);
  if (!valido) throw new EntregaDetenida('destino', 'ubicacion_invalida');
  if (lstatSync(destino, { throwIfNoEntry: false }) !== undefined) {
    throw new EntregaDetenida('destino', 'destino_existe');
  }
}

function comprobarHistorico(historico, carpeta) {
  if (!isDeepStrictEqual(politica(historico), historico)) throw new EntregaDetenida('historico', 'sin_politica');
  exigirHuellas('historico', historico, revisar(historico, carpeta));
}

function comprobarIntegridad(inventario, intermedio, historico, lote) {
  const integridad = comprobarFusion(inventario, intermedio, historico, lote);
  if (!integridad.ok) throw new EntregaDetenida('integridad', 'no_integra', contar(integridad.fallos));
  return integridad;
}

// Lo ya publicado vale solo en la misma ruta y con la misma ficha. `aprobadas` levanta dudas, no hallazgos.
function comprobarContenido(inventario, intermedio, historico, aprobadas) {
  const control = revisar(inventario, intermedio);
  exigirHuellas('contenido', inventario, control);
  const porRuta = (fichas) => new Map(fichas.map((ficha) => [ficha.ruta, ficha]));
  const publicadas = porRuta(historico);
  const revisadas = porRuta(aprobadas);
  const consta = (mapa, { indice }) => isDeepStrictEqual(mapa.get(inventario[indice].ruta), inventario[indice]);

  const nuevos = [
    ...control.hallazgos.filter((aviso) => !consta(publicadas, aviso)),
    ...control.pendientes.filter((aviso) => !consta(publicadas, aviso) && !consta(revisadas, aviso)),
  ];
  if (nuevos.length > 0) {
    const error = new EntregaDetenida('contenido', 'sin_aprobar', contar(nuevos));
    // Lleva rutas: no enumerable, para que no salga al imprimir o serializar el error.
    const indices = [...new Set(nuevos.map(({ indice }) => indice))];
    Object.defineProperty(error, 'revisables', { value: indices.map((i) => ({ ...inventario[i] })) });
    throw error;
  }
  return { revisados: inventario.length, yaAprobados: contar([...control.hallazgos, ...control.pendientes]) };
}

/**
 * - historico: inventario de lo publicado, con politica() ya aplicada.
 * - carpetaHistorico: carpeta con esos ficheros. Se comprueban todos.
 * - compilacion: carpeta con una sola versión de subs y de chatbot, sus dos latest y widget/v1.
 * - destino: carpeta que no existe. Al lado se crea `${destino}-intermedio`, que tampoco debe existir.
 * - aprobadas: fichas exactas con dudas de contenido ya aceptadas por una persona.
 *
 * Devuelve {carpeta, inventario, lote, configuracion, comprobacion, totales}. Solo si retorna se puede
 * publicar `carpeta`. Lanza un error con `paso`, `clase` y `fallos: [{clase, n}]`.
 */
export function entregar({ historico, carpetaHistorico, compilacion, destino, aprobadas = [] } = {}) {
  // Hasta la mezcla no se escribe nada.
  dar('destino', () => comprobarDestino(destino));
  dar('historico', () => comprobarHistorico(historico, carpetaHistorico));
  const compilado = dar('compilacion', () => politica(inventariar(compilacion)));
  const { lote, copias } = dar('repeticion', () =>
    reutilizar(historico, compilado, lector(carpetaHistorico), lector(compilacion)));
  const { inventario, conservadas, nuevas, retiradas } = dar('fusion', () => fusionar(historico, lote));

  const intermedio = `${destino}-intermedio`;
  const mezcla = dar('mezcla', () => mezclar(inventario, carpetaHistorico, compilacion, intermedio, copias));
  const integridad = dar('integridad', () => comprobarIntegridad(inventario, intermedio, historico, lote));
  const contenido = dar('contenido', () => comprobarContenido(inventario, intermedio, historico, aprobadas));
  const montaje = dar('montaje', () => montar(inventario, intermedio, destino));

  return {
    carpeta: destino,
    inventario,
    lote,
    configuracion: montaje.sha256Config,
    comprobacion: { historico: historico.length, integridad, contenido },
    totales: {
      ficheros: montaje.n,
      bytes: montaje.bytes,
      conservadas,
      nuevas,
      retiradas,
      copias: copias.length,
      delHistorico: mezcla.delAnterior,
      delLote: mezcla.delLote,
    },
  };
}
