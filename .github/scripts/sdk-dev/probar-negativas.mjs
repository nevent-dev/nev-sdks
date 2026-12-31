// Pruebas autónomas con dobles en memoria, sin red: node probar-negativas.mjs
// Los secretos son relleno y se montan por trozos.
import assert from "node:assert/strict";
import { comprobarAusencias } from "./negativas.mjs";

const BASE = "https://sdk.example.test";
const RUTAS = ["/", "/index.html", "/staticwebapp.config.json", "/archivo-que-no-existe.js"];
const VACIA = "<!-- SDK -->\n";
const MARCA = "marca_que_no_debe_salir";
const une = (...trozos) => trozos.join("");
const nunca = () => new Promise(() => {});

// Doble de fetch. Por defecto, 403 como el origen anterior; cambiar(indice) lo altera.
function servidor(cambiar = () => ({})) {
  const registro = { llamadas: [], enVuelo: 0, maximo: 0, cancelados: 0, trozosLeidos: 0 };
  const flujo = (trozos) => {
    let i = 0;
    return new ReadableStream({
      pull(control) {
        if (i === trozos.length) {
          control.close();
          return;
        }
        registro.trozosLeidos++;
        const trozo = trozos[i++];
        if (trozo instanceof Error) control.error(trozo);
        else control.enqueue(typeof trozo === "string" ? new TextEncoder().encode(trozo) : trozo);
      },
      cancel() {
        registro.cancelados++;
      },
    }, { highWaterMark: 0 });
  };
  const solicitar = async (url, opciones) => {
    registro.llamadas.push({ url, opciones });
    registro.maximo = Math.max(registro.maximo, ++registro.enVuelo);
    await new Promise((seguir) => setImmediate(seguir));
    registro.enVuelo--;
    const { tipo = "text/html", cabeceras = {}, trozos = [`<h1>Error</h1> ${MARCA}`], ...resto } =
      cambiar(RUTAS.indexOf(url.slice(BASE.length)));
    const headers = new Headers({ ...(tipo === null ? {} : { "content-type": tipo }), ...cabeceras });
    return { status: 403, redirected: false, url, headers, body: flujo(trozos), ...resto };
  };
  return { solicitar, registro };
}

async function mide(solicitar, base = BASE) {
  const r = await comprobarAusencias(base, solicitar);
  const texto = JSON.stringify(r);
  assert.ok(!texto.includes(MARCA) && !texto.includes("/"), "el resultado revela datos");
  assert.deepEqual(Object.keys(r), ["ok", "total", "aceptadas", "raizVacia", "estados", "fallos"]);
  assert.equal(r.ok, r.fallos.length === 0);
  return r;
}
const responde = (cambio) => mide(servidor(() => cambio).solicitar);
// Altera una sola ruta y exige que solo falle esa.
async function falla(clase, cambio, indice = 3) {
  const { solicitar, registro } = servidor((i) => (i === indice ? cambio : {}));
  const r = await mide(solicitar);
  assert.deepEqual(r.fallos, [{ clase, indice }]);
  assert.equal(r.aceptadas, 3);
  assert.equal(registro.llamadas.length, 4);
  return { r, registro };
}

const CONFIGURACION = JSON.stringify({ navigationFallback: { rewrite: "/index.html" }, routes: [] });
const APLICACION = '<!doctype html><html><body><div id="root"></div></body></html>';

const pruebas = {
  async "acepta un 403 en las cuatro rutas, como el origen anterior"() {
    assert.deepEqual(await responde({}), {
      ok: true, total: 4, aceptadas: 4, raizVacia: 0, estados: [403, 403, 403, 403], fallos: [],
    });
  },
  async "acepta 401, 403 y 404 con cuerpos de error genéricos"() {
    const genericos = [
      { trozos: [] },
      { body: null },
      { trozos: ["<!DOCTYPE html><html><head><style>a{}</style></head><body><h1>404: Not Found</h1></body></html>"] },
      { tipo: "application/xml", trozos: ["<?xml version='1.0'?><Error><Code>ResourceNotFound</Code></Error>"] },
      { tipo: "application/json", trozos: ['{"error":{"code":"NotFound","message":"/staticwebapp.config.json"}}'] },
      { tipo: null, trozos: ["Forbidden"] },
      { tipo: "text/javascript", trozos: [] },
    ];
    for (const status of [401, 403, 404]) {
      for (const generico of genericos) {
        const r = await responde({ status, ...generico });
        assert.equal(r.ok, true);
        assert.deepEqual(r.estados, Array(4).fill(status));
      }
    }
  },
  async "acepta la raíz vacía exacta en / y en /index.html"() {
    for (const tipo of ["text/html", "Text/HTML; charset=utf-8"]) {
      const { solicitar } = servidor((i) => (i < 2 ? { status: 200, tipo, trozos: ["<!-- SDK", " -->\n"] } : { status: 404 }));
      assert.deepEqual(await mide(solicitar), {
        ok: true, total: 4, aceptadas: 4, raizVacia: 2, estados: [200, 200, 404, 404], fallos: [],
      });
    }
  },
  async "pide solo las cuatro rutas, una vez, de una en una y sin credenciales"() {
    const { solicitar, registro } = servidor();
    await mide(solicitar);
    assert.deepEqual(registro.llamadas.map((l) => l.url), RUTAS.map((ruta) => `${BASE}${ruta}`));
    assert.equal(registro.maximo, 1);
    for (const { opciones: { signal, ...resto } } of registro.llamadas) {
      assert.ok(signal instanceof AbortSignal);
      assert.deepEqual(resto, { method: "GET", redirect: "error", credentials: "omit" });
    }
  },

  async "rechaza una raíz casi vacía"() {
    const casi = ["", "<!-- SDK -->", "<!-- SDK -->\r\n", "<!-- SDK -->\n\n", " <!-- SDK -->\n", "<!-- sdk -->\n", `\uFEFF${VACIA}`, "<!--SDK-->\n"];
    for (const texto of casi) {
      for (const indice of [0, 1]) await falla("estado_no_admitido", { status: 200, trozos: [texto] }, indice);
    }
    for (const tipo of [null, "text/plain", "application/octet-stream"]) {
      await falla("estado_no_admitido", { status: 200, tipo, trozos: [VACIA] }, 0);
    }
  },
  async "rechaza la raíz vacía en las rutas técnicas o inexistentes"() {
    for (const indice of [2, 3]) await falla("estado_no_admitido", { status: 200, trozos: [VACIA] }, indice);
  },
  async "rechaza cualquier otro estado y lo informa"() {
    for (const status of [200, 204, 206, 400, 405, 410, 429, 500, 503]) {
      const { r } = await falla("estado_no_admitido", { status });
      assert.deepEqual(r.estados, [403, 403, 403, status]);
    }
  },
  async "rechaza redirecciones"() {
    for (const status of [301, 302, 307, 308]) {
      const { r } = await falla("redireccion", { status, cabeceras: { location: `/${MARCA}` } }, 1);
      assert.equal(r.estados[1], status);
    }
    await falla("redireccion", { redirected: true });
    await falla("redireccion", { url: `${BASE}/${MARCA}` });
  },
  async "rechaza la configuración, aunque venga con un error"() {
    const escapada = CONFIGURACION.replaceAll('"', "&quot;");
    for (const status of [200, 403, 404]) {
      for (const texto of [CONFIGURACION, `<pre>${escapada}</pre>`, '{ "routes" : [ ] }']) {
        await falla("configuracion", { status, tipo: "application/json", trozos: [texto] }, 2);
      }
    }
  },
  async "rechaza contenido de bibliotecas, aunque venga con un error"() {
    const textos = [
      "export default { a: 1 };", "var a;\nexport { a };", "module.exports = {};", 'customElements.define("x-a", A);',
      "a();\n//# sourceMappingURL=a.js.map", '{"files":{"a.js":"sha384-AAAA"}}',
    ];
    for (const status of [200, 404]) {
      for (const texto of textos) await falla("biblioteca", { status, tipo: "text/plain", trozos: [texto] });
      for (const tipo of ["text/javascript", "application/javascript; charset=utf-8", "text/css", "font/woff2"]) {
        await falla("biblioteca", { status, tipo, trozos: ["x"] });
      }
    }
  },
  async "rechaza una página de aplicación por defecto"() {
    const paginas = [
      APLICACION, "<main class='x' id=app >", "<app-root></app-root>", '<script type="module" src="/x.js"></script>',
      '<script defer src="/assets/x.js"></script>', "<script src=static/x.js></script>",
    ];
    for (const status of [200, 403, 404]) {
      for (const pagina of paginas) await falla("pagina_aplicacion", { status, trozos: [pagina] }, 0);
    }
  },
  async "rechaza secretos en el cuerpo o en una cabecera"() {
    const secretos = [
      une("-----BEGIN ", "RSA PRIVATE KEY-----"),
      une("Account", "Key=", "A".repeat(86), "=="),
      une("https://x.example.test/a?sv=1&", "sig=", "A".repeat(43)),
      une("AK", "IA", "A".repeat(16)),
      une("ey", "J", "a".repeat(20), ".ey", "J", "b".repeat(20), ".", "c".repeat(43)),
      une("gh", "p_", "a1".repeat(18)),
      une("mongodb://usuario:", "relleno", "@x.example.test"),
    ];
    for (const secreto of secretos) {
      await falla("secreto", { status: 404, trozos: [`<p>${secreto}</p>`] });
      await falla("secreto", { cabeceras: { "x-detalle": secreto } });
    }
  },
  async "si hay varios motivos, prevalece el más grave"() {
    const secreto = une("AK", "IA", "A".repeat(16));
    await falla("secreto", { status: 200, trozos: [`${APLICACION}${CONFIGURACION} ${secreto}`] });
    await falla("configuracion", { status: 200, trozos: [`${APLICACION}${CONFIGURACION}`] });
  },
  async "sigue con las demás rutas tras un fallo"() {
    const cambios = [{ status: 200, trozos: [APLICACION] }, { status: 302 }, { status: 404 }, { status: 500 }];
    const r = await mide(servidor((i) => cambios[i]).solicitar);
    assert.deepEqual(r, {
      ok: false, total: 4, aceptadas: 1, raizVacia: 0, estados: [200, 302, 404, 500],
      fallos: [
        { clase: "pagina_aplicacion", indice: 0 }, { clase: "redireccion", indice: 1 },
        { clase: "estado_no_admitido", indice: 3 },
      ],
    });
  },

  async "deja de leer un cuerpo excesivo y rechaza uno opaco"() {
    const trozo = new Uint8Array(100 * 1024).fill(97);
    const { registro } = await falla("cuerpo_excesivo", { trozos: Array(10).fill(trozo) }, 0);
    assert.equal(registro.trozosLeidos, 3 + 3); // tres de aquí y uno de cada una de las demás
    assert.equal(registro.cancelados, 1);
    await falla("cuerpo_opaco", { trozos: [new Uint8Array([1, 0, 2])] });
  },
  async "convierte los errores ajenos en una clase, sin estado si no lo hubo"() {
    const fallan = [
      ["red", async () => { throw new Error(MARCA); }],
      ["red", () => { throw new Error(MARCA); }],
      ["respuesta_invalida", async () => undefined],
      ["respuesta_invalida", async () => ({ status: "403" })],
      ["respuesta_invalida", async () => ({ status: 0 })],
    ];
    for (const [clase, solicitar] of fallan) {
      const r = await mide(solicitar);
      assert.deepEqual(r.estados, [null, null, null, null]);
      assert.deepEqual(r.fallos, RUTAS.map((_, indice) => ({ clase, indice })));
    }
    await falla("respuesta_invalida", { body: undefined });
    await falla("respuesta_invalida", { headers: undefined });
    await falla("red", { trozos: ["a", new Error(MARCA)] });
  },
  async "corta por plazo aunque solicitar o el cuerpo no respondan"() {
    const original = AbortSignal.timeout;
    const plazos = [];
    AbortSignal.timeout = (ms) => {
      plazos.push(ms);
      const control = new AbortController();
      setImmediate(() => setImmediate(() => setImmediate(() => control.abort())));
      return control.signal;
    };
    try {
      const mudo = await mide(nunca);
      assert.deepEqual(mudo.fallos.map((f) => f.clase), Array(4).fill("plazo"));
      const colgado = await mide(async (url) => ({
        status: 403, redirected: false, url, headers: new Headers(), body: new ReadableStream({ pull: nunca }),
      }));
      assert.deepEqual(colgado.fallos.map((f) => f.clase), Array(4).fill("plazo"));
      assert.deepEqual(colgado.estados, [403, 403, 403, 403]);
    } finally {
      AbortSignal.timeout = original;
    }
    assert.ok(plazos.every((ms) => ms > 0 && ms <= 15_000));
  },
  async "no pide nada si falta solicitar o la base no es válida"() {
    const nada = (clase) => ({
      ok: false, total: 0, aceptadas: 0, raizVacia: 0, estados: [], fallos: [{ clase, indice: -1 }],
    });
    for (const malo of [undefined, null, {}]) assert.deepEqual(await mide(malo), nada("solicitar_invalido"));
    const prohibido = () => assert.fail("no debía pedir nada");
    const malas = [
      "http://sdk.example.test", `${BASE}/`, `${BASE}:443`, `${BASE}/ruta`, `${BASE}?a`, `${BASE}\n`, "https://localhost",
      "https://127.0.0.1", "https://u:p@sdk.example.test", "https://SDK.example.test", "", null, [BASE],
    ];
    for (const mala of malas) assert.deepEqual(await mide(prohibido, mala), nada("base_invalida"));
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
