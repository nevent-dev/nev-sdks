// Inventario HTTP de ficheros públicos ya conocidos. Solo usa el obtener inyectado
// y nunca ejecuta lo recibido. Ante un fallo devuelve su clase y un índice, sin
// URL, contenido ni error original.
import { createHash } from "node:crypto";

const MAX_ARCHIVOS = 2000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL = 60 * 1024 * 1024;
const MAX_RUTA = 512;
const EN_VUELO = 3;
const PLAZO_MS = 15_000; // por petición, cuerpo incluido
const SIN_INDICE = -1;

// La última etiqueta empieza por letra: descarta direcciones IP.
const ORIGEN = /^https:\/\/(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])$/;
const NUMERO = "(?:0|[1-9]\\d*)";
const VERSION = `(?:latest|v${NUMERO}\\.${NUMERO}\\.${NUMERO}(?:-[\\dA-Za-z-]+(?:\\.[\\dA-Za-z-]+)*)?)`;
const RUTA = new RegExp(
  `^(?:(?:subs|chatbot)/${VERSION}|widget/v1)/(?:[\\w-][\\w.-]*/)*[\\w-][\\w.-]*` +
  "\\.(?:js|cjs|json|map|ts|txt|css|html|woff|woff2)$",
);
const SHA256 = /^[0-9a-f]{64}$/;
const MIME = /^[a-z\d][a-z\d!#$&^_.+-]*\/[a-z\d][a-z\d!#$&^_.+-]*$/;

class Fallo extends Error {
  constructor(clase, indice = SIN_INDICE) {
    super(clase);
    this.clase = clase;
    this.indice = indice;
  }
}

// Devuelve una copia: el llamante no puede cambiarla durante la medición.
function validar(origen, archivos, obtener) {
  if (typeof origen !== "string" || origen.length > 261 || !ORIGEN.test(origen)) throw new Fallo("origen_invalido");
  if (typeof obtener !== "function") throw new Fallo("obtener_invalido");
  if (!Array.isArray(archivos) || archivos.length === 0 || archivos.length > MAX_ARCHIVOS) {
    throw new Fallo("lista_invalida");
  }
  const copia = [];
  const rutas = new Set();
  let total = 0;
  for (let i = 0; i < archivos.length; i++) {
    const archivo = archivos[i];
    if (archivo === null || typeof archivo !== "object" || Object.keys(archivo).sort().join() !== "bytes,ruta,sha256") {
      throw new Fallo("archivo_invalido", i);
    }
    const { ruta, bytes, sha256 } = archivo;
    if (typeof ruta !== "string" || ruta.length > MAX_RUTA || !RUTA.test(ruta) ||
        !Number.isInteger(bytes) || bytes < 0 || bytes > MAX_BYTES ||
        typeof sha256 !== "string" || !SHA256.test(sha256)) {
      throw new Fallo("archivo_invalido", i);
    }
    if (rutas.has(ruta)) throw new Fallo("ruta_repetida", i);
    rutas.add(ruta);
    total += bytes;
    if (total > MAX_TOTAL) throw new Fallo("total_excedido", i);
    copia.push({ ruta, bytes, sha256 });
  }
  return copia;
}

function leerCabeceras(respuesta, url) {
  if (respuesta.status !== 200) throw new Fallo("estado");
  if (respuesta.redirected !== false || respuesta.url !== url) throw new Fallo("redireccion");
  const tipo = respuesta.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const cache = respuesta.headers.get("cache-control");
  // Sin valores por defecto: solo la ausencia de CORS tiene representación acordada.
  if (!tipo || !cache) throw new Fallo("cabecera_ausente");
  if (!MIME.test(tipo)) throw new Fallo("tipo_invalido");
  return { tipo, cache, cors: respuesta.headers.get("access-control-allow-origin") ?? "" };
}

async function descartar(flujo) {
  try {
    await flujo?.cancel();
  } catch {
    // Ya estaba cerrado o cortado: no queda nada que liberar.
  }
}

async function medirUno(origen, { ruta, bytes, sha256 }, obtener, activos) {
  const url = `${origen}/${ruta}`;
  const control = new AbortController();
  const plazo = AbortSignal.timeout(PLAZO_MS);
  const cortar = () => control.abort();
  plazo.addEventListener("abort", cortar, { once: true });
  activos.add(control);
  // Garantiza el corte aunque obtener no atienda a la señal.
  const corte = new Promise((_, rechazar) => {
    control.signal.addEventListener("abort", () => rechazar(new Error("corte")), { once: true });
  });
  corte.catch(() => {});

  let clase = "red"; // para los errores ajenos que surjan en cada fase
  let respuesta;
  let lector;
  try {
    respuesta = await Promise.race([
      obtener(url, { method: "GET", redirect: "error", credentials: "omit", signal: control.signal }),
      corte,
    ]);
    clase = "respuesta_invalida";
    const cabeceras = leerCabeceras(respuesta, url);

    const huella = createHash("sha256");
    let leidos = 0;
    if (respuesta.body !== null) {
      lector = respuesta.body.getReader();
      clase = "red";
      for (;;) {
        const { done, value } = await Promise.race([lector.read(), corte]);
        if (done) break;
        leidos += value.byteLength;
        if (leidos > bytes) throw new Fallo("longitud");
        huella.update(value);
      }
    }
    if (leidos !== bytes) throw new Fallo("longitud");
    if (huella.digest("hex") !== sha256) throw new Fallo("huella");
    return { ruta, bytes, sha256, ...cabeceras };
  } catch (error) {
    control.abort();
    descartar(lector ?? respuesta?.body);
    throw error instanceof Fallo ? error : new Fallo(plazo.aborted ? "plazo" : clase);
  } finally {
    plazo.removeEventListener("abort", cortar);
    activos.delete(control);
  }
}

export async function medir(origen, archivos, obtener) {
  let lista;
  try {
    lista = validar(origen, archivos, obtener);
  } catch (error) {
    return error instanceof Fallo
      ? { ok: false, clase: error.clase, indice: error.indice }
      : { ok: false, clase: "lista_invalida", indice: SIN_INDICE };
  }

  const inventario = new Array(lista.length);
  const activos = new Set();
  let siguiente = 0;
  let fallo = null;
  const trabajar = async () => {
    while (fallo === null && siguiente < lista.length) {
      const indice = siguiente++;
      try {
        inventario[indice] = await medirUno(origen, lista[indice], obtener, activos);
      } catch (error) {
        if (fallo !== null) return; // lo cortó el primer fallo
        fallo = { ok: false, clase: error instanceof Fallo ? error.clase : "imprevisto", indice };
        for (const control of activos) control.abort();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(EN_VUELO, lista.length) }, trabajar));
  return fallo ?? { ok: true, inventario };
}
