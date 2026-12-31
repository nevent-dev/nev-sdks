// Prueba de la cadena de entrega con las piezas reales, sin dobles: politica, inventariar, reutilizar,
// fusionar, mezclar, comprobarFusion, revisar y montar. Las muestras salen de lotes.mjs.
// Todo es sintético y se escribe en una carpeta temporal propia, que se borra al acabar.
// Uso: node probar-cadena.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { revisar } from './empaquetado.mjs';
import { fusionar } from './fusionar.mjs';
import { comprobarFusion } from './integridad-fusion.mjs';
import { inventariar } from './inventariar.mjs';
import { lotes } from './lotes.mjs';
import { mezclar } from './mezcla-copias.mjs';
import { montar } from './montar.mjs';
import { politica } from './politica.mjs';
import { reutilizar } from './repetida.mjs';

const CONFIGURACION = 'staticwebapp.config.json';
const MANIFIESTO = /\/sri-hashes\.(?:json|txt)$/;
// Lo que ninguna entrega puede quitar ni cambiar: versiones e idiomas ya publicados.
const PERMANENTE = /^(?:(?:subs|chatbot)\/v\d|chatbot\/latest\/locales\/)/;

// ---- Muestras con los nombres y la cabecera que exigen las piezas ----

const NOMBRES = new Map([
  ['subs.js', 'nevent-subscriptions.js'],
  ['subs.cjs', 'nevent-subscriptions.umd.cjs'],
  ['chatbot.js', 'nevent-chatbot.js'],
  ['chatbot.cjs', 'nevent-chatbot.umd.cjs'],
]);

function renombrar(relativa) {
  const [, base, mapa] = /^(.*?)(\.map)?$/.exec(relativa);
  return `${NOMBRES.get(base) ?? base}${mapa ?? ''}`;
}

function adaptarJson(texto) {
  const { files, generated } = JSON.parse(texto);
  const entradas = Object.entries(files).map(([nombre, sri]) => [renombrar(nombre), sri]);
  return `${JSON.stringify({ files: Object.fromEntries(entradas), generated }, null, 2)}\n`;
}

function adaptarTxt(texto, producto) {
  const [cabecera, ...lineas] = texto.split('\n');
  assert.match(cabecera, /^# \d{4}-\d{2}-\d{2}T[\d:.]+Z$/, 'lotes.mjs ha cambiado la cabecera del .txt');
  const renombradas = lineas.map((linea) => {
    const [nombre, ...resto] = linea.split(' ');
    return [renombrar(nombre), ...resto].join(' ');
  });
  return [`# SRI Hashes for ${producto}`, `# Generated: ${cabecera.slice(2)}`, ...renombradas].join('\n');
}

// Los programas conservan sus bytes, así que las huellas SRI siguen siendo las de lotes.mjs.
function adaptar(lote) {
  return new Map([...lote].map(([ruta, datos]) => {
    const [producto, version, ...resto] = ruta.split('/');
    const relativa = resto.join('/');
    let contenido = datos;
    if (relativa === 'sri-hashes.json') contenido = Buffer.from(adaptarJson(datos.toString('utf8')));
    if (relativa === 'sri-hashes.txt') contenido = Buffer.from(adaptarTxt(datos.toString('utf8'), producto));
    return [`${producto}/${version}/${renombrar(relativa)}`, contenido];
  }));
}

const { primera, segunda, repetida, indebida } = Object.fromEntries(
  Object.entries(lotes()).map(([nombre, lote]) => [nombre, adaptar(lote)]),
);

// ---- Disco ----

function preparar(t) {
  // realpath: en macOS la carpeta temporal cuelga de un enlace.
  const raiz = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'cadena-'));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  return raiz;
}

function guardar(raiz, nombre, lote) {
  const carpeta = join(raiz, nombre);
  for (const [ruta, datos] of lote) {
    fs.mkdirSync(dirname(join(carpeta, ruta)), { recursive: true });
    fs.writeFileSync(join(carpeta, ruta), datos, { flag: 'wx' });
  }
  return carpeta;
}

// ruta => texto de todos los ficheros de una carpeta
const leerCarpeta = (carpeta) => Object.fromEntries(
  fs.readdirSync(carpeta, { recursive: true })
    .filter((ruta) => fs.lstatSync(join(carpeta, ruta)).isFile())
    .map((ruta) => [ruta, fs.readFileSync(join(carpeta, ruta), 'utf8')]),
);

// Contenido previsto a partir de las muestras, sin usar ninguna pieza.
const previsto = (anteriores, vigente) => Object.fromEntries([
  ...anteriores.flatMap((lote) => [...lote].filter(([ruta]) => PERMANENTE.test(ruta))),
  ...vigente,
].map(([ruta, datos]) => [ruta, datos.toString('utf8')]));

function comprobarContenido({ carpeta }, anteriores, vigente) {
  const { [CONFIGURACION]: configuracion, ...ficheros } = leerCarpeta(carpeta);
  assert.equal(typeof configuracion, 'string', 'falta la configuración');
  assert.deepEqual(ficheros, previsto(anteriores, vigente));
}

// ---- Cadena ----

// Lo ya publicado en el origen, con sus tipos antiguos, pasado a los de destino.
function publicarOrigen(raiz) {
  const carpeta = guardar(raiz, 'origen', primera);
  const historico = inventariar(carpeta).map((entrada) =>
    (/\.(?:cjs|map)$/.test(entrada.ruta) ? { ...entrada, tipo: 'binary/octet-stream' } : entrada));
  return { carpeta, inventario: politica(historico) };
}

const lector = (carpeta) => (ruta) => fs.readFileSync(join(carpeta, ruta));

// `compilacion` ya está en disco. Si un paso lanza, los siguientes no llegan a ejecutarse.
function entregar(raiz, nombre, publicado, compilacion) {
  const lote = politica(inventariar(compilacion));
  const { lote: ajustado, copias } =
    reutilizar(publicado.inventario, lote, lector(publicado.carpeta), lector(compilacion));
  const { inventario, ...cuenta } = fusionar(publicado.inventario, ajustado);
  const intermedio = join(raiz, `${nombre}-intermedio`);
  const mezcla = mezclar(inventario, publicado.carpeta, compilacion, intermedio, copias);
  const integridad = comprobarFusion(inventario, intermedio, publicado.inventario, ajustado);
  assert.deepEqual(revisar(inventario, intermedio), {
    ok: true, total: inventario.length, revisados: inventario.length, hallazgos: [], pendientes: [],
  });
  const carpeta = join(raiz, `${nombre}-entrega`);
  assert.equal(montar(inventario, intermedio, carpeta).n, inventario.length);
  return { carpeta, inventario, copias: copias.length, cuenta, mezcla, integridad };
}

const integridadCorrecta = (total, versiones, verificados, historicos) => ({
  ok: true, total, excluidos: 3, versiones, conManifiesto: versiones, verificados, historicos, fallos: [], avisos: [],
});

// ---- Pruebas ----

test('versión nueva: conserva las versiones y los idiomas publicados, con su SRI', (t) => {
  const raiz = preparar(t);
  const origen = publicarOrigen(raiz);
  const entrega = entregar(raiz, 'segunda', origen, guardar(raiz, 'segunda', segunda));

  assert.equal(entrega.copias, 0);
  assert.deepEqual(entrega.cuenta, { conservadas: 26, nuevas: 29, retiradas: 9 });
  assert.equal(entrega.mezcla.delAnterior, 26);
  assert.equal(entrega.mezcla.delLote, 29);
  assert.deepEqual(entrega.integridad, integridadCorrecta(55, 6, 18, 4));
  comprobarContenido(entrega, [primera], segunda);
});

test('volver a una versión publicada: valen sus manifiestos originales, no los recompilados', (t) => {
  const raiz = preparar(t);
  const vigente = entregar(raiz, 'segunda', publicarOrigen(raiz), guardar(raiz, 'segunda', segunda));
  const antes = leerCarpeta(vigente.carpeta);
  const compilacion = guardar(raiz, 'repetida', repetida);
  const vuelta = entregar(raiz, 'vuelta', vigente, compilacion);

  assert.equal(vuelta.copias, 8);
  assert.deepEqual(vuelta.cuenta, { conservadas: 46, nuevas: 9, retiradas: 9 });
  assert.equal(vuelta.mezcla.delAnterior, 50); // las conservadas y los cuatro manifiestos de latest
  assert.equal(vuelta.mezcla.delLote, 5);
  assert.deepEqual(vuelta.integridad, integridadCorrecta(55, 6, 18, 4));
  // La entrega lleva los bytes de `primera`; los manifiestos de `repetida` no aparecen en ningún sitio.
  comprobarContenido(vuelta, [segunda], primera);
  assert.deepEqual(leerCarpeta(vigente.carpeta), antes, 'la entrega anterior no se modifica');

  // La misma compilación otra vez: el resultado es idéntico.
  const otra = entregar(raiz, 'otra', vuelta, compilacion);
  assert.deepEqual(otra.cuenta, { conservadas: 55, nuevas: 0, retiradas: 0 });
  assert.deepEqual(otra.inventario, vuelta.inventario);
  assert.deepEqual(leerCarpeta(otra.carpeta), leerCarpeta(vuelta.carpeta));
});

test('repetir la versión vigente: no cambia nada de lo publicado', (t) => {
  const raiz = preparar(t);
  const origen = publicarOrigen(raiz);
  const entrega = entregar(raiz, 'repetida', origen, guardar(raiz, 'repetida', repetida));

  assert.equal(entrega.copias, 8);
  assert.deepEqual(entrega.cuenta, { conservadas: 35, nuevas: 0, retiradas: 0 });
  assert.equal(entrega.mezcla.delLote, 0);
  assert.deepEqual(entrega.inventario, origen.inventario);
  assert.deepEqual(entrega.integridad, integridadCorrecta(35, 4, 12, 0));
  comprobarContenido(entrega, [], primera);
});

test('misma versión con otro programa: se rechaza antes de crear ninguna carpeta', (t) => {
  const raiz = preparar(t);
  const vigente = entregar(raiz, 'segunda', publicarOrigen(raiz), guardar(raiz, 'segunda', segunda));
  // Con los manifiestos ya publicados, reutilizar no tiene nada que comparar y debe pararlo fusionar.
  const conManifiestosPublicados = new Map([...indebida].map(([ruta, datos]) =>
    [ruta, MANIFIESTO.test(ruta) ? primera.get(ruta) : datos]));
  const casos = [
    ['recalculados', indebida, { name: 'RepeticionDetenida', clase: 'version_cambiada' }],
    ['publicados', conManifiestosPublicados,
      { name: 'FusionDetenida', clase: 'cambios', fallos: [{ clase: 'version_cambiada', n: 1 }] }],
  ];
  for (const [nombre, lote, error] of casos) {
    const compilacion = guardar(raiz, nombre, lote);
    const antes = leerCarpeta(raiz);
    assert.throws(() => entregar(raiz, `${nombre}-rechazada`, vigente, compilacion), error);
    assert.deepEqual(leerCarpeta(raiz), antes, 'el rechazo no escribe nada');
    assert.ok(!fs.readdirSync(raiz).some((carpeta) => carpeta.startsWith(`${nombre}-rechazada`)));
  }
});
