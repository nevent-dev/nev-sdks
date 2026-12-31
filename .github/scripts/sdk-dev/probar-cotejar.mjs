// Pruebas de cotejar.mjs con inventarios sintéticos. Sin red, disco ni órdenes externas.
// Uso: node probar-cotejar.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { comparar } from './cotejar.mjs';

const OBLIGATORIAS = [
  'subs/latest/nevent-subscriptions.js',
  'subs/latest/nevent-subscriptions.umd.cjs',
  'chatbot/latest/nevent-chatbot.js',
  'chatbot/latest/nevent-chatbot.umd.cjs',
  'widget/v1/loader.js',
  'widget/v1/shell.html',
];
const OPCIONAL = 'subs/latest/index.d.ts';
const RUTAS = [
  ...OBLIGATORIAS,
  OPCIONAL,
  'subs/latest/nevent-subscriptions.js.map',
  'subs/v1.2.3/nevent-subscriptions.js',
  'chatbot/v2/chunks/Parte_1-a.js',
  'chatbot/v1.0.0-beta.1/assets/fuentes/Icono.woff2',
  'widget/v1/css/main.css',
];
const N = RUTAS.length; // 12

// ---- Ayudas ----

const entrada = (ruta, cambios = {}) => ({
  ruta,
  bytes: 1000 + ruta.length,
  sha256: 'ab'.repeat(32),
  tipo: 'text/javascript',
  cache: 'public, max-age=300',
  cors: '*',
  ...cambios,
});
const inventario = (...otras) => [...RUTAS.map((r) => entrada(r)), ...otras];
const sinRuta = (ruta) => inventario().filter((e) => e.ruta !== ruta);
const cambiando = (ruta, cambios) =>
  inventario().map((e) => (e.ruta === ruta ? { ...e, ...cambios } : e));

function esperar(antes, despues, total, clases, aviso) {
  const resultado = comparar(antes, despues);
  assert.deepEqual(Object.keys(resultado), ['ok', 'total', 'fallos'], aviso);
  assert.deepEqual(Object.fromEntries(resultado.fallos.map(({ clase, n }) => [clase, n])), clases, aviso);
  assert.equal(resultado.total, total, aviso);
  assert.equal(resultado.ok, Object.keys(clases).length === 0, aviso);
}

// ---- Identidad ----

test('inventarios iguales: correcto, también en otro orden', () => {
  esperar(inventario(), inventario(), N, {});
  esperar(inventario(), inventario().reverse(), N, {});
  const congelado = Object.freeze(inventario().map(Object.freeze));
  esperar(congelado, congelado, N, {});
});

test('cabeceras: un contenido distinto no es asunto de esta pieza', () => {
  const otras = inventario().map((e) => ({ ...e, tipo: 'x', cache: '', cors: '' }));
  esperar(inventario(), otras, N, {});
});

test('bytes y huella: cada diferencia en su clase', () => {
  const sha256 = 'cd'.repeat(32);
  esperar(inventario(), cambiando(OPCIONAL, { bytes: 5 }), N, { bytes_distintos: 1 });
  esperar(inventario(), cambiando(OPCIONAL, { sha256 }), N, { huella_distinta: 1 });
  esperar(inventario(), cambiando(OPCIONAL, { bytes: 5, sha256 }), N, { bytes_distintos: 1, huella_distinta: 1 });
  const todos = inventario().map((e) => ({ ...e, sha256 }));
  esperar(inventario(), todos, N, { huella_distinta: N });
});

test('faltantes y extras', () => {
  esperar(inventario(), sinRuta(OPCIONAL), N - 1, { faltante: 1 });
  esperar(sinRuta(OPCIONAL), inventario(), N - 1, { extra: 1 });
  const otraCaja = cambiando(OPCIONAL, { ruta: 'subs/latest/Index.d.ts' });
  esperar(inventario(), otraCaja, N - 1, { faltante: 1, extra: 1 });
});

test('obligatorias: cada una debe estar y tener contenido en los dos lados', () => {
  for (const [i, ruta] of OBLIGATORIAS.entries()) {
    esperar(inventario(), sinRuta(ruta), N - 1, { obligatoria_ausente: 1, faltante: 1 }, `obligatoria ${i}`);
    esperar(sinRuta(ruta), sinRuta(ruta), N - 1, { obligatoria_ausente: 2 }, `obligatoria ${i}`);
    const vacia = cambiando(ruta, { bytes: 0 });
    esperar(vacia, vacia, N, { obligatoria_vacia: 2 }, `obligatoria ${i}`);
  }
  const opcionalVacia = cambiando(OPCIONAL, { bytes: 0 });
  esperar(opcionalVacia, opcionalVacia, N, {});
  esperar([], [], 0, { obligatoria_ausente: 12 });
});

// ---- Rutas ----

test('versiones admitidas: latest, vN y semver con sufijo', () => {
  const versiones = [
    'v0', 'v1', 'v10', 'v1.2.3', 'v0.0.0', 'v1.2.3-beta', 'v1.2.3-rc.1', 'v1.0.0-0', 'v1.0.0-x-y.7z',
  ];
  for (const [i, version] of versiones.entries()) {
    for (const producto of ['subs', 'chatbot']) {
      const nueva = entrada(`${producto}/${version}/a/b/fichero.js`);
      esperar(inventario(nueva), inventario(nueva), N + 1, {}, `versión ${i}`);
    }
  }
});

test('extensiones admitidas', () => {
  for (const extension of ['js', 'cjs', 'json', 'map', 'ts', 'txt', 'css', 'html', 'woff', 'woff2']) {
    const nueva = entrada(`widget/v1/otra/fichero.${extension}`);
    esperar(inventario(nueva), inventario(nueva), N + 1, {}, extension);
  }
});

const RUTAS_MALAS = [
  // Forma, escapes y separadores.
  '', '/', '/subs/latest/a.js', 'subs/latest/', 'subs/latest', 'subs//latest/a.js', 'subs/latest//a.js',
  './subs/latest/a.js', 'subs/latest/./a.js', '../subs/latest/a.js', 'subs/latest/../../a.js',
  'subs/latest/../latest/a.js', 'subs/latest/.../a.js', 'subs/latest/a..b.js', 'subs/latest/..js',
  'subs\\latest\\a.js', 'subs/latest/..\\a.js', 'subs/latest/%2e%2e/a.js', 'subs/latest/%2fa.js',
  // Esquemas, consultas y otros caracteres.
  'https://ejemplo.invalid/subs/latest/a.js', '//ejemplo.invalid/a.js', 'file:///subs/latest/a.js',
  'data:text/javascript,1', 'javascript:1', 'C:/subs/latest/a.js', '~/subs/latest/a.js',
  'subs/latest/a.js?x=1', 'subs/latest/a.js#x', 'subs/latest/a.js:flujo', 'subs/latest/a b.js',
  'subs/latest/a.js ', ' subs/latest/a.js', 'subs/latest/a.js\n', 'subs/latest/a\u0000.js',
  'subs/latest/\u00e1.js', 'subs/latest/\u0430.js', 'subs/latest/a\u200b.js', 'subs/latest/a\uff0fb.js',
  'subs/latest/a@1.js', 'subs/latest/$a.js', 'subs/latest/a*.js',
  // Nombre y extensión.
  'subs/latest/a.js.', 'subs/latest/a./b.js', 'subs/latest/.js', 'subs/latest/a', 'subs/latest/a.',
  'subs/latest/a.exe', 'subs/latest/a.js.exe', 'subs/latest/a.lnk', 'subs/latest/a.JS', 'subs/latest/a.mjs',
  // Prefijos y versiones.
  'a.js', 'otro/latest/a.js', 'Subs/latest/a.js', 'subs/Latest/a.js', 'subs/next/a.js',
  'subs/latest-1/a.js', 'subs/a.js', 'widget/latest/a.js', 'widget/v2/a.js', 'widget/v1.0.0/a.js',
  'subs/v/a.js', 'subs/V1/a.js', 'subs/1.2.3/a.js', 'subs/v1.2/a.js', 'subs/v01/a.js', 'subs/v1.02.3/a.js',
  'subs/v1.2.3.4/a.js', 'subs/v1.2.3-/a.js', 'subs/v1.2.3-01/a.js', 'subs/v1.2.3_b/a.js',
  'subs/v1-beta/a.js', 'subs/v1.2.3+1/a.js', '__proto__/latest/a.js', 'constructor/v1/a.js',
  `subs/latest/${'a'.repeat(1100)}.js`,
  // Otros tipos.
  null, undefined, 7, {}, ['subs/latest/a.js'],
];

test('rutas no admitidas: fallan aunque estén en los dos lados', () => {
  RUTAS_MALAS.forEach((ruta, i) => {
    const mala = { ...entrada('x'), ruta };
    esperar(inventario(mala), inventario(mala), N, { ruta_invalida: 2 }, `ruta ${i}`);
    esperar(inventario(), inventario(mala), N, { ruta_invalida: 1 }, `ruta ${i}`);
  });
});

test('duplicados: no se elige ninguno de los dos', () => {
  const igual = entrada(OPCIONAL);
  const distinta = entrada(OPCIONAL, { bytes: 9 });
  for (const repetida of [igual, distinta]) {
    esperar(inventario(), inventario(repetida), N - 1, { ruta_duplicada: 1 });
    esperar(inventario(repetida), inventario(), N - 1, { ruta_duplicada: 1 });
  }
  esperar(inventario(), inventario(igual, igual), N - 1, { ruta_duplicada: 2 });
});

test('alias: rutas que chocan sin mayúsculas o usan un fichero como carpeta', () => {
  for (const ruta of ['subs/latest/NEVENT-subscriptions.js', 'widget/v1/loader.js/otro.js', 'widget/v1/LOADER.js/otro.js']) {
    const alias = entrada(ruta);
    esperar(inventario(alias), inventario(alias), N + 1, { ruta_ambigua: 2 });
  }
  // El mismo nombre en dos versiones no es un alias.
  const otraVersion = entrada('subs/v1.2.4/nevent-subscriptions.js');
  esperar(inventario(otraVersion), inventario(otraVersion), N + 1, {});
});

// ---- Entradas incompletas o inesperadas ----

test('listas que no lo son', () => {
  for (const mala of [undefined, null, {}, 'texto', 7, new Set(), { length: 0 }]) {
    esperar(mala, inventario(), 0, { lista_invalida: 1 });
    esperar(inventario(), mala, 0, { lista_invalida: 1 });
    esperar(mala, mala, 0, { lista_invalida: 2 });
  }
  assert.equal(comparar().ok, false);
});

test('entradas con otra forma', () => {
  const buena = entrada('subs/latest/otra.js');
  const sin = (campo) => Object.fromEntries(Object.entries(buena).filter(([k]) => k !== campo));
  class Fichero { constructor() { Object.assign(this, buena); } }
  const conAccesor = Object.defineProperty(sin('ruta'), 'ruta', {
    enumerable: true, get() { throw new Error('no debe ejecutarse'); },
  });
  const malas = [
    null, undefined, 7, 'texto', [], {}, () => {},
    ...Object.keys(buena).map(sin),
    { ...buena, enlace: 'subs/latest/a.js' },
    { ...sin('cors'), CORS: '' },
    { ...buena, [Symbol('extra')]: 1 },
    { ...buena, tipo: null }, { ...buena, cache: undefined }, { ...buena, cors: false },
    Object.create(buena), new Fichero(), conAccesor,
  ];
  malas.forEach((mala, i) => {
    esperar(inventario(), inventario(mala), N, { entrada_invalida: 1 }, `entrada ${i}`);
  });
  const conHueco = inventario();
  conHueco.length += 1;
  esperar(inventario(), conHueco, N, { entrada_invalida: 1 });
});

test('bytes y huellas no válidos: la ruta no se compara ni cuenta como faltante', () => {
  for (const [i, bytes] of [-1, 1.5, '10', NaN, Infinity, null, undefined, 2 ** 53, 10n].entries()) {
    esperar(inventario(), cambiando(OPCIONAL, { bytes }), N - 1, { bytes_invalidos: 1 }, `bytes ${i}`);
  }
  const huellas = ['', 'AB'.repeat(32), 'a'.repeat(63), 'a'.repeat(65), `${'a'.repeat(64)}\n`, 'g'.repeat(64), null, 7];
  for (const [i, sha256] of huellas.entries()) {
    esperar(inventario(), cambiando(OPCIONAL, { sha256 }), N - 1, { huella_invalida: 1 }, `huella ${i}`);
  }
});

test('objetos hostiles: cierra en fallo sin lanzar', () => {
  const hostil = new Proxy({}, { getPrototypeOf() { throw new Error('NO-DEBE-SALIR'); } });
  esperar(inventario(), inventario(hostil), 0, { entrada_invalida: 1 });
});

// ---- Salida ----

test('salida: clases en orden fijo y sin nombres ni valores', () => {
  const marca = 'NO-DEBE-SALIR';
  const despues = [
    ...cambiando(OPCIONAL, { bytes: 424242, sha256: 'ef'.repeat(32) }).slice(1),
    entrada(`subs/latest/${marca}.js`),
    entrada(`${marca}/a.js`),
    { [marca]: marca },
  ];
  const resultado = comparar(inventario(), despues);
  assert.deepEqual(resultado, {
    ok: false,
    total: N - 1,
    fallos: [
      { clase: 'entrada_invalida', n: 1 },
      { clase: 'ruta_invalida', n: 1 },
      { clase: 'obligatoria_ausente', n: 1 },
      { clase: 'faltante', n: 1 },
      { clase: 'extra', n: 1 },
      { clase: 'bytes_distintos', n: 1 },
      { clase: 'huella_distinta', n: 1 },
    ],
  });
  const texto = JSON.stringify(resultado);
  for (const reservado of [marca, 'nevent', 'latest', '424242', 'efef']) {
    assert.ok(!texto.includes(reservado));
  }
});
