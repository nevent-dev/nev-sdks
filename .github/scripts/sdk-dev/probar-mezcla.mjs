// Pruebas autónomas: node probar-mezcla.mjs
// Crea ficheros inventados en una carpeta temporal propia y la borra al acabar.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mezclar } from "./mezcla.mjs";

const MIB = 1024 * 1024;
const VIEJO = "subs/v1.0.0/a.js";
const NUEVO = "subs/v1.1.0/partes/a.js";
const LATEST = "subs/latest/a.js";
const ficha = (ruta, datos) => ({
  ruta, bytes: Buffer.byteLength(datos), sha256: createHash("sha256").update(datos).digest("hex"),
  tipo: "text/javascript", cache: "public, max-age=300", cors: "*",
});

const temporal = mkdtempSync(join(tmpdir(), "mezcla-"));
let numero = 0;
function escribir(raiz, ficheros) {
  mkdirSync(raiz);
  for (const [ruta, datos] of Object.entries(ficheros)) {
    mkdirSync(dirname(join(raiz, ruta)), { recursive: true });
    writeFileSync(join(raiz, ruta), datos);
  }
  return raiz;
}
function preparar(anterior = {}, lote = {}) {
  const base = join(temporal, `c${numero++}`);
  mkdirSync(base, { mode: 0o700 });
  return {
    base,
    anterior: escribir(join(base, "anterior"), anterior),
    lote: escribir(join(base, "lote"), lote),
    intermedio: join(base, "intermedio"),
  };
}
const mezcla = (inventario, c) => mezclar(inventario, c.anterior, c.lote, c.intermedio);
const ficherosDe = (raiz) => Object.fromEntries(
  readdirSync(raiz, { recursive: true }).sort()
    .filter((ruta) => lstatSync(join(raiz, ruta)).isFile())
    .map((ruta) => [ruta, readFileSync(join(raiz, ruta), "utf8")]),
);

function falla(clase, indice, accion) {
  assert.throws(accion, (error) => {
    assert.deepEqual({ clase: error.clase, indice: error.indice }, { clase, indice });
    assert.equal(error.message, clase);
    assert.equal(error.cause, undefined);
    assert.ok(!`${error.stack}${JSON.stringify(error)}`.includes("/"), "el error revela rutas");
    return true;
  });
}
// Falla sin haber creado la carpeta intermedia.
const fallaAntes = (clase, indice, inventario, c) => {
  falla(clase, indice, () => mezcla(inventario, c));
  assert.equal(existsSync(c.intermedio), false);
};

const pruebas = {
  "toma lo vigente del anterior y lo nuevo o cambiado del lote"() {
    const c = preparar({ [VIEJO]: "viejo", [LATEST]: "viejo" }, { [NUEVO]: "nuevo", [LATEST]: "nuevo" });
    const inventario = [ficha(VIEJO, "viejo"), ficha(NUEVO, "nuevo"), ficha(LATEST, "nuevo")];
    assert.deepEqual(mezcla(inventario, c), { n: 3, bytes: 15, delAnterior: 1, delLote: 2 });
    assert.deepEqual(ficherosDe(c.intermedio), { [LATEST]: "nuevo", [VIEJO]: "viejo", [NUEVO]: "nuevo" });
  },
  "prefiere el anterior si los dos valen y admite ficheros vacíos"() {
    const c = preparar({ [VIEJO]: "x", "widget/v1/vacio.txt": "" }, { [VIEJO]: "x" });
    const r = mezcla([ficha(VIEJO, "x"), ficha("widget/v1/vacio.txt", "")], c);
    assert.deepEqual(r, { n: 2, bytes: 1, delAnterior: 2, delLote: 0 });
  },
  "no copia lo que no está en el inventario"() {
    const c = preparar({ [VIEJO]: "x", "subs/v0.0.1/a.js": "retirado" }, { "subs/latest/otro.js": "sobra" });
    mezcla([ficha(VIEJO, "x")], c);
    assert.deepEqual(ficherosDe(c.intermedio), { [VIEJO]: "x" });
  },
  "crea carpetas 0700 y ficheros 0600"() {
    const c = preparar({}, { [NUEVO]: "x" });
    chmodSync(join(c.lote, NUEVO), 0o755);
    mezcla([ficha(NUEVO, "x")], c);
    const modo = (camino) => lstatSync(camino).mode & 0o777;
    assert.equal(modo(join(c.intermedio, NUEVO)), 0o600);
    for (const carpeta of ["", "subs", "subs/v1.1.0", "subs/v1.1.0/partes"]) {
      assert.equal(modo(join(c.intermedio, carpeta)), 0o700);
    }
  },
  "no modifica los orígenes ni el inventario"() {
    const c = preparar({ [VIEJO]: "viejo" }, { [NUEVO]: "nuevo" });
    const inventario = [ficha(VIEJO, "viejo"), ficha(NUEVO, "nuevo")];
    const foto = () => structuredClone([
      ficherosDe(c.anterior), ficherosDe(c.lote), inventario,
      lstatSync(join(c.anterior, VIEJO)).mtimeMs, lstatSync(join(c.lote, NUEVO)).mtimeMs,
    ]);
    const antes = foto();
    mezcla(inventario, c);
    assert.deepEqual(foto(), antes);
  },

  "falla si ningún origen tiene los bytes esperados"() {
    const inventario = [ficha(VIEJO, "viejo"), ficha(NUEVO, "nuevo")];
    for (const lote of [{}, { [NUEVO]: "nuevos" }, { [NUEVO]: "nuevO" }, { [`${NUEVO}/a.js`]: "nuevo" }]) {
      fallaAntes("sin_origen_valido", 1, inventario, preparar({ [VIEJO]: "viejo" }, lote));
    }
  },
  "no sigue enlaces de fichero, de carpeta ni duros"() {
    const enlazar = [
      (fuera, dentro) => symlinkSync(join(fuera, "a.js"), join(dentro, "a.js")),
      (fuera, dentro) => linkSync(join(fuera, "a.js"), join(dentro, "a.js")),
      (fuera, dentro) => { rmSync(dentro, { recursive: true }); symlinkSync(fuera, dentro); },
    ];
    for (const enlace of enlazar) {
      const c = preparar({ "subs/latest/b.js": "b" });
      const fuera = escribir(join(c.base, "fuera"), { "a.js": "x" });
      enlace(fuera, join(c.anterior, "subs/latest"));
      fallaAntes("sin_origen_valido", 0, [ficha(LATEST, "x")], c);
      // Con una copia normal en el lote, se usa esa.
      const d = { ...c, lote: escribir(join(c.base, "lote2"), { [LATEST]: "x" }) };
      assert.equal(mezcla([ficha(LATEST, "x")], d).delLote, 1);
      assert.equal(lstatSync(join(c.intermedio, LATEST)).isFile(), true);
    }
  },
  "rechaza carpetas de origen no válidas"() {
    const c = preparar({ [VIEJO]: "x" }, { [VIEJO]: "x" });
    const enlace = join(c.base, "enlace");
    symlinkSync(c.anterior, enlace);
    const malas = [
      undefined, null, "", ".", "relativa", `${c.anterior}/`, `${c.base}/lote/../anterior`, `${c.anterior}\0`,
      join(c.base, "falta"), join(c.anterior, VIEJO), enlace,
    ];
    for (const mala of malas) {
      fallaAntes("carpeta_invalida", -1, [ficha(VIEJO, "x")], { ...c, anterior: mala });
      fallaAntes("carpeta_invalida", -1, [ficha(VIEJO, "x")], { ...c, lote: mala });
    }
  },
  "exige tres carpetas disjuntas"() {
    const c = preparar({ [VIEJO]: "x" }, { [VIEJO]: "x" });
    const casos = [
      { ...c, lote: c.anterior },
      { ...c, lote: join(c.anterior, "subs") },
      { ...c, anterior: join(c.lote, "subs") },
      { ...c, anterior: c.base },
      { ...c, intermedio: join(c.anterior, "nueva") },
      { ...c, intermedio: join(c.lote, "subs/nueva") },
    ];
    for (const caso of casos) fallaAntes("carpetas_no_disjuntas", -1, [ficha(VIEJO, "x")], caso);
  },
  "exige un intermedio nuevo, en una carpeta existente y no general"() {
    const c = preparar({ [VIEJO]: "x" });
    const inventario = [ficha(VIEJO, "x")];
    const carpeta = escribir(join(c.base, "ya"), {});
    const roto = join(c.base, "roto");
    symlinkSync(join(c.base, "nada"), roto);
    for (const intermedio of [carpeta, join(c.anterior, VIEJO), roto]) {
      falla("intermedio_existente", -1, () => mezcla(inventario, { ...c, intermedio }));
    }
    const general = escribir(join(c.base, "general"), {});
    chmodSync(general, 0o777);
    for (const intermedio of [join(c.base, "falta/nueva"), join(general, "nueva"), "nueva", `${c.intermedio}/`]) {
      falla("carpeta_invalida", -1, () => mezcla(inventario, { ...c, intermedio }));
    }
    assert.deepEqual(readdirSync(general), []);
  },
  "rechaza inventarios y fichas no válidos"() {
    const c = preparar({ [VIEJO]: "x" });
    const buena = ficha(VIEJO, "x");
    const { cors, ...incompleta } = buena;
    const malas = [
      null, 7, [], incompleta, { ...buena, otro: 1 }, { ...buena, bytes: "1" }, { ...buena, bytes: -1 },
      { ...buena, sha256: buena.sha256.toUpperCase() }, { ...buena, tipo: null },
      ...["", `/${VIEJO}`, "../a.js", "subs/../../a.js", "subs//a.js", "subs/./a.js", "subs/.oculto", "otra/a.js", "subs",
        "subs/", "subs\\a.js", "subs/a b.js", "subs/ñ.js", "subs/a.js\n", `subs/${"a".repeat(600)}.js`, 5]
        .map((ruta) => ({ ...buena, ruta })),
    ];
    for (const mala of malas) fallaAntes("ficha_invalida", 1, [buena, mala], c);
    fallaAntes("ruta_repetida", 1, [buena, buena], c);
    for (const malo of [null, {}, [], Array(2001).fill(buena)]) fallaAntes("inventario_invalido", -1, malo, c);
  },
  "aplica los límites de tamaño antes de leer"() {
    const c = preparar();
    const grande = (i, bytes) => ({ ...ficha(`subs/f${i}.js`, ""), bytes });
    fallaAntes("limite_excedido", 0, [grande(0, 2 * MIB + 1)], c);
    fallaAntes("limite_excedido", 30, Array.from({ length: 31 }, (_, i) => grande(i, 2 * MIB)), c);
  },
  "si falla al escribir, lo indica y no borra lo hecho"() {
    // Una ruta no puede ser a la vez fichero y carpeta.
    const c = preparar({ "subs/a": "x" }, { "subs/a/b.js": "y" });
    falla("escritura", 1, () => mezcla([ficha("subs/a", "x"), ficha("subs/a/b.js", "y")], c));
    assert.deepEqual(ficherosDe(c.intermedio), { "subs/a": "x" });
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
