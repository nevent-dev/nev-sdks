// Pruebas de montar.mjs con ficheros sintéticos en una carpeta temporal propia, que se borra al acabar.
// Uso: node probar-montar.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { montar } from './montar.mjs';
import { generar } from './rutas.mjs';

const HTTPS_SOLO_AQUI = { 'Strict-Transport-Security': 'max-age=10886400' };

const MARCA = 'NO-DEBE-SALIR';
const CONFIG = 'staticwebapp.config.json';
const LOADER = 'widget/v1/loader.js';
const LOCALE = 'chatbot/latest/locales/es.json';
const ANUAL = 'public, max-age=31536000, immutable';
const CORTA = 'public, max-age=300';

// [ruta, tipo, cache, cors, contenido]
const TABLA = [
  ['subs/latest/nevent-subscriptions.js', 'text/javascript', CORTA, '', 'export const a = 1;\n'],
  ['subs/latest/nevent-subscriptions.umd.cjs', 'binary/octet-stream', CORTA, '', 'var a = "ñ";\n'],
  ['subs/v1.2.3/partes/Uno/a.js', 'text/javascript', ANUAL, '', 'export {};\n'],
  ['chatbot/latest/nevent-chatbot.js', 'text/javascript', CORTA, '*', 'export const b = 2;\n'],
  ['chatbot/latest/nevent-chatbot.umd.cjs', 'text/javascript', CORTA, '*', 'var b = 2;\n'],
  ['chatbot/latest/assets/Fuente.woff2', 'font/woff2', CORTA, '*', Buffer.from([0, 255, 10, 13, 0, 128])],
  [LOCALE, 'application/json', ANUAL, '*', '{"hola":"¿Qué tal?"}\n'],
  [LOADER, 'text/javascript', CORTA, '', '(() => {})();\n'],
  ['widget/v1/shell.html', 'text/html', CORTA, '', '<!doctype html>\n'],
  ['widget/v1/vacio.txt', 'text/plain', CORTA, '', ''],
];

// ---- Ayudas ----

const sha256 = (contenido) => createHash('sha256').update(contenido).digest('hex');

function guardar(raiz, ruta, contenido) {
  fs.mkdirSync(dirname(join(raiz, ruta)), { recursive: true });
  fs.writeFileSync(join(raiz, ruta), contenido);
}

function preparar(t) {
  // realpath: en macOS la carpeta temporal cuelga de un enlace.
  const base = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'probar-montar-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const origen = join(base, 'origen');
  const inventario = TABLA.map(([ruta, tipo, cache, cors, texto]) => {
    const contenido = Buffer.from(texto);
    guardar(origen, ruta, contenido);
    return { ruta, bytes: contenido.length, sha256: sha256(contenido), tipo, cache, cors };
  });
  return { base, origen, destino: join(base, 'destino'), inventario };
}

// Árbol completo sin seguir enlaces: ruta => "carpeta", "otro" o la huella, con sus permisos.
function arbol(raiz, carpeta = '', salida = {}) {
  for (const nombre of fs.readdirSync(join(raiz, carpeta))) {
    const ruta = join(carpeta, nombre);
    const estado = fs.lstatSync(join(raiz, ruta));
    const permisos = (estado.mode & 0o777).toString(8);
    let que = 'otro';
    if (estado.isDirectory()) que = 'carpeta';
    if (estado.isFile()) que = sha256(fs.readFileSync(join(raiz, ruta)));
    salida[ruta] = `${que} ${permisos}`;
    if (estado.isDirectory()) arbol(raiz, ruta, salida);
  }
  return salida;
}

function esperarError({ base, inventario, origen, destino }, clase, destinoCreado = false) {
  try {
    montar(inventario, origen, destino);
  } catch (error) {
    const texto = `${error.message} ${JSON.stringify(error)} ${error.stack.split('\n')[0]}`;
    for (const reservado of [base, MARCA, 'nevent', 'loader', 'ENOENT', 'EEXIST']) {
      assert.ok(!texto.includes(reservado), 'el error revela nombres o valores');
    }
    assert.equal(error.cause, undefined);
    assert.equal(error.clase, clase);
    assert.equal(error.destinoCreado, destinoCreado);
    return error;
  }
  return assert.fail(`se esperaba ${clase}`);
}

// Sustituye writeFileSync, también dentro de montar.mjs, mientras dura `accion`.
function conEscritura(falsa, accion) {
  const real = fs.writeFileSync;
  let llamadas = 0;
  fs.writeFileSync = (...args) => falsa(++llamadas, real, ...args);
  syncBuiltinESMExports();
  try {
    return accion();
  } finally {
    fs.writeFileSync = real;
    syncBuiltinESMExports();
  }
}

// ---- Montaje correcto ----

test('monta exactamente lo declarado y la configuración, con permisos privados', (t) => {
  const { origen, destino, inventario } = preparar(t);
  // Lo que sobra en origen no se copia.
  guardar(origen, 'subs/latest/sobrante.js', MARCA);
  guardar(origen, '.oculto', MARCA);
  guardar(origen, CONFIG, MARCA);
  fs.symlinkSync(join(origen, '.oculto'), join(origen, 'subs/latest/enlace.js'));
  const antes = arbol(origen);

  const resultado = montar(inventario, origen, destino);

  const config = fs.readFileSync(join(destino, CONFIG));
  assert.deepEqual(resultado, {
    n: TABLA.length,
    bytes: inventario.reduce((suma, e) => suma + e.bytes, 0),
    sha256Config: sha256(config),
  });
  assert.deepEqual(JSON.parse(config.toString('utf8')), { globalHeaders: HTTPS_SOLO_AQUI, ...generar(inventario) });

  const esperado = { [CONFIG]: `${sha256(config)} 600` };
  for (const { ruta, sha256: huella } of inventario) {
    esperado[ruta] = `${huella} 600`;
    for (let c = dirname(ruta); c !== '.'; c = dirname(c)) esperado[c] = 'carpeta 700';
  }
  assert.deepEqual(arbol(destino), esperado);
  assert.equal(fs.lstatSync(destino).mode & 0o777, 0o700);
  assert.deepEqual(arbol(origen), antes, 'el origen no cambia');
});

test('es reproducible: otro destino y otro orden dan el mismo árbol', (t) => {
  const { base, origen, destino, inventario } = preparar(t);
  const otro = join(base, 'otro');
  const primero = montar(inventario, origen, destino);
  assert.deepEqual(montar([...inventario].reverse(), origen, otro), primero);
  assert.deepEqual(arbol(otro), arbol(destino));
});

test('los permisos son privados aunque la máscara del proceso sea abierta', (t) => {
  const { origen, destino, inventario } = preparar(t);
  const anterior = process.umask(0);
  try {
    montar(inventario, origen, destino);
  } finally {
    process.umask(anterior);
  }
  assert.ok(Object.values(arbol(destino)).every((v) => /^(carpeta 700|[0-9a-f]{64} 600)$/.test(v)));
});

// ---- Errores antes de crear el destino ----

test('inventario rechazado: agrega los fallos y no crea nada', (t) => {
  const caso = preparar(t);
  const { inventario } = caso;
  const rechazar = (malo) => {
    const { fallos } = esperarError({ ...caso, inventario: malo }, 'inventario');
    assert.ok(!fs.existsSync(caso.destino));
    return fallos;
  };
  assert.deepEqual(rechazar(null), [{ clase: 'lista_invalida', n: 1 }]);
  assert.deepEqual(rechazar(inventario.filter((e) => e.ruta !== LOADER)), [{ clase: 'obligatoria_ausente', n: 1 }]);
  for (const ruta of ['../fuera.js', '/subs/latest/a.js', 'subs/latest/../../../a.js', `subs/${MARCA}/a.js`]) {
    assert.deepEqual(rechazar([...inventario, { ...inventario[0], ruta }]), [{ clase: 'ruta_invalida', n: 1 }]);
  }
  assert.deepEqual(rechazar([...inventario, inventario[0]]), [{ clase: 'ruta_duplicada', n: 1 }]);
});

test('carpetas que solo difieren en mayúsculas', (t) => {
  const caso = preparar(t);
  const [modelo] = caso.inventario;
  const inventario = [
    ...caso.inventario,
    { ...modelo, ruta: 'subs/latest/Partes/a.js' },
    { ...modelo, ruta: 'subs/latest/partes/b.js' },
  ];
  esperarError({ ...caso, inventario }, 'carpetas_ambiguas');
  assert.ok(!fs.existsSync(caso.destino));
});

const ORIGENES_MALOS = [
  ['falta un fichero', 'origen_ausente', (loader) => fs.rmSync(loader)],
  ['nombre con otras mayúsculas', 'origen_ausente', (loader) => fs.renameSync(loader, join(dirname(loader), 'Loader.js'))],
  ['otro tamaño', 'origen_tamano', (loader) => fs.appendFileSync(loader, MARCA)],
  ['mismo tamaño y otro contenido', 'origen_huella', (loader) => {
    const contenido = fs.readFileSync(loader);
    contenido[0] ^= 1;
    fs.writeFileSync(loader, contenido);
  }],
  ['una carpeta en lugar del fichero', 'origen_tipo', (loader) => {
    fs.rmSync(loader);
    fs.mkdirSync(loader);
  }],
  ['enlace a un fichero idéntico', 'origen_tipo', (loader, base) => {
    fs.renameSync(loader, join(base, 'fuera.js'));
    fs.symlinkSync(join(base, 'fuera.js'), loader);
  }],
  ['carpeta intermedia enlazada', 'origen_tipo', (loader, base) => {
    fs.renameSync(dirname(loader), join(base, 'fuera'));
    fs.symlinkSync(join(base, 'fuera'), dirname(loader));
  }],
];

for (const [nombre, clase, estropear] of ORIGENES_MALOS) {
  test(`origen: ${nombre}`, (t) => {
    const caso = preparar(t);
    estropear(join(caso.origen, LOADER), caso.base);
    esperarError(caso, clase);
    assert.ok(!fs.existsSync(caso.destino), 'se comprueba todo antes de crear');
  });
}

test('ubicaciones no válidas', (t) => {
  const caso = preparar(t);
  const { base, origen, destino } = caso;
  fs.symlinkSync(origen, join(base, 'enlace-origen'));
  fs.mkdirSync(join(base, 'real'));
  fs.symlinkSync(join(base, 'real'), join(base, 'enlace-padre'));
  const antes = arbol(base);
  const malas = [
    { origen: undefined }, { origen: 'origen' }, { origen: `${origen}/` }, { origen: `${base}/real/../origen` },
    { origen: join(base, MARCA) }, { origen: join(origen, LOADER) }, { origen: join(base, 'enlace-origen') },
    { destino: undefined }, { destino: '' }, { destino: 'destino' }, { destino: `${destino}/` },
    { destino: `${base}/real/../destino` }, { destino: join(base, MARCA, 'destino') },
    { destino: join(base, 'enlace-padre', 'destino') }, { destino: `${destino}\0` },
  ];
  for (const mala of malas) esperarError({ ...caso, ...mala }, 'ubicacion_invalida');
  assert.deepEqual(arbol(base), antes);
});

test('destino existente: ni se usa ni se toca', (t) => {
  const caso = preparar(t);
  const { base, origen } = caso;
  fs.mkdirSync(join(base, 'vacia'));
  guardar(base, 'fichero', MARCA);
  fs.symlinkSync(join(base, 'no-existe'), join(base, 'enlace-roto'));
  const antes = arbol(base);
  for (const destino of [join(base, 'vacia'), join(base, 'fichero'), join(base, 'enlace-roto'), origen]) {
    esperarError({ ...caso, destino }, 'destino_existe');
  }
  assert.deepEqual(arbol(base), antes);
});

test('destino dentro del origen', (t) => {
  const caso = preparar(t);
  const antes = arbol(caso.origen);
  for (const destino of [join(caso.origen, 'destino'), join(caso.origen, 'subs/latest/destino')]) {
    esperarError({ ...caso, destino }, 'cruce_de_carpetas');
  }
  assert.deepEqual(arbol(caso.origen), antes);
});

// ---- Errores con el destino ya creado ----

test('fallo de escritura: conserva lo escrito y no deja configuración', (t) => {
  const caso = preparar(t);
  conEscritura((n, real, ...args) => {
    if (n === 3) throw new Error(MARCA);
    return real(...args);
  }, () => esperarError(caso, 'destino_escritura', true));
  const ficheros = Object.entries(arbol(caso.destino)).filter(([, v]) => !v.startsWith('carpeta'));
  assert.equal(ficheros.length, 2);
  assert.ok(ficheros.every(([, v]) => v.endsWith(' 600')));
  // Repetir sobre el mismo destino no lo aprovecha ni lo limpia.
  esperarError(caso, 'destino_existe');
});

const ULTIMA = TABLA.length + 1; // la configuración
const ALTERACIONES = [
  ['contenido alterado', 'destino_huella', (n, real, ruta, contenido, opciones) => {
    const copia = Buffer.from(contenido);
    if (n === 1) copia[0] ^= 1;
    real(ruta, copia, opciones);
  }],
  ['contenido cortado', 'destino_tamano', (n, real, ruta, contenido, opciones) =>
    real(ruta, n === ULTIMA ? contenido.subarray(1) : contenido, opciones)],
  ['fichero de más', 'destino_distinto', (n, real, ruta, contenido, opciones) => {
    real(ruta, contenido, opciones);
    if (n === ULTIMA) real(`${ruta}.${MARCA}`, '', opciones);
  }],
  ['fichero de menos', 'destino_distinto', (n, real, ...args) => {
    if (n !== 2) real(...args);
  }],
  ['enlace en lugar de fichero', 'destino_tipo', (n, real, ruta, ...resto) => {
    if (n === 2) fs.symlinkSync(MARCA, ruta);
    else real(ruta, ...resto);
  }],
  ['permisos abiertos', 'destino_permisos', (n, real, ruta, ...resto) => {
    real(ruta, ...resto);
    if (n === 1) fs.chmodSync(ruta, 0o644);
  }],
  ['carpeta con permisos abiertos', 'destino_permisos', (n, real, ruta, ...resto) => {
    real(ruta, ...resto);
    if (n === 1) fs.chmodSync(dirname(ruta), 0o755);
  }],
];

for (const [nombre, clase, falsa] of ALTERACIONES) {
  test(`comprobación final: ${nombre}`, (t) => {
    const caso = preparar(t);
    conEscritura(falsa, () => esperarError(caso, clase, true));
    assert.ok(fs.existsSync(caso.destino), 'no se borra');
  });
}

test('origen que cambia durante la copia', (t) => {
  const caso = preparar(t);
  const ultimo = join(caso.origen, 'widget/v1/shell.html');
  conEscritura((n, real, ...args) => {
    if (n === 1) real(ultimo, '<!DOCTYPE html>\n'); // mismo tamaño
    return real(...args);
  }, () => esperarError(caso, 'origen_huella', true));
  assert.ok(!fs.existsSync(join(caso.destino, 'widget/v1/shell.html')));
  assert.ok(!fs.existsSync(join(caso.destino, CONFIG)));
});
