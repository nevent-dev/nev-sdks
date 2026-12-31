// Pruebas autónomas: node probar-empaquetado.mjs
// Crea ficheros inventados en una carpeta temporal propia y la borra al acabar.
// Los secretos son falsos, de relleno, y se montan por trozos para que este
// fichero no contenga ninguno con formato reconocible.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { revisar } from "./empaquetado.mjs";

const MARCA = "marca_que_no_debe_salir";
const MIB = 1024 * 1024;
const une = (...trozos) => trozos.join("");
const sha = (datos) => createHash("sha256").update(datos).digest("hex");
const ficha = (ruta, datos) => ({
  ruta, bytes: Buffer.byteLength(datos), sha256: sha(datos), tipo: "text/plain", cache: "public, max-age=300", cors: "",
});

const temporal = mkdtempSync(join(tmpdir(), "empaquetado-"));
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
function mide(inventario, raiz) {
  const r = revisar(inventario, raiz);
  const texto = JSON.stringify(r);
  assert.ok(!texto.includes(MARCA) && !texto.includes(temporal), "el resultado revela datos");
  assert.deepEqual(Object.keys(r).sort(), ["hallazgos", "ok", "pendientes", "revisados", "total"]);
  for (const a of [...r.hallazgos, ...r.pendientes]) assert.deepEqual(Object.keys(a), ["clase", "indice", "n"]);
  assert.equal(r.ok, r.hallazgos.length + r.pendientes.length === 0);
  return r;
}
const revisa = (ficheros) =>
  mide(Object.entries(ficheros).map(([ruta, datos]) => ficha(ruta, datos)), carpeta(ficheros));

const JS = "subs/latest/a.js";
const MAPA = "subs/latest/a.js.map";
const uno = (clase, indice = 0, n = 1) => [{ clase, indice, n }];
const halla = (clase, ficheros) => {
  const r = revisa(ficheros);
  assert.deepEqual(r.hallazgos, uno(clase));
  return r;
};
const pende = (clase, ficheros) => {
  const r = revisa(ficheros);
  assert.deepEqual(r.hallazgos, []);
  assert.deepEqual(r.pendientes, uno(clase));
  return r;
};
const pendeEn = (clase, inventario, raiz, indice = 0) => {
  const r = mide(inventario, raiz);
  assert.deepEqual(r.hallazgos, []);
  assert.deepEqual(r.pendientes, uno(clase, indice));
};

const CABECERA = une("-----BEGIN ", "PRIVATE KEY-----");
const PERSONAL = une("/Us", "ers/persona/");
const AWS = une("AK", "IA", "A".repeat(16));
const SECRETOS = {
  clave_privada: [
    `${CABECERA}\n${"A".repeat(64)}`,
    `${CABECERA}\\n${"A".repeat(64)}`,
    `${une("-----BEGIN ", "RSA PRIVATE KEY-----")}\nProc-Type: 4`,
  ],
  credencial_servicio: [
    AWS,
    une("Account", "Key=", "A".repeat(86), "=="),
    une("Shared", "AccessKey=", "A".repeat(43), "="),
    une("abc", "8Q", "~", "a".repeat(34)),
    une("GOC", "SPX-", "a".repeat(28)),
    une("gh", "p_", "a1".repeat(18)),
    une("glp", "at-", "a1".repeat(10)),
    une("xo", "xb-", "1".repeat(12), "-", "a".repeat(24)),
    une("https://hooks.sl", "ack.com/services/T", "A".repeat(8), "/B", "A".repeat(8), "/", "a".repeat(24)),
    une("sk", "_live_", "a1".repeat(12)),
    une("S", "G.", "a".repeat(22), ".", "b".repeat(43)),
    une("np", "m_", "a1".repeat(18)),
    une("sk", "-ant-", "a1".repeat(24)),
  ],
  token_acceso: [
    une("ey", "J", "a".repeat(20), ".ey", "J", "b".repeat(20), ".", "c".repeat(43)),
    une("Bea", "rer ", "a1".repeat(16)),
  ],
  url_con_contrasena: [
    une("https://usuario:", "relleno9", "@x.example.test/"),
    une("mongodb+srv://usuario:", "relleno9", "@x.example.test/base"),
  ],
  url_firmada: [
    une("https://x.example.test/a?sv=1&", "sig=", "A".repeat(43), "%3D"),
    une("https://x.example.test/a?b=1&", "X-Amz-Signature=", "a".repeat(64)),
  ],
  ruta_local: [
    `${PERSONAL}proyecto/a.ts`,
    `file://${PERSONAL}proyecto/a.ts`,
    une("C:\\\\Us", "ers\\\\persona\\\\a.ts"),
    une("/private/var/fol", "ders/ab/cd"),
  ],
};

function fuente(extension, cambiar = () => {}) {
  const datos = Buffer.alloc(64);
  datos.write(extension === "woff" ? "wOFF" : "wOF2", 0, "latin1");
  datos.writeUInt32BE(64, 8);
  datos.writeUInt16BE(1, 12);
  cambiar(datos);
  return datos;
}

const pruebas = {
  "acepta código normal con nombres que parecen secretos"() {
    const codigo = [
      'const password = campo.value, apiKey = opciones.apiKey, accessToken = null;',
      'const textos = {"password":"Contraseña","secret":"Secreto","api_key":"Clave de acceso"};',
      'const modo = process.env.NODE_ENV || import.meta.env.MODE;',
      'cabeceras.Authorization = "Bearer " + accessToken;',
      'pedir(`${base}/Users/${id}/roles`); pedir(`${base}/home/${id}/x`);',
      'importar("src/Users/Lista/index.ts"); abrir("https://x.example.test/home/inicio/a");',
      'abrir("https://x.example.test:443/a@b"); abrir(`https://${usuario}:${clave}@x.example.test`);',
      `const publica = "${une("pk", "_live_", "a1".repeat(12))}";`,
      'const punto = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";',
      "//# sourceMappingURL=a.js.map",
    ].join("\n");
    const mapa = JSON.stringify({
      version: 3, sources: ["webpack://lib/src/Users/a.ts", "../src/environment.ts"],
      sourcesContent: [codigo, null], names: ["password", "secret"], mappings: "AAAA;".repeat(1000),
    });
    const r = revisa({ [JS]: codigo, [MAPA]: mapa, "widget/v1/vacio.txt": "" });
    assert.deepEqual(r, { ok: true, total: 3, revisados: 3, hallazgos: [], pendientes: [] });
  },
  "detecta cada clase de secreto en un script"() {
    for (const [clase, valores] of Object.entries(SECRETOS)) {
      for (const valor of valores) {
        const r = halla(clase, { [JS]: `const x = "${valor}"; // ${MARCA}` });
        assert.deepEqual(r.pendientes, []);
        assert.equal(r.revisados, 1);
      }
    }
  },
  "los detecta también en css, html, json, txt y ts"() {
    for (const extension of ["css", "html", "txt", "ts", "cjs"]) {
      halla("credencial_servicio", { [`widget/v1/a.${extension}`]: `/* ${AWS} */` });
    }
    halla("credencial_servicio", { "widget/v1/a.json": JSON.stringify({ x: AWS }) });
  },
  "cuenta por fichero y señala su índice"() {
    const r = revisa({ [JS]: "1", "subs/latest/b.js": `"${AWS}","${AWS}"`, "subs/latest/c.js": `"${AWS}"` });
    assert.deepEqual(r.hallazgos, [...uno("credencial_servicio", 1, 2), ...uno("credencial_servicio", 2)]);
  },
  "en un mapa mira el contenido sin escapes y no cuenta dos veces"() {
    halla("credencial_servicio", { [MAPA]: JSON.stringify({ sourcesContent: [`x="${AWS}"`] }) });
    halla("credencial_servicio", { [MAPA]: `{"sourcesContent":["\\u0041${AWS.slice(1)}"]}` });
    halla("clave_privada", { [MAPA]: JSON.stringify({ sourcesContent: [SECRETOS.clave_privada[0]] }) });
    halla("ruta_local", { [MAPA]: JSON.stringify({ sources: [`webpack://${PERSONAL}a.ts`] }) });
  },
  "detecta ficheros de entorno por nombre y en las fuentes de un mapa"() {
    const inventario = [ficha("widget/.env", MARCA), ficha("widget/v1/.env.production", MARCA)];
    const r = mide(inventario, carpeta());
    assert.deepEqual(r.hallazgos, [...uno("fichero_entorno", 0), ...uno("fichero_entorno", 1)]);
    halla("fichero_entorno", { [MAPA]: JSON.stringify({ sources: ["../.env.local"], sourcesContent: ["x"] }) });
  },

  "deja pendientes los indicios dudosos"() {
    const dudas = {
      clave_privada_dudosa: [`const inicio = "${CABECERA}";`, `"${une("LS0t", "LS1CRUdJTi", "A".repeat(40))}"`],
      clave_google_dudosa: [`"${une("AI", "za", "a".repeat(35))}"`],
      credencial_dudosa: ['const o = {password:"relleno99"}', "DB_PASSWORD = 'relleno99'"],
      url_con_contrasena_dudosa: ['"https://user:password@x.example.test"'],
      ruta_local_dudosa: ['"/home/persona/proyecto/a.ts"', '"/root/a"'],
      entorno_dudoso: ['leer(".env")', 'leer("config/.env.local")', "UNO_A=1\nDOS_B=2\nTRES_C=3\n"],
      mapa_incrustado: ["//# sourceMappingURL=data:application/json,%7B%7D"],
      dato_incrustado: [`"data:font/woff2;base64,${"A".repeat(3000)}"`, `"${"A".repeat(2048)}"`],
    };
    for (const [clase, textos] of Object.entries(dudas)) {
      for (const texto of textos) pende(clase, { [JS]: texto });
    }
  },
  "deja pendiente lo que no es texto legible"() {
    pende("opaco", { [JS]: Buffer.from([0xff, 0xfe, 0x41]) });
    pende("opaco", { [JS]: "a\0b" });
    pende("extension_inesperada", { "subs/latest/a.png": "x" });
    pende("extension_inesperada", { "subs/latest/LICENSE": "x" });
    for (const malo of ["", "{", ")]}'\n{}"]) pende("json_invalido", { [MAPA]: malo });
  },
  "un mapa que no se puede leer se revisa al menos como texto"() {
    const r = revisa({ [MAPA]: `{"x":"${AWS}"` });
    assert.deepEqual(r.hallazgos, uno("credencial_servicio"));
    assert.deepEqual(r.pendientes, uno("json_invalido"));
  },
  "distingue fuentes normales de ficheros opacos"() {
    const ruta = (extension) => `subs/latest/letra.${extension}`;
    for (const extension of ["woff", "woff2"]) {
      assert.equal(revisa({ [ruta(extension)]: fuente(extension) }).ok, true);
      const anomalas = [
        fuente(extension, (d) => d.write("otro", 0, "latin1")),
        fuente(extension, (d) => d.writeUInt32BE(63, 8)),
        fuente(extension, (d) => d.writeUInt16BE(0, 12)),
        fuente(extension).subarray(0, 20),
        fuente(extension === "woff" ? "woff2" : "woff"),
        Buffer.alloc(0),
      ];
      for (const datos of anomalas) pende("fuente_anomala", { [ruta(extension)]: datos });
      const [metadatos, privados] = extension === "woff" ? [28, 40] : [32, 44];
      for (const campo of [metadatos, privados]) {
        pende("fuente_con_datos", { [ruta(extension)]: fuente(extension, (d) => d.writeUInt32BE(4, campo)) });
      }
    }
    pende("opaco", { [JS]: fuente("woff") });
  },

  "no sigue enlaces de fichero, de carpeta ni duros"() {
    const datos = `"${AWS}"`;
    const fuera = carpeta({ "a.js": datos });
    const raiz = carpeta({ "subs/otro.js": datos });
    symlinkSync(join(fuera, "a.js"), join(raiz, "subs/enlace.js"));
    symlinkSync(join(raiz, "subs/otro.js"), join(raiz, "subs/interno.js"));
    symlinkSync(fuera, join(raiz, "subs/carpeta"));
    for (const ruta of ["subs/enlace.js", "subs/interno.js", "subs/carpeta/a.js"]) {
      pendeEn("enlace_o_escape", [ficha(ruta, datos)], raiz);
    }
    linkSync(join(fuera, "a.js"), join(raiz, "subs/duro.js"));
    pendeEn("enlace_o_escape", [ficha("subs/duro.js", datos)], raiz);
  },
  "exige un fichero regular con el tamaño y la huella indicados"() {
    const raiz = carpeta({ [JS]: "abc", "subs/latest/b.js/c.js": "abc" });
    pendeEn("lectura", [ficha("subs/latest/falta.js", "abc")], raiz);
    pendeEn("no_regular", [ficha("subs/latest/b.js", "abc")], raiz);
    pendeEn("tamano_distinto", [ficha(JS, "abcd")], raiz);
    pendeEn("huella_distinta", [ficha(JS, "abd")], raiz);
  },
  "rechaza fichas mal formadas, repetidas o con escapes"() {
    const raiz = carpeta({ [JS]: "abc" });
    const base = ficha(JS, "abc");
    const { cors, ...incompleta } = base;
    const malas = [
      null, 7, [], incompleta, { ...base, otro: 1 }, { ...base, bytes: -1 }, { ...base, bytes: "3" },
      { ...base, sha256: base.sha256.toUpperCase() }, { ...base, tipo: null }, { ...base, cache: 1 },
      ...["", `/${JS}`, "../a.js", "subs/../a.js", "subs//a.js", "subs/./a.js", "subs/.oculto.js", "otra/a.js",
        "subs", "subs/", "subs\\a.js", "subs/a b.js", "subs/ñ.js", "subs/a.js\n", "subs/a\0.js",
        `subs/${"a".repeat(600)}.js`, 5].map((ruta) => ({ ...base, ruta })),
    ];
    for (const mala of malas) pendeEn("ficha_invalida", [mala], raiz);
    pendeEn("ruta_repetida", [base, base], raiz, 1);
  },
  "deja pendiente lo que excede los límites"() {
    const raiz = carpeta();
    const grande = (i, bytes) => ({ ...ficha(`subs/f${i}.js`, ""), bytes });
    pendeEn("tamano_excesivo", [grande(0, 2 * MIB + 1)], raiz);
    const lista = Array.from({ length: 31 }, (_, i) => grande(i, 2 * MIB));
    const clases = mide(lista, raiz).pendientes.map((p) => p.clase);
    assert.deepEqual(clases, [...Array(30).fill("lectura"), "total_excesivo"]);
    const muchos = Array.from({ length: 2001 }, (_, i) => grande(i, 0));
    for (const malo of [muchos, [], null, {}]) pendeEn("inventario_invalido", malo, raiz, -1);
  },
  "rechaza un origen que no es una carpeta absoluta y real"() {
    const raiz = carpeta({ "a.js": "x" });
    const enlace = join(temporal, "enlace");
    symlinkSync(raiz, enlace);
    for (const malo of [undefined, null, "", ".", "relativa", join(raiz, "a.js"), join(raiz, "falta"), enlace, `${raiz}\0`]) {
      pendeEn("origen_invalido", [ficha(JS, "abc")], malo, -1);
    }
  },
  "un pendiente no impide revisar el resto"() {
    const raiz = carpeta({ [JS]: `"${AWS}"` });
    const r = mide([ficha("subs/falta.js", "x"), ficha(JS, `"${AWS}"`)], raiz);
    assert.deepEqual(r.pendientes, uno("lectura", 0));
    assert.deepEqual(r.hallazgos, uno("credencial_servicio", 1));
    assert.equal(r.revisados, 1);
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
