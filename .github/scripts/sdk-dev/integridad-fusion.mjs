// Integridad de la entrega combinada: el lote nuevo y las versiones pasan por
// comprobarSRI sin cambios; aparte, se verifican los idiomas antiguos conservados.
// El resultado lleva clases, índices y recuentos, nunca rutas ni contenido.
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { comprobarSRI } from "./integridad.mjs";

export { comprobarSRI };

const MAX_ARCHIVOS = 2000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL = 60 * 1024 * 1024;
const MAX_RUTA = 512;
const CAMPOS = ["bytes", "cache", "cors", "ruta", "sha256", "tipo"];
const RUTA = /^(?:subs|chatbot|widget)\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/;
const SHA256 = /^[0-9a-f]{64}$/;
const DE_VERSION = /^(?:subs|chatbot)\/v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[\dA-Za-z-]+(?:\.[\dA-Za-z-]+)*)?\//;
// La única excepción: directamente en esta carpeta, sin subcarpetas.
const HISTORICO = /^chatbot\/latest\/locales\/[\w-][\w.-]*\.(?:js|map)$/;

const fichaValida = (f) =>
  f !== null && typeof f === "object" && Object.keys(f).sort().join() === CAMPOS.join() &&
  typeof f.ruta === "string" && f.ruta.length <= MAX_RUTA && RUTA.test(f.ruta) &&
  Number.isSafeInteger(f.bytes) && f.bytes >= 0 &&
  typeof f.sha256 === "string" && SHA256.test(f.sha256) &&
  [f.tipo, f.cache, f.cors].every((v) => typeof v === "string");

const mismaFicha = (a, b) => CAMPOS.every((campo) => a[campo] === b[campo]);
const mismosBytes = (a, b) => b !== undefined && a.bytes === b.bytes && a.sha256 === b.sha256;

function indexar(lista, nombre, minimo, fallar) {
  const porRuta = new Map();
  if (!Array.isArray(lista) || lista.length < minimo || lista.length > MAX_ARCHIVOS) {
    fallar(`${nombre}_invalido`, -1);
    return porRuta;
  }
  const prefijo = nombre === "inventario" ? "" : `${nombre}_`;
  for (let i = 0; i < lista.length; i++) {
    if (!fichaValida(lista[i])) fallar(`${prefijo}ficha_invalida`, i);
    else if (porRuta.has(lista[i].ruta)) fallar(`${prefijo}ruta_repetida`, i);
    else porRuta.set(lista[i].ruta, lista[i]);
  }
  return porRuta;
}

// Mismos controles que la lectura de integridad.mjs, que no la exporta.
// Devuelve la clase del problema, o null si el disco tiene los bytes esperados.
function problemaEnDisco(origen, { ruta, bytes, sha256 }) {
  let fd;
  try {
    const camino = join(realpathSync.native(origen), ruta);
    const previo = lstatSync(camino);
    if (previo.isSymbolicLink()) return "enlace_o_escape";
    if (!previo.isFile()) return "no_regular";
    if (previo.nlink !== 1 || realpathSync.native(camino) !== camino) return "enlace_o_escape";
    if (previo.size !== bytes) return "datos_corruptos";
    fd = openSync(camino, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const abierto = fstatSync(fd);
    if (abierto.ino !== previo.ino || abierto.dev !== previo.dev) return "lectura";
    const datos = Buffer.alloc(bytes + 1); // un byte más, para notar si ha crecido
    let leidos = 0;
    while (leidos < datos.length) {
      const n = readSync(fd, datos, leidos, datos.length - leidos, null);
      if (n === 0) break;
      leidos += n;
    }
    const huella = createHash("sha256").update(datos.subarray(0, leidos)).digest("hex");
    return leidos === bytes && huella === sha256 ? null : "datos_corruptos";
  } catch {
    return "lectura";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function comprobarFusion(inventario, origen, anterior, lote) {
  const fallos = [];
  const fallar = (clase, indice) => fallos.push({ clase, indice, n: 1 });
  const cerrar = (base, historicos) => ({
    ok: fallos.length === 0,
    total: Array.isArray(inventario) ? inventario.length : 0,
    excluidos: base?.excluidos ?? 0,
    versiones: base?.versiones ?? 0,
    conManifiesto: base?.conManifiesto ?? 0,
    verificados: base?.verificados ?? 0,
    historicos,
    fallos: fallos.sort((a, b) => a.indice - b.indice || (a.clase < b.clase ? -1 : 1)),
    avisos: base?.avisos ?? [],
  });

  const actual = indexar(inventario, "inventario", 1, fallar);
  const previas = indexar(anterior, "anterior", 0, fallar); // vacío en el primer despliegue
  const nuevas = indexar(lote, "lote", 1, fallar);
  if (fallos.length > 0) return cerrar(null, 0);

  const estrictos = []; // índices que pasan por comprobarSRI
  const extras = []; // índices de históricos admisibles
  inventario.forEach((ficha, i) => {
    const nueva = nuevas.get(ficha.ruta);
    const previa = previas.get(ficha.ruta);
    if (nueva) {
      if (!mismaFicha(ficha, nueva)) fallar("lote_sustituido", i);
    } else if (DE_VERSION.test(ficha.ruta)) {
      if (!mismosBytes(ficha, previa)) fallar("sin_procedencia", i);
    } else {
      if (HISTORICO.test(ficha.ruta) && mismosBytes(ficha, previa)) extras.push(i);
      else fallar("extra_no_admitido", i);
      return;
    }
    estrictos.push(i);
  });
  lote.forEach(({ ruta }, i) => {
    if (!actual.has(ruta)) fallar("lote_ausente", i);
  });
  anterior.forEach(({ ruta }, i) => {
    const seConserva = DE_VERSION.test(ruta) || HISTORICO.test(ruta);
    if (seConserva && !actual.has(ruta) && !nuevas.has(ruta)) fallar("anterior_perdido", i);
  });

  // Los históricos no están aquí: el manifiesto nuevo no puede apoyarse en ellos.
  const base = comprobarSRI(estrictos.map((i) => inventario[i]), origen);
  const situar = (lista) => lista.map((f) => ({ ...f, indice: f.indice < 0 ? f.indice : estrictos[f.indice] }));
  fallos.push(...situar(base.fallos));
  base.avisos = situar(base.avisos);
  if (base.fallos.some((f) => f.indice < 0)) return cerrar(base, 0); // sin origen fiable no se lee más

  // comprobarSRI no abre widget/, así que sus bytes se comprueban aquí.
  const esWidget = (i) => inventario[i].ruta.startsWith("widget/");
  let acumulado = 0;
  for (const i of estrictos) if (!esWidget(i)) acumulado += inventario[i].bytes;
  const revisar = (i) => {
    acumulado += inventario[i].bytes;
    const excede = inventario[i].bytes > MAX_BYTES || acumulado > MAX_TOTAL;
    const clase = excede ? "limite_excedido" : problemaEnDisco(origen, inventario[i]);
    if (clase !== null) fallar(clase, i);
    return clase === null;
  };
  estrictos.filter(esWidget).forEach(revisar);
  return cerrar(base, extras.filter(revisar).length);
}
