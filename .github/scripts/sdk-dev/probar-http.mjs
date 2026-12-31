// Pruebas autónomas con un doble en memoria, sin red: node probar-http.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { medir } from "./medir-http.mjs";

const ORIGEN = "https://cdn.example.test";
const MARCA = "marca_que_no_debe_salir";
const MIB = 1024 * 1024;
const bytesDe = (texto) => new TextEncoder().encode(texto);
const sha = (datos) => createHash("sha256").update(datos).digest("hex");
const archivo = (ruta, datos) => ({ ruta, bytes: datos.byteLength, sha256: sha(datos) });
const nunca = () => new Promise(() => {});

const CONTENIDOS = new Map([
  ["subs/latest/ejemplo.js", bytesDe("export const a = 1;")],
  ["subs/v1.2.3/Ejemplo.cjs", bytesDe("module.exports = 1;")],
  ["chatbot/v2.0.0-beta.1/fuentes/letra.woff2", bytesDe("letra")],
  ["widget/v1/shell.html", bytesDe("<p>año</p>")],
  ["widget/v1/vacio.txt", new Uint8Array(0)],
]);
const ARCHIVOS = [...CONTENIDOS].map(([ruta, datos]) => archivo(ruta, datos));
const muchos = (n) => Array.from({ length: n }, (_, i) => `widget/v1/f${i}.js`);

// Doble de fetch. cambiar(ruta) devuelve lo que se altera de esa respuesta.
function servidor(contenidos = CONTENIDOS, cambiar = () => ({})) {
  const registro = { llamadas: [], enVuelo: 0, maximo: 0, cancelados: 0, trozosLeidos: 0 };
  const flujo = (trozos) => {
    let i = 0;
    return new ReadableStream({
      pull(control) {
        if (i < trozos.length) {
          registro.trozosLeidos++;
          const trozo = trozos[i++];
          if (trozo instanceof Error) control.error(trozo);
          else control.enqueue(trozo);
        } else {
          registro.enVuelo--;
          control.close();
        }
      },
      cancel() {
        registro.enVuelo--;
        registro.cancelados++;
      },
    }, { highWaterMark: 0 });
  };
  const obtener = async (url, opciones) => {
    registro.llamadas.push({ url, opciones });
    registro.maximo = Math.max(registro.maximo, ++registro.enVuelo);
    await new Promise((seguir) => setImmediate(seguir));
    const ruta = url.slice(ORIGEN.length + 1);
    const { trozos = [contenidos.get(ruta)], cabeceras = {}, ...resto } = cambiar(ruta);
    const headers = new Headers({ "content-type": "text/javascript", "cache-control": "public, max-age=300" });
    for (const [nombre, valor] of Object.entries(cabeceras)) {
      if (valor === null) headers.delete(nombre);
      else headers.set(nombre, valor);
    }
    return { status: 200, redirected: false, url, headers, body: flujo(trozos), ...resto };
  };
  return { obtener, registro };
}

const falla = async (clase, indice, obtener, archivos = ARCHIVOS, origen = ORIGEN) =>
  assert.deepEqual(await medir(origen, archivos, obtener), { ok: false, clase, indice });
// Un único fichero cuya respuesta se altera.
const fallaCon = async (clase, cambio) => {
  const { obtener, registro } = servidor(CONTENIDOS, () => cambio);
  await falla(clase, 0, obtener, ARCHIVOS.slice(0, 1));
  return registro;
};
const prohibido = () => assert.fail("no debía pedir nada");

const pruebas = {
  async "entrega el inventario en el orden pedido y con los seis campos"() {
    const { obtener } = servidor(CONTENIDOS, (ruta) => (ruta.endsWith(".html")
      ? { cabeceras: { "content-type": "Text/HTML; charset=UTF-8", "access-control-allow-origin": "*", "x-otra": MARCA } }
      : {}));
    const r = await medir(ORIGEN, ARCHIVOS, obtener);
    assert.deepEqual(r, {
      ok: true,
      inventario: ARCHIVOS.map((a) => ({
        ...a,
        tipo: a.ruta.endsWith(".html") ? "text/html" : "text/javascript",
        cache: "public, max-age=300",
        cors: a.ruta.endsWith(".html") ? "*" : "",
      })),
    });
  },
  async "pide cada ruta una vez, por GET y sin credenciales ni cabeceras"() {
    const { obtener, registro } = servidor();
    await medir(ORIGEN, ARCHIVOS, obtener);
    assert.deepEqual(registro.llamadas.map((l) => l.url), ARCHIVOS.map((a) => `${ORIGEN}/${a.ruta}`));
    for (const { opciones: { signal, ...resto } } of registro.llamadas) {
      assert.ok(signal instanceof AbortSignal);
      assert.deepEqual(resto, { method: "GET", redirect: "error", credentials: "omit" });
    }
  },
  async "no pasa de tres peticiones en vuelo"() {
    const contenidos = new Map(muchos(10).map((ruta) => [ruta, bytesDe(ruta)]));
    const { obtener, registro } = servidor(contenidos);
    const r = await medir(ORIGEN, [...contenidos].map(([ruta, datos]) => archivo(ruta, datos)), obtener);
    assert.equal(r.ok, true);
    assert.equal(registro.llamadas.length, 10);
    assert.equal(registro.maximo, 3);
  },
  async "acepta un cuerpo troceado y un cuerpo nulo de cero bytes"() {
    const datos = CONTENIDOS.get(ARCHIVOS[0].ruta);
    const troceado = servidor(CONTENIDOS, () => ({ trozos: [datos.slice(0, 3), datos.slice(3)] }));
    assert.equal((await medir(ORIGEN, ARCHIVOS.slice(0, 1), troceado.obtener)).ok, true);
    const nulo = servidor(CONTENIDOS, () => ({ body: null }));
    assert.equal((await medir(ORIGEN, ARCHIVOS.slice(-1), nulo.obtener)).ok, true);
  },

  async "rechaza orígenes no admitidos sin pedir nada"() {
    const malos = [
      "http://cdn.example.test", `${ORIGEN}/`, `${ORIGEN}:443`, `${ORIGEN}/ruta`, `${ORIGEN}?a`, `${ORIGEN}\n`,
      "https://u:p@cdn.example.test", "https://localhost", "https://127.0.0.1", "https://[::1]",
      "https://CDN.example.test", "https://-a.test", "https://a..test", "", null, [ORIGEN],
    ];
    for (const malo of malos) await falla("origen_invalido", -1, prohibido, ARCHIVOS, malo);
  },
  async "exige obtener y una lista con contenido"() {
    for (const malo of [undefined, null, {}]) await falla("obtener_invalido", -1, malo);
    for (const mala of [null, {}, []]) await falla("lista_invalida", -1, prohibido, mala);
  },
  async "rechaza rutas no admitidas y señala su índice"() {
    const malas = [
      "", "/subs/latest/a.js", "otra/latest/a.js", "subs/a.js", "subs/1.2.3/a.js", "subs/v1.2/a.js", "subs/v01.2.3/a.js",
      "subs/latest", "subs/latest/", "widget/v2/a.js", "subs/latest//a.js", "subs/latest/../a.js", "subs/latest/./a.js",
      "subs/latest/.oculto.js", "subs/latest/.x/a.js", "subs/latest/.js", "subs/latest/a.exe", "subs/latest/a.JS",
      "subs/latest/a", "subs/latest/a b.js", "subs/latest/a%2e.js", "subs/latest/a.js?x", "subs/latest/a\\b.js",
      "subs/latest/ñ.js", "subs/latest/a.js\n", `subs/latest/${"a".repeat(600)}.js`, 7,
    ];
    for (const ruta of malas) {
      await falla("archivo_invalido", 1, prohibido, [ARCHIVOS[0], { ...ARCHIVOS[1], ruta }]);
    }
  },
  async "rechaza fichas incompletas, con campos de más o repetidas"() {
    const [base] = ARCHIVOS;
    const { bytes, ...incompleta } = base;
    const malas = [
      null, 7, [], incompleta, { ...base, tipo: "x" }, { ...base, bytes: -1 }, { ...base, bytes: 1.5 },
      { ...base, bytes: "19" }, { ...base, bytes: 2 * MIB + 1 }, { ...base, sha256: base.sha256.toUpperCase() },
      { ...base, sha256: "a" },
    ];
    for (const mala of malas) await falla("archivo_invalido", 0, prohibido, [mala]);
    await falla("ruta_repetida", 2, prohibido, [ARCHIVOS[0], ARCHIVOS[1], ARCHIVOS[0]]);
  },
  async "aplica los límites de número y de tamaño total"() {
    const lista = (n, bytes) => muchos(n).map((ruta) => ({ ruta, bytes, sha256: "a".repeat(64) }));
    await falla("lista_invalida", -1, prohibido, lista(2001, 0));
    await falla("total_excedido", 30, prohibido, lista(31, 2 * MIB));
    // En el límite exacto la validación pasa y se llega a pedir.
    const caida = async () => { throw new Error(MARCA); };
    await falla("red", 0, caida, lista(2000, 0));
    await falla("red", 0, caida, lista(30, 2 * MIB));
  },

  async "rechaza cualquier estado distinto de 200 y libera el cuerpo"() {
    for (const status of [204, 206, 301, 304, 403, 404, 500]) {
      assert.equal((await fallaCon("estado", { status })).cancelados, 1);
    }
  },
  async "rechaza una respuesta redirigida o de otra dirección"() {
    await fallaCon("redireccion", { redirected: true });
    await fallaCon("redireccion", { url: `${ORIGEN}/${MARCA}` });
  },
  async "deja de leer en cuanto sobra un byte"() {
    const datos = CONTENIDOS.get(ARCHIVOS[0].ruta);
    const registro = await fallaCon("longitud", { trozos: [datos, bytesDe("x"), bytesDe(MARCA), bytesDe(MARCA)] });
    assert.equal(registro.trozosLeidos, 2);
    assert.equal(registro.cancelados, 1);
  },
  async "rechaza un cuerpo corto, vacío o de otro contenido"() {
    const datos = CONTENIDOS.get(ARCHIVOS[0].ruta);
    await fallaCon("longitud", { trozos: [datos.slice(1)] });
    await fallaCon("longitud", { trozos: [] });
    await fallaCon("longitud", { body: null });
    await fallaCon("huella", { trozos: [datos.map((b) => b ^ 1)] });
  },
  async "rechaza cabeceras ausentes o un tipo sin forma"() {
    await fallaCon("cabecera_ausente", { cabeceras: { "content-type": null } });
    await fallaCon("cabecera_ausente", { cabeceras: { "cache-control": null } });
    await fallaCon("tipo_invalido", { cabeceras: { "content-type": MARCA } });
  },
  async "convierte los errores ajenos en una clase"() {
    const uno = ARCHIVOS.slice(0, 1);
    await falla("red", 0, async () => { throw new Error(MARCA); }, uno);
    await falla("red", 0, () => { throw new Error(MARCA); }, uno);
    await falla("respuesta_invalida", 0, async () => undefined, uno);
    await fallaCon("respuesta_invalida", { body: undefined });
    await fallaCon("red", { trozos: [bytesDe("e"), new Error(MARCA)] });
  },
  async "se detiene al primer fallo, corta lo que está en vuelo y no reintenta"() {
    const llamadas = [];
    const obtener = (url, { signal }) => {
      llamadas.push(signal);
      return llamadas.length === 2 ? Promise.reject(new Error(MARCA)) : nunca();
    };
    const lista = muchos(10).map((ruta) => archivo(ruta, bytesDe(ruta)));
    await falla("red", 1, obtener, lista);
    assert.equal(llamadas.length, 3);
    assert.ok(llamadas.every((signal) => signal.aborted));
  },
  async "corta por plazo aunque obtener o el cuerpo no respondan"() {
    const original = AbortSignal.timeout;
    const plazos = [];
    AbortSignal.timeout = (ms) => {
      plazos.push(ms);
      const control = new AbortController();
      setImmediate(() => setImmediate(() => setImmediate(() => control.abort())));
      return control.signal;
    };
    try {
      await falla("plazo", 0, nunca, ARCHIVOS.slice(0, 1));
      await fallaCon("plazo", { body: new ReadableStream({ pull: nunca }) });
    } finally {
      AbortSignal.timeout = original;
    }
    assert.equal(plazos.length, 2);
    assert.ok(plazos.every((ms) => ms > 0 && ms <= 60_000));
  },
};

let fallidas = 0;
for (const [nombre, prueba] of Object.entries(pruebas)) {
  try {
    await prueba();
    console.log(`ok    ${nombre}`);
  } catch (error) {
    fallidas++;
    console.error(`FALLO ${nombre}: ${error.message}`);
  }
}
console.log(`${Object.keys(pruebas).length - fallidas} bien, ${fallidas} mal`);
process.exitCode = fallidas > 0 ? 1 : 0;
