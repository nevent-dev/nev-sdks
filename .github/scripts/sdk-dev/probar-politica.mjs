// Pruebas de politica.mjs con entregas sintéticas. Una de ellas usa una carpeta temporal propia.
// Uso: node probar-politica.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fusionar } from './fusionar.mjs';
import { inventariar } from './inventariar.mjs';
import { politica } from './politica.mjs';
import { generar } from './rutas.mjs';

const ANUAL = 'public, max-age=31536000, immutable';
const CORTA = 'public, max-age=300';
const MARCA = 'NO-DEBE-SALIR';

// Tipos de destino, escritos a mano: los publicados, con la corrección de .cjs.
const DESTINO = {
  js: 'text/javascript', cjs: 'text/javascript', json: 'application/json', map: 'binary/octet-stream',
  ts: 'text/vnd.trolltech.linguist', txt: 'text/plain', html: 'text/html', css: 'text/css',
  woff: 'font/woff', woff2: 'font/woff2',
};
const HISTORICO = { ...DESTINO, cjs: 'binary/octet-stream' };
// Los que ponía antes inventariar.mjs.
const GENERADO = { ...DESTINO, map: 'application/json', ts: 'text/plain' };

// ---- Sintéticos ----

// [ruta, contenido] de una entrega completa, con las diez extensiones y locales en .js y .map.
function ficheros(nombre, version) {
  const subs = [
    ['nevent-subscriptions.js', `subs ${nombre}`],
    ['nevent-subscriptions.umd.cjs', `subs umd ${nombre}`],
    ['nevent-subscriptions.js.map', `subs map ${nombre}`],
    ['index.d.ts', `subs tipos ${nombre}`],
    ['sri-hashes.json', `subs sri ${nombre}`],
    ['sri-hashes.txt', `subs sri txt ${nombre}`],
  ];
  const chatbot = [
    ['nevent-chatbot.js', `chatbot ${nombre}`],
    ['nevent-chatbot.umd.cjs', `chatbot umd ${nombre}`],
    ['fuentes/a.woff', `woff ${nombre}`],
    ['fuentes/a.woff2', `woff2 ${nombre}`],
    [`locales/es-${nombre}.js`, `locale ${nombre}`],
    [`locales/es-${nombre}.js.map`, `locale map ${nombre}`],
  ];
  const widget = [
    ['loader.js', `loader ${nombre}`],
    ['shell.html', `shell ${nombre}`],
    ['base.css', `css ${nombre}`],
  ];
  const bajo = (carpeta, lista) => lista.map(([relativa, texto]) => [`${carpeta}/${relativa}`, texto]);
  return [
    ...bajo(`subs/${version}`, subs), ...bajo('subs/latest', subs),
    ...bajo(`chatbot/${version}`, chatbot), ...bajo('chatbot/latest', chatbot),
    ...bajo('widget/v1', widget),
  ];
}

function entrega(nombre, version, tipos) {
  return ficheros(nombre, version).map(([ruta, texto]) => {
    const corta = /^((subs|chatbot)\/latest|widget\/v1)\//.test(ruta) && !ruta.startsWith('chatbot/latest/locales/');
    return {
      ruta,
      bytes: Buffer.byteLength(texto),
      sha256: createHash('sha256').update(texto).digest('hex'),
      tipo: tipos[ruta.split('.').at(-1)],
      cache: corta ? CORTA : ANUAL,
      cors: ruta.startsWith('chatbot/') ? '*' : '',
    };
  });
}

const conTiposDeDestino = (inventario) =>
  inventario.map((e) => ({ ...e, tipo: DESTINO[e.ruta.split('.').at(-1)] }));
const ordenar = (inventario) => [...inventario].sort((a, b) => (a.ruta < b.ruta ? -1 : 1));

// Lo publicado hasta ahora: dos versiones, todo con los tipos antiguos.
const publicado = () =>
  fusionar(entrega('uno', 'v1.0.0', HISTORICO), entrega('dos', 'v2.0.0', HISTORICO)).inventario;

// ---- Ayudas ----

function esperarError(accion, fallos, clase) {
  try {
    accion();
  } catch (error) {
    const texto = `${error.message} ${JSON.stringify(error)}`;
    for (const reservado of [MARCA, 'nevent', 'latest', 'max-age', 'text/', 'octet']) {
      assert.ok(!texto.includes(reservado), 'el error revela rutas o valores');
    }
    assert.equal(error.clase, clase);
    assert.deepEqual(Object.fromEntries(error.fallos.map((f) => [f.clase, f.n])), fallos);
    return;
  }
  assert.fail('se esperaba un rechazo');
}

// ---- Conversión ----

test('histórico: solo cambia el tipo de los .cjs y conserva orden, bytes y huellas', () => {
  const origen = publicado();
  const resultado = politica(origen);
  assert.deepEqual(resultado, conTiposDeDestino(origen));
  const cambian = resultado.filter((e, i) => e.tipo !== origen[i].tipo);
  assert.ok(cambian.length > 0 && cambian.every((e) => e.ruta.endsWith('.cjs')));
  for (const e of resultado) {
    assert.deepEqual(Object.keys(e), ['ruta', 'bytes', 'sha256', 'tipo', 'cache', 'cors']);
  }
});

test('locales en .js y .map: caché anual, CORS y tipo de destino', () => {
  const locales = politica(publicado()).filter((e) => e.ruta.startsWith('chatbot/latest/locales/'));
  assert.deepEqual(
    locales.map(({ ruta, tipo, cache, cors }) => [ruta.split('/').at(-1), tipo, cache, cors]),
    [
      ['es-dos.js', 'text/javascript', ANUAL, '*'],
      ['es-dos.js.map', 'binary/octet-stream', ANUAL, '*'],
      ['es-uno.js', 'text/javascript', ANUAL, '*'],
      ['es-uno.js.map', 'binary/octet-stream', ANUAL, '*'],
    ],
  );
});

test('no cambia el inventario recibido ni comparte objetos', () => {
  const origen = Object.freeze(publicado().reverse().map(Object.freeze));
  const copia = structuredClone(origen);
  const resultado = politica(origen);
  assert.deepEqual(origen, copia);
  assert.deepEqual(resultado.map((e) => e.ruta), origen.map((e) => e.ruta));
  resultado[0].bytes = -1;
  assert.deepEqual(origen, copia);
});

test('idempotente, también con una entrega actual', () => {
  for (const origen of [publicado(), entrega('tres', 'v3.0.0', DESTINO)]) {
    const una = politica(origen);
    assert.deepEqual(politica(una), una);
  }
  const actual = entrega('tres', 'v3.0.0', DESTINO);
  assert.deepEqual(politica(actual), actual);
});

test('la caché queda con la escritura exacta', () => {
  const origen = publicado().map((e) => ({ ...e, cache: e.cache.replaceAll(', ', ' ,') }));
  assert.deepEqual(politica(origen), politica(publicado()));
});

test('mismos metadatos que inventariar.mjs en las diez extensiones', (t) => {
  // realpath: en macOS la carpeta temporal cuelga de un enlace.
  const lote = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'probar-politica-'));
  t.after(() => fs.rmSync(lote, { recursive: true, force: true }));
  for (const [ruta, texto] of ficheros('uno', 'v1.0.0')) {
    fs.mkdirSync(dirname(join(lote, ruta)), { recursive: true });
    fs.writeFileSync(join(lote, ruta), texto);
  }
  const inventario = inventariar(lote);
  assert.equal(new Set(inventario.map((e) => e.ruta.split('.').at(-1))).size, 10);
  assert.deepEqual(politica(inventario), inventario);
  assert.deepEqual(ordenar(politica(entrega('uno', 'v1.0.0', HISTORICO))), inventario);
});

test('mismos tipos que publicará la configuración de rutas.mjs', () => {
  const { mimeTypes } = generar(politica(publicado()));
  const esperado = Object.fromEntries(Object.entries(DESTINO).map(([extension, tipo]) => [`.${extension}`, tipo]));
  assert.deepEqual(mimeTypes, esperado);
});

// ---- Con fusionar ----

test('versión nueva: sin la política los tipos discrepan y con ella se fusiona', () => {
  const lote = entrega('tres', 'v3.0.0', GENERADO);
  // Discrepan .map y .ts.
  esperarError(() => fusionar(publicado(), lote), { mime_discordante: 2 }, 'resultado');
  const { inventario } = fusionar(politica(publicado()), politica(lote));
  assert.deepEqual(inventario, conTiposDeDestino(inventario));
  assert.deepEqual(politica(inventario), inventario);
});

test('versión nueva: los .map y .ts ya publicados conservan su tipo', () => {
  const antes = new Map(publicado().map((e) => [e.ruta, e.tipo]));
  const { inventario } = fusionar(politica(publicado()), politica(entrega('tres', 'v3.0.0', DESTINO)));
  const cambian = inventario.filter((e) => antes.has(e.ruta) && antes.get(e.ruta) !== e.tipo);
  assert.ok(cambian.length > 0 && cambian.every((e) => e.ruta.endsWith('.cjs')));
  const tipos = (final) => [...new Set(inventario.filter((e) => e.ruta.endsWith(final)).map((e) => e.tipo))];
  assert.deepEqual(tipos('.map'), ['binary/octet-stream']);
  assert.deepEqual(tipos('.ts'), ['text/vnd.trolltech.linguist']);
});

test('versión repetida: mismo contenido y otros tipos no es un cambio', () => {
  const anterior = politica(publicado());
  assert.deepEqual(fusionar(anterior, politica(entrega('dos', 'v2.0.0', GENERADO))), {
    inventario: anterior, conservadas: anterior.length, nuevas: 0, retiradas: 0,
  });
});

test('la integridad no se relaja: otro contenido se sigue rechazando', () => {
  const anterior = politica(publicado());
  for (const relativa of ['nevent-subscriptions.js', 'nevent-subscriptions.js.map', 'index.d.ts']) {
    const lote = entrega('dos', 'v2.0.0', DESTINO).map((e) =>
      (e.ruta === `subs/v2.0.0/${relativa}` || e.ruta === `subs/latest/${relativa}`
        ? { ...e, sha256: 'ab'.repeat(32) }
        : e));
    const convertido = politica(lote);
    assert.deepEqual(convertido.map((e) => e.sha256), lote.map((e) => e.sha256));
    esperarError(() => fusionar(anterior, convertido), { version_cambiada: 1 }, 'cambios');
  }
});

// ---- Rechazos ----

const cambiando = (ruta, cambios) => publicado().map((e) => (e.ruta === ruta ? { ...e, ...cambios } : e));
const cambiandoTipo = (final, tipo) => publicado().map((e) => (e.ruta.endsWith(final) ? { ...e, tipo } : e));

test('origen no válido: se rechaza antes de convertir', () => {
  const loader = 'widget/v1/loader.js';
  const [primera] = publicado();
  const casos = [
    [undefined, { lista_invalida: 1 }],
    [[], { obligatoria_ausente: 6 }],
    [publicado().filter((e) => e.ruta !== loader), { obligatoria_ausente: 1 }],
    [[...publicado(), primera], { ruta_duplicada: 1 }],
    [[...publicado(), { ...primera, ruta: `../${MARCA}.js` }], { ruta_invalida: 1 }],
    [[...publicado(), { ...primera, nota: MARCA }], { entrada_invalida: 1 }],
    [cambiando(loader, { sha256: MARCA }), { huella_invalida: 1 }],
    [cambiando(loader, { bytes: -1 }), { bytes_invalidos: 1 }],
    [cambiando(loader, { cache: ANUAL }), { cache_divergente: 1 }],
    [cambiando(loader, { cache: 'no-store' }), { cache_divergente: 1 }],
    [cambiando(loader, { cors: '*' }), { cors_divergente: 1 }],
    [cambiando('chatbot/latest/nevent-chatbot.js', { cors: '' }), { cors_divergente: 1 }],
  ];
  casos.forEach(([origen, fallos]) => esperarError(() => politica(origen), fallos));
});

test('tipos peligrosos o discordantes: no se corrigen', () => {
  const casos = [
    [cambiando('widget/v1/loader.js', { tipo: 'binary/octet-stream' }), { mime_inesperado: 1 }],
    [cambiando('widget/v1/shell.html', { tipo: 'text/plain' }), { mime_inesperado: 1 }],
    [cambiando('widget/v1/base.css', { tipo: 'text/css; charset=utf-8' }), { mime_inesperado: 1 }],
    [cambiandoTipo('.js.map', 'text/html'), { mime_inesperado: 7 }],
    [cambiandoTipo('.d.ts', 'text/javascript'), { mime_inesperado: 3 }],
    [cambiandoTipo('.txt', 'image/svg+xml'), { mime_inesperado: 3 }],
    // Un mismo inventario no puede mezclar tipos antiguos y nuevos.
    [cambiando('subs/v1.0.0/index.d.ts', { tipo: 'text/plain' }), { mime_discordante: 1 }],
  ];
  casos.forEach(([origen, fallos]) => esperarError(() => politica(origen), fallos));
});

test('tipos pasivos que no se conocen: tampoco se convierten', () => {
  const casos = [
    [cambiandoTipo('.js.map', 'image/png'), { mime_no_previsto: 7 }],
    [cambiandoTipo('.d.ts', 'video/mp2t'), { mime_no_previsto: 3 }],
    [cambiandoTipo('.txt', 'binary/octet-stream'), { mime_no_previsto: 3 }],
    [cambiandoTipo('.woff2', 'binary/octet-stream'), { mime_no_previsto: 3 }],
  ];
  casos.forEach(([origen, fallos]) => esperarError(() => politica(origen), fallos));
});
