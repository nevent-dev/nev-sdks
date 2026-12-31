// Muestras de build inventadas para probar juntos los pasos de la entrega.
// No toca disco, red ni reloj: cada llamada da los mismos bytes en copias nuevas.
import { createHash } from "node:crypto";

const PRIMERA = {
  generado: "2026-12-01T10:00:00.000Z", subs: "1.0.0", chatbot: "2.0.0", textoJs: "Hola", textoCjs: "Hola",
  idiomas: { es: "Hola", en: "Hello" }, widget: "uno",
};
const SEGUNDA = {
  generado: "2026-12-10T10:00:00.000Z", subs: "1.1.0", chatbot: "2.1.0", textoJs: "Buenas", textoCjs: "Buenas",
  idiomas: { es: "Buenas", en: "Hi" }, widget: "dos",
};
const REPETIDA = { ...PRIMERA, generado: "2026-12-20T10:00:00.000Z" };
// Misma longitud a propósito: el cambio solo se nota en la huella, no en el tamaño.
const INDEBIDA = { ...PRIMERA, textoJs: "Hala" };

const sri = (texto) => `sha384-${createHash("sha384").update(texto).digest("base64")}`;
const hashCorto = (texto) => createHash("sha256").update(texto).digest("hex").slice(0, 8);

// Un programa y su mapa. El mapa no lleva el código, así que no cambia con él.
function programa(carpeta, nombre, fuente, codigo) {
  const mapa = { version: 3, file: nombre, sources: [fuente], names: [], mappings: "AAAA" };
  return {
    [`${carpeta}${nombre}`]: `${codigo}//# sourceMappingURL=${nombre}.map\n`,
    [`${carpeta}${nombre}.map`]: `${JSON.stringify(mapa)}\n`,
  };
}

const archivosSubs = ({ subs, textoJs, textoCjs }) => ({
  ...programa("", "subs.js", "../src/subs.ts",
    `export const version = "${subs}";\nexport const saludo = () => "${textoJs}";\n`),
  ...programa("", "subs.cjs", "../src/subs.ts",
    `"use strict";\nmodule.exports = { version: "${subs}", saludo: () => "${textoCjs}" };\n`),
});

function archivosChatbot({ chatbot, idiomas }) {
  const locales = {};
  const cargas = [];
  for (const [idioma, texto] of Object.entries(idiomas)) {
    const codigo = `export default { saludo: "${texto}" };\n`;
    const nombre = `${idioma}-${hashCorto(codigo)}.js`;
    Object.assign(locales, programa("locales/", nombre, `../../src/locales/${idioma}.ts`, codigo));
    cargas.push(`${idioma}: () => import("./locales/${nombre}")`);
  }
  const mapaDeIdiomas = `{ ${cargas.join(", ")} }`;
  return {
    ...programa("", "chatbot.js", "../src/chatbot.ts",
      `export const version = "${chatbot}";\nexport const idiomas = ${mapaDeIdiomas};\n`),
    ...programa("", "chatbot.cjs", "../src/chatbot.ts",
      `"use strict";\nmodule.exports = { version: "${chatbot}", idiomas: ${mapaDeIdiomas} };\n`),
    ...locales,
  };
}

function manifiestos(archivos, generated) {
  const entradas = Object.entries(archivos)
    .filter(([ruta]) => /\.(?:js|cjs|css)$/.test(ruta))
    .map(([ruta, texto]) => [ruta, sri(texto)]);
  return {
    "sri-hashes.json": `${JSON.stringify({ files: Object.fromEntries(entradas), generated }, null, 2)}\n`,
    "sri-hashes.txt": `# ${generated}\n${entradas.map(([ruta, huella]) => `${ruta} ${huella}\n`).join("")}`,
  };
}

const archivosWidget = ({ widget }) => ({
  "widget/v1/loader.js": `"use strict";\nvoid "widget ${widget}";\n`,
  "widget/v1/widget.css": ".muestra { color: #333; }\n",
  "widget/v1/shell.html": [
    "<!doctype html>", '<html lang="es">', "<head>", '<meta charset="utf-8">', "<title>Muestra</title>",
    '<link rel="stylesheet" href="widget.css">', "</head>", "<body><p>Muestra sintética</p></body>", "</html>", "",
  ].join("\n"),
});

function construir(datos) {
  const lote = new Map();
  for (const [producto, archivos] of [["subs", archivosSubs(datos)], ["chatbot", archivosChatbot(datos)]]) {
    const completos = { ...archivos, ...manifiestos(archivos, datos.generado) };
    for (const carpeta of [`v${datos[producto]}`, "latest"]) {
      for (const [ruta, texto] of Object.entries(completos)) {
        lote.set(`${producto}/${carpeta}/${ruta}`, Buffer.from(texto));
      }
    }
  }
  for (const [ruta, texto] of Object.entries(archivosWidget(datos))) lote.set(ruta, Buffer.from(texto));
  return lote;
}

export function lotes() {
  return {
    primera: construir(PRIMERA),
    segunda: construir(SEGUNDA),
    repetida: construir(REPETIDA),
    indebida: construir(INDEBIDA),
  };
}
