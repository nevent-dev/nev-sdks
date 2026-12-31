// Pruebas autónomas: node probar-integridad.mjs
// Crea ficheros inventados en una carpeta temporal propia y la borra al acabar.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { comprobarSRI } from "./integridad.mjs";

const MIB = 1024 * 1024;
const GENERADO = "2026-12-31T10:00:00.000Z";
// Índices en una versión completa: a.js 0, b.cjs 1, c.css 2, mapa 3 y manifiesto 4.
const BASE = { "a.js": "let a;", "partes/b.cjs": "let b;", "c.css": "a{}", "a.js.map": "{}" };
const V = "subs/v1.2.3";

const huella = (algoritmo, datos, forma) => createHash(algoritmo).update(datos).digest(forma);
const sri = (datos) => `sha384-${huella("sha384", datos, "base64")}`;
const ficha = (ruta, datos) => ({
  ruta, bytes: Buffer.byteLength(datos), sha256: huella("sha256", datos, "hex"),
  tipo: "text/plain", cache: "public, max-age=300", cors: "*",
});
const entradasDe = (archivos) => Object.fromEntries(
  Object.entries(archivos).filter(([r]) => /\.(js|cjs|css)$/.test(r)).map(([r, d]) => [r, sri(d)]),
);
const manifiesto = (files = entradasDe(BASE), resto = {}) =>
  JSON.stringify({ files, generated: GENERADO, ...resto }, null, 2);
// Con null, la versión no lleva manifiesto.
const version = (base, archivos = BASE, datos = manifiesto(entradasDe(archivos))) => ({
  ...Object.fromEntries(Object.entries(archivos).map(([r, d]) => [`${base}/${r}`, d])),
  ...(datos === null ? {} : { [`${base}/sri-hashes.json`]: datos }),
});

const temporal = mkdtempSync(join(tmpdir(), "integridad-"));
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
const inventariar = (ficheros) => Object.entries(ficheros).map(([ruta, datos]) => ficha(ruta, datos));

function mide(inventario, raiz) {
  const r = comprobarSRI(inventario, raiz);
  const texto = JSON.stringify(r);
  for (const dato of [temporal, "sha384-", ".js", ".css", "subs/", "let a"]) {
    assert.ok(!texto.includes(dato), "el resultado revela datos");
  }
  assert.equal(r.ok, r.fallos.length === 0);
  return r;
}
const comprueba = (ficheros) => mide(inventariar(ficheros), carpeta(ficheros));
const lista = (...elementos) => elementos.map(([clase, indice, n = 1]) => ({ clase, indice, n }));
// elementos: [clase, indice, n] de todos los fallos, en orden.
const falla = (r, ...elementos) => {
  assert.deepEqual(r.fallos, lista(...elementos));
  return r;
};

const pruebas = {
  "verifica versiones completas y excluye widget sin abrirlo"() {
    const ficheros = { ...version(V), ...version("chatbot/latest"), ...version("subs/v2.0.0-beta.1") };
    const inventario = [...inventariar(ficheros), ficha("widget/v1/loader.js", "no está en disco")];
    assert.deepEqual(mide(inventario, carpeta(ficheros)), {
      ok: true, total: 16, excluidos: 1, versiones: 3, conManifiesto: 3, verificados: 9, fallos: [], avisos: [],
    });
  },
  "no depende del orden del inventario"() {
    const ficheros = version(V);
    const r = mide(inventariar(ficheros).reverse(), carpeta(ficheros));
    assert.equal(r.ok, true);
    assert.equal(r.verificados, 3);
  },
  "avisa de una versión antigua sin manifiesto, sin darla por fallo"() {
    const r = comprueba({ ...version(V), ...version("chatbot/v0.1.0", BASE, null) });
    assert.equal(r.ok, true);
    assert.deepEqual(r.avisos, lista(["version_sin_manifiesto", 5]));
    assert.equal(r.versiones, 2);
    assert.equal(r.conManifiesto, 1);
    assert.equal(r.verificados, 3);
  },
  "falla si latest no tiene manifiesto"() {
    const r = falla(comprueba(version("subs/latest", BASE, null)), ["latest_sin_manifiesto", 0]);
    assert.deepEqual(r.avisos, []);
  },
  "no confunde un manifiesto sin inventariar con una versión antigua"() {
    const ficheros = version(V);
    const r = mide(inventariar(ficheros).slice(0, -1), carpeta(ficheros));
    falla(r, ["manifiesto_sin_inventariar", 0]);
    assert.deepEqual(r.avisos, []);
  },
  "un manifiesto en una subcarpeta no vale por el de la versión"() {
    const r = comprueba(version(V, { ...BASE, "partes/sri-hashes.json": manifiesto() }, null));
    assert.deepEqual(r.avisos, lista(["version_sin_manifiesto", 0]));
  },

  "cuenta las entradas de ficheros ausentes en el manifiesto"() {
    const files = { ...entradasDe(BASE), "x.js": sri("x"), "partes/y.css": sri("y") };
    const r = falla(comprueba(version(V, BASE, manifiesto(files))), ["entrada_sin_fichero", 4, 2]);
    assert.equal(r.verificados, 3);
  },
  "no acepta entradas de ficheros de otra versión"() {
    const otra = { [`${V}/a.js`]: sri(BASE["a.js"]) };
    const ficheros = { ...version(V), ...version("subs/v2.0.0", { "b.js": "b" }, manifiesto({ "b.js": sri("b"), ...otra })) };
    falla(comprueba(ficheros), ["entrada_sin_fichero", 6]);
  },
  "señala cada distribuible sin entrada, pero no mapas ni otros"() {
    const r = comprueba(version(V, { ...BASE, "LICENSE.txt": "x" }, manifiesto({})));
    falla(r, ["fichero_sin_entrada", 0], ["fichero_sin_entrada", 1], ["fichero_sin_entrada", 2]);
    assert.equal(r.verificados, 0);
  },
  "verifica también una entrada de un fichero que no la necesita"() {
    const buena = { ...entradasDe(BASE), "a.js.map": sri("{}") };
    assert.equal(comprueba(version(V, BASE, manifiesto(buena))).verificados, 4);
    const mala = { ...buena, "a.js.map": sri("otro") };
    falla(comprueba(version(V, BASE, manifiesto(mala))), ["discrepancia_sri", 3]);
  },
  "detecta bytes distintos de los del manifiesto"() {
    const files = { ...entradasDe(BASE), "partes/b.cjs": sri("let c;") };
    const r = falla(comprueba(version(V, BASE, manifiesto(files))), ["discrepancia_sri", 1]);
    assert.equal(r.verificados, 2);
  },
  "distingue datos que no son los del inventario"() {
    for (const alterado of ["let x;", "let a; ", ""]) {
      const ficheros = version(V);
      const r = mide(inventariar(ficheros), carpeta({ ...ficheros, [`${V}/a.js`]: alterado }));
      falla(r, ["datos_corruptos", 0]);
      assert.equal(r.verificados, 2);
    }
  },
  "un manifiesto alterado o ilegible da un único fallo"() {
    const ficheros = version(V);
    const cortado = ficheros[`${V}/sri-hashes.json`].slice(0, 40);
    falla(mide(inventariar(ficheros), carpeta({ ...ficheros, [`${V}/sri-hashes.json`]: cortado })), ["datos_corruptos", 4]);
    falla(comprueba({ ...ficheros, [`${V}/sri-hashes.json`]: cortado }), ["forma_invalida", 4]);
  },
  "rechaza manifiestos con otra forma"() {
    const files = entradasDe(BASE);
    const buena = sri(BASE["a.js"]);
    const conEntrada = (ruta, valor = buena) => manifiesto({ ...files, [ruta]: valor });
    const malos = [
      "", "null", "[]", "{}", "{", `\uFEFF${manifiesto()}`, Buffer.from([0xff, 0xfe]),
      manifiesto(files, { version: "1.2.3" }), manifiesto(null), manifiesto([]), JSON.stringify({ files }),
      ...[null, 1, "", "ayer", "2026-12-31", "2026-02-30T10:00:00.000Z", "2026-12-31T25:00:00Z", "2026-12-31T10:00:00+01:00"]
        .map((generated) => manifiesto(files, { generated })),
      ...[null, 1, "", buena.slice(7), buena.slice(0, -1), `${buena}=`, `${buena} ${buena}`, `sha256-${buena.slice(7)}`,
        `sha384-${"-".repeat(64)}`, `sha384-${huella("sha384", "x", "hex")}`].map((valor) => conEntrada("a.js", valor)),
      ...["", "/a.js", "./a.js", "../v1.2.3/a.js", "partes/../a.js", "partes//b.cjs", "partes\\b.cjs", ".oculto.js", "a b.js",
        "ñ.js", "https://x.example.test/a.js"].map((ruta) => conEntrada(ruta)),
      // Clave repetida: JSON.parse se quedaría con la última.
      `{"files":{"a.js":"${sri("otro")}","a.js":"${buena}"},"generated":"${GENERADO}"}`,
    ];
    for (const malo of malos) falla(comprueba(version(V, BASE, malo)), ["forma_invalida", 4]);
  },
  "admite un manifiesto compacto y sin milisegundos"() {
    const compacto = JSON.stringify({ generated: "2026-12-31T10:00:00Z", files: entradasDe(BASE) });
    assert.equal(comprueba(version(V, BASE, compacto)).ok, true);
  },
  "un fallo en una versión no oculta el estado de las demás"() {
    const r = comprueba({ ...version(V, BASE, "{}"), ...version("chatbot/latest") });
    falla(r, ["forma_invalida", 4]);
    assert.equal(r.verificados, 3);
  },

  "no sigue enlaces de fichero, de carpeta ni duros"() {
    const datos = BASE["a.js"];
    const fuera = carpeta({ "a.js": datos });
    const raiz = carpeta({ [`${V}/propio.js`]: datos });
    symlinkSync(join(fuera, "a.js"), join(raiz, V, "enlace.js"));
    symlinkSync(join(raiz, V, "propio.js"), join(raiz, V, "interno.js"));
    symlinkSync(fuera, join(raiz, V, "carpeta"));
    for (const nombre of ["enlace.js", "interno.js", "carpeta/a.js"]) {
      falla(mide([ficha(`${V}/${nombre}`, datos)], raiz), ["enlace_o_escape", 0]);
    }
    linkSync(join(fuera, "a.js"), join(raiz, V, "duro.js"));
    falla(mide([ficha(`${V}/duro.js`, datos)], raiz), ["enlace_o_escape", 0]);
  },
  "un fichero inventariado que falta en disco es un fallo de lectura"() {
    const { [`${V}/a.js`]: _, ...enDisco } = version(V);
    const r = falla(mide(inventariar(version(V)), carpeta(enDisco)), ["lectura", 0]);
    assert.equal(r.verificados, 2);
  },
  "una carpeta no pasa por fichero"() {
    const raiz = carpeta({ [`${V}/a.js/b.js`]: "x" });
    falla(mide([ficha(`${V}/a.js`, "x")], raiz), ["no_regular", 0]);
  },
  "rechaza fichas mal formadas, repetidas o con escapes"() {
    const ficheros = version(V, BASE, null);
    const raiz = carpeta(ficheros);
    const base = ficha(`${V}/a.js`, BASE["a.js"]);
    const { cors, ...incompleta } = base;
    const malas = [
      null, 7, [], incompleta, { ...base, otro: 1 }, { ...base, bytes: -1 }, { ...base, bytes: "6" },
      { ...base, sha256: base.sha256.toUpperCase() }, { ...base, tipo: null },
      ...["", `/${V}/a.js`, "../a.js", "subs/../a.js", `${V}//a.js`, `${V}/./a.js`, `${V}/.oculto.js`, "otra/a.js", "subs",
        `${V}/`, `${V}\\a.js`, `${V}/a b.js`, `${V}/ñ.js`, `${V}/a.js\n`, `${V}/${"a".repeat(600)}.js`, 5]
        .map((ruta) => ({ ...base, ruta })),
    ];
    for (const mala of malas) falla(mide([mala], raiz), ["ficha_invalida", 0]);
    falla(mide([base, base], raiz), ["ruta_repetida", 1]);
  },
  "rechaza carpetas que no son una versión"() {
    for (const ruta of ["subs/a.js", "subs/1.2.3/a.js", "subs/v1/a.js", "chatbot/v01.2.3/a.js", "chatbot/Latest/a.js"]) {
      falla(comprueba({ [ruta]: "x" }), ["version_desconocida", 0]);
    }
  },
  "no da por bueno un inventario sin nada que comprobar"() {
    const r = falla(comprueba({ "widget/v1/loader.js": "x" }), ["sin_versiones", -1]);
    assert.equal(r.excluidos, 1);
  },
  "aplica los límites de número y tamaño"() {
    const raiz = carpeta();
    const grande = (i, bytes) => ({ ...ficha(`${V}/f${i}.js`, ""), bytes });
    falla(mide([grande(0, 2 * MIB + 1)], raiz), ["limite_excedido", 0]);
    const clases = mide(Array.from({ length: 31 }, (_, i) => grande(i, 2 * MIB)), raiz).fallos.map((f) => f.clase);
    assert.deepEqual(clases, [...Array(30).fill("lectura"), "limite_excedido"]);
    const muchos = Array.from({ length: 2001 }, (_, i) => grande(i, 0));
    for (const malo of [muchos, [], null, {}]) falla(mide(malo, raiz), ["inventario_invalido", -1]);
  },
  "rechaza un origen que no es una carpeta absoluta y real"() {
    const raiz = carpeta({ "a.js": "x" });
    const enlace = join(temporal, "enlace");
    symlinkSync(raiz, enlace);
    for (const malo of [undefined, null, "", ".", "relativa", join(raiz, "a.js"), join(raiz, "falta"), enlace, `${raiz}\0`]) {
      falla(mide([ficha(`${V}/a.js`, "x")], malo), ["origen_invalido", -1]);
    }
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
