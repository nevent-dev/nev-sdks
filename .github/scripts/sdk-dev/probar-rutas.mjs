// Pruebas de rutas.mjs con un inventario sintético y un simulador propio de primera coincidencia.
// Sin red ni disco. Uso: node probar-rutas.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { FORMATO, FORMATOS, configurar, generar } from './rutas.mjs';

const ANUAL = 'public, max-age=31536000, immutable';
const CORTA = 'public, max-age=300';
const JS = 'text/javascript';
const JSON_ = 'application/json';
const BINARIO = 'binary/octet-stream';
const MARCA = 'NO-DEBE-SALIR';

// [ruta, tipo en origen, cache, cors, tipo en destino], escrito a mano.
const TABLA = [
  ['subs/latest/nevent-subscriptions.js', 'application/javascript', CORTA, '', JS],
  ['subs/latest/nevent-subscriptions.umd.cjs', BINARIO, CORTA, '', JS],
  ['subs/latest/nevent-subscriptions.js.map', JSON_, CORTA, '', JSON_],
  ['subs/latest/index.d.ts', 'video/mp2t', CORTA, '', 'video/mp2t'],
  ['subs/v1.0.0/nevent-subscriptions.umd.cjs', BINARIO, ANUAL, '', JS],
  ['subs/v1.0.0/nevent-subscriptions.js.map', JSON_, ANUAL, '', JSON_],
  ['subs/v3/estilos/base.css', 'text/css', ANUAL, '', 'text/css'],
  ['chatbot/latest/nevent-chatbot.js', JS, CORTA, '*', JS],
  ['chatbot/latest/nevent-chatbot.umd.cjs', JS, CORTA, '*', JS],
  ['chatbot/latest/assets/Fuente.woff2', 'font/woff2', CORTA, '*', 'font/woff2'],
  ['chatbot/latest/locales/es.json', JSON_, ANUAL, '*', JSON_],
  ['chatbot/latest/locales/en/textos.json', JSON_, ANUAL, '*', JSON_],
  ['chatbot/v1.2.3/nevent-chatbot.js', JS, ANUAL, '*', JS],
  ['chatbot/v1.2.3/locales/es.json', JSON_, ANUAL, '*', JSON_],
  ['chatbot/v2.0.0-beta.1/nevent-chatbot.umd.cjs', BINARIO, ANUAL, '*', JS],
  ['widget/v1/loader.js', JS, CORTA, '', JS],
  ['widget/v1/shell.html', 'text/html', CORTA, '', 'text/html'],
  ['widget/v1/css/widget.css', 'text/css', CORTA, '', 'text/css'],
  ['widget/v1/LICENCIA.txt', 'text/plain', CORTA, '', 'text/plain'],
];

// ---- Ayudas ----

const entrada = (ruta, tipo, cache, cors) => ({ ruta, bytes: 100, sha256: 'ab'.repeat(32), tipo, cache, cors });
const inventario = (...otras) => [...TABLA.map((fila) => entrada(...fila.slice(0, 4))), ...otras];
const cambiando = (ruta, cambios) => {
  assert.ok(TABLA.some(([r]) => r === ruta), 'la prueba cambia una ruta que no existe');
  return inventario().map((e) => (e.ruta === ruta ? { ...e, ...cambios } : e));
};

// Primera coincidencia: exacta, o por prefijo si la ruta acaba en "*".
function simular(config, direccion) {
  for (const { route, headers } of config.routes) {
    const coincide = route.endsWith('*')
      ? direccion.startsWith(route.slice(0, route.length - 1))
      : direccion === route;
    if (coincide) return headers;
  }
  return null;
}

// Clases de fallo de un inventario rechazado, tras comprobar que el error no revela nada.
function fallosDe(malo) {
  try {
    generar(malo);
  } catch (error) {
    assert.ok(Array.isArray(error.fallos), 'error sin fallos agregados');
    const texto = `${error.message} ${JSON.stringify(error.fallos)}`;
    for (const reservado of [MARCA, 'nevent', 'latest', 'max-age', 'text/']) {
      assert.ok(!texto.includes(reservado), 'el error revela rutas o valores');
    }
    for (const fallo of error.fallos) assert.deepEqual(Object.keys(fallo), ['clase', 'n']);
    return Object.fromEntries(error.fallos.map(({ clase, n }) => [clase, n]));
  }
  return assert.fail('se esperaba un rechazo');
}

// ---- Configuración ----

test('configuración completa, escrita a mano', () => {
  const conCors = (cache) => ({ 'Cache-Control': cache, 'Access-Control-Allow-Origin': '*' });
  assert.deepEqual(generar(inventario()), {
    routes: [
      { route: '/chatbot/latest/locales/*', headers: conCors(ANUAL) },
      { route: '/chatbot/latest/*', headers: conCors(CORTA) },
      { route: '/chatbot/*', headers: conCors(ANUAL) },
      { route: '/subs/latest/*', headers: { 'Cache-Control': CORTA } },
      { route: '/subs/*', headers: { 'Cache-Control': ANUAL } },
      { route: '/widget/v1/*', headers: { 'Cache-Control': CORTA } },
    ],
    mimeTypes: {
      '.js': JS,
      '.cjs': JS,
      '.json': JSON_,
      '.html': 'text/html',
      '.css': 'text/css',
      '.map': JSON_,
      '.ts': 'video/mp2t',
      '.txt': 'text/plain',
      '.woff2': 'font/woff2',
    },
  });
});

test('formatos: el 1 es la configuración de siempre y el 2 solo le añade HTTPS para el propio dominio', () => {
  assert.deepEqual([FORMATO, FORMATOS], [2, [1, 2]]);
  const base = generar(inventario());
  // Como texto: el orden de los campos cuenta, porque lo archivado se compara byte a byte.
  assert.equal(JSON.stringify(configurar(inventario(), 1)), JSON.stringify(base));
  const { globalHeaders, ...resto } = configurar(inventario(), 2);
  assert.deepEqual(globalHeaders, { 'Strict-Transport-Security': 'max-age=10886400' });
  assert.equal(JSON.stringify(resto), JSON.stringify(base));
  for (const formato of [undefined, null, 0, 3, '1', '2']) {
    assert.throws(() => configurar(inventario(), formato), { message: 'formato desconocido' });
  }
});

test('simulador: cada fichero recibe su cache, su CORS y su tipo', () => {
  const config = generar(inventario());
  TABLA.forEach(([ruta, , cache, cors, tipo], i) => {
    const esperado = { 'Cache-Control': cache };
    if (cors !== '') esperado['Access-Control-Allow-Origin'] = cors;
    assert.deepEqual(simular(config, `/${ruta}`), esperado, `fila ${i}`);
    assert.equal(config.mimeTypes[ruta.slice(ruta.lastIndexOf('.'))], tipo, `fila ${i}`);
  });
});

test('simulador: el orden importa y todas las reglas se alcanzan', () => {
  const config = generar(inventario());
  const alReves = { ...config, routes: [...config.routes].reverse() };
  const locales = '/chatbot/latest/locales/es.json';
  const latest = '/chatbot/latest/nevent-chatbot.js';
  assert.equal(simular(config, latest)['Cache-Control'], CORTA);
  assert.equal(simular(alReves, latest)['Cache-Control'], ANUAL); // al revés sería un error
  assert.equal(simular(config, locales)['Cache-Control'], ANUAL);
  const usadas = new Set(TABLA.map(([ruta]) => simular(config, `/${ruta}`)));
  assert.equal(usadas.size, config.routes.length);
});

test('alcance: nada fuera de los tres prefijos y solo dos cabeceras', () => {
  const config = generar(inventario());
  assert.deepEqual(Object.keys(config), ['routes', 'mimeTypes']);
  for (const direccion of ['/', '/index.html', '/api/x', '/otro/a.js', '/widget/v2/a.js', '/chatbotx/a.js', '/subs']) {
    assert.equal(simular(config, direccion), null);
  }
  assert.equal(new Set(config.routes.map((r) => r.route)).size, config.routes.length);
  for (const regla of config.routes) {
    assert.deepEqual(Object.keys(regla), ['route', 'headers']);
    assert.match(regla.route, /^\/[^*]+\/\*$/);
    const permitidas = regla.route.startsWith('/chatbot/')
      ? ['Cache-Control', 'Access-Control-Allow-Origin']
      : ['Cache-Control'];
    assert.deepEqual(Object.keys(regla.headers), permitidas);
  }
});

test('mimeTypes: solo las extensiones presentes', () => {
  const sinTexto = inventario().filter((e) => !e.ruta.endsWith('.txt'));
  assert.ok(!('.txt' in generar(sinTexto).mimeTypes));
  const conWoff = inventario(entrada('subs/latest/a.woff', 'font/woff', CORTA, ''));
  assert.equal(generar(conWoff).mimeTypes['.woff'], 'font/woff');
});

test('llamadas: no cambia el inventario ni comparte estado', () => {
  const congelado = Object.freeze(inventario().map(Object.freeze));
  const primera = generar(congelado);
  const copia = structuredClone(primera);
  primera.routes[0].headers['Cache-Control'] = 'cambiado';
  primera.routes.pop();
  assert.deepEqual(generar(congelado), copia);
  assert.deepEqual(generar([...congelado].reverse()), copia);
});

// ---- Tolerancias ----

test('cache: tolera espacios alrededor de las comas y publica el valor exacto', () => {
  const referencia = generar(inventario());
  for (const cache of ['public,max-age=300', 'public ,  max-age=300', ' public, max-age=300 ']) {
    assert.deepEqual(generar(cambiando('widget/v1/loader.js', { cache })), referencia);
  }
  const cache = 'public,max-age=31536000,immutable';
  assert.deepEqual(generar(cambiando('subs/v3/estilos/base.css', { cache })), referencia);
});

// ---- Rechazos ----

test('inventario no válido o incompleto: lo detiene cotejar.mjs', () => {
  const loader = 'widget/v1/loader.js';
  const [primera] = inventario();
  assert.deepEqual(fallosDe(undefined), { lista_invalida: 1 });
  assert.deepEqual(fallosDe({}), { lista_invalida: 1 });
  assert.deepEqual(fallosDe([]), { obligatoria_ausente: 6 });
  assert.deepEqual(fallosDe(inventario().filter((e) => e.ruta !== loader)), { obligatoria_ausente: 1 });
  assert.deepEqual(fallosDe(cambiando(loader, { bytes: 0 })), { obligatoria_vacia: 1 });
  assert.deepEqual(fallosDe(inventario(primera)), { ruta_duplicada: 1 });
  assert.deepEqual(fallosDe(inventario({ ...primera, enlace: MARCA })), { entrada_invalida: 1 });
  assert.deepEqual(fallosDe(inventario({ ...primera, ruta: `/${MARCA}.js` })), { ruta_invalida: 1 });
  assert.deepEqual(fallosDe(cambiando(loader, { sha256: MARCA })), { huella_invalida: 1 });
});

test('rutas ocultas o reservadas', () => {
  for (const ruta of ['subs/latest/.vite/manifest.json', 'subs/latest/.oculto.json']) {
    assert.deepEqual(fallosDe(inventario(entrada(ruta, JSON_, CORTA, ''))), { ruta_oculta: 1 });
  }
  for (const nombre of ['staticwebapp.config.json', 'StaticWebApp.config.json']) {
    const mala = entrada(`subs/latest/${nombre}`, JSON_, CORTA, '');
    assert.deepEqual(fallosDe(inventario(mala)), { ruta_reservada: 1 });
  }
});

test('cache divergente', () => {
  const casos = [
    ['chatbot/latest/locales/es.json', CORTA],
    ['chatbot/latest/nevent-chatbot.js', ANUAL],
    ['chatbot/v1.2.3/nevent-chatbot.js', CORTA],
    ['subs/latest/nevent-subscriptions.js', ANUAL],
    ['subs/v1.0.0/nevent-subscriptions.umd.cjs', 'public, max-age=31536000'],
    ['widget/v1/loader.js', 'public, max-age=301'],
    ['widget/v1/loader.js', 'max-age=300, public'],
    ['widget/v1/loader.js', 'public, max-age = 300'],
    ['widget/v1/loader.js', 'public max-age=300'],
    ['widget/v1/loader.js', 'public, max-age=300,'],
    ['widget/v1/loader.js', ''],
    ['widget/v1/loader.js', MARCA],
  ];
  casos.forEach(([ruta, cache], i) => {
    assert.deepEqual(fallosDe(cambiando(ruta, { cache })), { cache_divergente: 1 }, `caso ${i}`);
  });
});

test('CORS divergente: asterisco solo en chatbot', () => {
  const casos = [
    ['chatbot/latest/nevent-chatbot.js', ''],
    ['chatbot/v1.2.3/locales/es.json', `https://${MARCA}.invalid`],
    ['chatbot/latest/locales/es.json', ' *'],
    ['subs/latest/nevent-subscriptions.js', '*'],
    ['subs/v1.0.0/nevent-subscriptions.umd.cjs', '*'],
    ['widget/v1/shell.html', '*'],
  ];
  casos.forEach(([ruta, cors], i) => {
    assert.deepEqual(fallosDe(cambiando(ruta, { cors })), { cors_divergente: 1 }, `caso ${i}`);
  });
});

test('MIME inesperado', () => {
  const casos = [
    ['widget/v1/loader.js', BINARIO], // la excepción es solo para .cjs
    ['widget/v1/loader.js', 'text/plain'],
    ['chatbot/latest/nevent-chatbot.umd.cjs', 'text/plain'],
    ['chatbot/latest/locales/es.json', BINARIO],
    ['widget/v1/shell.html', 'text/html; charset=utf-8'],
    ['widget/v1/css/widget.css', ''],
    // Extensiones sin tipo fijo: se rechaza lo que no es un MIME o convertiría el fichero en activo.
    ['widget/v1/LICENCIA.txt', 'text/html'],
    ['widget/v1/LICENCIA.txt', 'image/svg+xml'],
    ['widget/v1/LICENCIA.txt', JS],
    ['widget/v1/LICENCIA.txt', 'text/plain; charset=utf-8'],
    ['widget/v1/LICENCIA.txt', MARCA],
    ['widget/v1/LICENCIA.txt', ''],
  ];
  casos.forEach(([ruta, tipo], i) => {
    assert.deepEqual(fallosDe(cambiando(ruta, { tipo })), { mime_inesperado: 1 }, `caso ${i}`);
  });
});

test('MIME discordante: no se elige un tipo entre varios', () => {
  const uno = cambiando('subs/v1.0.0/nevent-subscriptions.js.map', { tipo: BINARIO });
  assert.deepEqual(fallosDe(uno), { mime_discordante: 1 });
  // Si todos coinciden, se conserva el del origen aunque sea binario.
  const todos = inventario().map((e) => (e.ruta.endsWith('.map') ? { ...e, tipo: BINARIO } : e));
  assert.equal(generar(todos).mimeTypes['.map'], BINARIO);
});

test('divergencias: se agregan todas antes de fallar', () => {
  const malo = inventario(entrada(`subs/latest/.${MARCA}.txt`, 'application/octet-stream', CORTA, ''))
    .map((e) => (e.ruta.startsWith('widget/') ? { ...e, cache: 'no-store', cors: '*' } : e));
  assert.deepEqual(fallosDe(malo), {
    ruta_oculta: 1,
    cache_divergente: 4,
    cors_divergente: 4,
    mime_discordante: 1,
  });
});
