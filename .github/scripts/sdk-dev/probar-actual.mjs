// Pruebas de actual.mjs con inventarios sintéticos. Sin red ni disco.
// Uso: node probar-actual.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { actual } from './actual.mjs';
import { fusionar } from './fusionar.mjs';
import { politica } from './politica.mjs';

const MARCA = 'NO-DEBE-SALIR';
const TIPOS = {
  js: 'text/javascript', cjs: 'text/javascript', json: 'application/json', map: 'binary/octet-stream',
  txt: 'text/plain', html: 'text/html', css: 'text/css',
};

// ---- Sintéticos ----

const contenido = (texto) => ({
  bytes: Buffer.byteLength(texto),
  sha256: createHash('sha256').update(texto).digest('hex'),
});

function entrada(ruta, texto) {
  const corta = /^((subs|chatbot)\/latest|widget\/v1)\//.test(ruta) && !ruta.startsWith('chatbot/latest/locales/');
  return {
    ruta,
    ...contenido(texto),
    tipo: TIPOS[ruta.split('.').at(-1)],
    cache: corta ? 'public, max-age=300' : 'public, max-age=31536000, immutable',
    cors: ruta.startsWith('chatbot/') ? '*' : '',
  };
}

const bajo = (carpeta, ficheros) =>
  Object.entries(ficheros).map(([relativa, texto]) => entrada(`${carpeta}/${relativa}`, texto));
const deSubs = (nombre) => ({
  'nevent-subscriptions.js': `subs ${nombre}`,
  'nevent-subscriptions.umd.cjs': `subs umd ${nombre}`,
  'nevent-subscriptions.js.map': `subs map ${nombre}`,
  'sri-hashes.json': `subs sri ${nombre}`,
  'sri-hashes.txt': `subs sri txt ${nombre}`,
});
const deChatbot = (nombre) => ({
  'nevent-chatbot.js': `chatbot ${nombre}`,
  'nevent-chatbot.umd.cjs': `chatbot umd ${nombre}`,
  'sri-hashes.json': `chatbot sri ${nombre}`,
  'sri-hashes.txt': `chatbot sri txt ${nombre}`,
  [`locales/es-${nombre}.json`]: `locale ${nombre}`,
});
const deWidget = (nombre) => ({
  'loader.js': `loader ${nombre}`,
  'shell.html': `shell ${nombre}`,
  [`css/${nombre}.css`]: `css ${nombre}`,
});

const ordenar = (inventario) => [...inventario].sort((a, b) => (a.ruta < b.ruta ? -1 : 1));

// Una entrega de 23 ficheros, ordenada. Cada producto puede llevar su versión y su contenido.
function entrega([subs, versionSubs], [chatbot, versionChatbot] = [subs, versionSubs]) {
  return ordenar([
    ...bajo(`subs/${versionSubs}`, deSubs(subs)), ...bajo('subs/latest', deSubs(subs)),
    ...bajo(`chatbot/${versionChatbot}`, deChatbot(chatbot)), ...bajo('chatbot/latest', deChatbot(chatbot)),
    ...bajo('widget/v1', deWidget(subs)),
  ]);
}

const UNO = entrega(['uno', 'v1.0.0']);
const DOS = entrega(['dos', 'v2.0.0']);
const DIEZ = entrega(['diez', 'v10.0.0']);
// Se publicó v10.0.0 y después se volvió a v2.0.0: lo servido no es el número mayor.
const historico = () => [UNO, DOS, DIEZ, DOS].reduce((anterior, lote) => fusionar(anterior, lote).inventario);

// ---- Ayudas ----

const cambiando = (inventario, texto, ...rutas) => {
  for (const ruta of rutas) assert.ok(inventario.some((e) => e.ruta === ruta), 'la prueba cambia una ruta que no existe');
  return inventario.map((e) => (rutas.includes(e.ruta) ? { ...e, ...contenido(texto) } : e));
};
const sin = (inventario, prefijo) => inventario.filter((e) => !e.ruta.startsWith(prefijo));

function esperarError(inventario, clase, fallos) {
  try {
    actual(inventario);
  } catch (error) {
    const texto = `${error.message} ${JSON.stringify(error)}`;
    for (const reservado of [MARCA, 'nevent', 'v2.0.0', 'latest', 'locales/', 'max-age', 'sri-hashes']) {
      assert.ok(!texto.includes(reservado), 'el error revela rutas o valores');
    }
    assert.equal(error.clase, clase);
    assert.deepEqual(Object.fromEntries(error.fallos.map((f) => [f.clase, f.n])), fallos);
    return;
  }
  assert.fail(`se esperaba un rechazo en ${clase}`);
}

// ---- Identificación ----

test('identifica por contenido, no por el número mayor', () => {
  const { lote, alias, restos } = actual(historico());
  assert.deepEqual(alias, { subs: 'v2.0.0', chatbot: 'v2.0.0' });
  assert.equal(restos, 2); // los locales de v1.0.0 y v10.0.0
  assert.deepEqual(lote, DOS);
});

test('cada producto puede ir por una versión distinta', () => {
  const mixta = entrega(['uno', 'v1.0.0'], ['diez', 'v10.0.0']);
  const { lote, alias, restos } = actual(fusionar(historico(), mixta).inventario);
  assert.deepEqual(alias, { subs: 'v1.0.0', chatbot: 'v10.0.0' });
  assert.equal(restos, 2);
  assert.deepEqual(lote, mixta);
});

test('histórico con una sola entrega: el lote es todo y no hay restos', () => {
  assert.deepEqual(actual(UNO), { lote: UNO, alias: { subs: 'v1.0.0', chatbot: 'v1.0.0' }, restos: 0 });
});

test('no depende del orden, no cambia el histórico ni comparte objetos', () => {
  const origen = Object.freeze(historico().reverse().map((e) => Object.freeze(e)));
  const copia = structuredClone(origen);
  const resultado = actual(origen);
  assert.deepEqual(resultado, actual(historico()));
  resultado.lote[0].bytes = -1;
  assert.deepEqual(origen, copia);
});

test('histórico grande: 300 versiones por producto', () => {
  const inventario = [...bajo('subs/latest', deSubs('n150')), ...bajo('widget/v1', deWidget('n150'))];
  const latest = new Map(Object.entries(deChatbot('n150')));
  for (let i = 0; i < 300; i++) {
    inventario.push(...bajo(`subs/v1.${i}.0`, deSubs(`n${i}`)), ...bajo(`chatbot/v1.${i}.0`, deChatbot(`n${i}`)));
    latest.set(`locales/es-n${i}.json`, `locale n${i}`);
  }
  inventario.push(...bajo('chatbot/latest', Object.fromEntries(latest)));
  const { lote, alias, restos } = actual(inventario);
  assert.deepEqual(alias, { subs: 'v1.150.0', chatbot: 'v1.150.0' });
  assert.equal(restos, 299);
  assert.deepEqual(lote, entrega(['n150', 'v1.150.0']));
});

// ---- Vuelta atrás ----

test('tras un despliegue, fusionar el lote guardado devuelve lo que se servía', () => {
  const antes = historico();
  const guardado = actual(antes);
  const desplegado = fusionar(antes, entrega(['once', 'v11.0.0'])).inventario;
  assert.equal(actual(desplegado).alias.subs, 'v11.0.0');

  const restaurado = fusionar(desplegado, guardado.lote).inventario;
  const despues = actual(restaurado);
  assert.deepEqual(despues.lote, guardado.lote);
  assert.deepEqual(despues.alias, guardado.alias);
  assert.equal(despues.restos, guardado.restos + 1); // se añade el locale de v11.0.0

  // Todo lo de antes sigue igual; solo quedan de más la versión nueva y su locale.
  const rutas = new Set(antes.map((e) => e.ruta));
  assert.deepEqual(restaurado.filter((e) => rutas.has(e.ruta)), antes);
  assert.equal(restaurado.length, antes.length + 11);
});

// ---- Rechazos de identificación ----

test('ambigüedad: dos versiones con el mismo contenido', () => {
  const gemela = bajo('subs/v2.0.1', deSubs('dos'));
  esperarError([...historico(), ...gemela], 'identificacion', { version_ambigua: 1 });
  const otra = bajo('chatbot/v2.0.1', deChatbot('dos'));
  esperarError([...historico(), ...gemela, ...otra], 'identificacion', { version_ambigua: 2 });
});

test('ausencia: falta la versión servida o no hay ninguna', () => {
  esperarError(sin(historico(), 'subs/v2.0.0/'), 'identificacion', { version_no_identificada: 1 });
  esperarError(sin(sin(historico(), 'subs/v2.0.0/'), 'chatbot/v2.0.0/'), 'identificacion', { version_no_identificada: 2 });
  esperarError(sin(historico(), 'chatbot/v'), 'identificacion', { sin_versiones: 1 });
});

test('manipulación: cualquier diferencia entre latest y la versión', () => {
  const h = historico();
  const casos = [
    cambiando(h, MARCA, 'subs/latest/nevent-subscriptions.js'),
    cambiando(h, MARCA, 'subs/v2.0.0/nevent-subscriptions.umd.cjs'),
    cambiando(h, MARCA, 'subs/latest/nevent-subscriptions.js.map'),
    cambiando(h, MARCA, 'chatbot/latest/locales/es-dos.json'),
    sin(h, 'chatbot/latest/locales/es-dos.json'),
    sin(h, 'subs/latest/nevent-subscriptions.js.map'),
    sin(h, 'subs/v2.0.0/nevent-subscriptions.js.map'),
    [...h, entrada('subs/latest/extra.js', MARCA)],
    [...h, entrada('chatbot/latest/extra.js', MARCA)],
    [...h, entrada('chatbot/v2.0.0/extra.js', MARCA)],
    [...h, entrada('subs/latest/locales/es.json', MARCA)], // solo chatbot acumula locales
    // El mismo tamaño no basta.
    h.map((e) => (e.ruta === 'subs/latest/nevent-subscriptions.js' ? { ...e, sha256: 'ab'.repeat(32) } : e)),
    h.map((e) => (e.ruta === 'subs/latest/nevent-subscriptions.js' ? { ...e, bytes: e.bytes + 1 } : e)),
  ];
  for (const caso of casos) esperarError(caso, 'identificacion', { version_no_identificada: 1 });
});

test('manifiestos distintos: lo dice, pero no lo acepta', () => {
  const h = historico();
  const json = 'subs/latest/sri-hashes.json';
  const txt = 'subs/latest/sri-hashes.txt';
  const solo = { manifiestos_distintos: 1 };
  esperarError(cambiando(h, MARCA, json), 'identificacion', solo);
  esperarError(cambiando(h, MARCA, json, txt), 'identificacion', solo);
  esperarError(sin(h, txt), 'identificacion', solo);
  esperarError(cambiando(h, MARCA, json, 'chatbot/latest/sri-hashes.txt'), 'identificacion', { manifiestos_distintos: 2 });
  // Si además cambia otro fichero, ya no es solo cosa de los manifiestos.
  esperarError(cambiando(h, MARCA, json, 'subs/latest/nevent-subscriptions.js'), 'identificacion', { version_no_identificada: 1 });
});

// ---- Rechazos del inventario ----

test('inventario no válido: lo detienen los controles existentes', () => {
  const h = historico();
  const conRuta = (ruta) => [...h, { ...h[0], ruta }];
  const casos = [
    [undefined, { lista_invalida: 1 }],
    [[], { obligatoria_ausente: 6 }],
    [sin(h, 'widget/v1/loader.js'), { obligatoria_ausente: 1 }],
    [[...h, h[0]], { ruta_duplicada: 1 }],
    [conRuta(`subs/latest/../${MARCA}.js`), { ruta_invalida: 1 }],
    [conRuta(`widget/v2/${MARCA}.js`), { ruta_invalida: 1 }],
    [h.map((e, i) => (i === 0 ? { ...e, sha256: MARCA } : e)), { huella_invalida: 1 }],
    [h.map((e) => (e.ruta === 'widget/v1/loader.js' ? { ...e, cors: '*' } : e)), { cors_divergente: 1 }],
  ];
  for (const [caso, fallos] of casos) esperarError(caso, 'inventario', fallos);
});

test('histórico sin normalizar: pide pasarlo antes por politica', () => {
  const h = historico();
  const generado = h.map((e) => (e.ruta.endsWith('.map') ? { ...e, tipo: 'application/json' } : e));
  esperarError(generado, 'inventario', { no_normalizado: 4 }); // tres versiones y latest
  assert.deepEqual(actual(politica(generado)), actual(h));
  const espacios = h.map((e) => (e.ruta.startsWith('widget/') ? { ...e, cache: 'public,max-age=300' } : e));
  esperarError(espacios, 'inventario', { no_normalizado: 3 });
});
