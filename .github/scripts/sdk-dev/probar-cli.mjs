// Pruebas de cli.mjs, publicacion.mjs y verificacion.mjs con las piezas reales, paquetes inventados y una web
// en memoria, sin red. Todo va en una carpeta temporal propia, que se borra al acabar.
// Uso: node probar-cli.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { principal } from './cli.mjs';
import { inventariar } from './inventariar.mjs';
import { montar } from './montar.mjs';
import { politica } from './politica.mjs';

const CONFIGURACION = 'staticwebapp.config.json';
const PORTADA = '<!-- SDK -->\n';
const WEB = 'https://sdk.example.test';
const HTTPS_SOLO_AQUI = { 'Strict-Transport-Security': 'max-age=10886400' };
// Lo que pone Azure si la configuración no dice nada.
const HTTPS_DE_AZURE = 'max-age=10886400; includeSubDomains; preload';
const PERMANENTE = /^(?:(?:subs|chatbot)\/v\d|chatbot\/latest\/locales\/)/;
const COMUN = 'widget/v1/assets/comun.css';
const panel = (texto) => `widget/v1/assets/panel-${texto}.js`;
// Contenido que se queda en duda, y uno que nunca se puede aprobar. Son relleno.
const INCRUSTADO = `.a { src: url(data:font/woff2;base64,${'A'.repeat(64)}); }\n`;
const CREDENCIAL = `.a { content: "${['wh', 'sec_'].join('')}${'a'.repeat(32)}"; }\n`;

// ---- Paquetes inventados ----

const UNO = { subs: '1.0.0', chatbot: '2.0.0', texto: 'uno', fecha: '2026-12-01T10:00:00.000Z' };
const DOS = { subs: '1.1.0', chatbot: '2.1.0', texto: 'dos', fecha: '2026-12-10T10:00:00.000Z' };
const TRES = { subs: '1.2.0', chatbot: '2.2.0', texto: 'tres', fecha: '2026-12-15T10:00:00.000Z' };
const REVISION = { dos: '2'.repeat(40), tres: '3'.repeat(40) };

const sha256 = (datos) => createHash('sha256').update(datos).digest('hex');
const sri = (texto) => `sha384-${createHash('sha384').update(texto).digest('base64')}`;

function conManifiestos(nombre, fecha, ficheros) {
  const files = Object.fromEntries(Object.entries(ficheros)
    .filter(([ruta]) => /\.(?:js|cjs)$/.test(ruta))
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
  [`${nombre}.js.map`]: '{"version":3,"sources":[],"names":[],"mappings":""}\n',
  'index.d.ts': 'export declare const saludo: string;\n',
});

// Los tres dist: paquete => (ruta => texto)
const compilar = ({ texto, fecha, programa = texto, css = '.a { color: #333; }\n' }) => ({
  subscriptions: conManifiestos('subs', fecha, biblioteca('nevent-subscriptions', programa)),
  chatbot: conManifiestos('chatbot', fecha, {
    ...biblioteca('nevent-chatbot', texto),
    [`locales/es-${texto}.js`]: `export default "${texto}";\n`,
  }),
  widget: {
    'loader.js': `void "${texto}";\n`,
    'shell.html': '<!doctype html>\n<title>Muestra</title>\n',
    'assets/comun.css': css,
    [`assets/panel-${texto}.js`]: `void "panel ${texto}";\n`,
  },
});

// Los mismos ficheros en las rutas en que se sirven.
function desplegar(datos) {
  const { subscriptions, chatbot, widget } = compilar(datos);
  const bajo = (carpeta, ficheros) => Object.entries(ficheros).map(([ruta, texto]) => [`${carpeta}/${ruta}`, texto]);
  return Object.fromEntries([
    ...bajo(`subs/v${datos.subs}`, subscriptions), ...bajo('subs/latest', subscriptions),
    ...bajo(`chatbot/v${datos.chatbot}`, chatbot), ...bajo('chatbot/latest', chatbot),
    ...bajo('widget/v1', widget),
  ]);
}

const permanentes = (datos) =>
  Object.fromEntries(Object.entries(desplegar(datos)).filter(([ruta]) => PERMANENTE.test(ruta)));
const soloPanel = (datos) => ({ [panel(datos.texto)]: desplegar(datos)[panel(datos.texto)] });

// ---- Disco ----

function guardar(carpeta, ficheros) {
  for (const [ruta, texto] of Object.entries(ficheros)) {
    fs.mkdirSync(dirname(join(carpeta, ruta)), { recursive: true });
    fs.writeFileSync(join(carpeta, ruta), texto, { flag: 'wx' });
  }
  return carpeta;
}

function guardarPaquetes(carpeta, datos) {
  const version = { subscriptions: datos.subs, chatbot: datos.chatbot, widget: '1.0.0-alpha.0' };
  for (const [paquete, dist] of Object.entries(compilar(datos))) {
    guardar(join(carpeta, paquete, 'dist'), dist);
    const ficha = { name: `@nevent/${paquete}`, version: version[paquete] };
    guardar(join(carpeta, paquete), { 'package.json': JSON.stringify(ficha) });
  }
  return carpeta;
}

const leerCarpeta = (carpeta) => Object.fromEntries(
  fs.readdirSync(carpeta, { recursive: true })
    .filter((ruta) => fs.lstatSync(join(carpeta, ruta)).isFile())
    .map((ruta) => [ruta, fs.readFileSync(join(carpeta, ruta), 'utf8')]),
);

const manifiestoDe = (publicacion) => join(publicacion, 'privado/publicacion.json');
const leerManifiesto = (publicacion) => JSON.parse(fs.readFileSync(manifiestoDe(publicacion), 'utf8'));

const configuracionDe = (publicacion) => join(publicacion, 'publicable/sitio', CONFIGURACION);
const leerConfiguracion = (publicacion) => JSON.parse(fs.readFileSync(configuracionDe(publicacion), 'utf8'));
const enJson = (datos) => `${JSON.stringify(datos, null, 2)}\n`;

// Deja una publicación como las que se archivaron en el formato 1 y devuelve su id.
function pasarAFormatoUno(publicacion) {
  const { globalHeaders, ...configuracion } = leerConfiguracion(publicacion);
  assert.deepEqual(globalHeaders, HTTPS_SOLO_AQUI);
  fs.writeFileSync(configuracionDe(publicacion), enJson(configuracion));
  const manifiesto = enJson({ ...leerManifiesto(publicacion), formato: 1 });
  fs.writeFileSync(manifiestoDe(publicacion), manifiesto);
  return sha256(manifiesto);
}

// Lo que se sirve, tras comprobar que la portada y la configuración están.
function leerSitio(publicacion) {
  assert.deepEqual(fs.readdirSync(join(publicacion, 'publicable')), ['sitio']);
  const { [CONFIGURACION]: configuracion, 'index.html': portada, ...ficheros } =
    leerCarpeta(join(publicacion, 'publicable/sitio'));
  assert.equal(portada, PORTADA);
  assert.equal(typeof configuracion, 'string');
  return ficheros;
}

// ---- Órdenes ----

async function ejecutar(orden, opciones, solicitar = () => assert.fail('no debía usar la red')) {
  const lineas = [];
  const argumentos = Object.entries(opciones).flatMap(([nombre, valor]) => [`--${nombre}`, valor]);
  const codigo = await principal([orden, ...argumentos], { escribir: (linea) => lineas.push(linea), solicitar });
  assert.equal(lineas.length, 1);
  for (const reservado of [fs.realpathSync(tmpdir()), 'nevent', 'latest', 'example', 'ENOENT', '\n']) {
    assert.ok(!lineas[0].includes(reservado), 'la salida revela rutas, direcciones o errores');
  }
  return { codigo, datos: JSON.parse(lineas[0]) };
}

async function hacer(orden, opciones, solicitar) {
  const { codigo, datos } = await ejecutar(orden, opciones, solicitar);
  assert.equal(codigo, 0, JSON.stringify(datos));
  assert.equal(datos.ok, true);
  return datos;
}

async function rechazar(orden, opciones, paso, clase, fallos = [], codigo = 1) {
  const r = await ejecutar(orden, opciones);
  assert.deepEqual(r, { codigo, datos: { ok: false, orden, paso, clase, fallos } });
}

// Carpeta temporal con la publicación inicial, hecha a partir de un sitio ya montado.
async function empezar(t) {
  // realpath: en macOS la carpeta temporal cuelga de un enlace.
  const raiz = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'probar-cli-'));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  const origen = guardar(join(raiz, 'origen'), desplegar(UNO));
  const fichas = inventariar(origen);
  const sitio = join(raiz, 'sitio');
  montar(politica(fichas), origen, sitio);
  fs.writeFileSync(join(sitio, 'index.html'), PORTADA);
  // El inventario del origen, con el tipo que daba a los .cjs.
  const inventario = fichas.map((f) => (f.ruta.endsWith('.cjs') ? { ...f, tipo: 'binary/octet-stream' } : f));
  fs.writeFileSync(join(raiz, 'inventario.json'), JSON.stringify({ ok: true, inventario }));

  const uno = join(raiz, 'publicacion-uno');
  const inicial = await hacer('iniciar', { sitio, inventario: join(raiz, 'inventario.json'), salida: uno });
  return { raiz, sitio, uno, inicial };
}

function preparar(raiz, anterior, datos, nombre = datos.texto) {
  const paquetes = guardarPaquetes(join(raiz, `paquetes-${nombre}`), datos);
  const salida = join(raiz, `publicacion-${nombre}`);
  return { anterior, paquetes, revision: REVISION[datos.texto] ?? '1'.repeat(40), salida };
}

// Tres publicaciones seguidas.
async function encadenar(t) {
  const { raiz, uno, inicial } = await empezar(t);
  const deDos = preparar(raiz, uno, DOS);
  const segunda = await hacer('preparar', deDos);
  const deTres = preparar(raiz, deDos.salida, TRES);
  const tercera = await hacer('preparar', deTres);
  return { raiz, uno, dos: deDos.salida, tres: deTres.salida, inicial, segunda, tercera };
}

// ---- Publicaciones correctas ----

test('iniciar adopta lo publicado, con los .cjs ya como JavaScript', async (t) => {
  const { raiz, sitio, uno, inicial } = await empezar(t);
  assert.deepEqual(leerSitio(uno), desplegar(UNO));
  assert.deepEqual(leerCarpeta(join(uno, 'publicable/sitio')), leerCarpeta(sitio));

  const { inventario, ...resto } = leerManifiesto(uno);
  assert.deepEqual(resto, {
    formato: 2, tipo: 'inicial', revision: null, anterior: null, alias: { subs: 'v1.0.0', chatbot: 'v2.0.0' },
    lote: inventario, widgetConservados: [],
  });
  assert.deepEqual(leerConfiguracion(uno).globalHeaders, HTTPS_SOLO_AQUI);
  assert.ok(inventario.filter(({ ruta }) => ruta.endsWith('.cjs')).every(({ tipo }) => tipo === 'text/javascript'));

  const { orden, ...resumen } = inicial;
  assert.equal(orden, 'iniciar');
  assert.equal(resumen.id, sha256(fs.readFileSync(manifiestoDe(uno))));
  assert.equal(resumen.ficheros, inventario.length);
  assert.equal(resumen.margen.ficheros, 2000 - inventario.length);
  const { orden: _, ...comprobada } = await hacer('comprobar', { publicacion: uno, id: inicial.id });
  assert.deepEqual(comprobada, resumen);

  // El archivo privado no necesita la carpeta de trabajo ni sus permisos.
  const archivo = join(raiz, 'archivo');
  for (const parte of ['publicable', 'privado']) fs.cpSync(join(uno, parte), join(archivo, parte), { recursive: true });
  assert.equal((await hacer('comprobar', { publicacion: archivo, id: inicial.id })).id, inicial.id);
});

test('preparar suma la versión nueva y conserva las anteriores y una generación del widget', async (t) => {
  const { uno, dos, tres, inicial, segunda, tercera } = await encadenar(t);
  assert.deepEqual(leerSitio(uno), desplegar(UNO), 'la anterior no se toca');
  assert.deepEqual(leerSitio(dos), { ...permanentes(UNO), ...soloPanel(UNO), ...desplegar(DOS) });
  assert.deepEqual(leerSitio(tres),
    { ...permanentes(UNO), ...permanentes(DOS), ...soloPanel(DOS), ...desplegar(TRES) });

  assert.deepEqual(leerManifiesto(tres).widgetConservados, [panel('dos')]);
  assert.deepEqual([segunda.anterior, tercera.anterior], [inicial.id, segunda.id]);
  assert.deepEqual([segunda.revision, tercera.revision], [REVISION.dos, REVISION.tres]);
  assert.deepEqual(tercera.alias, { subs: 'v1.2.0', chatbot: 'v2.2.0' });
  assert.equal(tercera.tipo, 'nueva');
  assert.equal(tercera.cambios.conservadas + tercera.cambios.nuevas, tercera.ficheros);
  await hacer('comprobar', { publicacion: tres, id: tercera.id });
});

test('preparar otra vez la misma compilación no cambia lo que se sirve', async (t) => {
  const { raiz, uno, inicial } = await empezar(t);
  const orden = preparar(raiz, uno, { ...UNO, fecha: '2026-12-20T10:00:00.000Z' }, 'repetida');
  const { cambios, ficheros } = await hacer('preparar', orden);
  assert.deepEqual(cambios, { conservadas: inicial.ficheros, nuevas: 0, retiradas: 0 });
  assert.equal(ficheros, inicial.ficheros);
  assert.deepEqual(leerSitio(orden.salida), desplegar(UNO));
});

test('volver recupera el lote archivado sin compilar y sin perder lo publicado después', async (t) => {
  const { raiz, uno, dos, tres, tercera } = await encadenar(t);
  const todas = { ...permanentes(UNO), ...permanentes(DOS), ...permanentes(TRES) };

  const salida = join(raiz, 'vuelta-uno');
  const vuelta = await hacer('volver', { anterior: tres, elegida: uno, salida });
  assert.deepEqual(leerSitio(salida), { ...todas, ...soloPanel(TRES), ...desplegar(UNO) });
  const { tipo, revision, anterior, alias } = vuelta;
  assert.deepEqual({ tipo, revision, anterior, alias },
    { tipo: 'vuelta', revision: null, anterior: tercera.id, alias: { subs: 'v1.0.0', chatbot: 'v2.0.0' } });

  // Lo que la elegida conservaba de otra publicación no vuelve con ella.
  const otra = join(raiz, 'vuelta-dos');
  assert.equal((await hacer('volver', { anterior: tres, elegida: dos, salida: otra })).revision, REVISION.dos);
  assert.deepEqual(leerSitio(otra), { ...todas, ...soloPanel(TRES), ...desplegar(DOS) });
});

test('lo archivado en formato 1 se comprueba tal cual, y lo que sale de ello lleva el formato 2', async (t) => {
  const { raiz, uno, inicial } = await empezar(t);
  const id = pasarAFormatoUno(uno);
  assert.notEqual(id, inicial.id);
  const antes = leerCarpeta(uno);
  assert.deepEqual(await hacer('comprobar', { publicacion: uno, id }), { ...inicial, orden: 'comprobar', id });

  // Se puede seguir comparando con lo que sirve la web, sin exigirle la cabecera que no fijaba.
  assert.equal((await hacer('verificar', { publicacion: uno, url: WEB }, web(uno).solicitar)).https, null);

  const deVigente = (publicacion) => {
    assert.equal(leerManifiesto(publicacion).formato, 2);
    assert.deepEqual(leerConfiguracion(publicacion).globalHeaders, HTTPS_SOLO_AQUI);
  };
  const repetida = preparar(raiz, uno, { ...UNO, fecha: DOS.fecha }, 'repetida');
  assert.equal((await hacer('preparar', repetida)).anterior, id);
  deVigente(repetida.salida);
  assert.deepEqual(leerSitio(repetida.salida), desplegar(UNO));

  const deDos = preparar(raiz, uno, DOS);
  const { id: idDos, ficheros } = await hacer('preparar', deDos);
  deVigente(deDos.salida);
  const r = await hacer('verificar', { publicacion: deDos.salida, url: WEB, anterior: uno }, web(deDos.salida).solicitar);
  assert.equal(r.comprobados, ficheros);

  // Volver a la del formato 1, y también desde ella misma.
  for (const [nombre, anterior, idAnterior] of [['vuelta', deDos.salida, idDos], ['misma', uno, id]]) {
    const salida = join(raiz, nombre);
    const vuelta = await hacer('volver', { anterior, elegida: uno, salida });
    assert.deepEqual([vuelta.tipo, vuelta.anterior, vuelta.alias], ['vuelta', idAnterior, inicial.alias]);
    deVigente(salida);
  }
  assert.deepEqual(leerCarpeta(uno), antes, 'la archivada no se toca');

  // Un sitio sin la cabecera ya no sirve para empezar.
  await rechazar('iniciar', {
    sitio: join(uno, 'publicable/sitio'), inventario: join(raiz, 'inventario.json'), salida: join(raiz, 'otra'),
  }, 'sitio', 'configuracion_distinta');
  assert.ok(!fs.existsSync(join(raiz, 'otra')));
});

// ---- Rechazos al preparar ----

test('el contenido dudoso se detiene con su código, se aprueba por ficha exacta y una credencial no', async (t) => {
  const { raiz, uno } = await empezar(t);
  const orden = preparar(raiz, uno, { ...DOS, css: INCRUSTADO });
  const duda = ['contenido', 'sin_aprobar', [{ clase: 'dato_incrustado', n: 1 }], 3];
  await rechazar('preparar', orden, ...duda);
  assert.ok(!fs.existsSync(manifiestoDe(orden.salida)));
  assert.deepEqual(fs.readdirSync(join(orden.salida, 'publicable')), []);
  const aprobadas = join(orden.salida, 'privado/revisables.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(aprobadas, 'utf8')).map(({ ruta }) => ruta), [COMUN]);

  const otraHuella = join(raiz, 'otra-huella.json');
  fs.writeFileSync(otraHuella, fs.readFileSync(aprobadas, 'utf8').replace(/[0-9a-f]{64}/, 'ab'.repeat(32)));
  await rechazar('preparar', { ...orden, salida: join(raiz, 'b'), aprobadas: otraHuella }, ...duda);
  await hacer('preparar', { ...orden, salida: join(raiz, 'c'), aprobadas });

  const mala = preparar(raiz, uno, { ...DOS, css: CREDENCIAL }, 'credencial');
  const indicio = ['contenido', 'sin_aprobar', [{ clase: 'credencial_servicio', n: 1 }], 3];
  await rechazar('preparar', mala, ...indicio);
  await rechazar('preparar', {
    ...mala, salida: join(raiz, 'd'), aprobadas: join(mala.salida, 'privado/revisables.json'),
  }, ...indicio);
});

test('una versión publicada no puede cambiar de contenido', async (t) => {
  const { raiz, uno } = await empezar(t);
  const orden = preparar(raiz, uno, { ...UNO, programa: 'otro', fecha: DOS.fecha }, 'alterada');
  await rechazar('preparar', orden, 'repeticion', 'version_cambiada');
  assert.ok(!fs.existsSync(manifiestoDe(orden.salida)));
});

test('entradas y salidas no válidas se rechazan sin crear nada', async (t) => {
  const { raiz, uno } = await empezar(t);
  const orden = preparar(raiz, uno, DOS);
  const antes = leerCarpeta(raiz);
  const casos = [
    [{ salida: uno }, 'salida', 'ya_existe'],
    [{ salida: 'relativa' }, 'salida', 'ubicacion_invalida'],
    [{ salida: join(raiz, 'no-existe/salida') }, 'salida', 'ubicacion_invalida'],
    [{ salida: join(uno, 'privado/salida') }, 'salida', 'dentro_de_una_entrada'],
    [{ salida: join(orden.paquetes, 'widget/dist/salida') }, 'salida', 'dentro_de_una_entrada'],
    [{ paquetes: join(raiz, 'no-existe') }, 'paquetes', 'ubicacion_invalida'],
    [{ paquetes: raiz }, 'paquetes', 'fichero_ausente'],
    [{ revision: 'development' }, 'revision', 'no_valida'],
    [{ anterior: join(raiz, 'origen') }, 'manifiesto', 'fichero_ausente'],
    [{ aprobadas: join(orden.paquetes, 'widget/package.json') }, 'aprobadas', 'forma_no_valida'],
  ];
  for (const [cambio, paso, clase] of casos) await rechazar('preparar', { ...orden, ...cambio }, paso, clase);
  assert.deepEqual(leerCarpeta(raiz), antes);

  fs.writeFileSync(join(orden.paquetes, 'widget/package.json'), JSON.stringify({ name: 'otro', version: '1.0.0' }));
  await rechazar('preparar', orden, 'paquetes', 'paquete_no_valido');
  assert.ok(!fs.existsSync(orden.salida));
});

// ---- Publicaciones alteradas ----

test('comprobar detecta cualquier cambio en el sitio o en el manifiesto', async (t) => {
  const { raiz, uno } = await empezar(t);
  const loader = 'publicable/sitio/widget/v1/loader.js';
  const manifiesto = (cambiar) => (copia) => {
    const datos = leerManifiesto(copia);
    cambiar(datos);
    fs.writeFileSync(manifiestoDe(copia), JSON.stringify(datos));
  };
  const cabeceras = (globalHeaders) => (copia) =>
    fs.writeFileSync(configuracionDe(copia), enJson({ ...leerConfiguracion(copia), globalHeaders }));
  const conHttps = (valor) => cabeceras({ 'Strict-Transport-Security': valor });
  const casos = [
    [(c) => fs.writeFileSync(join(c, loader), 'void "UNO";\n'), 'sitio', 'no_integra', [{ clase: 'datos_corruptos', n: 1 }]],
    [(c) => fs.rmSync(join(c, loader)), 'sitio', 'ficheros_distintos', [{ clase: 'faltan', n: 1 }]],
    [(c) => fs.writeFileSync(join(c, 'publicable/sitio/a.txt'), ''),
      'sitio', 'ficheros_distintos', [{ clase: 'sobran', n: 1 }]],
    [(c) => fs.symlinkSync('loader.js', join(c, 'publicable/sitio/widget/v1/b.js')), 'sitio', 'tipo_no_admitido'],
    [(c) => fs.writeFileSync(join(c, 'publicable/a.txt'), ''), 'sitio', 'publicable_con_mas'],
    [(c) => fs.writeFileSync(join(c, 'publicable/sitio/index.html'), ''), 'sitio', 'portada_distinta'],
    [(c) => fs.appendFileSync(join(c, 'publicable/sitio', CONFIGURACION), '\n'), 'sitio', 'configuracion_distinta'],
    [(c) => fs.rmSync(manifiestoDe(c)), 'manifiesto', 'fichero_ausente'],
    [(c) => fs.writeFileSync(manifiestoDe(c), '{'), 'manifiesto', 'json_no_valido'],
    // Cada formato admite solo su configuración: ni la del otro ni una parecida.
    [manifiesto((d) => { d.formato = 1; }), 'sitio', 'configuracion_distinta'],
    [cabeceras(undefined), 'sitio', 'configuracion_distinta'],
    [conHttps('max-age=10886400; includeSubDomains'), 'sitio', 'configuracion_distinta'],
    [conHttps('max-age=10886400; includeSubDomains; preload'), 'sitio', 'configuracion_distinta'],
    [conHttps('max-age=0'), 'sitio', 'configuracion_distinta'],
    [manifiesto((d) => { d.formato = 3; }), 'manifiesto', 'formato_desconocido'],
    [manifiesto((d) => { d.formato = '2'; }), 'manifiesto', 'formato_desconocido'],
    [manifiesto((d) => { delete d.formato; }), 'manifiesto', 'formato_desconocido'],
    [manifiesto((d) => { d.otro = 1; }), 'manifiesto', 'formato_desconocido'],
    [manifiesto((d) => { d.anterior = 'a'.repeat(64); }), 'manifiesto', 'procedencia_no_valida'],
    [manifiesto((d) => { d.lote.pop(); }), 'manifiesto', 'lote_distinto'],
    [manifiesto((d) => { d.alias.subs = 'v9.0.0'; }), 'manifiesto', 'lote_distinto'],
    [manifiesto((d) => { d.widgetConservados = ['widget/v1/loader.js']; }), 'manifiesto', 'conservados_no_validos'],
  ];
  for (const [i, [alterar, paso, clase, fallos]] of casos.entries()) {
    const copia = join(raiz, `copia-${i}`);
    fs.cpSync(uno, copia, { recursive: true });
    alterar(copia);
    await rechazar('comprobar', { publicacion: copia }, paso, clase, fallos);
  }
  await rechazar('comprobar', { publicacion: uno, id: 'a'.repeat(64) }, 'publicacion', 'otra_publicacion');
});

test('iniciar rechaza un sitio que no es el del inventario', async (t) => {
  const { raiz, sitio } = await empezar(t);
  const orden = { sitio, inventario: join(raiz, 'inventario.json'), salida: join(raiz, 'otra') };
  fs.writeFileSync(join(sitio, 'widget/v1/loader.js'), 'void "UNO";\n');
  await rechazar('iniciar', orden, 'sitio', 'no_integra', [{ clase: 'datos_corruptos', n: 1 }]);
  fs.writeFileSync(join(raiz, 'medido.json'), JSON.stringify({ ok: false, clase: 'red', indice: 0 }));
  await rechazar('iniciar', { ...orden, inventario: join(raiz, 'medido.json') }, 'inventario', 'forma_no_valida');
  assert.ok(!fs.existsSync(orden.salida));
});

// ---- Verificación por HTTP ----

// Doble de fetch que sirve una publicación, con los 404 sin Strict-Transport-Security, como Azure.
// `cambiar(ruta, respuesta, opciones)` altera lo que contesta; en `https`, null quita la cabecera y una lista la
// repite.
function web(publicacion, cambiar = () => ({})) {
  const fichas = new Map(leerManifiesto(publicacion).inventario.map((f) => [`/${f.ruta}`, f]));
  const deLaWeb = leerConfiguracion(publicacion).globalHeaders?.['Strict-Transport-Security'] ?? HTTPS_DE_AZURE;
  const llamadas = [];
  const solicitar = async (url, opciones) => {
    const ruta = url.slice(WEB.length);
    llamadas.push({ ruta, ...opciones });
    const ficha = fichas.get(ruta);
    let respuesta = { status: 404, tipo: 'text/html', texto: '<h1>404</h1>' };
    if (ficha !== undefined) {
      const texto = fs.readFileSync(join(publicacion, 'publicable/sitio', ficha.ruta), 'utf8');
      respuesta = { status: 200, tipo: ficha.tipo, cache: ficha.cache, cors: ficha.cors, texto };
    } else if (ruta === '/' || ruta === '/index.html') {
      respuesta = { status: 200, tipo: 'text/html', texto: PORTADA };
    }
    const { status, tipo, cache, cors, https, texto } =
      { https: respuesta.status === 404 ? null : deLaWeb, ...respuesta, ...cambiar(ruta, respuesta, opciones) };
    const headers = new Headers({ 'content-type': tipo });
    for (const valor of [https ?? []].flat()) headers.append('strict-transport-security', valor);
    if (cache) headers.set('cache-control', cache);
    if (cors) headers.set('access-control-allow-origin', cors);
    return { status, redirected: false, url, headers, body: new Blob([texto]).stream() };
  };
  return { solicitar, llamadas };
}

test('verificar acredita todo lo publicado, las ausencias y lo retirado', async (t) => {
  const { dos, tres, tercera } = await encadenar(t);
  const { solicitar, llamadas } = web(tres);
  const r = await hacer('verificar', { publicacion: tres, url: WEB, anterior: dos }, solicitar);
  assert.deepEqual(r, {
    ok: true, orden: 'verificar', id: tercera.id, comprobados: tercera.ficheros, contenido: null, cabeceras: [],
    ausencias: { estados: [200, 200, 404, 404], raizVacia: 2, fallos: [] },
    retiradas: { total: 1, fallos: [] }, // el panel de la primera
    https: { total: tercera.ficheros + 4 + 1, fallos: [] },
  });
  assert.equal(llamadas.length, tercera.ficheros + 4 + 1);
  assert.ok(llamadas.every(({ method, redirect, credentials }) =>
    method === 'GET' && redirect === 'error' && credentials === 'omit'));
  assert.equal(llamadas.filter(({ headers }) => headers?.Origin !== undefined).length, tercera.ficheros);
});

test('verificar detecta contenido, cabeceras, portada y rutas que debían desaparecer', async (t) => {
  const { uno, dos, tres } = await encadenar(t);
  const { inventario } = leerManifiesto(tres);
  const medir = async (cambiar) => {
    const { codigo, datos } = await ejecutar('verificar', { publicacion: tres, url: WEB, anterior: dos },
      web(tres, cambiar).solicitar);
    assert.equal(codigo, 1);
    assert.equal(datos.ok, false);
    return datos;
  };
  const en = (buscada, cambio) => (ruta, respuesta) => (ruta === `/${buscada}` ? cambio(respuesta) : {});
  const loader = 'widget/v1/loader.js';
  const indice = inventario.findIndex(({ ruta }) => ruta === loader);

  // Los .cjs con el tipo del origen: lo esperado sale del manifiesto, así que se nota.
  const cjs = inventario.filter(({ ruta }) => ruta.endsWith('.cjs')).length;
  assert.deepEqual((await medir((ruta) => (ruta.endsWith('.cjs') ? { tipo: 'binary/octet-stream' } : {}))).cabeceras,
    [{ clase: 'tipo_destino_incorrecto', n: cjs }]);
  assert.deepEqual((await medir(en(loader, () => ({ cors: '*' })))).cabeceras, [{ clase: 'cors_cambiado', n: 1 }]);
  assert.deepEqual((await medir(en(loader, () => ({ cache: 'no-store' })))).cabeceras,
    [{ clase: 'cache_cambiada', n: 1 }]);

  assert.deepEqual((await medir(en(loader, ({ texto }) => ({ texto: texto.toUpperCase() })))).contenido,
    { clase: 'huella', indice });
  assert.deepEqual((await medir(en(loader, () => ({ status: 404 })))).contenido, { clase: 'estado', indice });
  assert.deepEqual((await medir(en('', () => ({ texto: '<h1>Otra</h1>' })))).ausencias.fallos,
    [{ clase: 'estado_no_admitido', indice: 0 }]);
  assert.deepEqual((await medir(en(panel('uno'), () => ({ status: 200 })))).retiradas,
    { total: 1, fallos: [{ clase: 'sigue_publicada', n: 1 }] });

  const caida = await ejecutar('verificar', { publicacion: tres, url: WEB }, async () => { throw new Error(WEB); });
  assert.equal(caida.codigo, 1);
  assert.equal(caida.datos.contenido.clase, 'red');

  // Ni una petición si la dirección no vale o la anterior no es aquella de la que parte.
  await rechazar('verificar', { publicacion: tres, url: `${WEB}/` }, 'url', 'no_valida');
  await rechazar('verificar', { publicacion: tres, url: WEB, anterior: uno }, 'publicacion', 'otra_publicacion');
});

test('en el formato 2, verificar exige la cabecera exacta y única allí donde venga o deba venir', async (t) => {
  const { dos, tres, tercera } = await encadenar(t);
  const exacta = 'max-age=10886400';
  const total = tercera.ficheros + 4 + 1;
  // Falla solo por la cabecera: todo lo demás está bien.
  const exigir = async (cambiar, fallos) => {
    const { codigo, datos } = await ejecutar('verificar', { publicacion: tres, url: WEB, anterior: dos },
      web(tres, cambiar).solicitar);
    const { ok, contenido, cabeceras, ausencias, retiradas, https } = datos;
    assert.deepEqual([codigo, ok, https], [1, false, { total, fallos }]);
    assert.deepEqual([contenido, cabeceras, ausencias.fallos, retiradas.fallos], [null, [], [], []]);
  };
  // Los tres 404 esperados sí pueden ir sin ella: la configuración, la ruta que no existe y la retirada.
  await exigir(() => ({ https: null }), [{ clase: 'https_ausente', n: total - 3 }]);
  const casos = [
    ['', 'https_distinto'],
    [HTTPS_DE_AZURE, 'https_distinto'],
    [`${exacta}; includeSubDomains`, 'https_distinto'],
    [`${exacta}; preload`, 'https_distinto'],
    [`${exacta}; ${exacta}`, 'https_distinto'],
    ['max-age=0', 'https_distinto'],
    ['max-age=31536000', 'https_distinto'],
    [[exacta, exacta], 'https_repetido'],
    [[exacta, HTTPS_DE_AZURE], 'https_repetido'],
    [[HTTPS_DE_AZURE, exacta], 'https_repetido'],
  ];
  for (const [https, clase] of casos) await exigir(() => ({ https }), [{ clase, n: total }]);

  // Basta una respuesta: un fichero, la portada, una ruta que no existe o una retirada.
  for (const una of ['/widget/v1/loader.js', '/', '/archivo-que-no-existe.js', `/${panel('uno')}`]) {
    await exigir((ruta) => (ruta === una ? { https: HTTPS_DE_AZURE } : {}), [{ clase: 'https_distinto', n: 1 }]);
  }
});

test('en el formato 2, la cabecera solo puede faltar en el 404 de una ruta que no debe existir', async (t) => {
  const { dos, tres, tercera } = await encadenar(t);
  const exacta = 'max-age=10886400';
  const medir = async (cambiar) =>
    (await ejecutar('verificar', { publicacion: tres, url: WEB, anterior: dos }, web(tres, cambiar).solicitar)).datos;
  const en = (buscada, cambio) => (ruta) => (ruta === buscada ? cambio : {});
  const falta = (n) => [{ clase: 'https_ausente', n }];

  assert.equal((await medir()).ok, true, 'los 404 sin ella');
  assert.equal((await medir(() => ({ https: exacta }))).ok, true, 'los 404 con la misma que lo demás');

  const malas = [['', 'https_distinto'], [HTTPS_DE_AZURE, 'https_distinto'], [[exacta, exacta], 'https_repetido']];
  for (const ausente of ['/staticwebapp.config.json', '/archivo-que-no-existe.js', `/${panel('uno')}`]) {
    for (const [https, clase] of malas) {
      const datos = await medir(en(ausente, { https }));
      assert.deepEqual([datos.ok, datos.https.fallos], [false, [{ clase, n: 1 }]]);
    }
    // Con otro código tiene que venir, aunque también esté cerrada.
    for (const status of [401, 403]) {
      const { ok, ausencias, retiradas, https } = await medir(en(ausente, { status }));
      assert.deepEqual([ok, ausencias.fallos, retiradas.fallos, https.fallos], [false, [], [], falta(1)]);
    }
    assert.deepEqual((await medir(en(ausente, { status: 200 }))).https.fallos, falta(1));
  }

  // Un 404 donde tenía que haber algo no es una ausencia esperada.
  const loader = 'widget/v1/loader.js';
  const perdido = await medir(en(`/${loader}`, { status: 404, https: null }));
  const indice = leerManifiesto(tres).inventario.findIndex(({ ruta }) => ruta === loader);
  assert.deepEqual([perdido.contenido, perdido.https.fallos], [{ clase: 'estado', indice }, falta(1)]);
  for (const portada of ['/', '/index.html']) {
    const { ok, ausencias, https } = await medir(en(portada, { status: 404, https: null }));
    assert.deepEqual([ok, ausencias.fallos, https.fallos], [false, [], falta(1)]);
  }

  // Los ficheros se piden con Origin y lo demás sin él: se nota si falta solo en unas u otras.
  const segunOrigin = (conOrigin) => (ruta, respuesta, { headers }) =>
    ((headers?.Origin !== undefined) === conOrigin ? { https: null } : {});
  assert.deepEqual((await medir(segunOrigin(true))).https.fallos, falta(tercera.ficheros));
  assert.deepEqual((await medir(segunOrigin(false))).https.fallos, falta(2), 'las dos portadas');
});

// ---- Línea de órdenes ----

test('una orden mal escrita da su código, sin repetir los argumentos', async () => {
  const mal = { codigo: 2, datos: { ok: false, clase: 'orden_mal_escrita' } };
  assert.deepEqual(await ejecutar('publicar', {}), mal);
  assert.deepEqual(await ejecutar('comprobar', {}), mal);
  assert.deepEqual(await ejecutar('comprobar', { publicacion: '' }), mal);
  assert.deepEqual(await ejecutar('comprobar', { publicacion: '/a', id: '' }), mal);
  assert.deepEqual(await ejecutar('comprobar', { publicacion: '/a', otra: 'latest' }), mal);
  assert.deepEqual(await ejecutar('iniciar', { sitio: '/a', salida: '/b' }), mal);
});

test('ejecutada como programa, escribe una línea y sale con el código', () => {
  const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url));
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, 'comprobar'], { encoding: 'utf8' });
  assert.deepEqual({ status, stdout, stderr },
    { status: 2, stdout: '{"ok":false,"clase":"orden_mal_escrita"}\n', stderr: '' });
});
