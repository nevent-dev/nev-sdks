// Mezcla con copias: al repetir una versión, latest recibe los sri-hashes
// originales de esa versión, que en la entrega anterior solo están en su carpeta.
// Todo lo demás lo hace mezcla.mjs sin cambios.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { comprobarSRI } from "./integridad.mjs";
import { mezclar as mezclarBase } from "./mezcla.mjs";

const MAX_ARCHIVOS = 2000;
const MAX_TOTAL = 60 * 1024 * 1024;
const POR_PRODUCTO = 4; // json y txt, cada uno a su versión y a latest
const ORDEN = "bytes,desde,hasta,sha256";
const FICHA = "bytes,cache,cors,ruta,sha256,tipo";
const DESDE = /^(subs|chatbot)\/(v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[\dA-Za-z-]+(?:\.[\dA-Za-z-]+)*)?)\/(sri-hashes\.(?:json|txt))$/;

class ErrorMezcla extends Error {
  constructor(clase, indice = -1) {
    super(clase);
    this.name = "ErrorMezcla";
    this.clase = clase;
    this.indice = indice;
    this.stack = `ErrorMezcla: ${clase}`; // la original lleva rutas locales
  }
}

const campos = (v) => (v !== null && typeof v === "object" ? Object.keys(v).sort().join() : "");

// Devuelve las órdenes con la posición de su ficha en el inventario.
function validarCopias(copias, inventario) {
  if (!Array.isArray(copias) || copias.length > 2 * POR_PRODUCTO) throw new ErrorMezcla("copias_invalidas");
  const posiciones = new Map();
  inventario.forEach((ficha, i) => {
    const ruta = ficha?.ruta;
    posiciones.set(ruta, [...(posiciones.get(ruta) ?? []), i]);
  });

  const versiones = new Map(); // producto -> su única versión repetida
  const destinos = new Set();
  const contenidos = new Map(); // desde -> bytes y huella, iguales en sus dos órdenes
  const ordenes = Array.from(copias, (copia, i) => {
    const invalida = new ErrorMezcla("copia_invalida", i);
    if (campos(copia) !== ORDEN || typeof copia.desde !== "string") throw invalida;
    const { desde, hasta, bytes, sha256 } = copia;
    const partes = DESDE.exec(desde);
    if (partes === null) throw invalida;
    const [, producto, version, nombre] = partes;
    if (hasta !== desde && hasta !== `${producto}/latest/${nombre}`) throw invalida;
    if ((versiones.get(producto) ?? version) !== version || destinos.has(hasta)) throw invalida;
    const contenido = `${bytes} ${sha256}`;
    if ((contenidos.get(desde) ?? contenido) !== contenido) throw invalida;
    versiones.set(producto, version);
    destinos.add(hasta);
    contenidos.set(desde, contenido);

    const [ficha, ...repetidas] = posiciones.get(hasta) ?? [];
    const esperada = inventario[ficha];
    if (ficha === undefined || repetidas.length > 0 || campos(esperada) !== FICHA ||
        esperada.bytes !== bytes || esperada.sha256 !== sha256 ||
        ![esperada.tipo, esperada.cache, esperada.cors].every((v) => typeof v === "string")) {
      throw new ErrorMezcla("copia_no_inventariada", i);
    }
    return { desde, hasta, bytes, sha256, ficha, orden: i };
  });
  // Sin destinos repetidos no caben más de cuatro por producto: la suma obliga a que estén todas.
  if (ordenes.length !== POR_PRODUCTO * versiones.size) throw new ErrorMezcla("copias_invalidas");
  return ordenes;
}

function comprobarOriginales(ordenes, inventario, anterior) {
  const propias = ordenes.filter((o) => o.desde === o.hasta);
  const { fallos } = comprobarSRI(propias.map((o) => inventario[o.ficha]), anterior);
  // Solo se le dan los manifiestos, así que es normal que eche en falta sus ficheros.
  const fallo = fallos.find((f) => f.clase !== "entrada_sin_fichero");
  if (fallo?.clase === "origen_invalido") throw new ErrorMezcla("carpeta_invalida");
  if (fallo) throw new ErrorMezcla("copia_sin_origen", propias[fallo.indice]?.orden);
}

function mezclarResto(inventario, posiciones, anterior, lote, intermedio) {
  try {
    return mezclarBase(posiciones.map((i) => inventario[i]), anterior, lote, intermedio);
  } catch (error) {
    throw new ErrorMezcla(error.clase ?? "imprevisto", posiciones[error.indice]);
  }
}

function copiar(intermedio, { desde, hasta, bytes, sha256, ficha }) {
  try {
    // El original ya está en intermedio, copiado y comprobado por la mezcla.
    const destino = join(intermedio, hasta);
    mkdirSync(dirname(destino), { recursive: true, mode: 0o700 });
    writeFileSync(destino, readFileSync(join(intermedio, desde)), { flag: "wx", mode: 0o600 });
    const escrito = readFileSync(destino);
    if (escrito.length === bytes && createHash("sha256").update(escrito).digest("hex") === sha256) return;
  } catch {
    // Se informa abajo, sin el error original.
  }
  throw new ErrorMezcla("escritura", ficha);
}

function preparar(inventario, anterior, lote, intermedio, copias) {
  if (!Array.isArray(inventario) || inventario.length > MAX_ARCHIVOS) throw new ErrorMezcla("inventario_invalido");
  const ordenes = validarCopias(copias, inventario);
  const aLatest = ordenes.filter((o) => o.desde !== o.hasta);

  // La mezcla solo suma lo que recibe: el total se mira aquí con las copias incluidas.
  let total = 0;
  inventario.forEach((ficha, i) => {
    total += Number.isSafeInteger(ficha?.bytes) ? ficha.bytes : 0;
    if (total > MAX_TOTAL) throw new ErrorMezcla("limite_excedido", i);
  });
  if (ordenes.length > 0) comprobarOriginales(ordenes, inventario, anterior);

  const aparte = new Set(aLatest.map((o) => o.ficha));
  const resto = [...inventario.keys()].filter((i) => !aparte.has(i));
  const resultado = mezclarResto(inventario, resto, anterior, lote, intermedio);
  for (const orden of aLatest) {
    copiar(intermedio, orden);
    resultado.n++;
    resultado.bytes += orden.bytes;
    resultado.delAnterior++;
  }
  return resultado;
}

export function mezclar(inventario, anterior, lote, intermedio, copias = []) {
  try {
    return preparar(inventario, anterior, lote, intermedio, copias);
  } catch (error) {
    throw error instanceof ErrorMezcla ? error : new ErrorMezcla("imprevisto");
  }
}
