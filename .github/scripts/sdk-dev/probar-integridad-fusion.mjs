// Pruebas autónomas: node probar-integridad-fusion.mjs
// Crea ficheros inventados en una carpeta temporal propia y la borra al acabar.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { comprobarFusion, comprobarSRI } from "./integridad-fusion.mjs";

const MIB = 1024 * 1024;
const huella = (algoritmo, datos, forma) => createHash(algoritmo).update(datos).digest(forma);
const sri = (datos) => `sha384-${huella("sha384", datos, "base64")}`;
const ficha = (ruta, datos) => ({
  ruta, bytes: Buffer.byteLength(datos), sha256: huella("sha256", datos, "hex"),
  tipo: "text/plain", cache: "public, max-age=300", cors: "*",
});
const inventariar = (ficheros) => Object.entries(ficheros).map(([ruta, datos]) => ficha(ruta, datos));
const manifiesto = (archivos) => JSON.stringify({
  files: Object.fromEntries(Object.entries(archivos).filter(([r]) => r.endsWith(".js")).map(([r, d]) => [r, sri(d)])),
  generated: "2026-12-31T10:00:00.000Z",
});
const version = (base, archivos, citados = archivos) => ({
  ...Object.fromEntries(Object.entries(archivos).map(([r, d]) => [`${base}/${r}`, d])),
  [`${base}/sri-hashes.json`]: manifiesto(citados),
});

// Un build: latest, su versión y widget. Son 9 ficheros, con 4 entradas SRI.
const LATEST = "chatbot/latest";
const archivosDe = (hash, texto) => ({
  "chatbot.js": `import("./locales/es-${hash}.js").then((m) => m.default);\n`,
  [`locales/es-${hash}.js`]: `export default { saludo: "${texto}" };\n`,
  [`locales/es-${hash}.js.map`]: `{"version":3,"sources":["es.ts"],"mappings":"${hash}"}`,
});
const build = (numero, archivos, citados) => ({
  ...version(LATEST, archivos, citados),
  ...version(`chatbot/v1.${numero}.0`, archivos),
  "widget/v1/loader.js": `cargar(${numero});\n`,
});
const A1 = archivosDe("aaaa1111", "Hola");
const A2 = archivosDe("bbbb2222", "Buenas");
const UNO = build(1, A1);
const DOS = build(2, A2);
const TRES = build(3, archivosDe("cccc3333", "Saludos"));
const ES1 = `${LATEST}/locales/es-aaaa1111.js`;
const ES2 = `${LATEST}/locales/es-bbbb2222.js`;
const LOADER = "widget/v1/loader.js";

// Doble de fusionar: conserva versiones e idiomas, y el lote manda.
const fusionar = (anterior, lote) => ({
  ...Object.fromEntries(Object.entries(anterior).filter(([r]) => /\/v\d+\.\d/.test(r) || r.startsWith(`${LATEST}/locales/`))),
  ...lote,
});
const sin = (ficheros, ruta) => Object.fromEntries(Object.entries(ficheros).filter(([r]) => r !== ruta));
const pos = (ficheros, ruta) => {
  const indice = Object.keys(ficheros).indexOf(ruta);
  assert.notEqual(indice, -1);
  return indice;
};

const temporal = mkdtempSync(join(tmpdir(), "integridad-fusion-"));
let numero = 0;
function carpeta(ficheros = {}) {
  const raiz = join(temporal, `c${numero++}`);
  mkdirSync(raiz);
  for (const [ruta, datos] of Object.entries(ficheros)) {
    mkdirSync(dirname(join(raiz, ruta)), { recursive: true });
    writeFileSync(join(raiz, ruta), datos);
  }
  return raiz;
}
function mide(inventario, raiz, anterior, lote) {
  const r = comprobarFusion(inventario, raiz, anterior, lote);
  const texto = JSON.stringify(r);
  for (const dato of [temporal, "sha384-", ".js", "locales", "chatbot", "Hola"]) {
    assert.ok(!texto.includes(dato), "el resultado revela datos");
  }
  assert.equal(r.ok, r.fallos.length === 0);
  return r;
}
// fusion es lo que dice el inventario; disco, lo que hay de verdad.
const comprueba = (anterior, lote, fusion = fusionar(anterior, lote), disco = fusion) =>
  mide(inventariar(fusion), carpeta(disco), inventariar(anterior), inventariar(lote));
const falla = (r, ...elementos) => {
  assert.deepEqual(r.fallos, elementos.map(([clase, indice, n = 1]) => ({ clase, indice, n })));
  return r;
};
const FUSION = fusionar(UNO, DOS);

const pruebas = {
  "primer despliegue: todo es del lote y no hay históricos"() {
    assert.deepEqual(comprueba({}, UNO), {
      ok: true, total: 9, excluidos: 1, versiones: 2, conManifiesto: 2, verificados: 4, historicos: 0,
      fallos: [], avisos: [],
    });
  },
  "segundo despliegue: verifica el idioma anterior y su mapa"() {
    assert.deepEqual(comprueba(UNO, DOS), {
      ok: true, total: 15, excluidos: 1, versiones: 3, conManifiesto: 3, verificados: 6, historicos: 2,
      fallos: [], avisos: [],
    });
    // Es el caso que comprobarSRI, por sí sola, sigue rechazando.
    const r = comprobarSRI(inventariar(FUSION), carpeta(FUSION));
    assert.deepEqual(r.fallos, [{ clase: "fichero_sin_entrada", indice: pos(FUSION, ES1), n: 1 }]);
  },
  "los históricos se acumulan en los despliegues siguientes"() {
    const r = comprueba(FUSION, TRES);
    assert.equal(r.ok, true);
    assert.equal(r.historicos, 4);
  },
  "reversión: lo antiguo vuelve a ser actual y lo retirado pasa a histórico"() {
    const r = comprueba(FUSION, UNO);
    assert.equal(r.ok, true);
    assert.equal(r.historicos, 2);
    assert.equal(r.verificados, 6);
    falla(comprueba(FUSION, UNO, sin(FUSION_REVERTIDA, ES2)), ["anterior_perdido", pos(FUSION, ES2)]);
  },
  "un idioma que no cambia no cuenta como histórico"() {
    const r = comprueba(UNO, build(2, A1));
    assert.equal(r.ok, true);
    assert.equal(r.historicos, 0);
  },
  "conserva el aviso de una versión antigua sin manifiesto, con su índice"() {
    const anterior = { ...UNO, "subs/v0.1.0/a.js": "x" };
    const fusion = fusionar(anterior, DOS);
    const r = comprueba(anterior, DOS);
    assert.equal(r.ok, true);
    assert.deepEqual(r.avisos, [{ clase: "version_sin_manifiesto", indice: pos(fusion, "subs/v0.1.0/a.js"), n: 1 }]);
  },
  "no modifica la entrada"() {
    const listas = [inventariar(FUSION), inventariar(UNO), inventariar(DOS)];
    const copia = structuredClone(listas);
    comprobarFusion(listas[0], carpeta(FUSION), listas[1], listas[2]);
    assert.deepEqual(listas, copia);
  },

  "detecta un byte cambiado en disco, en históricos y en actuales"() {
    for (const ruta of [ES1, `${ES1}.map`, ES2, `${ES2}.map`, LOADER, "chatbot/v1.1.0/chatbot.js"]) {
      const disco = { ...FUSION, [ruta]: FUSION[ruta].replace(/.$/s, "#") };
      const r = falla(comprueba(UNO, DOS, FUSION, disco), ["datos_corruptos", pos(FUSION, ruta)]);
      assert.equal(r.historicos, ruta.startsWith(ES1) ? 1 : 2);
    }
  },
  "detecta un fichero que falta en disco"() {
    for (const ruta of [ES1, ES2, LOADER]) {
      falla(comprueba(UNO, DOS, FUSION, sin(FUSION, ruta)), ["lectura", pos(FUSION, ruta)]);
    }
  },
  "no sigue un enlace en lugar de un histórico"() {
    const raiz = carpeta(sin(FUSION, ES1));
    symlinkSync(join(carpeta({ "a.js": FUSION[ES1] }), "a.js"), join(raiz, ES1));
    falla(mide(inventariar(FUSION), raiz, inventariar(UNO), inventariar(DOS)), ["enlace_o_escape", pos(FUSION, ES1)]);
  },
  "no admite un histórico con otros bytes, aunque disco e inventario coincidan"() {
    const fusion = { ...FUSION, [ES1]: "export default {};\n" };
    const r = falla(comprueba(UNO, DOS, fusion), ["extra_no_admitido", pos(fusion, ES1)]);
    assert.equal(r.historicos, 1);
  },
  "no admite un histórico que no estaba en el inventario anterior"() {
    const ruta = `${LATEST}/locales/fr-dddd4444.js`;
    const fusion = { ...FUSION, [ruta]: "x" };
    falla(comprueba(UNO, DOS, fusion), ["extra_no_admitido", pos(fusion, ruta)]);
    falla(comprueba({}, DOS, { ...DOS, [ruta]: "x" }), ["extra_no_admitido", 9]);
  },
  "no admite extras de otras carpetas ni de otros tipos, aunque fueran aprobados"() {
    const rutas = [
      `${LATEST}/viejo.js`, `${LATEST}/viejo.js.map`, `${LATEST}/locales/sub/a.js`, `${LATEST}/Locales/a.js`,
      `${LATEST}/locales/a.css`, `${LATEST}/locales/a.cjs`, `${LATEST}/locales/a.json`, `${LATEST}/locales/a.JS`,
      "subs/latest/locales/a.js", "widget/v1/viejo.js", "widget/v1/locales/a.js", "chatbot/locales/a.js",
    ];
    for (const ruta of rutas) {
      const fusion = { ...FUSION, [ruta]: "x" };
      // En disco no hace falta: ya se rechaza por su procedencia.
      falla(comprueba({ ...UNO, [ruta]: "x" }, DOS, fusion, FUSION), ["extra_no_admitido", 15]);
    }
  },
  "no admite versiones sin procedencia o alteradas"() {
    const ajena = "chatbot/v9.0.0/a.txt";
    falla(comprueba(UNO, DOS, { ...FUSION, [ajena]: "x" }), ["sin_procedencia", 15]);
    const mapa = "chatbot/v1.1.0/locales/es-aaaa1111.js.map";
    falla(comprueba(UNO, DOS, { ...FUSION, [mapa]: "{}" }), ["sin_procedencia", pos(FUSION, mapa)]);
  },
  "exige el SRI de las versiones como antes"() {
    const ruta = "chatbot/v1.1.0/chatbot.js";
    const anterior = { ...UNO, [ruta]: "otro" };
    falla(comprueba(anterior, DOS), ["discrepancia_sri", pos(fusionar(anterior, DOS), ruta)]);
  },

  "el lote no puede apoyarse en los históricos"() {
    const posManifiesto = pos(FUSION, `${LATEST}/sri-hashes.json`);
    // El manifiesto nuevo cita un idioma antiguo que su build no trae.
    const citaViejo = build(2, A2, { ...A1, ...A2 });
    falla(comprueba(UNO, citaViejo), ["entrada_sin_fichero", posManifiesto]);
    // El build trae un idioma que su manifiesto no cita, aunque estuviera aprobado antes.
    const sinCitar = build(2, { ...A2, "locales/es-aaaa1111.js": A1["locales/es-aaaa1111.js"] }, A2);
    const r = comprueba(UNO, sinCitar);
    falla(r, ["fichero_sin_entrada", pos(fusionar(UNO, sinCitar), ES1)]);
    assert.equal(r.historicos, 1); // solo queda como histórico su mapa
  },
  "colisión de nombre: manda el lote y lo antiguo no vale en su lugar"() {
    const nombre = "locales/es.js";
    const anterior = build(1, { ...A1, [nombre]: "export default 1;\n" });
    const lote = build(2, { ...A2, [nombre]: "export default 2;\n" });
    const r = comprueba(anterior, lote);
    assert.equal(r.ok, true);
    assert.equal(r.historicos, 2);
    const ruta = `${LATEST}/${nombre}`;
    const fusion = { ...fusionar(anterior, lote), [ruta]: anterior[ruta] };
    const i = pos(fusion, ruta);
    falla(comprueba(anterior, lote, fusion), ["discrepancia_sri", i], ["lote_sustituido", i]);
  },
  "exige la ficha completa del lote"() {
    const i = pos(FUSION, LOADER);
    falla(comprueba(UNO, DOS, { ...FUSION, [LOADER]: UNO[LOADER] }), ["lote_sustituido", i]);
    for (const cambio of [{ tipo: "text/html" }, { cache: "no-store" }, { cors: "" }]) {
      const inventario = inventariar(FUSION);
      inventario[i] = { ...inventario[i], ...cambio };
      falla(mide(inventario, carpeta(FUSION), inventariar(UNO), inventariar(DOS)), ["lote_sustituido", i]);
    }
  },
  "no omite en silencio lo que falta en el inventario"() {
    falla(comprueba(UNO, DOS, sin(FUSION, LOADER)), ["lote_ausente", pos(DOS, LOADER)]);
    for (const ruta of [ES1, `${ES1}.map`, "chatbot/v1.1.0/locales/es-aaaa1111.js.map"]) {
      falla(comprueba(UNO, DOS, sin(FUSION, ruta)), ["anterior_perdido", pos(UNO, ruta)]);
    }
  },

  "rechaza listas y fichas no válidas, indicando cuál"() {
    const raiz = carpeta(FUSION);
    const buenas = [inventariar(FUSION), inventariar(UNO), inventariar(DOS)];
    const nombres = ["inventario", "anterior", "lote"];
    const con = (n, lista) => {
      const [inventario, anterior, lote] = buenas.map((buena, i) => (i === n ? lista : buena));
      return mide(inventario, raiz, anterior, lote);
    };
    nombres.forEach((nombre, n) => {
      const prefijo = n === 0 ? "" : `${nombre}_`;
      const [primera, ...resto] = buenas[n];
      for (const mala of [null, {}, Array(2001).fill(primera)]) falla(con(n, mala), [`${nombre}_invalido`, -1]);
      const { cors, ...incompleta } = primera;
      const malas = [
        null, 7, incompleta, { ...primera, otro: 1 }, { ...primera, bytes: "1" }, { ...primera, sha256: "A".repeat(64) },
        ...["", "/chatbot/a.js", "chatbot/latest/locales/../a.js", "chatbot//a.js", "otra/a.js", "chatbot/a.js\n"]
          .map((ruta) => ({ ...primera, ruta })),
      ];
      for (const mala of malas) falla(con(n, [mala, ...resto]), [`${prefijo}ficha_invalida`, 0]);
      falla(con(n, [...buenas[n], primera]), [`${prefijo}ruta_repetida`, buenas[n].length]);
    });
    falla(con(0, []), ["inventario_invalido", -1]);
    falla(con(2, []), ["lote_invalido", -1]);
  },
  "aplica el límite de tamaño a los históricos"() {
    const grande = (lista) => lista.map((f) => (f.ruta === ES1 ? { ...f, bytes: 2 * MIB + 1 } : f));
    const r = mide(grande(inventariar(FUSION)), carpeta(FUSION), grande(inventariar(UNO)), inventariar(DOS));
    falla(r, ["limite_excedido", pos(FUSION, ES1)]);
    assert.equal(r.historicos, 1);
  },
  "sin una carpeta de origen válida no acredita nada"() {
    for (const malo of [undefined, "", "relativa", join(temporal, "falta")]) {
      const r = falla(mide(inventariar(FUSION), malo, inventariar(UNO), inventariar(DOS)), ["origen_invalido", -1]);
      assert.equal(r.historicos, 0);
      assert.equal(r.verificados, 0);
    }
  },
};
const FUSION_REVERTIDA = fusionar(FUSION, UNO);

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
