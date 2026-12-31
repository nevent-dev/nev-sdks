// Pruebas de las órdenes del flujo con las piezas reales, paquetes inventados y dobles en memoria del archivo y
// de la web, sin red. Todo va en una carpeta temporal propia, que se borra al acabar.
// Uso: node probar-flujo.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { inventariar } from '../sdk-dev/inventariar.mjs';
import { montar } from '../sdk-dev/montar.mjs';
import { politica } from '../sdk-dev/politica.mjs';
import { iniciar, leerPublicacion, volver } from '../sdk-dev/publicacion.mjs';
import { comprimir } from './archivo.mjs';
import { principal } from './cli.mjs';

const CUENTA = 'cuentadeprueba';
const ALMACEN = `https://${CUENTA}.blob.core.windows.net/`;
const WEB = 'https://sdk.example.test';
const ACCESO = 'acceso.de.prueba';
const GITHUB = 'https://api.github.com/repos/ejemplo/muestra/git/ref/heads/development';
const ACCESO_GITHUB = 'acceso-de-github';
const CADUCIDAD_MS = 330_000;
const PORTADA = '<!-- SDK -->\n';
const PUNTERO = 'sdk-estado/actual.json';
const HTTPS_SOLO_AQUI = { 'Strict-Transport-Security': 'max-age=10886400' };
// Lo que pone Azure si la configuración no dice nada.
const HTTPS_DE_AZURE = 'max-age=10886400; includeSubDomains; preload';
// Contenido dudoso, y un indicio de credencial. Son relleno.
const INCRUSTADO = `.a { src: url(data:font/woff2;base64,${'A'.repeat(64)}); }\n`;
const CREDENCIAL = `.a { content: "${['wh', 'sec_'].join('')}${'a'.repeat(32)}"; }\n`;

const UNO = { subs: '1.0.0', chatbot: '2.0.0', texto: 'uno', fecha: '2026-12-01T10:00:00.000Z' };
const DOS = { subs: '1.1.0', chatbot: '2.1.0', texto: 'dos', fecha: '2026-12-10T10:00:00.000Z' };
const TRES = { subs: '1.2.0', chatbot: '2.2.0', texto: 'tres', fecha: '2026-12-15T10:00:00.000Z' };
const CUATRO = { subs: '1.3.0', chatbot: '2.3.0', texto: 'cuatro', fecha: '2026-12-20T10:00:00.000Z' };

// ---- Paquetes inventados ----

function conManifiestos(nombre, fecha, ficheros) {
  const files = Object.fromEntries(Object.entries(ficheros)
    .filter(([ruta]) => /\.(?:js|cjs)$/.test(ruta))
    .map(([ruta, texto]) => [ruta, `sha384-${createHash('sha384').update(texto).digest('base64')}`]));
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
});

const compilar = ({ texto, fecha, css = '.a { color: #333; }\n' }) => ({
  subscriptions: conManifiestos('subs', fecha, biblioteca('nevent-subscriptions', texto)),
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
    guardar(join(carpeta, paquete),
      { 'package.json': JSON.stringify({ name: `@nevent/${paquete}`, version: version[paquete] }) });
  }
  return carpeta;
}

// ---- Formatos ----

const manifiestoDe = (publicacion) => join(publicacion, 'privado/publicacion.json');
const configuracionDe = (publicacion) => join(publicacion, 'publicable/sitio/staticwebapp.config.json');
const leerJson = (fichero) => JSON.parse(fs.readFileSync(fichero, 'utf8'));

// Deja una publicación como las que se archivaron en el formato 1 y devuelve su id.
function pasarAFormatoUno(publicacion) {
  const guardarJson = (fichero, datos) => fs.writeFileSync(fichero, `${JSON.stringify(datos, null, 2)}\n`);
  const { globalHeaders, ...configuracion } = leerJson(configuracionDe(publicacion));
  assert.deepEqual(globalHeaders, HTTPS_SOLO_AQUI);
  guardarJson(configuracionDe(publicacion), configuracion);
  guardarJson(manifiestoDe(publicacion), { ...leerJson(manifiestoDe(publicacion)), formato: 1 });
  return leerPublicacion(publicacion).id;
}

function exigirFormatoVigente(publicacion) {
  assert.equal(leerJson(manifiestoDe(publicacion)).formato, 2);
  assert.deepEqual(leerJson(configuracionDe(publicacion)).globalHeaders, HTTPS_SOLO_AQUI);
}

// ---- Dobles ----

// Blob Storage con sus condiciones. Solo entiende GET y PUT: cualquier otro método es un fallo de la prueba.
function crearAlmacen() {
  const blobs = new Map();
  const llamadas = [];
  let serie = 0;
  const escribir = (nombre, contenido) => blobs.set(nombre, { contenido: Buffer.from(contenido), etag: `"0x${++serie}"` });
  const almacen = { blobs, llamadas, escribir, alterar: () => undefined };
  almacen.atender = async (url, { method, headers, body, redirect }) => {
    const nombre = url.slice(ALMACEN.length);
    llamadas.push({ method, nombre, headers });
    assert.equal(headers.Authorization, `Bearer ${ACCESO}`);
    assert.equal(redirect, 'error');
    assert.match(headers['x-ms-date'], / GMT$/);
    const responder = (status, blob) => new Response(blob?.contenido ?? null, { status, headers: blob ? { etag: blob.etag } : {} });
    const forzado = almacen.alterar(method, nombre);
    if (forzado !== undefined) return responder(forzado);
    const blob = blobs.get(nombre);
    if (method === 'GET') return blob ? responder(200, blob) : responder(404);
    assert.equal(method, 'PUT');
    assert.equal(headers['x-ms-blob-type'], 'BlockBlob');
    if (headers['If-None-Match'] === '*' && blob) return responder(409);
    if (headers['If-Match'] !== undefined && headers['If-Match'] !== blob?.etag) return responder(412);
    escribir(nombre, body);
    return responder(201);
  };
  return almacen;
}

// La web sirve el último sitio que se le ha subido, con su Strict-Transport-Security o el de `web.https`. Como
// Azure, no lo pone en los 404.
function servir(web, url) {
  const { globalHeaders } = leerJson(configuracionDe(web.publicacion));
  const ruta = url.slice(WEB.length + 1);
  const ficha = web.publicacion && leerPublicacion(web.publicacion).datos.inventario.find((f) => f.ruta === ruta);
  let [status, texto, headers] = [404, '<h1>404</h1>', { 'content-type': 'text/html' }];
  if (ficha) {
    [status, texto] = [200, fs.readFileSync(join(web.publicacion, 'publicable/sitio', ruta), 'utf8')];
    headers = { 'content-type': ficha.tipo, 'cache-control': ficha.cache };
    if (ficha.cors) headers['access-control-allow-origin'] = ficha.cors;
  } else if (!web.raizCerrada && (ruta === '' || ruta === 'index.html')) {
    [status, texto] = [200, PORTADA];
  }
  const deLaWeb = status === 404 ? [] : globalHeaders?.['Strict-Transport-Security'] ?? HTTPS_DE_AZURE;
  const https = web.https ?? deLaWeb;
  const cabeceras = new Headers(headers);
  for (const valor of [https].flat()) cabeceras.append('strict-transport-security', valor);
  return { status, redirected: false, url, headers: cabeceras, body: new Blob([texto]).stream() };
}

// ---- Escenario ----

async function preparar(t, inicial = UNO, { formatoUno = false } = {}) {
  // realpath: en macOS la carpeta temporal cuelga de un enlace.
  const raiz = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'probar-flujo-'));
  t.after(() => fs.rmSync(raiz, { recursive: true, force: true }));
  fs.writeFileSync(join(raiz, 'acceso'), `${ACCESO}\n`);
  const almacen = crearAlmacen();
  const web = { publicacion: null };
  const github = { punta: null, estado: 200 };
  const reloj = { ahora: Date.parse('2026-12-31T10:00:00.000Z'), esperas: [], alEsperar: () => undefined };
  let numero = 0;

  const ejecutar = async (orden, opciones, entorno = {}) => {
    const lineas = [];
    const codigo = await principal(
      [orden, ...Object.entries(opciones).flatMap(([nombre, valor]) => [`--${nombre}`, valor])],
      {
        entorno: {
          SDK_ARCHIVO_CUENTA: CUENTA, SDK_ARCHIVO_ACCESO: join(raiz, 'acceso'), SDK_WEB_URL: WEB,
          GITHUB_REPOSITORY: 'ejemplo/muestra', GH_TOKEN: ACCESO_GITHUB, ...entorno,
        },
        escribir: (linea) => lineas.push(linea),
        ahora: () => reloj.ahora,
        esperar: async (ms) => {
          reloj.esperas.push(ms);
          reloj.ahora += ms;
          reloj.alEsperar();
        },
        solicitar: async (url, opcionesHttp) => {
          if (url.startsWith(ALMACEN)) return almacen.atender(url, opcionesHttp);
          if (url === GITHUB) {
            assert.equal(opcionesHttp.headers.Authorization, `Bearer ${ACCESO_GITHUB}`);
            return new Response(JSON.stringify({ object: { sha: github.punta } }), { status: github.estado });
          }
          assert.ok(url.startsWith(`${WEB}/`), 'solo se habla con el archivo, GitHub y la web');
          assert.equal(opcionesHttp.headers?.Authorization, undefined, 'un token ha salido hacia la web');
          return servir(web, url);
        },
      },
    );
    assert.equal(lineas.length, 1);
    for (const reservado of [raiz, CUENTA, ACCESO, ACCESO_GITHUB, 'windows.net', 'example', 'ENOENT']) {
      assert.ok(!lineas[0].includes(reservado), 'la salida revela rutas, direcciones o el acceso');
    }
    assert.doesNotMatch(lineas[0], /[0-9a-f]{40}/, 'la salida lleva una huella');
    return { codigo, datos: JSON.parse(lineas[0]) };
  };
  // Devuelve el detalle, con los id, si la orden lo deja en su carpeta de trabajo.
  const hacer = async (orden, opciones) => {
    const { codigo, datos } = await ejecutar(orden, opciones);
    assert.equal(codigo, 0, JSON.stringify(datos));
    return opciones.trabajo ? JSON.parse(fs.readFileSync(join(opciones.trabajo, 'detalle.json'), 'utf8')) : datos;
  };
  const rechazar = async (orden, opciones, paso, clase, entorno) => {
    const { codigo, datos } = await ejecutar(orden, opciones, entorno);
    assert.deepEqual([codigo, datos.ok, datos.paso, datos.clase], [1, false, paso, clase]);
  };
  // Carpetas nuevas para cada ejecución, como en un servidor limpio.
  const nueva = () => {
    const trabajo = join(raiz, `ejecucion-${++numero}`);
    fs.mkdirSync(trabajo, { mode: 0o700 });
    return { trabajo, entrega: join(raiz, `entrega-${numero}`), ejecucion: String(100 + numero), intento: '1' };
  };
  const admision = (datos) => {
    const { trabajo } = nueva();
    const paquetes = guardarPaquetes(join(raiz, `fuentes-${numero}`), datos);
    return { paquetes, trabajo, salida: join(raiz, `compilado-${numero}`) };
  };
  // Lo que entrega el trabajo que compila, con su commit como punta de la rama.
  const compilada = async (datos, { revision = 'a'.repeat(40) } = {}) => {
    const { paquetes: fuentes, trabajo, salida: compilado } = admision(datos);
    await hacer('admitir', { paquetes: fuentes, trabajo, salida: compilado });
    github.punta = revision;
    return { ...nueva(), compilado, fuentes, revision };
  };
  const aceptar = ({ entrega, ejecucion, intento }, operacion) => hacer('aceptar', { entrega, operacion, ejecucion, intento });
  const publicarYAceptar = async (datos) => {
    const opciones = await compilada(datos);
    const { id } = await hacer('publicar', opciones);
    web.publicacion = opciones.entrega;
    await aceptar(opciones, 'publicar');
    return id;
  };
  const noAntes = () => JSON.parse(almacen.blobs.get(PUNTERO).contenido).noAntes;
  const puntero = () => {
    const { noAntes: _, ...resto } = JSON.parse(almacen.blobs.get(PUNTERO).contenido);
    return resto;
  };

  // La semilla: la publicación inicial, ya servida.
  const { subscriptions, chatbot, widget } = compilar(inicial);
  const bajo = (carpeta, ficheros) => Object.entries(ficheros).map(([ruta, texto]) => [`${carpeta}/${ruta}`, texto]);
  const origen = guardar(join(raiz, 'origen'), Object.fromEntries([
    ...bajo(`subs/v${inicial.subs}`, subscriptions), ...bajo('subs/latest', subscriptions),
    ...bajo(`chatbot/v${inicial.chatbot}`, chatbot), ...bajo('chatbot/latest', chatbot), ...bajo('widget/v1', widget),
  ]));
  const inventario = politica(inventariar(origen));
  montar(inventario, origen, join(raiz, 'sitio'));
  fs.writeFileSync(join(raiz, 'sitio/index.html'), PORTADA);
  fs.writeFileSync(join(raiz, 'inventario.json'), JSON.stringify(inventario));
  const semilla = join(raiz, 'semilla');
  const formada = iniciar({ sitio: join(raiz, 'sitio'), inventario: join(raiz, 'inventario.json'), salida: semilla });
  const id = formatoUno ? pasarAFormatoUno(semilla) : formada.id;
  web.publicacion = semilla;

  const sembrar = () => ({ publicacion: semilla, id, trabajo: nueva().trabajo });
  return {
    raiz, almacen, web, github, reloj, id, semilla, hacer, rechazar, ejecutar, nueva, admision, compilada, aceptar,
    publicarYAceptar, puntero, noAntes, sembrar,
  };
}

async function sembrado(t, inicial, opciones) {
  const escenario = await preparar(t, inicial, opciones);
  await escenario.hacer('sembrar', escenario.sembrar());
  return escenario;
}

const rutas = (publicacion) => leerPublicacion(publicacion).datos.inventario.map(({ ruta }) => ruta);

// ---- Recorridos correctos ----

test('sembrar archiva, acepta y crea el puntero una sola vez', async (t) => {
  const { almacen, reloj, id, puntero, noAntes, hacer, rechazar, sembrar } = await preparar(t);
  await rechazar('sembrar', { ...sembrar(), id: 'e'.repeat(64) }, 'publicacion', 'otra_publicacion');
  assert.equal(almacen.llamadas.length, 0);
  const r = await hacer('sembrar', sembrar());
  // En la primera publicación hay dos copias de cada biblioteca, la versión y latest, y todo es el lote vigente.
  assert.deepEqual([r.id, r.tipo, r.ficheros, r.lote], [id, 'inicial', 22, 22]);
  assert.deepEqual([...almacen.blobs.keys()].sort(),
    [PUNTERO, `sdk-versiones/aceptadas/${id}.json`, `sdk-versiones/publicaciones/${id}.tar.gz`]);
  assert.deepEqual(puntero(), { formato: 1, vigente: id, candidata: null });
  assert.equal(Date.parse(noAntes()), reloj.ahora + CADUCIDAD_MS);
  const antes = new Map(almacen.blobs);
  await rechazar('sembrar', sembrar(), 'archivo', 'condicion_no_cumplida');
  assert.deepEqual(almacen.blobs, antes);
});

test('publicar deja la candidata anotada y aceptar la hace vigente', async (t) => {
  const { almacen, web, id, hacer, compilada, aceptar, puntero } = await sembrado(t);
  const opciones = await compilada(DOS);
  const candidata = await hacer('publicar', opciones);
  assert.equal(candidata.subir, true);
  assert.equal(candidata.anterior, id);
  assert.deepEqual(puntero(), { formato: 1, vigente: id, candidata: candidata.id });
  assert.equal(leerPublicacion(opciones.entrega, candidata.id).datos.revision, opciones.revision);

  const nombre = `sdk-versiones/candidatas/${candidata.id}-${opciones.ejecucion}-1.json`;
  assert.deepEqual(JSON.parse(almacen.blobs.get(nombre).contenido), {
    formato: 1, estado: 'candidata', operacion: 'publicar', id: candidata.id, anterior: id, revision: opciones.revision,
    alias: { subs: 'v1.1.0', chatbot: 'v2.1.0' }, ejecucion: opciones.ejecucion, intento: '1',
    recuperacion: candidata.recuperacion,
  });
  assert.ok(!almacen.blobs.has(`sdk-versiones/aceptadas/${candidata.id}.json`));

  web.publicacion = opciones.entrega;
  const anterior = join(opciones.trabajo, 'anterior');
  await hacer('verificar', { entrega: opciones.entrega, anterior });
  await aceptar(opciones, 'publicar');
  assert.deepEqual(puntero(), { formato: 1, vigente: candidata.id, candidata: null });
  assert.ok(almacen.blobs.has(`sdk-versiones/aceptadas/${candidata.id}.json`));
});

test('compilar lo mismo no sube ni mueve nada, aunque la vigente conserve ficheros del widget', async (t) => {
  const { almacen, hacer, compilada, publicarYAceptar } = await sembrado(t);
  const vigente = await publicarYAceptar(DOS);
  const antes = new Map(almacen.blobs);
  const r = await hacer('publicar', await compilada({ ...DOS, fecha: TRES.fecha }, { revision: 'b'.repeat(40) }));
  assert.deepEqual(r, { ok: true, orden: 'publicar', subir: false, id: vigente });
  assert.deepEqual(almacen.blobs, antes);
});

test('volver recupera un lote aceptado y conserva las versiones posteriores', async (t) => {
  const { web, id, hacer, nueva, aceptar, publicarYAceptar, puntero } = await sembrado(t);
  const dos = await publicarYAceptar(DOS);
  const opciones = nueva();
  const vuelta = await hacer('volver', { ...opciones, elegida: id });
  assert.deepEqual([vuelta.tipo, vuelta.anterior, vuelta.alias], ['vuelta', dos, { subs: 'v1.0.0', chatbot: 'v2.0.0' }]);
  assert.ok(rutas(opciones.entrega).some((ruta) => ruta.startsWith('subs/v1.1.0/')));
  web.publicacion = opciones.entrega;
  await aceptar(opciones, 'volver');
  assert.deepEqual(puntero(), { formato: 1, vigente: vuelta.id, candidata: null });
});

// ---- Paso del formato 1 al 2 ----

test('sobre una vigente de formato 1 se sube el mismo lote una vez; después se omite', async (t) => {
  const { almacen, web, id, semilla, hacer, ejecutar, nueva, compilada, aceptar, publicarYAceptar, puntero } =
    await sembrado(t, UNO, { formatoUno: true });
  const misma = { ...UNO, fecha: DOS.fecha };
  const opciones = await compilada(misma);
  const candidata = await hacer('publicar', opciones);
  assert.deepEqual([candidata.subir, candidata.anterior], [true, id]);
  assert.deepEqual(candidata.cambios, { conservadas: 22, nuevas: 0, retiradas: 0 });
  exigirFormatoVigente(opciones.entrega);
  assert.deepEqual(leerPublicacion(opciones.entrega).datos.inventario, leerPublicacion(semilla).datos.inventario);
  // La vuelta que se archiva por si falla tampoco es la de formato 1.
  const recuperacion = join(opciones.trabajo, 'recuperacion-releida');
  assert.equal(leerPublicacion(recuperacion).id, candidata.recuperacion);
  exigirFormatoVigente(recuperacion);

  // Los ficheros son los mismos: si la web sigue con la configuración anterior, solo lo dice la cabecera, en los
  // ficheros y las dos portadas. Los dos 404 no la llevan.
  const orden = { entrega: opciones.entrega, anterior: join(opciones.trabajo, 'anterior') };
  const { codigo, datos } = await ejecutar('verificar', orden);
  assert.deepEqual([codigo, datos.contenido, datos.cabeceras, datos.https],
    [1, null, [], { total: 26, fallos: [{ clase: 'https_distinto', n: 24 }] }]);
  web.publicacion = opciones.entrega;
  await hacer('verificar', orden);
  await aceptar(opciones, 'publicar');
  const antes = new Map(almacen.blobs);
  assert.deepEqual(await hacer('publicar', await compilada(misma)),
    { ok: true, orden: 'publicar', subir: false, id: candidata.id });
  assert.deepEqual(almacen.blobs, antes);

  // Y más adelante se puede volver a la de formato 1, sin subirla a ella.
  await publicarYAceptar(DOS);
  const deVuelta = nueva();
  const vuelta = await hacer('volver', { ...deVuelta, elegida: id });
  assert.notEqual(vuelta.id, id);
  assert.deepEqual(vuelta.alias, { subs: 'v1.0.0', chatbot: 'v2.0.0' });
  exigirFormatoVigente(deVuelta.entrega);
  web.publicacion = deVuelta.entrega;
  await aceptar(deVuelta, 'volver');
  assert.equal(puntero().vigente, vuelta.id);
});

test('volver a la propia vigente de formato 1 la pasa al 2 sin compilar', async (t) => {
  const { id, semilla, hacer, nueva } = await sembrado(t, UNO, { formatoUno: true });
  const opciones = nueva();
  const vuelta = await hacer('volver', { ...opciones, elegida: id });
  assert.deepEqual([vuelta.subir, vuelta.anterior], [true, id]);
  exigirFormatoVigente(opciones.entrega);
  assert.deepEqual(rutas(opciones.entrega), rutas(semilla));
});

test('una candidata pendiente de formato 1 no se sube otra vez, pero se vuelve desde ella', async (t) => {
  const { almacen, web, id, hacer, rechazar, nueva, compilada, aceptar, puntero, noAntes } =
    await sembrado(t, UNO, { formatoUno: true });
  // La que habría dejado a medias una ejecución anterior al formato 2.
  const deDos = await compilada(DOS);
  await hacer('publicar', deDos);
  const pendiente = pasarAFormatoUno(deDos.entrega);
  almacen.escribir(`sdk-versiones/publicaciones/${pendiente}.tar.gz`, comprimir(deDos.entrega));
  almacen.escribir(PUNTERO, JSON.stringify({ formato: 1, vigente: id, candidata: pendiente, noAntes: noAntes() }));
  web.publicacion = deDos.entrega; // pudo llegar a servirse

  const antes = new Map(almacen.blobs);
  const { trabajo, entrega } = nueva();
  await rechazar('continuar', { trabajo, entrega }, 'candidata', 'formato_anterior');
  assert.ok(!fs.existsSync(entrega), 'no queda nada que se pueda subir');
  const { ejecucion, intento } = deDos;
  await rechazar('aceptar', { entrega: deDos.entrega, operacion: 'continuar', ejecucion, intento },
    'candidata', 'formato_anterior');
  await rechazar('publicar', await compilada(DOS), 'estado', 'candidata_pendiente');
  assert.deepEqual(almacen.blobs, antes);

  const opciones = nueva();
  const vuelta = await hacer('volver', { ...opciones, elegida: id });
  assert.deepEqual([vuelta.subir, vuelta.anterior], [true, pendiente]);
  exigirFormatoVigente(opciones.entrega);
  const servidas = new Set(rutas(opciones.entrega));
  assert.deepEqual(rutas(deDos.entrega).filter((ruta) => !servidas.has(ruta)), []);

  web.publicacion = opciones.entrega;
  await hacer('verificar', { entrega: opciones.entrega, anterior: join(opciones.trabajo, 'anterior') });
  await aceptar(opciones, 'volver');
  assert.deepEqual(puntero(), { formato: 1, vigente: vuelta.id, candidata: null });
});

test('con otro Strict-Transport-Security, ni se publica sobre la vigente ni se verifica la candidata', async (t) => {
  const { almacen, web, hacer, rechazar, ejecutar, compilada, aceptar } = await sembrado(t);
  const antes = new Map(almacen.blobs);
  web.https = HTTPS_DE_AZURE;
  await rechazar('publicar', await compilada(DOS), 'web', 'no_sirve_la_vigente');
  assert.deepEqual(almacen.blobs, antes);

  web.https = undefined;
  const opciones = await compilada(DOS);
  await hacer('publicar', opciones);
  web.publicacion = opciones.entrega;
  const orden = { entrega: opciones.entrega, anterior: join(opciones.trabajo, 'anterior') };
  const exacta = HTTPS_SOLO_AQUI['Strict-Transport-Security'];
  for (const [https, clase] of [[HTTPS_DE_AZURE, 'https_distinto'], [[exacta, exacta], 'https_repetido']]) {
    web.https = https;
    const { codigo, datos } = await ejecutar('verificar', orden);
    assert.deepEqual([codigo, datos.ok, datos.https.fallos], [1, false, [{ clase, n: datos.https.total }]]);
  }
  web.https = []; // en ninguna respuesta: solo se admite en los 404 esperados
  const { codigo, datos } = await ejecutar('verificar', orden);
  const esperados = 2 + datos.retiradas.total;
  assert.deepEqual([codigo, datos.https.fallos], [1, [{ clase: 'https_ausente', n: datos.https.total - esperados }]]);
  web.https = undefined;
  await hacer('verificar', orden);
  await aceptar(opciones, 'publicar');
});

// ---- Candidata pendiente ----

test('una candidata pendiente impide publicar; continuar la recupera igual y se puede aceptar', async (t) => {
  const { almacen, web, id, hacer, rechazar, nueva, compilada, aceptar, puntero } = await sembrado(t);
  const pendiente = await hacer('publicar', await compilada(DOS));
  const antes = new Map(almacen.blobs);
  await rechazar('publicar', await compilada(TRES), 'estado', 'candidata_pendiente');

  const { trabajo, entrega, ejecucion, intento } = nueva();
  const r = await hacer('continuar', { trabajo, entrega });
  assert.deepEqual([r.subir, r.id], [true, pendiente.id]);
  assert.equal(leerPublicacion(join(trabajo, 'anterior')).id, id, 'queda la base, para comprobar lo retirado');
  assert.deepEqual(almacen.blobs, antes);

  web.publicacion = entrega;
  await hacer('verificar', { entrega, anterior: join(trabajo, 'anterior') });
  await aceptar({ entrega, ejecucion, intento }, 'continuar');
  assert.equal(puntero().vigente, pendiente.id);
});

test('la vuelta se archiva antes de exponer la candidata, conserva sus rutas y pasa a ser la base', async (t) => {
  const { almacen, web, id, hacer, nueva, compilada, aceptar, puntero } = await sembrado(t);
  const deB = await compilada(DOS);
  const pendiente = await hacer('publicar', deB);
  const archivadas = [...almacen.blobs.keys()].filter((nombre) => nombre.includes('/publicaciones/'));
  assert.ok(archivadas.includes(`sdk-versiones/publicaciones/${pendiente.recuperacion}.tar.gz`));
  web.publicacion = deB.entrega; // se sirvió y falló

  const opciones = nueva();
  const vuelta = await hacer('volver', { ...opciones, elegida: id });
  assert.deepEqual([vuelta.id, vuelta.anterior, vuelta.recuperacion], [pendiente.recuperacion, pendiente.id, null]);
  assert.deepEqual([...almacen.blobs.keys()].filter((nombre) => nombre.includes('/publicaciones/')), archivadas);
  const servidas = new Set(rutas(opciones.entrega));
  assert.deepEqual(rutas(deB.entrega).filter((ruta) => !servidas.has(ruta)), []);
  assert.deepEqual(vuelta.alias, { subs: 'v1.0.0', chatbot: 'v2.0.0' });
  assert.deepEqual(puntero(), { formato: 1, vigente: id, candidata: vuelta.id });

  web.publicacion = opciones.entrega;
  await hacer('verificar', { entrega: opciones.entrega, anterior: join(opciones.trabajo, 'anterior') });
  await aceptar(opciones, 'volver');
  assert.deepEqual(puntero(), { formato: 1, vigente: vuelta.id, candidata: null });
  assert.ok(!almacen.blobs.has(`sdk-versiones/aceptadas/${pendiente.id}.json`), 'la candidata fallida no se acepta');
});

test('con una candidata pendiente no se vuelve a un lote que pierda rutas ya servidas', async (t) => {
  const { id, hacer, rechazar, nueva, compilada, publicarYAceptar, puntero } = await sembrado(t);
  const dos = await publicarYAceptar(DOS);
  const pendiente = await hacer('publicar', await compilada(TRES));
  // La primera dejaría fuera los ficheros del widget de la vigente, que la candidata aún conservaba.
  await rechazar('volver', { ...nueva(), elegida: id }, 'vuelta', 'perderia_rutas');
  assert.deepEqual(puntero(), { formato: 1, vigente: dos, candidata: pendiente.id });
  assert.equal((await hacer('volver', { ...nueva(), elegida: dos })).id, pendiente.recuperacion);
});

test('no se expone una candidata cuya vuelta perdería rutas', async (t) => {
  const { almacen, rechazar, compilada } = await sembrado(t);
  const opciones = await compilada(DOS);
  // Un fichero sin hash en el nombre no lo conserva la vuelta.
  guardar(join(opciones.compilado, 'packages/widget/dist'), { 'aparte.js': 'void "aparte";\n' });
  const antes = [...almacen.blobs.keys()].filter((nombre) => !nombre.includes('/publicaciones/'));
  await rechazar('publicar', opciones, 'recuperacion', 'perderia_rutas');
  assert.deepEqual([...almacen.blobs.keys()].filter((nombre) => !nombre.includes('/publicaciones/')), antes);
});

test('verificar exige la anterior y las dos portadas', async (t) => {
  const { raiz, web, semilla, hacer, rechazar, ejecutar, compilada } = await sembrado(t);
  const { trabajo, entrega, ...resto } = await compilada(DOS);
  await hacer('publicar', { trabajo, entrega, ...resto });
  web.publicacion = entrega;
  const orden = { entrega, anterior: join(trabajo, 'anterior') };
  // No necesita el archivo ni su acceso.
  const sinArchivo = { SDK_ARCHIVO_CUENTA: undefined, SDK_ARCHIVO_ACCESO: undefined };
  assert.equal((await ejecutar('verificar', orden, sinArchivo)).codigo, 0);
  assert.equal((await ejecutar('verificar', { entrega })).codigo, 2);
  await rechazar('verificar', { entrega, anterior: entrega }, 'publicacion', 'otra_publicacion');

  web.raizCerrada = true;
  const { codigo, datos } = await ejecutar('verificar', orden);
  assert.deepEqual([codigo, datos.ok, datos.ausencias.estados], [1, false, [404, 404, 404, 404]]);
  web.raizCerrada = false;
  web.publicacion = semilla;
  assert.equal((await ejecutar('verificar', orden)).codigo, 1);

  // El caso que no puede darse: subir la vigente a secas deja sin responder lo que ya se había servido.
  const vuelta = join(raiz, 'vuelta');
  volver({ anterior: entrega, elegida: semilla, salida: vuelta });
  assert.equal((await ejecutar('verificar', { entrega: vuelta, anterior: entrega })).codigo, 1);
});

// ---- Rechazos ----

test('no se vuelve a una publicación sin aceptar ni a un id mal escrito', async (t) => {
  const { hacer, rechazar, nueva, compilada } = await sembrado(t);
  const { id } = await hacer('publicar', await compilada(DOS));
  await rechazar('volver', { ...nueva(), elegida: id }, 'archivo', 'no_aceptada');
  await rechazar('volver', { ...nueva(), elegida: '../actual' }, 'elegida', 'id_no_valido');
});

test('no publica si la web no sirve la vigente, y no anota nada', async (t) => {
  const { raiz, almacen, web, rechazar, compilada } = await sembrado(t);
  const antes = new Map(almacen.blobs);
  // Otro publicador ha cambiado un fichero.
  const ajena = join(raiz, 'ajena');
  fs.cpSync(web.publicacion, ajena, { recursive: true });
  fs.writeFileSync(join(ajena, 'publicable/sitio/widget/v1/loader.js'), 'void "UNO";\n');
  web.publicacion = ajena;
  await rechazar('publicar', await compilada(DOS), 'web', 'no_sirve_la_vigente');
  await rechazar('publicar', await compilada(DOS), 'url', 'no_valida', { SDK_WEB_URL: undefined });
  assert.deepEqual(almacen.blobs, antes);
});

test('si otro mueve el puntero entretanto, se detiene sin pisarlo', async (t) => {
  const { almacen, rechazar, compilada, puntero } = await sembrado(t);
  const ajeno = { formato: 1, vigente: 'c'.repeat(64), candidata: null };
  const contenido = JSON.stringify({ ...ajeno, noAntes: '2026-12-31T10:00:00.000Z' });
  almacen.alterar = (method, nombre) => {
    if (method === 'PUT' && nombre.includes('/candidatas/')) almacen.escribir(PUNTERO, contenido);
  };
  await rechazar('publicar', await compilada(DOS), 'archivo', 'condicion_no_cumplida');
  assert.deepEqual(puntero(), ajeno);
});

test('aceptar exige que la entrega sea la candidata', async (t) => {
  const { almacen, id, hacer, rechazar, compilada, publicarYAceptar, puntero, noAntes } = await sembrado(t);
  const opciones = await compilada(DOS);
  await hacer('publicar', opciones);
  almacen.escribir(PUNTERO, JSON.stringify({ formato: 1, vigente: id, candidata: null, noAntes: noAntes() }));
  const { entrega, ejecucion, intento } = opciones;
  await rechazar('aceptar', { entrega, operacion: 'publicar', ejecucion, intento }, 'estado', 'no_es_la_candidata');
  assert.equal(puntero().vigente, id);
  await publicarYAceptar(TRES);
});

test('un archivo ausente, alterado o que no responde detiene el flujo', async (t) => {
  const { almacen, id, rechazar, compilada } = await sembrado(t);
  const publicacion = `sdk-versiones/publicaciones/${id}.tar.gz`;
  const originales = new Map(almacen.blobs);
  const casos = [
    [() => almacen.blobs.delete(PUNTERO), 'estado', 'puntero_ausente'],
    [() => almacen.escribir(PUNTERO, '{'), 'archivo', 'json_no_valido'],
    [() => almacen.escribir(PUNTERO, 'null'), 'estado', 'puntero_no_valido'],
    [() => almacen.escribir(PUNTERO, `{"formato":1,"vigente":"${id}"}`), 'estado', 'puntero_no_valido'],
    [() => almacen.escribir(PUNTERO, `{"formato":1,"vigente":"${id}","candidata":null,"noAntes":"mañana"}`), 'estado',
      'puntero_no_valido'],
    [() => almacen.blobs.delete(publicacion), 'archivo', 'publicacion_ausente'],
    [() => almacen.escribir(publicacion, 'no es un tar'), 'archivo', 'tar_fallido'],
  ];
  for (const [alterar, paso, clase] of casos) {
    alterar();
    await rechazar('publicar', await compilada(DOS), paso, clase);
    almacen.blobs.clear();
    for (const [nombre, blob] of originales) almacen.blobs.set(nombre, blob);
  }
  for (const [estado, clase] of [[401, 'denegado'], [403, 'denegado'], [500, 'estado_inesperado']]) {
    almacen.alterar = () => estado;
    await rechazar('publicar', await compilada(DOS), 'archivo', clase);
  }
  almacen.alterar = () => { throw new Error(ALMACEN); };
  await rechazar('publicar', await compilada(DOS), 'archivo', 'sin_respuesta');
  assert.deepEqual(almacen.blobs, originales);
});

// ---- Lo que sale de la compilación ----

test('lo dudoso no se puede aprobar: ni al salir ni si llega alterado al trabajo que publica', async (t) => {
  const { almacen, ejecutar, rechazar, admision, compilada } = await sembrado(t);
  const antes = new Map(almacen.blobs);
  const { salida, ...opciones } = admision({ ...DOS, css: INCRUSTADO });
  const { codigo, datos } = await ejecutar('admitir', { ...opciones, salida });
  // La respuesta entera: ni rutas ni huellas con las que reconstruir qué se ha encontrado.
  assert.deepEqual([codigo, datos], [1, {
    ok: false, orden: 'admitir', paso: 'compilado', clase: 'sin_revisar', fallos: [{ clase: 'dato_incrustado', n: 1 }],
  }]);
  assert.ok(!fs.existsSync(salida));
  assert.ok(!fs.existsSync(join(opciones.trabajo, 'detalle.json')));
  assert.equal((await ejecutar('admitir', { ...admision(DOS), aprobadas: 'd'.repeat(64) })).codigo, 2);

  const alterada = await compilada(DOS);
  assert.equal((await ejecutar('publicar', { ...alterada, aprobadas: 'd'.repeat(64) })).codigo, 2);
  fs.writeFileSync(join(alterada.compilado, 'packages/widget/dist/assets/comun.css'), INCRUSTADO);
  await rechazar('publicar', alterada, 'contenido', 'sin_aprobar');
  assert.deepEqual(almacen.blobs, antes);
});

test('lo dudoso que ya está publicado no impide sembrar, publicar ni volver', async (t) => {
  const { web, id, hacer, nueva, aceptar, publicarYAceptar } = await sembrado(t, { ...UNO, css: INCRUSTADO });
  await publicarYAceptar(DOS);
  const opciones = nueva();
  await hacer('volver', { ...opciones, elegida: id });
  const css = join(opciones.entrega, 'publicable/sitio/widget/v1/assets/comun.css');
  assert.equal(fs.readFileSync(css, 'utf8'), INCRUSTADO);
  web.publicacion = opciones.entrega;
  await aceptar(opciones, 'volver');
});

test('con una duda, un indicio de credencial, un fichero inesperado o un enlace no sale nada', async (t) => {
  const { rechazar, admision } = await preparar(t);
  const conFichero = (ruta) => (paquetes) => guardar(paquetes, { [ruta]: 'x\n' });
  const casos = [
    [{ ...DOS, css: CREDENCIAL }, () => undefined, 'compilado', 'no_publicable'],
    [{ ...DOS, css: INCRUSTADO }, () => undefined, 'compilado', 'sin_revisar'],
    [DOS, conFichero('widget/dist/assets/letra.woff2'), 'compilado', 'sin_revisar'],
    [DOS, conFichero('widget/dist/notas.txt'), 'compilado', 'no_previsto'],
    [DOS, conFichero('widget/dist/assets/.env'), 'compilado', 'no_previsto'],
    [DOS, conFichero('chatbot/dist/datos.json'), 'compilado', 'no_previsto'],
    [DOS, conFichero('subscriptions/dist/otro.js'), 'compilado', 'no_previsto'],
    [DOS, (paquetes) => fs.symlinkSync('comun.css', join(paquetes, 'widget/dist/assets/otra.css')), 'paquetes',
      'tipo_no_admitido'],
  ];
  for (const [datos, alterar, paso, clase] of casos) {
    const opciones = admision(datos);
    alterar(opciones.paquetes);
    await rechazar('admitir', opciones, paso, clase);
    assert.ok(!fs.existsSync(opciones.salida));
  }
});

test('de package.json solo salen el nombre y la versión; las declaraciones y las fuentes salen enteras', async (t) => {
  const { hacer, admision } = await preparar(t);
  const opciones = admision(DOS);
  // Lo que se mira de una fuente: firma, tamaño y número de tablas, sin metadatos ni datos privados.
  const letra = Buffer.alloc(64);
  letra.write('wOF2', 'latin1');
  letra.writeUInt32BE(letra.length, 8);
  letra.writeUInt16BE(1, 12);
  guardar(opciones.paquetes, {
    'widget/dist/shell/app.d.ts': 'export {};\n', 'widget/dist/assets/letra-a1.woff2': letra,
  });
  const fichero = 'widget/package.json';
  const original = JSON.parse(fs.readFileSync(join(opciones.paquetes, fichero), 'utf8'));
  fs.writeFileSync(join(opciones.paquetes, fichero), JSON.stringify({ ...original, scripts: { build: 'x' } }));
  assert.equal((await hacer('admitir', opciones)).ficheros, 15);
  assert.deepEqual(JSON.parse(fs.readFileSync(join(opciones.salida, 'packages', fichero), 'utf8')), original);
  assert.ok(fs.existsSync(join(opciones.salida, 'packages/widget/dist/shell/app.d.ts')));
  assert.deepEqual(fs.readFileSync(join(opciones.salida, 'packages/widget/dist/assets/letra-a1.woff2')), letra);
});

test('una versión que no es la del commit detiene la publicación', async (t) => {
  const { raiz, almacen, rechazar, compilada } = await sembrado(t);
  const antes = new Map(almacen.blobs);
  const fuentes = guardarPaquetes(join(raiz, 'otras-fuentes'), TRES);
  await rechazar('publicar', { ...await compilada(DOS), fuentes }, 'paquetes', 'version_distinta');
  assert.deepEqual(almacen.blobs, antes);
});

// ---- Antes de proponer ----

test('un commit que ya no es la punta no se publica, y sin saberlo tampoco', async (t) => {
  const { almacen, github, hacer, rechazar, compilada } = await sembrado(t);
  const antes = new Map(almacen.blobs);
  const superada = await compilada(DOS);
  github.punta = 'c'.repeat(40);
  const { subir, superada: loEsta } = await hacer('publicar', superada);
  assert.deepEqual([subir, loEsta], [false, true]);
  await rechazar('publicar', await compilada(DOS), 'punta', 'sin_acceso', { GH_TOKEN: undefined });
  github.estado = 500;
  await rechazar('publicar', await compilada(DOS), 'punta', 'sin_respuesta');
  assert.deepEqual(almacen.blobs, antes);
});

test('solo se espera si se retiran rutas y no ha caducado lo anterior al último cambio', async (t) => {
  const { reloj, id, hacer, nueva, compilada, publicarYAceptar, noAntes } = await sembrado(t);
  await publicarYAceptar(DOS); // conserva los ficheros de la primera
  assert.deepEqual(reloj.esperas, []);
  assert.equal(Date.parse(noAntes()), reloj.ahora + CADUCIDAD_MS);
  reloj.ahora += 60_000;
  await publicarYAceptar(TRES); // retira los del widget de la primera
  assert.deepEqual(reloj.esperas, [CADUCIDAD_MS - 60_000]);
  reloj.ahora += CADUCIDAD_MS;
  const cuatro = await publicarYAceptar(CUATRO);
  assert.equal(reloj.esperas.length, 1);
  assert.equal((await hacer('publicar', await compilada(CUATRO))).id, cuatro);
  assert.equal(reloj.esperas.length, 1, 'sin cambios no se espera');
  await hacer('volver', { ...nueva(), elegida: id });
  assert.equal(reloj.esperas.length, 2, 'volver también respeta el turno');
});

test('volver a la inmediatamente anterior no espera', async (t) => {
  const { reloj, id, hacer, nueva, publicarYAceptar } = await sembrado(t);
  await publicarYAceptar(DOS);
  assert.equal((await hacer('volver', { ...nueva(), elegida: id })).subir, true);
  assert.deepEqual(reloj.esperas, []);
});

test('un instante imposible en el estado detiene la publicación', async (t) => {
  const { almacen, reloj, rechazar, compilada, publicarYAceptar, puntero } = await sembrado(t);
  await publicarYAceptar(DOS);
  const lejano = new Date(reloj.ahora + 2 * CADUCIDAD_MS).toISOString();
  almacen.escribir(PUNTERO, JSON.stringify({ ...puntero(), noAntes: lejano }));
  await rechazar('publicar', await compilada(TRES), 'estado', 'instante_no_valido');
  assert.deepEqual(reloj.esperas, []);
});

test('recién publicada, una copia en caché se mira otra vez cuando ha caducado; después ya no', async (t) => {
  const { web, semilla, reloj, hacer, rechazar, compilada, publicarYAceptar } = await sembrado(t);
  await publicarYAceptar(DOS);
  const servida = web.publicacion;
  web.publicacion = semilla;
  reloj.alEsperar = () => { web.publicacion = servida; };
  assert.equal((await hacer('publicar', await compilada(DOS))).subir, false);
  assert.deepEqual(reloj.esperas, [CADUCIDAD_MS]);
  web.publicacion = semilla;
  await rechazar('publicar', await compilada(DOS), 'web', 'no_sirve_la_vigente');
  assert.equal(reloj.esperas.length, 1);
});

// ---- Escrituras y órdenes ----

test('solo se escribe con condición, y una versión nunca se reemplaza', async (t) => {
  const { almacen, publicarYAceptar } = await sembrado(t);
  await publicarYAceptar(DOS);
  await publicarYAceptar(TRES);
  const escrituras = almacen.llamadas.filter(({ method }) => method === 'PUT');
  for (const { nombre, headers } of escrituras) {
    if (nombre.startsWith('sdk-versiones/')) assert.equal(headers['If-None-Match'], '*');
    else assert.ok(headers['If-Match'] !== undefined || headers['If-None-Match'] === '*');
  }
  const versiones = escrituras.map(({ nombre }) => nombre).filter((nombre) => nombre !== PUNTERO);
  assert.equal(new Set(versiones).size, versiones.length);
});

test('sin cuenta o acceso válidos no sale ninguna petición; una orden mal escrita da su código', async (t) => {
  const { almacen, ejecutar, rechazar, sembrar } = await preparar(t);
  await rechazar('sembrar', sembrar(), 'archivo', 'cuenta_no_valida', { SDK_ARCHIVO_CUENTA: 'otra.example.test/a' });
  await rechazar('sembrar', sembrar(), 'archivo', 'cuenta_no_valida', { SDK_ARCHIVO_CUENTA: undefined });
  await rechazar('sembrar', sembrar(), 'archivo', 'acceso_no_valido', { SDK_ARCHIVO_ACCESO: undefined });
  const mal = { codigo: 2, datos: { ok: false, clase: 'orden_mal_escrita' } };
  assert.deepEqual(await ejecutar('borrar', {}), mal);
  assert.deepEqual(await ejecutar('volver', { elegida: '' }), mal);
  assert.equal(almacen.llamadas.length, 0);
});
