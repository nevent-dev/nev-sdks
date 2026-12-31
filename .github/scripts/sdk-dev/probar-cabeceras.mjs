// Pruebas autónomas con fichas inventadas: node probar-cabeceras.mjs
import assert from "node:assert/strict";
import { comparar } from "./cabeceras.mjs";

const CORTA = "public, max-age=300";
const FIJA = "public, max-age=31536000, immutable";
const APP = "https://app.example";
const ficha = (ruta, tipo, cache, cors) => ({ ruta, bytes: 10, sha256: "a".repeat(64), tipo, cache, cors });

const ORIGEN = [
  ficha("latest/clasico.js", "text/javascript", CORTA, ""),
  ficha("latest/paquete.cjs", "binary/octet-stream", CORTA, "*"),
  ficha("widget/v1/loader.js", "application/javascript", CORTA, "*"),
  ficha("widget/v1/shell.html", "text/html", CORTA, ""),
  ficha("widget/v1/locales/es.json", "application/json", "public, max-age=3600", "*"),
  ficha("1.0.0/modulo.mjs", "text/javascript", FIJA, APP),
  ficha("1.0.0/Estilo.CSS", "text/css", FIJA, "*"),
  ficha("1.0.0/modulo.mjs.map", "application/octet-stream", FIJA, "*"),
  ficha("1.0.0/letra.woff2", "font/woff2", FIJA, "*"),
];
const cambiar = (lista, ruta, cambios) => {
  assert.ok(lista.some((f) => f.ruta === ruta), `no existe ${ruta}`);
  return lista.map((f) => (f.ruta === ruta ? { ...f, ...cambios } : f));
};
const DESTINO = cambiar(ORIGEN, "latest/paquete.cjs", { tipo: "text/javascript" });
const N = ORIGEN.length;

// Igualdad completa: así se comprueba también que no salen rutas ni valores.
const pasa = (antes, despues, total = N) =>
  assert.deepEqual(comparar(antes, despues), { ok: true, total, fallos: [] });
const falla = (clases, total, antes, despues) =>
  assert.deepEqual(comparar(antes, despues), {
    ok: false, total, fallos: Object.keys(clases).sort().map((clase) => ({ clase, n: clases[clase] })),
  });
const mutaDestino = (clase, ruta, cambios) => falla({ [clase]: 1 }, N, ORIGEN, cambiar(DESTINO, ruta, cambios));
const mutaAmbos = (ruta, cambios) => [cambiar(ORIGEN, ruta, cambios), cambiar(DESTINO, ruta, cambios)];

const pruebas = {
  "acepta la copia con el .cjs corregido, en cualquier orden"() {
    pasa(ORIGEN, DESTINO);
    pasa(ORIGEN, [...DESTINO].reverse());
  },
  "acepta los dos tipos de JavaScript en clásicos y módulos"() {
    for (const ruta of ["latest/clasico.js", "latest/paquete.cjs", "widget/v1/loader.js", "1.0.0/modulo.mjs"]) {
      for (const tipo of ["text/javascript", "application/javascript", "Text/JavaScript"]) {
        pasa(ORIGEN, cambiar(DESTINO, ruta, { tipo }));
      }
    }
  },
  "acepta otro orden, espacios y mayúsculas en Cache-Control"() {
    for (const cache of ["max-age=300,public", " public ,\tmax-age=300 ", "Public, Max-Age=300"]) {
      pasa(ORIGEN, cambiar(DESTINO, "latest/clasico.js", { cache }));
    }
    pasa(ORIGEN, cambiar(DESTINO, "1.0.0/modulo.mjs", { cache: "immutable,max-age=31536000,public" }));
  },
  "acepta directivas con lista entre comillas"() {
    pasa(
      cambiar(ORIGEN, "latest/clasico.js", { cache: 'private="a, b", max-age=0' }),
      cambiar(DESTINO, "latest/clasico.js", { cache: 'max-age=0,private="a, b"' }),
    );
  },
  "no compara bytes ni huella, que son de otra pieza"() {
    pasa(ORIGEN, cambiar(DESTINO, "latest/clasico.js", { bytes: 0, sha256: "b".repeat(64) }));
  },
  "no modifica la entrada"() {
    const copia = structuredClone([ORIGEN, DESTINO]);
    comparar(ORIGEN, DESTINO);
    assert.deepEqual([ORIGEN, DESTINO], copia);
  },

  "rechaza un destino JavaScript, HTML, CSS o JSON con otro tipo"() {
    const rutas = [
      "latest/clasico.js", "latest/paquete.cjs", "widget/v1/loader.js", "1.0.0/modulo.mjs",
      "widget/v1/shell.html", "1.0.0/Estilo.CSS", "widget/v1/locales/es.json",
    ];
    for (const ruta of rutas) {
      for (const tipo of ["binary/octet-stream", "application/octet-stream", "text/plain"]) {
        mutaDestino("tipo_destino_incorrecto", ruta, { tipo });
        falla({ tipo_destino_incorrecto: 1 }, N, ...(ruta.endsWith(".cjs")
          ? [ORIGEN, cambiar(DESTINO, ruta, { tipo })]
          : mutaAmbos(ruta, { tipo })));
      }
    }
  },
  "solo admite corregir binary/octet-stream y solo en .cjs"() {
    falla({ tipo_cambiado: 1 }, N, cambiar(ORIGEN, "latest/paquete.cjs", { tipo: "text/plain" }), DESTINO);
    falla({ tipo_cambiado: 1 }, N, cambiar(ORIGEN, "latest/clasico.js", { tipo: "binary/octet-stream" }), DESTINO);
    falla({ tipo_cambiado: 1 }, N, cambiar(ORIGEN, "widget/v1/shell.html", { tipo: "binary/octet-stream" }), DESTINO);
  },
  "exige el mismo tipo en el resto de ficheros"() {
    mutaDestino("tipo_cambiado", "1.0.0/letra.woff2", { tipo: "application/font-woff2" });
    mutaDestino("tipo_cambiado", "1.0.0/modulo.mjs.map", { tipo: "application/json" });
  },
  "rechaza perder cualquier directiva de cualquier fichero"() {
    for (const { ruta, cache } of DESTINO) {
      const partes = cache.split(", ");
      partes.forEach((_, i) => {
        mutaDestino("cache_cambiada", ruta, { cache: partes.filter((__, j) => j !== i).join(", ") });
      });
    }
  },
  "rechaza otra vigencia o directivas nuevas, también en las excepciones"() {
    for (const ruta of ["latest/clasico.js", "latest/paquete.cjs", "widget/v1/loader.js", "widget/v1/shell.html"]) {
      for (const cache of [FIJA, "public, max-age=301", "public, max-age=300, immutable", "private, max-age=300"]) {
        mutaDestino("cache_cambiada", ruta, { cache });
      }
    }
    mutaDestino("cache_cambiada", "widget/v1/locales/es.json", { cache: CORTA });
    mutaDestino("cache_cambiada", "1.0.0/modulo.mjs", { cache: CORTA });
  },
  "rechaza un Cache-Control que no se entiende, aunque sea igual"() {
    const malos = [
      "", " ", "public,", "public,,max-age=300", "public max-age=300", "max-age", "max-age=", "max-age=-1",
      'max-age="300"', "max-age = 300", "max-age=300, max-age=300", "public=1, max-age=300", 'private="a',
      "public, max-age=300\n",
    ];
    for (const cache of malos) falla({ cache_invalida: 1 }, N - 1, ...mutaAmbos("latest/clasico.js", { cache }));
  },
  "rechaza cualquier cambio de CORS"() {
    mutaDestino("cors_cambiado", "latest/clasico.js", { cors: "*" });
    mutaDestino("cors_cambiado", "1.0.0/modulo.mjs", { cors: "*" });
    mutaDestino("cors_cambiado", "1.0.0/modulo.mjs", { cors: "" });
    mutaDestino("cors_cambiado", "1.0.0/modulo.mjs", { cors: "https://otra.example" });
    mutaDestino("cors_cambiado", "1.0.0/modulo.mjs", { cors: "http://app.example" });
    mutaDestino("cors_cambiado", "widget/v1/loader.js", { cors: "" });
  },
  "rechaza un CORS que no es vacío, * ni un origen, aunque sea igual"() {
    const malos = [
      "null", " ", "* ", "app.example", `${APP}/`, `${APP}/ruta`, `${APP}, https://otra.example`, `${APP}:443`,
      "https://App.example", "https://*.example", "ftp://app.example", "https://u@app.example", "https://app.example:99999",
    ];
    for (const cors of malos) falla({ cors_invalido: 1 }, N - 1, ...mutaAmbos("latest/clasico.js", { cors }));
  },
  "rechaza un tipo con charset o sin forma MIME"() {
    for (const tipo of ["text/javascript; charset=utf-8", "", "javascript", "text/", "text/javascript "]) {
      falla({ tipo_invalido: 1 }, N - 1, ...mutaAmbos("latest/clasico.js", { tipo }));
    }
  },
  "suma los fallos por clase"() {
    const cache = "no-store";
    let despues = cambiar(DESTINO, "latest/clasico.js", { cache, cors: "*" });
    despues = cambiar(despues, "widget/v1/loader.js", { cache, tipo: "text/plain" });
    falla({ cache_cambiada: 2, cors_cambiado: 1, tipo_destino_incorrecto: 1 }, N, ORIGEN, despues);
  },

  "exige correspondencia antes de mirar cabeceras"() {
    const mala = cambiar(DESTINO, "latest/clasico.js", { cache: "no-store" });
    falla({ ruta_perdida: 1 }, 0, ORIGEN, mala.slice(0, -1));
    falla({ ruta_de_mas: 1 }, 0, ORIGEN.slice(0, -1), mala);
    falla({ ruta_repetida: 1 }, 0, ORIGEN, [...mala, mala[0]]);
    falla({ ruta_perdida: 1, ruta_de_mas: 1 }, 0, ORIGEN, cambiar(DESTINO, "latest/clasico.js", { ruta: "latest/Clasico.js" }));
  },
  "rechaza entradas vacías o que no son lista"() {
    falla({ entrada_vacia: 2 }, 0, [], []);
    falla({ entrada_vacia: 1 }, 0, ORIGEN, []);
    for (const mala of [null, undefined, {}, "x"]) falla({ entrada_invalida: 1 }, 0, mala, DESTINO);
  },
  "rechaza fichas incompletas o inesperadas"() {
    const { cors, ...incompleta } = DESTINO[0];
    const base = DESTINO[0];
    const malas = [
      null, 7, [], {}, incompleta, { ...base, etag: "x" },
      { ...base, tipo: null }, { ...base, cache: undefined }, { ...base, cors: null },
      { ...base, bytes: -1 }, { ...base, bytes: 1.5 }, { ...base, bytes: "10" },
      { ...base, sha256: "A".repeat(64) }, { ...base, sha256: "a".repeat(63) },
      ...["", "/latest/clasico.js", "https://cdn.example/a.js", "a.js?v=1", "a.js#x", "a\\b.js", "año.js", "a b.js", 5]
        .map((ruta) => ({ ...base, ruta })),
    ];
    for (const mala of malas) falla({ ficha_invalida: 1 }, 0, ORIGEN, [mala, ...DESTINO.slice(1)]);
  },
};

let fallidas = 0;
for (const [nombre, prueba] of Object.entries(pruebas)) {
  try {
    prueba();
    console.log(`ok    ${nombre}`);
  } catch (error) {
    fallidas++;
    console.error(`FALLO ${nombre}: ${error.message}`);
  }
}
console.log(`${Object.keys(pruebas).length - fallidas} bien, ${fallidas} mal`);
process.exitCode = fallidas > 0 ? 1 : 0;
