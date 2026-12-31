// Pruebas autónomas: node probar-mezcla-copias.mjs
// Crea ficheros inventados en una carpeta temporal propia y la borra al acabar.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { comprobarSRI } from "./integridad.mjs";
import { mezclar as mezclarBase } from "./mezcla.mjs";
import { mezclar } from "./mezcla-copias.mjs";

const MIB = 1024 * 1024;
const huella = (algoritmo, datos, forma) => createHash(algoritmo).update(datos).digest(forma);
const ficha = (ruta, datos) => ({
  ruta, bytes: Buffer.byteLength(datos), sha256: huella("sha256", datos, "hex"),
  tipo: "text/plain", cache: "public, max-age=300", cors: "*",
});
const inventariar = (ficheros) => Object.entries(ficheros).map(([ruta, datos]) => ficha(ruta, datos));
const sin = (ficheros, ruta) => Object.fromEntries(Object.entries(ficheros).filter(([r]) => r !== ruta));

// Un paquete con el mismo JS cambia sus sri-hashes según cuándo se generó.
function paquete(base, js, dia) {
  const sri = `sha384-${huella("sha384", js, "base64")}`;
  const generated = `2026-12-${dia}T10:00:00.000Z`;
  return {
    [`${base}/a.js`]: js,
    [`${base}/sri-hashes.json`]: JSON.stringify({ files: { "a.js": sri }, generated }),
    [`${base}/sri-hashes.txt`]: `# ${generated}\na.js ${sri}\n`,
  };
}
// Retroceso: latest es v1.1.0 y se vuelve a v1.0.0 con un build nuevo del mismo JS.
const publicado = (p) => ({
  ...paquete(`${p}/v1.0.0`, "uno();", 10), ...paquete(`${p}/v1.1.0`, "dos();", 20), ...paquete(`${p}/latest`, "dos();", 20),
});
const lote = (p) => ({ ...paquete(`${p}/v1.0.0`, "uno();", 30), ...paquete(`${p}/latest`, "uno();", 30) });
// Índices: v1.0.0 en 0-2, v1.1.0 en 3-5 y latest en 6-8 (js, json, txt).
const objetivo = (p) => ({
  ...paquete(`${p}/v1.0.0`, "uno();", 10), ...paquete(`${p}/v1.1.0`, "dos();", 20), ...paquete(`${p}/latest`, "uno();", 10),
});
const V = "subs/v1.0.0";
// Órdenes: json a versión 0, json a latest 1, txt a versión 2, txt a latest 3.
const copiasDe = (p, ficheros = publicado(p), version = "v1.0.0") => ["json", "txt"].flatMap((extension) => {
  const desde = `${p}/${version}/sri-hashes.${extension}`;
  const { bytes, sha256 } = ficha(desde, ficheros[desde]);
  return [desde, `${p}/latest/sri-hashes.${extension}`].map((hasta) => ({ desde, hasta, bytes, sha256 }));
});

const temporal = mkdtempSync(join(tmpdir(), "mezcla-copias-"));
let numero = 0;
function escribir(raiz, ficheros) {
  mkdirSync(raiz);
  for (const [ruta, datos] of Object.entries(ficheros)) {
    mkdirSync(dirname(join(raiz, ruta)), { recursive: true });
    writeFileSync(join(raiz, ruta), datos);
  }
  return raiz;
}
function preparar(ficherosAnterior = publicado("subs"), ficherosLote = lote("subs")) {
  const base = join(temporal, `c${numero++}`);
  mkdirSync(base, { mode: 0o700 });
  return {
    base,
    anterior: escribir(join(base, "anterior"), ficherosAnterior),
    lote: escribir(join(base, "lote"), ficherosLote),
    intermedio: join(base, "intermedio"),
  };
}
const mezcla = (c, inventario = inventariar(objetivo("subs")), copias = copiasDe("subs")) =>
  mezclar(inventario, c.anterior, c.lote, c.intermedio, copias);
const ficherosDe = (raiz) => Object.fromEntries(
  readdirSync(raiz, { recursive: true }).filter((ruta) => lstatSync(join(raiz, ruta)).isFile())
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
function fallaAntes(clase, indice, c, inventario, copias) {
  falla(clase, indice, () => mezcla(c, inventario, copias));
  assert.equal(existsSync(c.intermedio), false);
}

const pruebas = {
  "retroceso: latest recibe los sri-hashes originales de la versión"() {
    const c = preparar();
    const inventario = inventariar(objetivo("subs"));
    const bytes = inventario.reduce((suma, f) => suma + f.bytes, 0);
    assert.deepEqual(mezcla(c, inventario), { n: 9, bytes, delAnterior: 8, delLote: 1 });
    assert.deepEqual(ficherosDe(c.intermedio), objetivo("subs"));
    const r = comprobarSRI(inventario, c.intermedio);
    assert.equal(r.ok, true);
    assert.equal(r.verificados, 3);
  },
  "es justo lo que la mezcla anterior no puede hacer"() {
    const c = preparar();
    const inventario = inventariar(objetivo("subs"));
    falla("sin_origen_valido", 7, () => mezclarBase(inventario, c.anterior, c.lote, c.intermedio));
    fallaAntes("sin_origen_valido", 7, c, inventario, []);
  },
  "retrocede dos productos a la vez, con las órdenes en cualquier orden"() {
    const ambos = (de) => ({ ...de("subs"), ...de("chatbot") });
    const c = preparar(ambos(publicado), ambos(lote));
    const copias = [...copiasDe("subs"), ...copiasDe("chatbot")].reverse();
    const r = mezcla(c, inventariar(ambos(objetivo)), copias);
    assert.equal(r.n, 18);
    assert.equal(r.delAnterior, 16);
    assert.deepEqual(ficherosDe(c.intermedio), ambos(objetivo));
  },
  "sin copias se comporta como la mezcla anterior"() {
    const inventario = inventariar(publicado("subs"));
    const [c, d] = [preparar(), preparar()];
    const esperado = mezclarBase(inventario, c.anterior, c.lote, c.intermedio);
    assert.deepEqual(mezclar(inventario, d.anterior, d.lote, d.intermedio), esperado);
    assert.deepEqual(ficherosDe(d.intermedio), ficherosDe(c.intermedio));
  },
  "crea carpetas 0700 y ficheros 0600, también en las copias"() {
    const c = preparar();
    mezcla(c);
    const modo = (ruta) => lstatSync(join(c.intermedio, ruta)).mode & 0o777;
    for (const ruta of ["", "subs", "subs/latest"]) assert.equal(modo(ruta), 0o700);
    for (const ruta of Object.keys(objetivo("subs"))) assert.equal(modo(ruta), 0o600);
  },
  "no modifica los orígenes ni la entrada"() {
    const c = preparar();
    const entrada = [inventariar(objetivo("subs")), copiasDe("subs")];
    const copia = structuredClone(entrada);
    mezcla(c, ...entrada);
    assert.deepEqual(entrada, copia);
    assert.deepEqual(ficherosDe(c.anterior), publicado("subs"));
    assert.deepEqual(ficherosDe(c.lote), lote("subs"));
  },

  "exige exactamente cuatro órdenes por producto"() {
    const c = preparar();
    const [subs, chatbot] = [copiasDe("subs"), copiasDe("chatbot")];
    for (const copias of [null, {}, subs.slice(0, 1), subs.slice(0, 2), subs.slice(1), Array(9).fill(subs[0])]) {
      fallaAntes("copias_invalidas", -1, c, undefined, copias);
    }
    const ambos = { ...objetivo("subs"), ...objetivo("chatbot") };
    const repartidas = [...subs.slice(0, 2), ...chatbot.slice(0, 2)];
    fallaAntes("copias_invalidas", -1, c, inventariar(ambos), repartidas);
  },
  "rechaza órdenes mal formadas, repetidas o con destinos ajenos"() {
    const c = preparar();
    const buenas = copiasDe("subs");
    const [aVersion, aLatest] = buenas;
    const { sha256, ...incompleta } = aLatest;
    const malas = [
      null, 7, [], incompleta, { ...aLatest, otro: 1 }, aVersion,
      ...[
        "subs/v1.1.0/sri-hashes.json", "subs/latest/sri-hashes.txt", "chatbot/latest/sri-hashes.json", "subs/latest/a.js",
        "subs/latest/Sri-hashes.json", "subs/latest/../latest/sri-hashes.json", "/subs/latest/sri-hashes.json", "", null,
      ].map((hasta) => ({ ...aLatest, hasta })),
      ...[
        "subs/latest/sri-hashes.json", "subs/v1.0.0/a.js", "subs/v1/sri-hashes.json", "widget/v1.0.0/sri-hashes.json",
        "subs/v1.0.0/x/sri-hashes.json", "../subs/v1.0.0/sri-hashes.json", "subs/v1.0.0/sri-hashes.json\n", "", null,
      ].map((desde) => ({ ...aLatest, desde })),
    ];
    for (const mala of malas) fallaAntes("copia_invalida", 1, c, undefined, [aVersion, mala, ...buenas.slice(2)]);
  },
  "rechaza mezclar dos versiones o dos contenidos en un producto"() {
    const c = preparar();
    const [json] = [copiasDe("subs").slice(0, 2)];
    const txtDeOtra = copiasDe("subs", publicado("subs"), "v1.1.0").slice(2);
    fallaAntes("copia_invalida", 2, c, undefined, [...json, ...txtDeOtra]);
    // Cada orden concuerda con su ficha, pero latest no es la copia de la versión.
    const ruta = "subs/latest/sri-hashes.json";
    const otro = publicado("subs")[ruta];
    const copias = copiasDe("subs");
    copias[1] = { ...copias[1], bytes: ficha(ruta, otro).bytes, sha256: ficha(ruta, otro).sha256 };
    fallaAntes("copia_invalida", 1, c, inventariar({ ...objetivo("subs"), [ruta]: otro }), copias);
  },
  "exige que cada destino esté una vez y con los mismos bytes en el inventario"() {
    const c = preparar();
    const inventario = inventariar(objetivo("subs"));
    const cambiar = (cambio) => inventario.map((f, i) => (i === 7 ? { ...f, ...cambio } : f));
    const malos = [
      inventario.filter((_, i) => i !== 7), [...inventario, inventario[7]], cambiar({ bytes: 1 }),
      cambiar({ sha256: "a".repeat(64) }), cambiar({ cors: null }), cambiar({ otro: 1 }),
    ];
    for (const malo of malos) fallaAntes("copia_no_inventariada", 1, c, malo);
    for (const cambio of [{ bytes: 1 }, { bytes: "9" }, { sha256: "a".repeat(64) }]) {
      const copias = copiasDe("subs").map((o) => (o.desde.endsWith("json") ? { ...o, ...cambio } : o));
      fallaAntes("copia_no_inventariada", 0, c, undefined, copias);
    }
  },
  "exige los originales intactos en la entrega anterior"() {
    ["json", "txt"].forEach((extension, i) => {
      const ruta = `${V}/sri-hashes.${extension}`;
      const original = publicado("subs")[ruta];
      const alterados = [
        sin(publicado("subs"), ruta), { ...publicado("subs"), [ruta]: original.replace("10:00", "11:00") },
        { ...publicado("subs"), [ruta]: `${original} ` },
      ];
      // El lote tiene uno válido, pero no puede suplir al original.
      const conOriginal = { ...lote("subs"), [ruta]: original };
      for (const alterado of alterados) fallaAntes("copia_sin_origen", i * 2, preparar(alterado, conOriginal));
    });
  },
  "no sigue enlaces en los originales"() {
    const ruta = `${V}/sri-hashes.json`;
    const original = publicado("subs")[ruta];
    for (const enlazar of [symlinkSync, linkSync]) {
      const c = preparar(sin(publicado("subs"), ruta));
      const fuera = escribir(join(c.base, "fuera"), { "x.json": original });
      enlazar(join(fuera, "x.json"), join(c.anterior, ruta));
      fallaAntes("copia_sin_origen", 0, c);
    }
    const c = preparar();
    const fuera = escribir(join(c.base, "fuera"), paquete("v", "uno();", 10));
    rmSync(join(c.anterior, V), { recursive: true });
    symlinkSync(join(fuera, "v"), join(c.anterior, V));
    fallaAntes("copia_sin_origen", 0, c);
  },
  "rechaza un sri-hashes.json original sin la forma acordada"() {
    const malo = "{}";
    const con = (ficheros) => ({ ...ficheros, [`${V}/sri-hashes.json`]: malo });
    const anterior = con(publicado("subs"));
    const inventario = inventariar({ ...con(objetivo("subs")), "subs/latest/sri-hashes.json": malo });
    fallaAntes("copia_sin_origen", 0, preparar(anterior), inventario, copiasDe("subs", anterior));
  },

  "los demás fallos conservan el índice del inventario completo"() {
    const inventario = inventariar(objetivo("subs")).reverse(); // txt y json de latest, en 0 y 1; su js, en 2
    fallaAntes("sin_origen_valido", 2, preparar(undefined, sin(lote("subs"), "subs/latest/a.js")), inventario);
    fallaAntes("ficha_invalida", 2, preparar(), inventario.map((f, i) => (i === 2 ? null : f)));
  },
  "mantiene los controles de carpetas y límites"() {
    const c = preparar();
    for (const mala of [undefined, "relativa", join(c.base, "falta")]) {
      fallaAntes("carpeta_invalida", -1, { ...c, anterior: mala });
      fallaAntes("carpeta_invalida", -1, { ...c, lote: mala });
    }
    fallaAntes("carpetas_no_disjuntas", -1, { ...c, lote: c.anterior });
    falla("intermedio_existente", -1, () => mezcla({ ...c, intermedio: c.lote }));
    const inventario = inventariar(objetivo("subs"));
    for (const malo of [null, {}, Array(2001).fill(inventario[0])]) fallaAntes("inventario_invalido", -1, c, malo);
    const grandes = Array.from({ length: 30 }, (_, i) => ({ ...ficha(`subs/v1.1.0/f${i}.js`, ""), bytes: 2 * MIB }));
    fallaAntes("limite_excedido", 38, c, [...inventario, ...grandes]);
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
