// Pruebas de inventariar.mjs con ficheros sintéticos en una carpeta temporal propia, que se borra al acabar.
// Uso: node probar-inventariar.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fusionar } from './fusionar.mjs';
import { inventariar } from './inventariar.mjs';
import { montar } from './montar.mjs';

const MARCA = 'NO-DEBE-SALIR';
const ANUAL = 'public, max-age=31536000, immutable';
const CORTA = 'public, max-age=300';
const JS = 'text/javascript';
const JSON_ = 'application/json';
const LOADER = 'widget/v1/loader.js';

// Ficheros iguales en la versión y en latest: [ruta relativa, tipo esperado, contenido]
const SUBS = [
  ['nevent-subscriptions.js', JS, 'export const a = "ñ";\n'],
  ['nevent-subscriptions.umd.cjs', JS, 'var a = 1;\n'],
  ['nevent-subscriptions.js.map', 'binary/octet-stream', '{"version":3}'],
  ['tipos/index.d.ts', 'text/vnd.trolltech.linguist', 'export {};\n'],
  ['sri-hashes.json', JSON_, '{}'],
  ['sri-hashes.txt', 'text/plain', '# SRI\n'],
];
const CHATBOT = [
  ['nevent-chatbot.js', JS, 'export const b = 2;\n'],
  ['nevent-chatbot.umd.cjs', JS, 'var b = 2;\n'],
  ['assets/Fuente.woff2', 'font/woff2', Buffer.alloc(200_000, 7)], // más de un trozo de lectura
  ['locales/es-1a2b.json', JSON_, '{"hola":"¿Qué tal?"}'],
];
// [ruta, tipo, cache, cors, contenido]
const TABLA = [
  ...SUBS.flatMap(([r, tipo, c]) => [
    [`subs/v1.2.3/${r}`, tipo, ANUAL, '', c],
    [`subs/latest/${r}`, tipo, CORTA, '', c],
  ]),
  ...CHATBOT.flatMap(([r, tipo, c]) => [
    [`chatbot/v2.0.0-rc.1/${r}`, tipo, ANUAL, '*', c],
    [`chatbot/latest/${r}`, tipo, r.startsWith('locales/') ? ANUAL : CORTA, '*', c],
  ]),
  ['chatbot/latest/locales/es-antiguo.json', JSON_, ANUAL, '*', '{}'], // histórico, solo en latest
  [LOADER, JS, CORTA, '', '(() => {})();\n'],
  ['widget/v1/shell.html', 'text/html', CORTA, '', '<!doctype html>\n'],
  ['widget/v1/css/base.css', 'text/css', CORTA, '', ''],
];

// ---- Ayudas ----

function guardar(raiz, ruta, contenido) {
  fs.mkdirSync(dirname(join(raiz, ruta)), { recursive: true });
  fs.writeFileSync(join(raiz, ruta), contenido);
}

function preparar(t) {
  // realpath: en macOS la carpeta temporal cuelga de un enlace.
  const base = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'probar-inventariar-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const lote = join(base, 'lote');
  for (const [ruta, , , , contenido] of TABLA) guardar(lote, ruta, contenido);
  return { base, lote };
}

function esperarError(carpeta, clase, fallos) {
  try {
    inventariar(carpeta);
  } catch (error) {
    const texto = `${error.message} ${JSON.stringify(error)}`;
    for (const reservado of [tmpdir(), MARCA, 'probar-', 'nevent', 'loader', 'ENOENT', 'EACCES']) {
      assert.ok(!texto.includes(reservado), 'el error revela nombres, valores o ubicaciones');
    }
    assert.equal(error.cause, undefined);
    assert.equal(error.clase, clase);
    if (fallos === undefined) assert.ok(!('fallos' in error));
    else assert.deepEqual(Object.fromEntries(error.fallos.map((f) => [f.clase, f.n])), fallos);
    return;
  }
  assert.fail(`se esperaba ${clase}`);
}

// Sustituye funciones de node:fs, también dentro de inventariar.mjs, mientras dura `accion`.
function conFs(falsas, accion) {
  const reales = Object.fromEntries(Object.keys(falsas).map((nombre) => [nombre, fs[nombre]]));
  Object.assign(fs, falsas);
  syncBuiltinESMExports();
  try {
    return accion();
  } finally {
    Object.assign(fs, reales);
    syncBuiltinESMExports();
  }
}

// ---- Inventario correcto ----

test('inventario completo, ordenado y con la política de cada ruta', (t) => {
  const { lote } = preparar(t);
  const esperado = TABLA.map(([ruta, tipo, cache, cors, texto]) => {
    const contenido = Buffer.from(texto);
    return {
      ruta,
      bytes: contenido.length,
      sha256: createHash('sha256').update(contenido).digest('hex'),
      tipo,
      cache,
      cors,
    };
  }).sort((a, b) => (a.ruta < b.ruta ? -1 : 1));
  assert.deepEqual(inventariar(lote), esperado);
  assert.deepEqual(inventariar(lote), esperado, 'repetirlo da lo mismo');
});

test('encaja con los pasos siguientes: fusionar y montar', (t) => {
  const { base, lote } = preparar(t);
  const inventario = inventariar(lote);
  assert.deepEqual(fusionar(inventario, inventario), {
    inventario, conservadas: inventario.length, nuevas: 0, retiradas: 0,
  });
  // Lo publicado puede llevar los .cjs como binario.
  const publicado = inventario.map((e) => (e.ruta.endsWith('.cjs') ? { ...e, tipo: 'binary/octet-stream' } : e));
  assert.equal(fusionar(publicado, inventario).nuevas, 0);

  const destino = join(base, 'destino');
  assert.equal(montar(inventario, lote, destino).n, TABLA.length);
  // Lo montado lleva además la configuración, que no es parte de una entrega.
  esperarError(destino, 'lote_no_valido', { ruta_invalida: 1 });
});

// ---- Estructura de la entrega ----

const AMBAS = ['subs/v1.2.3', 'subs/latest'];
const enAmbas = (ruta, contenido = 'x') => (lote) =>
  AMBAS.forEach((carpeta) => guardar(lote, `${carpeta}/${ruta}`, contenido));
const nuevo = (ruta) => (lote) => guardar(lote, ruta, 'x');
const borrar = (ruta) => (lote) => fs.rmSync(join(lote, ruta), { recursive: true });

const NO_VALIDOS = [
  ['fichero en la raíz', { ruta_invalida: 1 }, nuevo('LEEME.txt')],
  ['otro prefijo', { ruta_invalida: 1 }, nuevo('otro/latest/a.js')],
  ['otra versión de widget', { ruta_invalida: 1 }, nuevo('widget/v2/a.js')],
  ['.DS_Store', { ruta_invalida: 1 }, nuevo('subs/latest/.DS_Store')],
  ['extensión no servible', { ruta_invalida: 2 }, enAmbas('a.exe')],
  ['nombre con espacio', { ruta_invalida: 2 }, enAmbas(`${MARCA} 1.js`)],
  ['nombre con tilde', { ruta_invalida: 2 }, enAmbas('ñ.js')],
  ['carpeta oculta', { ruta_oculta: 2 }, enAmbas('.vite/manifest.json')],
  ['configuración del sitio', { ruta_reservada: 2 }, enAmbas('staticwebapp.config.json')],
  ['falta una obligatoria', { obligatoria_ausente: 1 }, borrar(LOADER)],
  ['obligatoria vacía', { obligatoria_vacia: 1 }, (lote) => fs.truncateSync(join(lote, LOADER))],
  ['dos versiones', { versiones_inesperadas: 1 }, nuevo('subs/v1.2.4/a.js')],
  ['ninguna versión', { versiones_inesperadas: 1 }, borrar('subs/v1.2.3')],
  ['falta en latest', { alias_faltante: 1 }, borrar('subs/latest/nevent-subscriptions.js.map')],
  ['falta un locale de la versión', { alias_faltante: 1 }, borrar('chatbot/latest/locales/es-1a2b.json')],
  ['sobra en latest', { alias_sobrante: 1 }, nuevo('subs/latest/extra.js')],
  ['locale solo en latest de subs', { alias_sobrante: 1 }, nuevo('subs/latest/locales/es.json')],
  ['otro tamaño en latest', { alias_distinto: 1 }, (lote) => fs.appendFileSync(join(lote, 'subs/latest/sri-hashes.txt'), MARCA)],
  ['mismo tamaño y otro contenido', { alias_distinto: 1 }, (lote) => {
    const camino = join(lote, 'chatbot/latest/assets/Fuente.woff2');
    const contenido = fs.readFileSync(camino);
    contenido[contenido.length - 1] ^= 1;
    fs.writeFileSync(camino, contenido);
  }],
];

for (const [nombre, fallos, estropear] of NO_VALIDOS) {
  test(`entrega no válida: ${nombre}`, (t) => {
    const { lote } = preparar(t);
    estropear(lote);
    esperarError(lote, 'lote_no_valido', fallos);
  });
}

// ---- Objetos del disco ----

test('enlaces a ficheros, a carpetas y rotos', (t) => {
  const { base, lote } = preparar(t);
  guardar(base, 'fuera/a.js', MARCA);
  const enlace = join(lote, 'subs/latest/enlace.js');
  for (const destino of [join(base, 'fuera/a.js'), join(base, 'fuera'), join(base, MARCA), '../v1.2.3']) {
    fs.symlinkSync(destino, enlace);
    esperarError(lote, 'enlace');
    fs.unlinkSync(enlace);
  }
  fs.renameSync(join(lote, 'subs/latest'), join(base, 'latest'));
  fs.symlinkSync(join(base, 'latest'), join(lote, 'subs/latest'));
  esperarError(lote, 'enlace');
});

test('carpetas vacías', (t) => {
  const { base, lote } = preparar(t);
  fs.mkdirSync(join(lote, 'subs/v9.9.9'));
  esperarError(lote, 'carpeta_vacia');
  fs.mkdirSync(join(base, 'vacia'));
  esperarError(join(base, 'vacia'), 'carpeta_vacia');
});

test('ubicación: absoluta, existente y sin enlaces', (t) => {
  const { base, lote } = preparar(t);
  fs.symlinkSync(lote, join(base, 'enlace'));
  fs.symlinkSync(base, join(base, 'padre'));
  const malas = [
    undefined, null, 7, '', 'lote', `${lote}/`, `${base}/x/../lote`, `${lote}\0`,
    join(base, MARCA), join(lote, LOADER), join(base, 'enlace'), join(base, 'padre', 'lote'),
  ];
  for (const mala of malas) esperarError(mala, 'ubicacion_invalida');
});

test('fichero sin permiso de lectura', { skip: process.getuid?.() === 0 && 'root lee cualquier fichero' }, (t) => {
  const { lote } = preparar(t);
  fs.chmodSync(join(lote, LOADER), 0);
  esperarError(lote, 'ilegible');
});

// ---- Límites ----

test('límites de tamaño, por fichero y en total, sin leer el contenido', (t) => {
  const { lote } = preparar(t);
  const MIB = 1024 * 1024;
  const hueco = (nombre, bytes) => {
    guardar(lote, `widget/v1/${nombre}`, '');
    fs.truncateSync(join(lote, 'widget/v1', nombre), bytes); // disperso: no ocupa disco
  };
  const noAbrir = { openSync: () => assert.fail('no debe abrir ficheros') };
  hueco('grande.js', 32 * MIB + 1);
  conFs(noAbrir, () => esperarError(lote, 'limite'));
  fs.rmSync(join(lote, 'widget/v1/grande.js'));
  for (let i = 0; i < 8; i++) hueco(`parte${i}.js`, 32 * MIB);
  conFs(noAbrir, () => esperarError(lote, 'limite'));
});

test('una estructura no válida se detecta sin abrir ningún fichero', (t) => {
  const { lote } = preparar(t);
  guardar(lote, 'privado.txt', MARCA);
  let abiertos = 0;
  const openSync = () => {
    abiertos += 1;
    throw new Error(MARCA);
  };
  conFs({ openSync }, () => esperarError(lote, 'lote_no_valido', { ruta_invalida: 1 }));
  assert.equal(abiertos, 0);
  fs.rmSync(join(lote, 'privado.txt'));
  conFs({ openSync }, () => esperarError(lote, 'ilegible'));
  assert.equal(abiertos, 1);
});

test('fichero que cambia mientras se lee', (t) => {
  const { lote } = preparar(t);
  const { openSync, readSync } = fs;
  let abierto;
  let cambiado = false;
  conFs({
    openSync: (camino, ...resto) => {
      abierto = camino;
      return openSync(camino, ...resto);
    },
    readSync: (...args) => {
      const n = readSync(...args);
      if (!cambiado) {
        cambiado = true;
        fs.truncateSync(abierto, 500_000);
      }
      return n;
    },
  }, () => esperarError(lote, 'cambiado'));
});
