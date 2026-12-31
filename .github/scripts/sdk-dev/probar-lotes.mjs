// Pruebas autónomas: node probar-lotes.mjs
// Las comprobaciones de SRI y de mezcla necesitan disco: escriben las muestras en
// una carpeta temporal propia y la borran al acabar.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { revisar } from "./empaquetado.mjs";
import { comprobarFusion, comprobarSRI } from "./integridad-fusion.mjs";
import { lotes } from "./lotes.mjs";
import { mezclar } from "./mezcla-copias.mjs";

const LOTES = lotes();
const { primera, segunda, repetida, indebida } = LOTES;
const NOMBRES = ["primera", "segunda", "repetida", "indebida"];
const VERSIONES = {
  primera: { subs: "v1.0.0", chatbot: "v2.0.0" }, segunda: { subs: "v1.1.0", chatbot: "v2.1.0" },
  repetida: { subs: "v1.0.0", chatbot: "v2.0.0" }, indebida: { subs: "v1.0.0", chatbot: "v2.0.0" },
};
const LOCALES = "chatbot/latest/locales/";

const ficha = (ruta, datos) => ({
  ruta, bytes: datos.length, sha256: createHash("sha256").update(datos).digest("hex"),
  tipo: "text/plain", cache: "public, max-age=300", cors: "*",
});
const inventariar = (lote) => [...lote].map(([ruta, datos]) => ficha(ruta, datos));
// Rutas que cambian entre dos lotes con las mismas rutas.
const cambios = (a, b) => [...a].filter(([ruta, datos]) => !datos.equals(b.get(ruta))).map(([ruta]) => ruta).sort();
// Doble de fusionar: conserva versiones e idiomas, y el lote manda.
const fusionar = (anterior, lote) => new Map([
  ...[...anterior].filter(([ruta]) => /^(?:subs|chatbot)\/v\d/.test(ruta) || ruta.startsWith(LOCALES)), ...lote,
]);
// Doble de reutilizar: los cuatro sri-hashes originales de cada producto.
const copiasDe = (anterior, versiones) => Object.entries(versiones).flatMap(([producto, version]) =>
  ["json", "txt"].flatMap((extension) => {
    const desde = `${producto}/${version}/sri-hashes.${extension}`;
    const { bytes, sha256 } = ficha(desde, anterior.get(desde));
    return [desde, `${producto}/latest/sri-hashes.${extension}`].map((hasta) => ({ desde, hasta, bytes, sha256 }));
  }));

const temporal = mkdtempSync(join(tmpdir(), "lotes-"));
let numero = 0;
const nueva = () => join(temporal, `c${numero++}`);
function carpeta(lote) {
  const raiz = nueva();
  for (const [ruta, datos] of lote) {
    mkdirSync(dirname(join(raiz, ruta)), { recursive: true });
    writeFileSync(join(raiz, ruta), datos);
  }
  return raiz;
}

const pruebas = {
  "devuelve cuatro Map de ruta a Buffer, con 35 ficheros cada uno"() {
    assert.deepEqual(Object.keys(LOTES), NOMBRES);
    for (const lote of Object.values(LOTES)) {
      assert.ok(lote instanceof Map);
      assert.equal(lote.size, 35);
      for (const [ruta, datos] of lote) {
        assert.match(ruta, /^(?:(?:subs|chatbot)\/(?:latest|v\d+\.\d+\.\d+)|widget\/v1)\/(?:locales\/)?[\w.-]+$/);
        assert.ok(Buffer.isBuffer(datos) && datos.length > 0);
      }
    }
  },
  "cada llamada da los mismos bytes en copias independientes"() {
    const otra = lotes();
    assert.deepEqual(otra, LOTES);
    otra.primera.get("subs/latest/subs.js").fill(0);
    assert.deepEqual(otra.primera.get("subs/v1.0.0/subs.js"), primera.get("subs/v1.0.0/subs.js"));
    assert.deepEqual(lotes(), LOTES);
  },
  "cada lote supera la comprobación real de SRI"() {
    for (const lote of Object.values(LOTES)) {
      assert.deepEqual(comprobarSRI(inventariar(lote), carpeta(lote)), {
        ok: true, total: 35, excluidos: 3, versiones: 4, conManifiesto: 4, verificados: 12, fallos: [], avisos: [],
      });
    }
  },
  "cada lote supera el control de contenido"() {
    for (const lote of Object.values(LOTES)) {
      assert.deepEqual(revisar(inventariar(lote), carpeta(lote)), {
        ok: true, total: 35, revisados: 35, hallazgos: [], pendientes: [],
      });
    }
  },
  "no hay correos, direcciones ni código activo en el HTML"() {
    for (const lote of Object.values(LOTES)) {
      for (const datos of lote.values()) assert.doesNotMatch(datos.toString("utf8"), /@|:\/\//);
      assert.doesNotMatch(lote.get("widget/v1/shell.html").toString("utf8"), /<script|\son\w+\s*=|javascript:/i);
    }
  },
  "cada producto lleva JS, CJS, mapas y manifiestos, y latest es idéntico a su versión"() {
    for (const nombre of NOMBRES) {
      for (const [producto, version] of Object.entries(VERSIONES[nombre])) {
        const de = (base) => new Map([...LOTES[nombre]].filter(([r]) => r.startsWith(`${producto}/${base}/`))
          .map(([r, datos]) => [r.slice(`${producto}/${base}/`.length), datos]));
        const archivos = de(version);
        for (const extension of ["js", "js.map", "cjs", "cjs.map"]) assert.ok(archivos.has(`${producto}.${extension}`));
        assert.equal(archivos.size, producto === "subs" ? 6 : 10);
        assert.deepEqual(de("latest"), archivos);
      }
    }
  },
  "json y txt tienen las mismas entradas y el mismo instante, una sola vez"() {
    for (const lote of Object.values(LOTES)) {
      const instantes = new Set();
      for (const ruta of [...lote.keys()].filter((r) => r.endsWith("sri-hashes.json"))) {
        const json = lote.get(ruta).toString("utf8");
        const txt = lote.get(ruta.replace(/json$/, "txt")).toString("utf8");
        const { files, generated } = JSON.parse(json);
        for (const texto of [json, txt]) assert.equal(texto.split(generated).length, 2);
        const lineas = Object.entries(files).map(([nombre, huella]) => `${nombre} ${huella}\n`);
        assert.equal(txt, `# ${generated}\n${lineas.join("")}`);
        instantes.add(generated);
      }
      assert.equal(instantes.size, 1);
    }
  },
  "los programas citan ficheros que existen"() {
    for (const lote of Object.values(LOTES)) {
      for (const [ruta, datos] of lote) {
        const texto = datos.toString("utf8");
        const base = ruta.slice(0, ruta.lastIndexOf("/") + 1);
        for (const [, mapa] of texto.matchAll(/sourceMappingURL=(\S+)/g)) assert.ok(lote.has(base + mapa));
        for (const [, idioma] of texto.matchAll(/import\("\.\/([^"]+)"\)/g)) assert.ok(lote.has(base + idioma));
      }
    }
  },

  "segunda cambia las dos versiones y todos los nombres de idioma"() {
    const locales = (lote) => [...lote.keys()].filter((ruta) => ruta.startsWith(LOCALES));
    for (const lote of [primera, segunda]) {
      assert.equal(locales(lote).length, 4);
      for (const ruta of locales(lote)) assert.match(ruta, /\/(?:es|en)-[0-9a-f]{8}\.js(?:\.map)?$/);
    }
    assert.deepEqual(locales(segunda).filter((ruta) => primera.has(ruta)), []);
    assert.deepEqual([...segunda.keys()].filter((ruta) => /\/v\d+\.\d/.test(ruta) && primera.has(ruta)), []);
  },
  "repetida solo cambia los manifiestos"() {
    assert.deepEqual([...repetida.keys()], [...primera.keys()]);
    const manifiestos = [...primera.keys()].filter((ruta) => ruta.includes("/sri-hashes.")).sort();
    assert.equal(manifiestos.length, 8);
    assert.deepEqual(cambios(primera, repetida), manifiestos);
  },
  "indebida cambia un programa publicado, sin cambiar versión ni tamaños"() {
    assert.deepEqual([...indebida.keys()], [...primera.keys()]);
    assert.deepEqual(cambios(primera, indebida), ["latest", "v1.0.0"].flatMap((base) =>
      ["sri-hashes.json", "sri-hashes.txt", "subs.js"].map((nombre) => `subs/${base}/${nombre}`)));
    for (const [ruta, datos] of primera) assert.equal(indebida.get(ruta).length, datos.length);
  },

  "sirven para publicar la segunda sobre la primera"() {
    const entrega = fusionar(primera, segunda);
    const inventario = inventariar(entrega);
    const intermedio = nueva();
    assert.equal(mezclar(inventario, carpeta(primera), carpeta(segunda), intermedio).n, 55);
    const r = comprobarFusion(inventario, intermedio, inventariar(primera), inventariar(segunda));
    assert.deepEqual(r.fallos, []);
    assert.equal(r.total, 55);
    assert.equal(r.historicos, 4);
    assert.equal(revisar(inventario, intermedio).ok, true);
  },
  "sirven para volver a la primera con el build repetido"() {
    const entrega = fusionar(primera, segunda);
    // Los programas de repetida con los manifiestos originales son, byte a byte, primera.
    const objetivo = fusionar(entrega, primera);
    const inventario = inventariar(objetivo);
    const intermedio = nueva();
    const copias = copiasDe(entrega, VERSIONES.primera);
    assert.equal(copias.length, 8);
    assert.equal(mezclar(inventario, carpeta(entrega), carpeta(repetida), intermedio, copias).n, 55);
    const r = comprobarFusion(inventario, intermedio, inventariar(entrega), inventariar(primera));
    assert.deepEqual(r.fallos, []);
    assert.equal(r.historicos, 4);
  },
  "indebida solo se descubre al compararla con lo publicado"() {
    const r = comprobarFusion(inventariar(primera), carpeta(primera), [], inventariar(indebida));
    assert.deepEqual(r.fallos.map((f) => f.clase), Array(6).fill("lote_sustituido"));
  },
};

let fallidas = 0;
try {
  for (const [nombre, prueba] of Object.entries(pruebas)) {
    try {
      prueba();
      console.log(`ok    ${nombre}`);
    } catch (error) {
      fallidas++;
      console.error(`FALLO ${nombre}: ${error.message}`);
    }
  }
} finally {
  rmSync(temporal, { recursive: true, force: true });
}
console.log(`${Object.keys(pruebas).length - fallidas} bien, ${fallidas} mal`);
process.exitCode = fallidas > 0 ? 1 : 0;
