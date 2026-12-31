// Pruebas de entregar.mjs con las piezas reales y compilaciones inventadas, que ya nacen con los nombres y
// manifiestos que exigen las piezas. Todo va en una carpeta temporal propia, que se borra al acabar.
// Uso: node probar-entregar.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { entregar } from './entregar.mjs';
import { inventariar } from './inventariar.mjs';
import { politica } from './politica.mjs';

const CONFIGURACION = 'staticwebapp.config.json';
const PERMANENTE = /^(?:(?:subs|chatbot)\/v\d|chatbot\/latest\/locales\/)/;
const CSS = 'widget/v1/base.css';
// Contenido que revisar() deja en duda, y uno que nunca se puede aprobar. Son relleno.
const INCRUSTADO = `.a { src: url(data:font/woff2;base64,${'A'.repeat(64)}); }\n`;
const CREDENCIAL = `.a { content: "${['wh', 'sec_'].join('')}${'a'.repeat(32)}"; }\n`;

// ---- Compilaciones inventadas: ruta => texto ----

const UNO = { subs: 'v1.0.0', chatbot: 'v2.0.0', texto: 'uno', fecha: '2026-12-01T10:00:00.000Z' };
const DOS = { subs: 'v1.1.0', chatbot: 'v2.1.0', texto: 'dos', fecha: '2026-12-10T10:00:00.000Z' };
const TRES = { subs: 'v1.2.0', chatbot: 'v2.2.0', texto: 'tres', fecha: '2026-12-15T10:00:00.000Z' };
const RECOMPILADA = { ...UNO, fecha: '2026-12-20T10:00:00.000Z' };

const sri = (texto) => `sha384-${createHash('sha384').update(texto).digest('base64')}`;

function conManifiestos(nombre, fecha, ficheros) {
  const files = Object.fromEntries(Object.entries(ficheros)
    .filter(([ruta]) => /\.(?:js|cjs|css)$/.test(ruta))
    .map(([ruta, texto]) => [ruta, sri(texto)]));
  const lineas = Object.entries(files).map(([ruta, huella]) => `${ruta} ${huella}\n`);
  return {
    ...ficheros,
    'sri-hashes.json': `${JSON.stringify({ files, generated: fecha }, null, 2)}\n`,
    'sri-hashes.txt': `# SRI Hashes for ${nombre}\n# Generated: ${fecha}\n\n${lineas.join('')}`,
  };
}

const biblioteca = (nombre, texto) => ({
  [`${nombre}.js`]: `export const saludo = "${texto}";\n`,
  [`${nombre}.umd.cjs`]: `module.exports = { saludo: "${texto}" };\n`,
  [`${nombre}.js.map`]: `{"version":3,"sources":["../src/${texto}.ts"],"names":[],"mappings":""}\n`,
});

function compilar({ subs, chatbot, texto, fecha, programa = texto, css = '.a { color: #333; }\n' }) {
  const deSubs = conManifiestos('nevent-subscriptions', fecha, {
    ...biblioteca('nevent-subscriptions', programa),
    'index.d.ts': 'export declare const saludo: string;\n',
  });
  const deChatbot = conManifiestos('nevent-chatbot', fecha, {
    ...biblioteca('nevent-chatbot', texto),
    [`locales/es-${texto}.js`]: `export default "${texto}";\n`,
    [`locales/es-${texto}.js.map`]: '{"version":3,"sources":[],"names":[],"mappings":""}\n',
  });
  const bajo = (carpeta, ficheros) => Object.entries(ficheros).map(([ruta, dato]) => [`${carpeta}/${ruta}`, dato]);
  return Object.fromEntries([
    ...bajo(`subs/${subs}`, deSubs), ...bajo('subs/latest', deSubs),
    ...bajo(`chatbot/${chatbot}`, deChatbot), ...bajo('chatbot/latest', deChatbot),
    ['widget/v1/loader.js', `void "${texto}";\n`],
    ['widget/v1/shell.html', '<!doctype html>\n<title>Muestra</title>\n'],
    [CSS, css],
  ]);
}

// ---- Disco ----

function guardar(raiz, nombre, ficheros) {
  const carpeta = join(raiz, nombre);
  for (const [ruta, texto] of Object.entries(ficheros)) {
    fs.mkdirSync(dirname(join(carpeta, ruta)), { recursive: true });
    fs.writeFileSync(join(carpeta, ruta), texto, { flag: 'wx' });
  }
  return carpeta;
}

const leerCarpeta = (carpeta) => Object.fromEntries(
  fs.readdirSync(carpeta, { recursive: true })
    .filter((ruta) => fs.lstatSync(join(carpeta, ruta)).isFile())
    .map((ruta) => [ruta, fs.readFileSync(join(carpeta, ruta), 'utf8')]),
);

function sinConfiguracion(carpeta) {
  const { [CONFIGURACION]: configuracion, ...ficheros } = leerCarpeta(carpeta);
  assert.equal(typeof configuracion, 'string', 'falta la configuración');
  return ficheros;
}

// Carpeta temporal con lo publicado: la compilación UNO y lo que se añada.
function preparar(t, extra = {}) {
  // realpath: en macOS la carpeta temporal cuelga de un enlace.
  const raiz = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'probar-entregar-'));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  const carpetaHistorico = guardar(raiz, 'publicado', { ...compilar(UNO), ...extra });
  return { raiz, carpetaHistorico, historico: politica(inventariar(carpetaHistorico)) };
}

const permanentes = (ficheros) =>
  Object.fromEntries(Object.entries(ficheros).filter(([ruta]) => PERMANENTE.test(ruta)));
const iguales = (a, b) => Object.keys(a).filter((ruta) => a[ruta] === b[ruta]).length;
const siguiente = ({ carpeta, inventario }) => ({ historico: inventario, carpetaHistorico: carpeta });

// Exige el rechazo y que no se cree ni cambie ningún fichero. Devuelve el error.
function rechazar(raiz, entrada, esperado) {
  const antes = leerCarpeta(raiz);
  const error = capturar(entrada, esperado);
  assert.deepEqual(leerCarpeta(raiz), antes, 'el rechazo ha escrito en disco');
  return error;
}

function capturar(entrada, esperado) {
  try {
    entregar(entrada);
  } catch (error) {
    const { name, paso, clase, fallos } = error;
    assert.deepEqual({ name, paso, clase, fallos }, { name: 'EntregaDetenida', fallos: [], ...esperado });
    const texto = `${error.message} ${JSON.stringify(error)}`;
    for (const reservado of [tmpdir(), 'nevent', 'widget', 'latest', 'ENOENT']) {
      assert.ok(!texto.includes(reservado), 'el error revela rutas o valores');
    }
    assert.equal(error.cause, undefined);
    return error;
  }
  return assert.fail('se esperaba un rechazo');
}

// ---- Entregas correctas ----

test('versión nueva: conserva lo publicado y devuelve comprobación, totales y carpeta', (t) => {
  const { raiz, ...publicado } = preparar(t);
  const compilacion = guardar(raiz, 'dos', compilar(DOS));
  const [antesPublicado, antesCompilacion] = [publicado.carpetaHistorico, compilacion].map(leerCarpeta);
  const destino = join(raiz, 'entrega');
  const r = entregar({ ...publicado, compilacion, destino });

  const esperado = { ...permanentes(compilar(UNO)), ...compilar(DOS) };
  assert.deepEqual(sinConfiguracion(destino), esperado);
  assert.equal(r.carpeta, destino);
  assert.deepEqual(r.inventario.map(({ ruta }) => ruta), Object.keys(esperado).sort());

  const conservadas = iguales(compilar(UNO), esperado);
  const ficheros = Object.keys(esperado).length;
  assert.equal(ficheros, 44);
  assert.deepEqual(r.totales, {
    ficheros,
    bytes: Object.values(esperado).reduce((suma, texto) => suma + Buffer.byteLength(texto), 0),
    conservadas,
    nuevas: ficheros - conservadas,
    retiradas: 29 - conservadas,
    copias: 0,
    delHistorico: conservadas,
    delLote: ficheros - conservadas,
  });
  assert.equal(r.comprobacion.historico, 29);
  assert.deepEqual(r.comprobacion.integridad, {
    ok: true, total: 44, excluidos: 3, versiones: 6, conManifiesto: 6, verificados: 15, historicos: 2,
    fallos: [], avisos: [],
  });
  assert.deepEqual(r.comprobacion.contenido, { revisados: 44, yaAprobados: [] });
  const configuracion = fs.readFileSync(join(destino, CONFIGURACION));
  assert.equal(r.configuracion, createHash('sha256').update(configuracion).digest('hex'));
  // Las entradas no se tocan.
  assert.deepEqual(leerCarpeta(publicado.carpetaHistorico), antesPublicado);
  assert.deepEqual(leerCarpeta(compilacion), antesCompilacion);
});

test('el resultado sirve de histórico: volver a una versión no pisa sus manifiestos', (t) => {
  const { raiz, ...publicado } = preparar(t);
  const dos = entregar({ ...publicado, compilacion: guardar(raiz, 'dos', compilar(DOS)), destino: join(raiz, 'a') });
  // Una portada añadida aparte en la carpeta publicada no estorba ni se arrastra.
  fs.writeFileSync(join(dos.carpeta, 'index.html'), '');
  const compilacion = guardar(raiz, 'recompilada', compilar(RECOMPILADA));
  const vuelta = entregar({ ...siguiente(dos), compilacion, destino: join(raiz, 'b') });

  assert.equal(vuelta.totales.copias, 8);
  assert.deepEqual(sinConfiguracion(vuelta.carpeta), { ...permanentes(compilar(DOS)), ...compilar(UNO) });
  // `lote` lleva los manifiestos publicados, no los recompilados.
  assert.deepEqual(vuelta.lote, publicado.historico);

  const otra = entregar({ ...siguiente(vuelta), compilacion, destino: join(raiz, 'c') });
  assert.deepEqual(otra.inventario, vuelta.inventario);
  assert.equal(otra.totales.nuevas + otra.totales.retiradas, 0);
});

// ---- Rechazos sin escribir ----

test('misma versión con otro programa', (t) => {
  const { raiz, ...publicado } = preparar(t);
  const compilacion = guardar(raiz, 'alterada', compilar({ ...RECOMPILADA, programa: 'otro' }));
  rechazar(raiz, { ...publicado, compilacion, destino: join(raiz, 'entrega') },
    { paso: 'repeticion', clase: 'version_cambiada' });
});

test('histórico sin política, incompleto o que no coincide con su carpeta', (t) => {
  const { raiz, ...publicado } = preparar(t);
  const entrada = { ...publicado, compilacion: guardar(raiz, 'dos', compilar(DOS)), destino: join(raiz, 'entrega') };
  const antiguo = publicado.historico.map((e) =>
    (e.ruta.endsWith('.map') ? { ...e, tipo: 'application/json' } : e));
  rechazar(raiz, { ...entrada, historico: antiguo }, { paso: 'historico', clase: 'sin_politica' });
  rechazar(raiz, { ...entrada, historico: publicado.historico.filter(({ ruta }) => ruta !== 'widget/v1/loader.js') },
    { paso: 'historico', clase: 'no_valido', fallos: [{ clase: 'obligatoria_ausente', n: 1 }] });
  rechazar(raiz, { ...entrada, carpetaHistorico: join(raiz, 'no-existe') },
    { paso: 'historico', clase: 'sin_verificar', fallos: [{ clase: 'sin_verificar', n: 29 }] });

  // Un fichero que la entrega iba a sustituir también se comprueba. Mismo tamaño, otros bytes.
  const loader = join(publicado.carpetaHistorico, 'widget/v1/loader.js');
  fs.writeFileSync(loader, fs.readFileSync(loader, 'utf8').replace('uno', 'UNO'));
  const uno = { paso: 'historico', clase: 'sin_verificar', fallos: [{ clase: 'sin_verificar', n: 1 }] };
  rechazar(raiz, entrada, uno);
  fs.rmSync(loader);
  rechazar(raiz, entrada, uno);
});

test('compilación con dos versiones o incompleta', (t) => {
  const { raiz, ...publicado } = preparar(t);
  const destino = join(raiz, 'entrega');
  const doble = guardar(raiz, 'doble', { ...permanentes(compilar(UNO)), ...compilar(DOS) });
  rechazar(raiz, { ...publicado, compilacion: doble, destino },
    { paso: 'compilacion', clase: 'lote_no_valido', fallos: [{ clase: 'versiones_inesperadas', n: 2 }] });
  const { 'widget/v1/shell.html': _, ...sinShell } = compilar(DOS);
  rechazar(raiz, { ...publicado, compilacion: guardar(raiz, 'incompleta', sinShell), destino },
    { paso: 'compilacion', clase: 'lote_no_valido', fallos: [{ clase: 'obligatoria_ausente', n: 1 }] });
});

test('destino ocupado, relativo o dentro de una entrada', (t) => {
  const { raiz, ...publicado } = preparar(t);
  const compilacion = guardar(raiz, 'dos', compilar(DOS));
  const ocupado = guardar(raiz, 'ocupado', { 'ajeno.txt': 'ajeno' });
  guardar(raiz, 'libre-intermedio', { 'ajeno.txt': 'ajeno' });
  const casos = [
    [ocupado, 'destino', 'destino_existe'],
    [undefined, 'destino', 'ubicacion_invalida'],
    ['entrega', 'destino', 'ubicacion_invalida'],
    [`${join(raiz, 'entrega')}/`, 'destino', 'ubicacion_invalida'],
    [join(raiz, 'libre'), 'mezcla', 'intermedio_existente'],
    [join(publicado.carpetaHistorico, 'entrega'), 'mezcla', 'carpetas_no_disjuntas'],
    [join(compilacion, 'entrega'), 'mezcla', 'carpetas_no_disjuntas'],
  ];
  for (const [destino, paso, clase] of casos) rechazar(raiz, { ...publicado, compilacion, destino }, { paso, clase });
});

// ---- Rechazos con la carpeta intermedia ya escrita ----

test('contenido dudoso: se detiene, se aprueba la ficha exacta y después ya consta', (t) => {
  const { raiz, ...publicado } = preparar(t);
  const compilacion = guardar(raiz, 'dos', compilar({ ...DOS, css: INCRUSTADO }));
  const duda = { paso: 'contenido', clase: 'sin_aprobar', fallos: [{ clase: 'dato_incrustado', n: 1 }] };
  const error = capturar({ ...publicado, compilacion, destino: join(raiz, 'a') }, duda);
  assert.deepEqual(error.revisables.map(({ ruta }) => ruta), [CSS]);
  assert.ok(!fs.existsSync(join(raiz, 'a')), 'no queda una carpeta publicable');
  const queda = leerCarpeta(join(raiz, 'a-intermedio'));

  const otraHuella = error.revisables.map((ficha) => ({ ...ficha, sha256: 'ab'.repeat(32) }));
  capturar({ ...publicado, compilacion, destino: join(raiz, 'b'), aprobadas: otraHuella }, duda);

  const r = entregar({ ...publicado, compilacion, destino: join(raiz, 'c'), aprobadas: error.revisables });
  assert.deepEqual(r.comprobacion.contenido.yaAprobados, [{ clase: 'dato_incrustado', n: 1 }]);
  assert.deepEqual(leerCarpeta(join(raiz, 'a-intermedio')), queda, 'no se borra lo del intento anterior');

  // Ya publicado e idéntico: no hace falta aprobarlo otra vez.
  const tres = guardar(raiz, 'tres', compilar({ ...TRES, css: INCRUSTADO }));
  assert.equal(entregar({ ...siguiente(r), compilacion: tres, destino: join(raiz, 'd') }).carpeta, join(raiz, 'd'));
});

test('indicio de credencial: no se puede aprobar', (t) => {
  const { raiz, ...publicado } = preparar(t);
  const compilacion = guardar(raiz, 'dos', compilar({ ...DOS, css: CREDENCIAL }));
  const esperado = { paso: 'contenido', clase: 'sin_aprobar', fallos: [{ clase: 'credencial_servicio', n: 1 }] };
  const { revisables } = capturar({ ...publicado, compilacion, destino: join(raiz, 'a') }, esperado);
  capturar({ ...publicado, compilacion, destino: join(raiz, 'b'), aprobadas: revisables }, esperado);
});

test('idioma histórico que no es .js ni .map: se detiene en integridad', (t) => {
  const { raiz, ...publicado } = preparar(t, { 'chatbot/latest/locales/es-antiguo.json': '{}\n' });
  capturar({ ...publicado, compilacion: guardar(raiz, 'dos', compilar(DOS)), destino: join(raiz, 'a') },
    { paso: 'integridad', clase: 'no_integra', fallos: [{ clase: 'extra_no_admitido', n: 1 }] });
  assert.ok(!fs.existsSync(join(raiz, 'a')));
});
