// Pruebas de repetida.mjs con carpetas sintéticas en memoria. Sin red ni disco.
// Uso: node probar-repetida.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { fusionar } from './fusionar.mjs';
import { reutilizar } from './repetida.mjs';

const LUNES = '2026-12-28T09:00:00.000Z';
const MARTES = '2026-12-29T10:11:12.345Z';
const MARCA = 'NO-DEBE-SALIR';
const TIPOS = { js: 'text/javascript', cjs: 'binary/octet-stream', json: 'application/json', txt: 'text/plain', html: 'text/html' };

// ---- Sintéticos: una carpeta es un Map de ruta a Buffer ----

const sriJson = (nombre, fecha) =>
  `${JSON.stringify({ files: { 'a.js': `sha384-${nombre}`, 'b.cjs': `sha384-b-${nombre}` }, generated: fecha }, null, 2)}\n`;
const sriTxt = (nombre, fecha) =>
  `# SRI Hashes for ${nombre}\n# Generated: ${fecha}\n\na.js sha384-${nombre}\nb.cjs sha384-b-${nombre}\n`;

function entrega(nombre, version, fecha) {
  const producto = (biblioteca) => ({
    [`nevent-${biblioteca}.js`]: `${biblioteca} ${nombre}`,
    [`nevent-${biblioteca}.umd.cjs`]: `${biblioteca} umd ${nombre}`,
    'sri-hashes.json': sriJson(`${biblioteca}-${nombre}`, fecha),
    'sri-hashes.txt': sriTxt(`${biblioteca}-${nombre}`, fecha),
  });
  const chatbot = { ...producto('chatbot'), [`locales/es-${nombre}.json`]: `{"n":"${nombre}"}` };
  const carpetas = {
    [`subs/${version}`]: producto('subscriptions'),
    'subs/latest': producto('subscriptions'),
    [`chatbot/${version}`]: chatbot,
    'chatbot/latest': chatbot,
    'widget/v1': { 'loader.js': `loader ${nombre}`, 'shell.html': `shell ${nombre}` },
  };
  return new Map(Object.entries(carpetas).flatMap(([carpeta, ficheros]) =>
    Object.entries(ficheros).map(([relativa, texto]) => [`${carpeta}/${relativa}`, Buffer.from(texto)])));
}

const resumen = (contenido) => ({
  bytes: contenido.length,
  sha256: createHash('sha256').update(contenido).digest('hex'),
});

function inventariar(carpeta) {
  return [...carpeta].map(([ruta, contenido]) => {
    const corta = /^((subs|chatbot)\/latest|widget\/v1)\//.test(ruta) && !ruta.startsWith('chatbot/latest/locales/');
    return {
      ruta,
      ...resumen(contenido),
      tipo: TIPOS[ruta.split('.').at(-1)],
      cache: corta ? 'public, max-age=300' : 'public, max-age=31536000, immutable',
      cors: ruta.startsWith('chatbot/') ? '*' : '',
    };
  });
}

// Lo publicado: v1.0.0 y después v2.0.0, las dos compiladas en lunes.
const UNO = entrega('uno', 'v1.0.0', LUNES);
const DOS = entrega('dos', 'v2.0.0', LUNES);
const PUBLICADO = new Map([
  ...[...UNO].filter(([ruta]) => /^(subs|chatbot)\/v|^chatbot\/latest\/locales\//.test(ruta)),
  ...DOS,
]);

// ---- Ayudas ----

function lector(carpeta) {
  const leidas = [];
  const leer = (ruta) => {
    leidas.push(ruta);
    return carpeta.get(ruta);
  };
  return Object.assign(leer, { leidas });
}

function correr(lote, publicado = PUBLICADO) {
  const [leerAnterior, leerLote] = [lector(publicado), lector(lote)];
  const congelar = (inventario) => Object.freeze(inventario.map(Object.freeze));
  const anterior = congelar(inventariar(publicado));
  const original = congelar(inventariar(lote));
  return { ...reutilizar(anterior, original, leerAnterior, leerLote), anterior, original, leerAnterior, leerLote };
}

function esperarError(accion, clase) {
  try {
    accion();
  } catch (error) {
    const texto = `${error.message} ${JSON.stringify(error)}`;
    for (const reservado of [MARCA, 'nevent', 'sri-hashes', 'v1.0.0', 'sha384', '2026']) {
      assert.ok(!texto.includes(reservado), 'el error revela rutas o valores');
    }
    assert.equal(error.cause, undefined);
    assert.equal(error.clase, clase);
    return;
  }
  assert.fail(`se esperaba ${clase}`);
}

// Cambia un manifiesto de subs igual en la versión y en latest, como haría una compilación.
function conManifiesto(nombre, cambiar, version = 'v2.0.0', lote = entrega('dos', 'v2.0.0', MARTES)) {
  for (const carpeta of [`subs/${version}`, 'subs/latest']) {
    const ruta = `${carpeta}/${nombre}`;
    lote.set(ruta, Buffer.from(cambiar(lote.get(ruta).toString('utf8'))));
  }
  return lote;
}

// ---- Casos correctos ----

test('versión nueva: devuelve una copia igual, sin leer nada', () => {
  const r = correr(entrega('tres', 'v3.0.0', MARTES));
  assert.deepEqual(r.copias, []);
  assert.deepEqual(r.lote, r.original);
  assert.notEqual(r.lote[0], r.original[0]);
  assert.deepEqual([...r.leerAnterior.leidas, ...r.leerLote.leidas], []);
});

test('versión repetida con los mismos manifiestos: no hay nada que copiar', () => {
  const r = correr(entrega('dos', 'v2.0.0', LUNES));
  assert.deepEqual(r.copias, []);
  assert.deepEqual(r.lote, r.original);
  assert.deepEqual([...r.leerAnterior.leidas, ...r.leerLote.leidas], []);
});

test('versión repetida con otra fecha: recupera los manifiestos publicados', () => {
  const r = correr(entrega('dos', 'v2.0.0', MARTES));
  const esperadas = [];
  for (const producto of ['subs', 'chatbot']) {
    for (const nombre of ['sri-hashes.json', 'sri-hashes.txt']) {
      const desde = `${producto}/v2.0.0/${nombre}`;
      for (const hasta of [desde, `${producto}/latest/${nombre}`]) {
        esperadas.push({ desde, hasta, ...resumen(PUBLICADO.get(desde)) });
      }
    }
  }
  assert.deepEqual(r.copias, esperadas);
  // Solo cambian bytes y huella de esas ocho rutas; el orden y el resto siguen igual.
  const porRuta = new Map(esperadas.map(({ hasta, bytes, sha256 }) => [hasta, { bytes, sha256 }]));
  assert.deepEqual(r.lote, r.original.map((e) => ({ ...e, ...porRuta.get(e.ruta) })));
  assert.deepEqual(r.lote, inventariar(DOS));
});

test('un producto repite versión y el otro estrena', () => {
  const nueva = entrega('tres', 'v3.0.0', MARTES);
  const lote = new Map([
    ...[...entrega('dos', 'v2.0.0', MARTES)].filter(([ruta]) => ruta.startsWith('subs/')),
    ...[...nueva].filter(([ruta]) => !ruta.startsWith('subs/')),
  ]);
  const { copias } = correr(lote);
  assert.equal(copias.length, 4);
  assert.ok(copias.every((c) => c.desde.startsWith('subs/v2.0.0/')));
});

test('reversión: con las copias, los ficheros son los del inventario fusionado', () => {
  const lote = entrega('uno', 'v1.0.0', MARTES);
  const r = correr(lote);
  assert.equal(r.copias.length, 8);
  assert.ok(r.copias.every((c) => c.desde.includes('/v1.0.0/')), 'no salen del latest publicado');

  const { inventario } = fusionar(r.anterior, r.lote);
  assert.deepEqual(inventario, fusionar(r.anterior, r.original).inventario);

  // Carpeta nueva: lo publicado, encima el lote y al final las copias.
  const nueva = new Map([...PUBLICADO, ...lote]);
  const erroneas = () => inventario.filter((e) => {
    const { bytes, sha256 } = resumen(nueva.get(e.ruta));
    return bytes !== e.bytes || sha256 !== e.sha256;
  }).length;
  assert.equal(erroneas(), 8, 'sin las copias quedarían ocho ficheros equivocados');
  for (const { desde, hasta, bytes, sha256 } of r.copias) {
    assert.deepEqual(resumen(PUBLICADO.get(desde)), { bytes, sha256 });
    nueva.set(hasta, PUBLICADO.get(desde));
  }
  assert.equal(erroneas(), 0);
});

// ---- Manifiestos que no se aceptan ----

const CAMBIOS_JSON = [
  ['otra huella', 'manifiesto_cambiado', (t) => t.replace('sha384-b-', 'sha384-c-')],
  ['un fichero más', 'manifiesto_cambiado', (t) => t.replace('"a.js"', `"${MARCA}": "x",\n    "a.js"`)],
  ['otro formato', 'manifiesto_cambiado', (t) => JSON.stringify(JSON.parse(t))],
  ['una línea en blanco más', 'manifiesto_cambiado', (t) => `${t}\n`],
  ['claves en otro orden', 'manifiesto_cambiado', (t) => {
    const { files, generated } = JSON.parse(t);
    return `${JSON.stringify({ generated, files }, null, 2)}\n`;
  }],
  ['clave repetida', 'manifiesto_cambiado', (t) => t.replace('"generated"', '"generated": "x",\n  "generated"')],
  ['una clave más', 'manifiesto_no_valido', (t) => t.replace('"generated"', `"nota": "${MARCA}",\n  "generated"`)],
  ['texto detrás', 'manifiesto_no_valido', (t) => `${t}${MARCA}`],
  ['fecha repetida en otro sitio', 'manifiesto_no_valido', (t) => t.replace('sha384-b-', MARTES)],
  // \u0032 acaba en 2: la fecha completa sigue en el texto y lo que cambia es lo que la rodea.
  ['fecha con el primer 2 escapado', 'manifiesto_cambiado', (t) => t.replace(MARTES, `\\u0032${MARTES.slice(1)}`)],
  // Con la Z escapada, la fecha ya no aparece literal en el texto.
  ['fecha con la Z final escapada', 'manifiesto_no_valido', (t) => t.replace(MARTES, `${MARTES.slice(0, -1)}\\u005a`)],
  ['fecha sin milisegundos', 'manifiesto_no_valido', (t) => t.replace('.345Z', 'Z')],
  ['fecha con desfase', 'manifiesto_no_valido', (t) => t.replace('345Z', '345+00:00')],
  ['fecha imposible', 'manifiesto_no_valido', (t) => t.replace('2026-12-29', '2026-02-30')],
  ['fecha numérica', 'manifiesto_no_valido', (t) => t.replace(`"${MARTES}"`, '1')],
  ['sin ficheros', 'manifiesto_no_valido', () => JSON.stringify({ files: {}, generated: MARTES })],
  ['ficheros en lista', 'manifiesto_no_valido', () => JSON.stringify({ files: ['a'], generated: MARTES })],
  ['lista', 'manifiesto_no_valido', () => '[]'],
  ['nulo', 'manifiesto_no_valido', () => 'null'],
  ['vacío', 'manifiesto_no_valido', () => ''],
  ['con BOM', 'manifiesto_no_valido', (t) => `\ufeff${t}`],
  ['solo cambia la fecha del JSON', 'fechas_distintas', (t) => t.replace(MARTES, '2026-12-29T10:11:12.346Z')],
];
const CAMBIOS_TXT = [
  ['otra huella', 'manifiesto_cambiado', (t) => t.replace('sha384-b-', 'sha384-c-')],
  ['otra cabecera', 'manifiesto_cambiado', (t) => t.replace('Hashes for ', `Hashes for ${MARCA} `)],
  ['una línea más', 'manifiesto_cambiado', (t) => `${t}${MARCA}\n`],
  ['sin salto final', 'manifiesto_cambiado', (t) => t.trimEnd()],
  ['texto tras la fecha', 'manifiesto_no_valido', (t) => t.replace(MARTES, `${MARTES} ${MARCA}`)],
  ['más espacios antes de la fecha', 'manifiesto_no_valido', (t) => t.replace('Generated: ', 'Generated:  ')],
  ['fecha en otra línea', 'manifiesto_no_valido', (t) => t.replace('\n# Generated', '\n\n# Generated')],
  ['saltos de Windows', 'manifiesto_no_valido', (t) => t.replaceAll('\n', '\r\n')],
  ['otro tipo de cabecera', 'manifiesto_no_valido', (t) => t.replace('# SRI', '#  SRI')],
  ['solo la cabecera', 'manifiesto_no_valido', (t) => t.split('\n').slice(0, 2).join('\n')],
  ['vacío', 'manifiesto_no_valido', () => ''],
  ['con BOM', 'manifiesto_no_valido', (t) => `\ufeff${t}`],
  ['otra fecha que el JSON', 'fechas_distintas', (t) => t.replace(MARTES, LUNES)],
];

for (const [nombre, cambios] of [['sri-hashes.json', CAMBIOS_JSON], ['sri-hashes.txt', CAMBIOS_TXT]]) {
  for (const [que, clase, cambiar] of cambios) {
    test(`${nombre}: ${que}`, () => {
      esperarError(() => correr(conManifiesto(nombre, cambiar)), clase);
    });
  }
}

test('manifiesto que no es UTF-8', () => {
  const lote = entrega('dos', 'v2.0.0', MARTES);
  for (const ruta of ['subs/v2.0.0/sri-hashes.txt', 'subs/latest/sri-hashes.txt']) {
    lote.set(ruta, Buffer.concat([lote.get(ruta), Buffer.from([0xff])]));
  }
  esperarError(() => correr(lote), 'manifiesto_no_valido');
});

test('manifiesto publicado con otra forma: tampoco se reutiliza', () => {
  const publicado = new Map(PUBLICADO);
  publicado.set('subs/v2.0.0/sri-hashes.json', Buffer.from('{}'));
  esperarError(() => correr(entrega('dos', 'v2.0.0', MARTES), publicado), 'manifiesto_no_valido');
});

// ---- Versión y alias ----

test('versión con otros cambios: no se reutiliza ni se lee nada', () => {
  const version = ['subs/v2.0.0', 'subs/latest'];
  const cambios = [
    (l, c) => l.set(`${c}/nevent-subscriptions.js`, Buffer.from(MARCA)),
    (l, c) => l.set(`${c}/otro.js`, Buffer.from(MARCA)),
    (l, c) => l.delete(`${c}/nevent-subscriptions.umd.cjs`),
    (l, c) => l.delete(`${c}/sri-hashes.txt`),
  ];
  for (const cambiar of cambios) {
    const lote = entrega('dos', 'v2.0.0', MARTES);
    version.forEach((carpeta) => cambiar(lote, carpeta));
    const noLeer = () => assert.fail('no debe leer');
    esperarError(() => reutilizar(inventariar(PUBLICADO), inventariar(lote), noLeer, noLeer), 'version_cambiada');
  }
});

test('latest distinto de la versión: no se oculta la diferencia', () => {
  for (const relativa of ['sri-hashes.json', 'sri-hashes.txt', 'nevent-subscriptions.js']) {
    const lote = entrega('dos', 'v2.0.0', MARTES);
    lote.set(`subs/latest/${relativa}`, DOS.get(`subs/v2.0.0/${relativa}`).subarray(1));
    esperarError(() => correr(lote), 'alias_distinto');
    lote.delete(`subs/latest/${relativa}`);
    esperarError(() => correr(lote), 'alias_distinto');
  }
});

test('lote con otro número de versiones', () => {
  const dos = new Map([...entrega('dos', 'v2.0.0', MARTES), ...entrega('uno', 'v1.0.0', MARTES)]);
  esperarError(() => correr(dos), 'versiones_inesperadas');
});

// ---- Lecturas ----

test('lo leído debe ser lo inventariado, en los seis ficheros', () => {
  const lote = entrega('dos', 'v2.0.0', MARTES);
  const [anterior, nuevo] = [inventariar(PUBLICADO), inventariar(lote)];
  const alterar = (carpeta, mala, contenido) => (ruta) => (ruta === mala ? contenido(carpeta.get(ruta)) : carpeta.get(ruta));
  const voltear = (b) => {
    const copia = Buffer.from(b);
    copia[0] ^= 1;
    return copia;
  };
  for (const nombre of ['sri-hashes.json', 'sri-hashes.txt']) {
    for (const contenido of [voltear, (b) => b.subarray(1), (b) => Buffer.concat([b, b])]) {
      const delAnterior = alterar(PUBLICADO, `subs/v2.0.0/${nombre}`, contenido);
      esperarError(() => reutilizar(anterior, nuevo, delAnterior, lector(lote)), 'contenido_distinto');
      for (const carpeta of ['subs/v2.0.0', 'subs/latest']) {
        const delLote = alterar(lote, `${carpeta}/${nombre}`, contenido);
        esperarError(() => reutilizar(anterior, nuevo, lector(PUBLICADO), delLote), 'contenido_distinto');
      }
    }
  }
});

test('lectores que fallan o no devuelven un Buffer', () => {
  const lote = entrega('dos', 'v2.0.0', MARTES);
  const [anterior, nuevo] = [inventariar(PUBLICADO), inventariar(lote)];
  const malos = [
    () => { throw new Error(MARCA); },
    () => undefined,
    () => MARCA,
    async () => Buffer.from(MARCA),
    (ruta) => new Uint8Array(lote.get(ruta)),
    null,
  ];
  for (const malo of malos) {
    esperarError(() => reutilizar(anterior, nuevo, malo, lector(lote)), 'lectura_anterior');
    esperarError(() => reutilizar(anterior, nuevo, lector(PUBLICADO), malo), 'lectura_lote');
  }
});

test('tope de 2 MiB: se aplica antes de leer', () => {
  const lote = entrega('dos', 'v2.0.0', MARTES);
  const bytes = 2 * 1024 * 1024 + 1;
  const nuevo = inventariar(lote).map((e) => (/^subs\/.*sri-hashes\.json$/.test(e.ruta) ? { ...e, bytes } : e));
  const leerLote = lector(lote);
  esperarError(() => reutilizar(inventariar(PUBLICADO), nuevo, lector(PUBLICADO), leerLote), 'manifiesto_grande');
  assert.deepEqual(leerLote.leidas, []);
});

test('argumentos inesperados: error sin detalles', () => {
  const lote = inventariar(DOS);
  for (const malo of [undefined, null, 7, [null], [{ ruta: 5 }]]) {
    esperarError(() => reutilizar(malo, lote, () => {}, () => {}), 'inesperado');
    esperarError(() => reutilizar(lote, malo, () => {}, () => {}), 'inesperado');
  }
});
