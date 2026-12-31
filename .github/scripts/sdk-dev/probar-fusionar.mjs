// Pruebas de fusionar.mjs con inventarios sintéticos. Sin red ni disco.
// Uso: node probar-fusionar.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { fusionar } from './fusionar.mjs';

const ANUAL = 'public, max-age=31536000, immutable';
const CORTA = 'public, max-age=300';
const MARCA = 'NO-DEBE-SALIR';
const TIPOS = {
  js: 'text/javascript', cjs: 'binary/octet-stream', json: 'application/json',
  map: 'application/json', txt: 'text/plain', html: 'text/html', css: 'text/css',
};

// ---- Sintéticos ----

const contenido = (texto) => ({
  bytes: Buffer.byteLength(texto),
  sha256: createHash('sha256').update(texto).digest('hex'),
});

// Reglas de caché y CORS escritas aparte de rutas.mjs.
function entrada(ruta, texto) {
  const corta = /^(subs\/latest|chatbot\/latest|widget\/v1)\//.test(ruta) && !ruta.startsWith('chatbot/latest/locales/');
  return {
    ruta,
    ...contenido(texto),
    tipo: TIPOS[ruta.split('.').at(-1)],
    cache: corta ? CORTA : ANUAL,
    cors: ruta.startsWith('chatbot/') ? '*' : '',
  };
}

// Una entrega completa de 25 ficheros: 5 de subs y 6 de chatbot, por duplicado, y 3 de widget.
function entrega(nombre, version, fecha = 'lunes') {
  const subs = {
    'nevent-subscriptions.js': `subs ${nombre}`,
    'nevent-subscriptions.umd.cjs': `subs umd ${nombre}`,
    'nevent-subscriptions.js.map': `subs map ${nombre}`,
    'sri-hashes.json': `subs sri json ${nombre} ${fecha}`,
    'sri-hashes.txt': `subs sri txt ${nombre} ${fecha}`,
  };
  const chatbot = {
    'nevent-chatbot.js': `chatbot ${nombre}`,
    'nevent-chatbot.umd.cjs': `chatbot umd ${nombre}`,
    'partes/a.js': `chatbot parte ${nombre}`,
    'sri-hashes.json': `chatbot sri json ${nombre} ${fecha}`,
    'sri-hashes.txt': `chatbot sri txt ${nombre} ${fecha}`,
    [`locales/es-${nombre}.json`]: `locale ${nombre}`,
  };
  const widget = {
    'loader.js': `loader ${nombre}`,
    'shell.html': `shell ${nombre}`,
    [`css/${nombre}.css`]: `css ${nombre}`,
  };
  const bajo = (carpeta, ficheros) =>
    Object.entries(ficheros).map(([relativa, texto]) => entrada(`${carpeta}/${relativa}`, texto));
  return [
    ...bajo(`subs/${version}`, subs), ...bajo('subs/latest', subs),
    ...bajo(`chatbot/${version}`, chatbot), ...bajo('chatbot/latest', chatbot),
    ...bajo('widget/v1', widget),
  ];
}

const UNO = entrega('uno', 'v1.0.0');
const DOS = entrega('dos', 'v2.0.0');
const publicadas = () => fusionar(UNO, DOS).inventario;

// ---- Ayudas ----

const buscar = (inventario, ruta) => inventario.find((e) => e.ruta === ruta);
const bajo = (inventario, prefijo) => inventario.filter((e) => e.ruta.startsWith(prefijo));
const sin = (inventario, ...rutas) => inventario.filter((e) => !rutas.includes(e.ruta));
const relativas = (inventario, prefijo) =>
  bajo(inventario, prefijo).map((e) => [e.ruta.slice(prefijo.length), e.bytes, e.sha256]).sort();
function cambiando(inventario, texto, ...rutas) {
  for (const ruta of rutas) assert.ok(buscar(inventario, ruta), 'la prueba cambia una ruta que no existe');
  return inventario.map((e) => (rutas.includes(e.ruta) ? { ...e, ...contenido(texto) } : e));
}

function esperarError(anterior, lote, clase, fallos) {
  try {
    fusionar(anterior, lote);
  } catch (error) {
    const texto = `${error.message} ${JSON.stringify(error)}`;
    for (const reservado of [MARCA, 'nevent', 'v1.0.0', 'locales/', 'max-age', 'sri-hashes']) {
      assert.ok(!texto.includes(reservado), 'el error revela rutas o valores');
    }
    assert.equal(error.clase, clase);
    assert.deepEqual(Object.fromEntries(error.fallos.map((f) => [f.clase, f.n])), fallos);
    return;
  }
  assert.fail(`se esperaba un rechazo en ${clase}`);
}

// ---- Fusiones correctas ----

test('versión nueva: conserva lo histórico y sustituye latest y widget', () => {
  const { inventario, ...conteos } = fusionar(UNO, DOS);
  // Se conservan 5 + 6 ficheros de v1.0.0 y un locale.
  assert.deepEqual(conteos, { conservadas: 12, nuevas: 25, retiradas: 13 });
  assert.equal(inventario.length, 37);
  for (const prefijo of ['subs/v1.0.0/', 'chatbot/v1.0.0/', 'chatbot/latest/locales/es-uno']) {
    assert.deepEqual(relativas(inventario, prefijo), relativas(UNO, prefijo));
  }
  for (const prefijo of ['subs/v2.0.0/', 'subs/latest/', 'chatbot/v2.0.0/', 'widget/v1/']) {
    assert.deepEqual(relativas(inventario, prefijo), relativas(DOS, prefijo));
  }
  assert.equal(buscar(inventario, 'widget/v1/css/uno.css'), undefined, 'retira lo antiguo del widget');
});

test('resultado: ordenado, con seis campos y las cabeceras de cada ruta', () => {
  const inventario = publicadas();
  const rutas = inventario.map((e) => e.ruta);
  assert.deepEqual(rutas, [...rutas].sort());
  assert.equal(new Set(rutas).size, rutas.length);
  const originales = new Map([...UNO, ...DOS].map((e) => [e.ruta, e]));
  for (const e of inventario) {
    assert.deepEqual(Object.keys(e), ['ruta', 'bytes', 'sha256', 'tipo', 'cache', 'cors']);
    const { cache, cors, tipo } = originales.get(e.ruta);
    assert.deepEqual([e.cache, e.cors, e.tipo], [cache, cors, tipo]);
  }
});

test('locales huérfanos: siguen en latest entrega tras entrega', () => {
  const { inventario, ...conteos } = fusionar(publicadas(), entrega('tres', 'v3.0.0'));
  assert.deepEqual(
    bajo(inventario, 'chatbot/latest/locales/').map((e) => e.ruta.split('/').at(-1)),
    ['es-dos.json', 'es-tres.json', 'es-uno.json'],
  );
  // Versiones: 11 + 11; locales: 2. Del anterior salen 13.
  assert.deepEqual(conteos, { conservadas: 24, nuevas: 25, retiradas: 13 });
});

test('locales históricos: la entrega puede traerlos si no han cambiado', () => {
  const lote = [...DOS, entrada('chatbot/latest/locales/es-uno.json', 'locale uno')];
  assert.deepEqual(fusionar(UNO, lote), fusionar(UNO, DOS));
});

test('versión repetida: otra fecha en los manifiestos no cambia nada', () => {
  const anterior = publicadas();
  for (const fecha of ['lunes', 'martes', 'miércoles y algo más']) {
    assert.deepEqual(fusionar(anterior, entrega('dos', 'v2.0.0', fecha)), {
      inventario: anterior, conservadas: 37, nuevas: 0, retiradas: 0,
    });
  }
});

test('reversión: latest vuelve a una versión publicada, con sus manifiestos originales', () => {
  const anterior = publicadas();
  const { inventario, ...conteos } = fusionar(anterior, entrega('uno', 'v1.0.0', 'martes'));
  // Cambian 5 de subs, 5 de chatbot y 3 de widget.
  assert.deepEqual(conteos, { conservadas: 24, nuevas: 13, retiradas: 13 });
  for (const prefijo of ['subs/v', 'chatbot/v', 'chatbot/latest/locales/']) {
    assert.deepEqual(bajo(inventario, prefijo), bajo(anterior, prefijo));
  }
  assert.deepEqual(relativas(inventario, 'subs/latest/'), relativas(UNO, 'subs/v1.0.0/'));
  for (const nombre of ['sri-hashes.json', 'sri-hashes.txt']) {
    const latest = buscar(inventario, `chatbot/latest/${nombre}`);
    const original = buscar(UNO, `chatbot/v1.0.0/${nombre}`);
    assert.equal(latest.sha256, original.sha256);
    assert.equal(latest.cache, CORTA);
  }
  assert.deepEqual(relativas(inventario, 'widget/v1/'), relativas(UNO, 'widget/v1/'));
});

test('un producto puede repetir versión mientras el otro estrena', () => {
  const lote = [...bajo(DOS, 'subs/'), ...bajo(UNO, 'chatbot/'), ...bajo(DOS, 'widget/')];
  const { inventario } = fusionar(UNO, lote);
  assert.equal(bajo(inventario, 'subs/v').length, 10);
  assert.deepEqual(bajo(inventario, 'chatbot/').length, 12);
});

test('pureza: ni el orden ni los espacios de caché influyen, y no cambia las entradas', () => {
  const esperado = fusionar(UNO, DOS);
  const congelar = (inventario) => Object.freeze(inventario.map((e) => Object.freeze({ ...e })));
  assert.deepEqual(fusionar(congelar([...UNO].reverse()), congelar([...DOS].reverse())), esperado);
  const apretar = (inventario) => inventario.map((e) => ({ ...e, cache: e.cache.replaceAll(', ', ',') }));
  assert.deepEqual(fusionar(apretar(UNO), apretar(DOS)), esperado);
  esperado.inventario[0].bytes = -1;
  assert.notEqual(fusionar(UNO, DOS).inventario[0].bytes, -1);
});

// ---- Rechazos ----

test('inventarios no válidos: indica cuál de los dos', () => {
  const loader = 'widget/v1/loader.js';
  const estropear = [
    [() => null, { lista_invalida: 1 }],
    [(i) => sin(i, loader), { obligatoria_ausente: 1 }],
    [(i) => [...i, i[0]], { ruta_duplicada: 1 }],
    [(i) => [...i, { ...i[0], ruta: `subs/latest/../${MARCA}.js` }], { ruta_invalida: 1 }],
    [(i) => i.map((e) => (e.ruta === loader ? { ...e, cache: ANUAL } : e)), { cache_divergente: 1 }],
    [(i) => i.map((e) => (e.ruta === loader ? { ...e, cors: '*' } : e)), { cors_divergente: 1 }],
  ];
  for (const [cambio, fallos] of estropear) {
    esperarError(cambio(UNO), DOS, 'anterior', fallos);
    esperarError(UNO, cambio(DOS), 'lote', fallos);
  }
});

test('lote: una sola versión de cada producto', () => {
  const otra = DOS.filter((e) => e.ruta.startsWith('subs/v2.0.0/'))
    .map((e) => ({ ...e, ruta: e.ruta.replace('v2.0.0', 'v2.0.1') }));
  esperarError(UNO, [...DOS, ...otra], 'lote', { versiones_inesperadas: 1 });
  esperarError(UNO, DOS.filter((e) => !e.ruta.startsWith('subs/v')), 'lote', { versiones_inesperadas: 1 });
  esperarError(UNO, DOS.filter((e) => !/^(subs|chatbot)\/v/.test(e.ruta)), 'lote', { versiones_inesperadas: 2 });
});

test('alias: latest debe ser la misma entrega que la versión', () => {
  const distinto = { alias_distinto: 1 };
  esperarError(UNO, cambiando(DOS, MARCA, 'subs/latest/nevent-subscriptions.js'), 'lote', distinto);
  esperarError(UNO, cambiando(DOS, MARCA, 'chatbot/v2.0.0/partes/a.js'), 'lote', distinto);
  esperarError(UNO, cambiando(DOS, MARCA, 'chatbot/latest/sri-hashes.json'), 'lote', distinto);
  const otroTipo = DOS.map((e) =>
    (e.ruta === 'subs/latest/nevent-subscriptions.umd.cjs' ? { ...e, tipo: 'text/javascript' } : e));
  esperarError(UNO, otroTipo, 'lote', distinto);

  esperarError(UNO, sin(DOS, 'subs/latest/nevent-subscriptions.js.map'), 'lote', { alias_faltante: 1 });
  esperarError(UNO, sin(DOS, 'chatbot/latest/locales/es-dos.json'), 'lote', { alias_faltante: 1 });
  esperarError(UNO, sin(DOS, 'subs/v2.0.0/nevent-subscriptions.js.map'), 'lote', { alias_sobrante: 1 });
  // Solo chatbot tiene locales históricos.
  const enSubs = entrada('subs/latest/locales/es.json', 'x');
  esperarError(UNO, [...DOS, enSubs], 'lote', { alias_sobrante: 1 });

  // latest entero de otra versión: 5 ficheros distintos.
  const cruzado = [
    ...DOS.filter((e) => !e.ruta.startsWith('subs/latest/')),
    ...bajo(UNO, 'subs/latest/'),
  ];
  esperarError(UNO, cruzado, 'lote', { alias_distinto: 5 });
});

test('versión publicada: cualquier cambio real exige una versión nueva', () => {
  const repetida = entrega('uno', 'v1.0.0', 'martes');
  for (const relativa of ['nevent-chatbot.js', 'nevent-chatbot.umd.cjs', 'partes/a.js']) {
    const lote = cambiando(repetida, MARCA, `chatbot/v1.0.0/${relativa}`, `chatbot/latest/${relativa}`);
    esperarError(UNO, lote, 'cambios', { version_cambiada: 1 });
  }
  const mapa = 'nevent-subscriptions.js.map';
  esperarError(UNO, cambiando(repetida, MARCA, `subs/v1.0.0/${mapa}`, `subs/latest/${mapa}`), 'cambios', { version_cambiada: 1 });
  for (const relativa of [mapa, 'sri-hashes.txt']) {
    esperarError(UNO, sin(repetida, `subs/v1.0.0/${relativa}`, `subs/latest/${relativa}`), 'cambios', { version_incompleta: 1 });
  }
  const deMas = ['subs/v1.0.0/extra.js', 'subs/latest/extra.js'].map((ruta) => entrada(ruta, MARCA));
  esperarError(UNO, [...repetida, ...deMas], 'cambios', { version_ampliada: 1 });
  // Otra entrega entera bajo un número ya usado: 3 cambian en subs; en chatbot, 3 y el locale.
  esperarError(UNO, entrega('dos', 'v1.0.0'), 'cambios', {
    version_cambiada: 6, version_incompleta: 1, version_ampliada: 1,
  });
});

test('la excepción de los manifiestos solo vale en la raíz de la versión', () => {
  const rutas = ['subs/v1.0.0/partes/sri-hashes.json', 'subs/latest/partes/sri-hashes.json'];
  const anterior = [...UNO, ...rutas.map((r) => entrada(r, 'original'))];
  const lote = [...UNO, ...rutas.map((r) => entrada(r, 'cambiado'))];
  esperarError(anterior, lote, 'cambios', { version_cambiada: 1 });
});

test('locales: los publicados no cambian y los ajenos a la entrega no entran', () => {
  const historico = entrada('chatbot/latest/locales/es-uno.json', MARCA);
  esperarError(UNO, [...DOS, historico], 'cambios', { locale_cambiada: 1 });
  // También si lo cambia una versión nueva.
  const enVersion = entrada('chatbot/v2.0.0/locales/es-uno.json', MARCA);
  esperarError(UNO, [...DOS, historico, enVersion], 'cambios', { locale_cambiada: 1 });
  const ajeno = entrada('chatbot/latest/locales/fr.json', MARCA);
  esperarError(UNO, [...DOS, ajeno], 'cambios', { locale_desconocida: 1 });
});

test('colisiones que solo aparecen al fusionar', () => {
  const renombrar = (inventario, de, a) =>
    inventario.map((e) => ({ ...e, ruta: e.ruta.replace(`subs/${de}/`, `subs/${a}/`) }));
  esperarError(
    renombrar(UNO, 'v1.0.0', 'v1.0.0-rc'), renombrar(DOS, 'v2.0.0', 'v1.0.0-RC'),
    'resultado', { ruta_ambigua: 5 },
  );
  const conLocale = (inventario, version, relativa) => [
    ...inventario,
    entrada(`chatbot/${version}/locales/${relativa}`, 'x'),
    entrada(`chatbot/latest/locales/${relativa}`, 'x'),
  ];
  esperarError(
    conLocale(UNO, 'v1.0.0', 'ES/a.json'), conLocale(DOS, 'v2.0.0', 'es/b.json'),
    'resultado', { carpetas_ambiguas: 1 },
  );
});

test('tipos que discrepan entre lo publicado y la entrega', () => {
  const lote = DOS.map((e) => (e.ruta.endsWith('.map') ? { ...e, tipo: 'binary/octet-stream' } : e));
  esperarError(UNO, lote, 'resultado', { mime_discordante: 1 });
});
