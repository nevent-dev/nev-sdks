// Pruebas autónomas con dobles en memoria, sin red: node probar-origenes.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { origenes } from "./origenes.mjs";

const ANTERIOR = "https://antigua.example.test";
const NUEVA = "https://nueva.example.test";
const ORIGIN = "https://origen-sintetico.invalid";
const MARCA = "marca_que_no_debe_salir";
const CORTA = "public, max-age=300";
const FIJA = "public, max-age=31536000, immutable";

// Las nueve que se eligen, en el orden en que se piden.
const ELEGIDAS = [
  "subs/latest/subs.js", "subs/latest/subs.cjs", "subs/v1.0.0/subs.js", "chatbot/latest/locales/en-1.js",
  "chatbot/latest/chatbot.js", "chatbot/latest/chatbot.mjs", "chatbot/v1.0.0/chatbot.js", "widget/v1/loader.js",
  "widget/v1/letra.woff2",
];
const OTRAS = [
  "subs/latest/subs.js.map", "subs/latest/z.js", "subs/v1.1.0/subs.js", "chatbot/latest/locales/es-1.js",
  "chatbot/latest/locales/es-1.js.map", "widget/v1/shell.html", "widget/v1/otra.woff2", "chatbot/v1.0.0/letra.woff2",
];
const contenido = (ruta) => new TextEncoder().encode(`${MARCA} ${ruta}`);
const cacheDe = (ruta) => (/\/v\d+\./.test(ruta) ? FIJA : CORTA);
const corsDe = (ruta) => (ruta.startsWith("chatbot/") ? "*" : null);
function tipoDe(ruta, web) {
  if (ruta.endsWith(".cjs") && web === "anterior") return "binary/octet-stream";
  if (ruta.endsWith(".woff2")) return "font/woff2";
  if (ruta.endsWith(".html")) return "text/html";
  return ruta.endsWith(".map") ? "application/json" : "text/javascript";
}
const INVENTARIO = [...OTRAS, ...ELEGIDAS].map((ruta) => ({
  ruta, bytes: contenido(ruta).length, sha256: createHash("sha256").update(contenido(ruta)).digest("hex"),
  tipo: tipoDe(ruta, "anterior"), cache: cacheDe(ruta), cors: corsDe(ruta) ?? "",
}));
const pos = (ruta) => {
  const indice = INVENTARIO.findIndex((f) => f.ruta === ruta);
  assert.notEqual(indice, -1);
  return indice;
};

// Doble de fetch para las dos webs. cambiar({web, ruta, con}) altera una respuesta.
function servidor(cambiar = () => ({})) {
  const llamadas = [];
  const solicitar = async (url, opciones) => {
    const web = url.startsWith(`${ANTERIOR}/`) ? "anterior" : "nueva";
    const ruta = url.slice((web === "anterior" ? ANTERIOR : NUEVA).length + 1);
    const con = opciones.headers !== undefined;
    llamadas.push({ web, ruta, con, opciones });
    const { cabeceras = {}, datos = contenido(ruta), ...resto } = cambiar({ web, ruta, con }) ?? {};
    const cache = cacheDe(ruta);
    const todas = {
      "content-type": tipoDe(ruta, web),
      "cache-control": web === "nueva" ? cache.split(", ").reverse().join(",") : cache,
      "access-control-allow-origin": corsDe(ruta),
      ...cabeceras,
    };
    const headers = new Headers(Object.entries(todas).filter(([, valor]) => valor !== null));
    return { status: 200, redirected: false, url, headers, body: new Response(datos).body, ...resto };
  };
  return { solicitar, llamadas };
}

async function mide(solicitar, { inventario = INVENTARIO, anterior = ANTERIOR, nueva = NUEVA } = {}) {
  const r = await origenes(anterior, nueva, inventario, solicitar);
  const texto = JSON.stringify(r);
  for (const dato of [MARCA, "/", "example", "max-age", ".js"]) assert.ok(!texto.includes(dato), "el resultado revela datos");
  assert.equal(r.ok, r.fallos.length === 0);
  return r;
}
// Altera la respuesta de una ruta y exige exactamente ese fallo y las demás muestras bien.
async function falla(ruta, cambiar, clase, n) {
  const { solicitar, llamadas } = servidor((p) => (p.ruta === ruta ? cambiar(p) : {}));
  const r = await mide(solicitar);
  assert.deepEqual(r.fallos, [{ clase, indice: pos(ruta), n }]);
  assert.equal(r.correctas, 8);
  return { r, llamadas: llamadas.filter((l) => l.ruta === ruta) };
}
const enNueva = (cambio) => ({ web }) => (web === "nueva" ? cambio : {});
const enAnterior = (cambio) => ({ web }) => (web === "anterior" ? cambio : {});

const pruebas = {
  async "acredita dos webs equivalentes, con el .cjs corregido y otro orden de caché"() {
    assert.deepEqual(await mide(servidor().solicitar), {
      ok: true, muestras: 9, correctas: 9, peticiones: 90, corsSoloConOrigin: { anterior: 0, nueva: 0 }, fallos: [],
    });
  },
  async "elige la misma muestra con cualquier orden del inventario"() {
    for (const inventario of [INVENTARIO, [...INVENTARIO].reverse()]) {
      const { solicitar, llamadas } = servidor();
      await mide(solicitar, { inventario });
      assert.deepEqual([...new Set(llamadas.map((l) => l.ruta))], ELEGIDAS);
    }
  },
  async "calienta una vez y mide en los dos órdenes, con y sin Origin"() {
    const { solicitar, llamadas } = servidor();
    await mide(solicitar);
    assert.deepEqual(llamadas.slice(0, 10).map((l) => `${l.web} ${l.con ? "con" : "sin"}`), [
      "anterior sin", "nueva sin",
      "anterior sin", "anterior con", "nueva sin", "nueva con",
      "nueva con", "nueva sin", "anterior con", "anterior sin",
    ]);
    for (const { con, opciones: { signal, ...resto } } of llamadas) {
      assert.ok(signal instanceof AbortSignal);
      const comunes = { method: "GET", redirect: "error", credentials: "omit" };
      assert.deepEqual(resto, con ? { ...comunes, headers: { Origin: ORIGIN } } : comunes);
    }
  },
  async "no modifica el inventario"() {
    const copia = structuredClone(INVENTARIO);
    await mide(servidor().solicitar);
    assert.deepEqual(INVENTARIO, copia);
  },

  async "admite que CORS solo llegue con Origin, y lo cuenta"() {
    const { solicitar } = servidor(({ web, con }) =>
      (web === "anterior" && !con ? { cabeceras: { "access-control-allow-origin": null } } : {}));
    const r = await mide(solicitar);
    assert.equal(r.ok, true);
    assert.deepEqual(r.corsSoloConOrigin, { anterior: 4, nueva: 0 });
  },
  async "exige * en chatbot y nada en los demás"() {
    const cors = (valor) => ({ cabeceras: { "access-control-allow-origin": valor } });
    const chatbot = "chatbot/latest/chatbot.js";
    await falla(chatbot, ({ web, con }) => (web === "nueva" && con ? cors(null) : {}), "nueva_cors_incorrecto", 2);
    await falla(chatbot, enNueva(cors(ORIGIN)), "nueva_cors_incorrecto", 4);
    await falla(chatbot, enAnterior(cors("null")), "anterior_cors_incorrecto", 4);
    for (const ruta of ["subs/latest/subs.js", "widget/v1/letra.woff2"]) {
      await falla(ruta, enNueva(cors("*")), "nueva_cors_incorrecto", 4);
      await falla(ruta, ({ web, con }) => (web === "nueva" && con ? cors(ORIGIN) : {}), "nueva_cors_incorrecto", 2);
    }
  },
  async "descubre una CDN que guarda la respuesta sin CORS y la sirve a todos"() {
    const guardadas = new Map();
    const { solicitar } = servidor(({ web, ruta, con }) => {
      if (web !== "nueva" || corsDe(ruta) === null) return {};
      if (!guardadas.has(ruta)) guardadas.set(ruta, con ? "*" : null);
      return { cabeceras: { "access-control-allow-origin": guardadas.get(ruta) } };
    });
    const r = await mide(solicitar);
    const esperados = ELEGIDAS.filter((ruta) => ruta.startsWith("chatbot/"));
    assert.deepEqual(r.fallos, esperados.map((ruta) => ({ clase: "nueva_cors_incorrecto", indice: pos(ruta), n: 2 })));
    assert.deepEqual(r.corsSoloConOrigin, { anterior: 0, nueva: 0 });
  },
  async "rechaza otra caché u otro tipo en la web nueva"() {
    for (const cache of ["no-store", FIJA, "public"]) {
      await falla("subs/latest/subs.js", enNueva({ cabeceras: { "cache-control": cache } }), "cache_cambiada", 4);
    }
    const tipo = (valor) => enNueva({ cabeceras: { "content-type": valor } });
    await falla("subs/latest/subs.cjs", tipo("binary/octet-stream"), "tipo_destino_incorrecto", 4);
    await falla("chatbot/latest/chatbot.mjs", tipo("text/plain"), "tipo_destino_incorrecto", 4);
    await falla("widget/v1/letra.woff2", tipo("application/octet-stream"), "tipo_cambiado", 4);
  },
  async "rechaza una diferencia que solo aparece con Origin"() {
    const cambio = ({ web, con }) => (web === "nueva" && con ? { cabeceras: { "cache-control": "no-store" } } : {});
    await falla("widget/v1/loader.js", cambio, "cache_cambiada", 2);
  },
  async "avisa si la web anterior ya no es la del inventario"() {
    const { solicitar } = servidor(() => ({ cabeceras: { "cache-control": "public, max-age=60" } }));
    const r = await mide(solicitar);
    assert.deepEqual(r.fallos, ELEGIDAS.map((ruta) => ({ clase: "anterior_cambiada", indice: pos(ruta), n: 4 })));
  },

  async "rechaza estado, contenido o redirección, por web, y no insiste en esa muestra"() {
    const ruta = "chatbot/v1.0.0/chatbot.js";
    const alterado = contenido(ruta).map((b, i) => (i === 0 ? b ^ 1 : b));
    const casos = [
      [{ status: 404 }, "estado"], [{ datos: alterado }, "huella"], [{ datos: contenido(`${ruta}x`) }, "longitud"],
      [{ redirected: true }, "redireccion"], [{ url: `${NUEVA}/${MARCA}` }, "redireccion"],
      [{ cabeceras: { "cache-control": null } }, "cabecera_ausente"],
    ];
    for (const [cambio, clase] of casos) {
      assert.equal((await falla(ruta, enNueva(cambio), `nueva_${clase}`, 1)).llamadas.length, 2);
      assert.equal((await falla(ruta, enAnterior(cambio), `anterior_${clase}`, 1)).llamadas.length, 1);
    }
  },
  async "detecta un contenido que solo cambia con Origin"() {
    const cambio = ({ web, con }) => (web === "nueva" && con ? { datos: new TextEncoder().encode(MARCA) } : {});
    await falla("subs/v1.0.0/subs.js", cambio, "nueva_longitud", 1);
  },
  async "pide los .mjs por su ruta real y no acepta la de su .js"() {
    const ruta = "chatbot/latest/chatbot.mjs";
    const otra = { url: `${NUEVA}/chatbot/latest/chatbot.js` };
    const { llamadas } = await falla(ruta, enNueva(otra), "nueva_redireccion", 1);
    assert.equal(llamadas.length, 2);
  },
  async "si solicitar falla, hace una petición por muestra"() {
    let llamadas = 0;
    const r = await mide(async () => {
      llamadas++;
      throw new Error(MARCA);
    });
    assert.deepEqual(r.fallos, ELEGIDAS.map((ruta) => ({ clase: "anterior_red", indice: pos(ruta), n: 1 })));
    assert.equal(llamadas, 9);
    assert.equal(r.peticiones, 9);
  },
  async "no pide un fichero de más de 2 MiB"() {
    const ruta = "widget/v1/letra.woff2";
    const inventario = INVENTARIO.map((f) => (f.ruta === ruta ? { ...f, bytes: 2 * 1024 * 1024 + 1 } : f));
    const { solicitar, llamadas } = servidor();
    const r = await mide(solicitar, { inventario });
    assert.deepEqual(r.fallos, [{ clase: "anterior_archivo_invalido", indice: pos(ruta), n: 1 }]);
    assert.ok(llamadas.every((l) => l.ruta !== ruta));
  },

  async "rechaza parámetros no válidos sin pedir nada"() {
    const prohibido = () => assert.fail("no debía pedir nada");
    const nada = async (clase, opciones, solicitar = prohibido, indices = [-1]) => {
      const r = await mide(solicitar, opciones);
      assert.deepEqual(r.fallos, indices.map((indice) => ({ clase, indice, n: 1 })));
      assert.equal(r.peticiones, 0);
    };
    for (const mala of [undefined, null, "", "http://a.example.test", `${NUEVA}/`, `${NUEVA}:443`, "https://localhost"]) {
      if (mala !== undefined) {
        await nada("anterior_invalida", { anterior: mala });
        await nada("nueva_invalida", { nueva: mala });
      }
    }
    await nada("bases_iguales", { nueva: ANTERIOR });
    await nada("solicitar_invalido", {}, null);
    const [primera, ...resto] = INVENTARIO;
    const { cors, ...incompleta } = primera;
    const malos = [
      null, {}, "", [], Array(2001).fill(primera), [...INVENTARIO, primera], [incompleta, ...resto], [null, ...resto],
      [{ ...primera, cache: "" }, ...resto], [{ ...primera, cors: "x" }, ...resto], [{ ...primera, ruta: "/a.js" }, ...resto],
    ];
    for (const inventario of malos) await nada("inventario_invalido", { inventario });
  },
  async "exige muestra de los seis prefijos"() {
    const prefijos = [/^subs\/latest/, /^subs\/v/, /^chatbot\/latest\/locales/, /^chatbot\/latest\/c/, /^chatbot\/v/, /^widget/];
    for (const [indice, prefijo] of prefijos.entries()) {
      // Un mapa o una fuente no valen como muestra del prefijo.
      const inventario = INVENTARIO.filter((f) => !prefijo.test(f.ruta) || /\.(?:map|woff2)$/.test(f.ruta));
      const r = await mide(() => assert.fail("no debía pedir nada"), { inventario });
      assert.deepEqual(r.fallos, [{ clase: "prefijo_sin_muestra", indice, n: 1 }]);
    }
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
