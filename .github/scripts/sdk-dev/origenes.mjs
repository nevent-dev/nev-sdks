// Compara una muestra de ficheros en las dos webs, con y sin cabecera Origin.
// Lee con medir-http.mjs y compara tipo y caché con cabeceras.mjs. Solo usa el
// solicitar inyectado. Devuelve recuentos, clases e índices: nunca URL ni contenido.
import { comparar } from "./cabeceras.mjs";
import { medir } from "./medir-http.mjs";

const MAX_ARCHIVOS = 2000;
const ORIGIN = "https://origen-sintetico.invalid";
const PROGRAMAS = ["js", "cjs", "mjs"];
const PREFIJOS = [
  /^subs\/latest\//, /^subs\/v\d/, /^chatbot\/latest\/locales\//, /^chatbot\/latest\/(?!locales\/)/, /^chatbot\/v\d/,
  /^widget\/v1\//,
];
const WIDGET = 5;
const WEBS = ["anterior", "nueva"];
// Los dos órdenes, tanto de las webs como de las peticiones sin y con Origin.
const PASADAS = [
  { webs: ["anterior", "nueva"], modos: ["sin", "con"] },
  { webs: ["nueva", "anterior"], modos: ["con", "sin"] },
];

// Por prefijo y extensión, la primera ruta en orden alfabético.
function elegir(inventario) {
  const ordenadas = inventario.map(({ ruta }, indice) => ({ ruta, indice })).sort((a, b) => (a.ruta < b.ruta ? -1 : 1));
  const muestras = [];
  const vacios = [];
  PREFIJOS.forEach((prefijo, p) => {
    const buscar = (extension) => ordenadas.find(({ ruta }) => prefijo.test(ruta) && ruta.endsWith(`.${extension}`));
    const programas = PROGRAMAS.map(buscar).filter(Boolean);
    if (programas.length === 0) vacios.push(p);
    const fuente = p === WIDGET ? buscar("woff2") : undefined;
    muestras.push(...programas, ...(fuente ? [fuente] : []));
  });
  return { muestras: muestras.map(({ indice }) => indice), vacios };
}

// Devuelve la ficha medida o, si falla, su clase.
async function leer(base, { ruta, bytes, sha256 }, modo, solicitar) {
  const real = `${base}/${ruta}`;
  // medir no admite .mjs: se le nombra como .js, pero se pide y se exige la ruta real.
  const nombre = ruta.replace(/\.mjs$/, ".js");
  const obtener = async (url, opciones) => {
    const r = await solicitar(real, modo === "con" ? { ...opciones, headers: { Origin: ORIGIN } } : opciones);
    if (url === real || !r) return r;
    return {
      status: r.status, redirected: r.redirected, url: r.url === real ? url : "", headers: r.headers, body: r.body,
    };
  };
  const r = await medir(base, [{ ruta: nombre, bytes, sha256 }], obtener);
  return r.ok ? { ...r.inventario[0], ruta } : r.clase;
}

// Devuelve las clases de fallo con su recuento, y las webs que solo dan CORS con Origin.
async function contrastar(ficha, bases, solicitar) {
  const fallos = new Map();
  const soloCon = new Set();
  const anotar = (clase) => fallos.set(clase, (fallos.get(clase) ?? 0) + 1);
  const esperado = ficha.ruta.startsWith("chatbot/") ? "*" : "";
  const pedir = async (web, modo) => {
    const lectura = await leer(bases[web], ficha, modo, solicitar);
    if (typeof lectura !== "string") return lectura;
    anotar(`${web}_${lectura}`);
    return null;
  };

  // Calentamiento: una lectura por web, también verificada.
  for (const web of WEBS) if ((await pedir(web, "sin")) === null) return { fallos, soloCon };

  for (const { webs, modos } of PASADAS) {
    const lecturas = {};
    for (const web of webs) {
      for (const modo of modos) {
        const lectura = await pedir(web, modo);
        if (lectura === null) return { fallos, soloCon }; // sin insistir en esta muestra
        // Sin Origin, un servidor puede omitir CORS; lo que no puede es dar otro valor.
        if (lectura.cors !== esperado) {
          if (modo === "sin" && lectura.cors === "") soloCon.add(web);
          else anotar(`${web}_cors_incorrecto`);
        }
        if (web === "anterior" && (lectura.tipo !== ficha.tipo.toLowerCase() || lectura.cache !== ficha.cache)) {
          anotar("anterior_cambiada");
        }
        lecturas[`${web} ${modo}`] = { ...lectura, cors: "" }; // CORS ya está comprobado
      }
    }
    for (const modo of modos) {
      const r = comparar([lecturas[`anterior ${modo}`]], [lecturas[`nueva ${modo}`]]);
      for (const { clase } of r.fallos) anotar(clase);
    }
  }
  return { fallos, soloCon };
}

export async function origenes(anterior, nueva, inventario, solicitar) {
  const resultado = {
    ok: false, muestras: 0, correctas: 0, peticiones: 0, corsSoloConOrigin: { anterior: 0, nueva: 0 }, fallos: [],
  };
  const rechazar = (clase, indices = [-1]) => {
    resultado.fallos = indices.map((indice) => ({ clase, indice, n: 1 }));
    return resultado;
  };

  const bases = { anterior, nueva };
  for (const web of WEBS) {
    // Con una lista vacía, medir solo valida: la rechaza si lo anterior está bien.
    const { clase } = await medir(bases[web], [], solicitar);
    if (clase === "origen_invalido") return rechazar(`${web}_invalida`);
    if (clase !== "lista_invalida") return rechazar("solicitar_invalido");
  }
  if (anterior === nueva) return rechazar("bases_iguales");
  // Comparado consigo mismo, total solo es completo si todas las fichas están bien formadas.
  if (!Array.isArray(inventario) || inventario.length === 0 || inventario.length > MAX_ARCHIVOS ||
      comparar(inventario, inventario).total !== inventario.length) {
    return rechazar("inventario_invalido");
  }
  const { muestras, vacios } = elegir(inventario);
  if (vacios.length > 0) return rechazar("prefijo_sin_muestra", vacios);

  const contada = (...argumentos) => {
    resultado.peticiones++;
    return solicitar(...argumentos);
  };
  resultado.muestras = muestras.length;
  for (const indice of muestras) {
    const { fallos, soloCon } = await contrastar(inventario[indice], bases, contada);
    for (const [clase, n] of fallos) resultado.fallos.push({ clase, indice, n });
    if (fallos.size > 0) continue;
    resultado.correctas++;
    for (const web of soloCon) resultado.corsSoloConOrigin[web]++;
  }
  resultado.ok = resultado.fallos.length === 0;
  return resultado;
}
