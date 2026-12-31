// Comprueba que la web del SDK no sirve nada en su raíz, en su configuración ni en
// una ruta inexistente. Solo usa el solicitar inyectado. Devuelve recuentos,
// estados HTTP y clases de fallo: nunca URL, cabeceras, contenido ni errores.

const RUTAS = ["/", "/index.html", "/staticwebapp.config.json", "/archivo-que-no-existe.js"];
const CON_RAIZ_VACIA = 2; // solo las dos primeras pueden responder la página vacía
const RAIZ_VACIA = "<!-- SDK -->\n";
const CERRADAS = new Set([401, 403, 404]);
const MAX_CUERPO = 256 * 1024;
const PLAZO_MS = 15_000; // por petición, cuerpo incluido

// El mismo contrato de origen que medir-http.mjs, que no lo exporta.
const BASE = /^https:\/\/(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])$/;

const SECRETOS = [
  /-----BEGIN (?:[A-Z0-9]{1,20} ){0,3}PRIVATE KEY/,
  /(?:AccountKey|SharedAccessKey|SharedAccessSignature)=[\w%+/-]{20}/,
  /[?&;]sig=[\w%+/-]{40}/,
  /X-Amz-Signature=[0-9a-f]{64}/i,
  /(?<![A-Za-z0-9+/])(?:AKIA|ASIA)[A-Z2-7]{16}(?![A-Za-z0-9+/])/,
  /eyJ[\w-]{10,4000}\.eyJ[\w-]{10,8000}\.[\w-]{20}/,
  /(?:gh[pousr]_|github_pat_|glpat-|npm_|sk_live_|rk_live_)[\w-]{20}/,
  /:\/\/[^\s/:@"'<>]{1,128}:[^\s/@"'<>]{1,256}@/,
];
const CONFIGURACION = [
  /(?:"|&quot;)(?:navigationFallback|globalHeaders|responseOverrides|allowedRoles|mimeTypes|forwardingGateway|identityProviders|trailingSlash)(?:"|&quot;)\s{0,8}:/,
  /(?:"|&quot;)routes(?:"|&quot;)\s{0,8}:\s{0,8}\[/,
];
const TIPO_BIBLIOTECA = /^(?:(?:text|application)\/(?:x-)?javascript|text\/css|font\/.+|application\/(?:x-)?font-.+|application\/wasm)$/;
const BIBLIOTECA = [
  /sourceMappingURL=|sri-hashes|__webpack_require__|webpackChunk|\bmodule\.exports\b|\bcustomElements\.define\(/,
  /^\s{0,40}export\s{1,8}(?:default\b|const\b|function\b|class\b|\{)/m,
  /"[^"\n]{1,200}"\s{0,8}:\s{0,8}"sha384-/,
];
const APLICACION = [
  /<(?:div|main)[^>]{0,200}\sid=["']?(?:root|app|__next|__nuxt|___gatsby)["'\s>]/i,
  /<app-root[\s>]/i,
  /<script[^>]{0,300}\stype=["']?module/i,
  /<script[^>]{0,300}\ssrc=["']?(?:\.?\/)?(?:assets|static|_next|js|build|dist)\//i,
];

class Fallo extends Error {
  constructor(clase) {
    super(clase);
    this.clase = clase;
  }
}

const alguno = (patrones, texto) => patrones.some((patron) => patron.test(texto));

// Devuelve la clase del problema, o null si la respuesta es admisible.
function juzgar(estado, cabeceras, cuerpo, admiteVacia) {
  const tipo = (cabeceras.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const texto = new TextDecoder().decode(cuerpo);
  const deCabeceras = [...cabeceras].map(([nombre, valor]) => `${nombre}: ${valor}`).join("\n");

  if (alguno(SECRETOS, texto) || alguno(SECRETOS, deCabeceras)) return "secreto";
  if (alguno(CONFIGURACION, texto)) return "configuracion";
  if (alguno(BIBLIOTECA, texto) || (cuerpo.length > 0 && TIPO_BIBLIOTECA.test(tipo))) return "biblioteca";
  if (alguno(APLICACION, texto)) return "pagina_aplicacion";
  if (cuerpo.includes(0)) return "cuerpo_opaco";

  if (CERRADAS.has(estado)) return null; // con el error genérico que ponga Azure
  const esVacia = tipo === "text/html" && cuerpo.length === RAIZ_VACIA.length && texto === RAIZ_VACIA;
  return estado === 200 && admiteVacia && esVacia ? null : "estado_no_admitido";
}

async function descartar(flujo) {
  try {
    await flujo?.cancel();
  } catch {
    // Ya estaba cerrado o cortado: no queda nada que liberar.
  }
}

async function pedir(url, admiteVacia, solicitar) {
  const control = new AbortController();
  const plazo = AbortSignal.timeout(PLAZO_MS);
  const cortar = () => control.abort();
  plazo.addEventListener("abort", cortar, { once: true });
  // Garantiza el corte aunque solicitar no atienda a la señal.
  const corte = new Promise((_, rechazar) => {
    control.signal.addEventListener("abort", () => rechazar(new Error("corte")), { once: true });
  });
  corte.catch(() => {});

  let clase = "red"; // para los errores ajenos que surjan en cada fase
  let estado = null;
  let respuesta;
  let lector;
  try {
    respuesta = await Promise.race([
      solicitar(url, { method: "GET", redirect: "error", credentials: "omit", signal: control.signal }),
      corte,
    ]);
    clase = "respuesta_invalida";
    const { status } = respuesta;
    if (!Number.isInteger(status) || status < 100 || status > 599) throw new Fallo(clase);
    estado = status;
    if (respuesta.redirected !== false || respuesta.url !== url || (estado >= 300 && estado < 400)) {
      throw new Fallo("redireccion");
    }

    const trozos = [];
    let leidos = 0;
    if (respuesta.body !== null) {
      lector = respuesta.body.getReader();
      clase = "red";
      for (;;) {
        const { done, value } = await Promise.race([lector.read(), corte]);
        if (done) break;
        leidos += value.byteLength;
        if (leidos > MAX_CUERPO) throw new Fallo("cuerpo_excesivo");
        trozos.push(value);
      }
      clase = "respuesta_invalida";
    }
    const problema = juzgar(estado, respuesta.headers, Buffer.concat(trozos), admiteVacia);
    if (problema !== null) throw new Fallo(problema);
    return { estado, clase: null };
  } catch (error) {
    control.abort();
    descartar(lector ?? respuesta?.body);
    return { estado, clase: error instanceof Fallo ? error.clase : plazo.aborted ? "plazo" : clase };
  } finally {
    plazo.removeEventListener("abort", cortar);
  }
}

export async function comprobarAusencias(base, solicitar) {
  const resultado = { ok: false, total: 0, aceptadas: 0, raizVacia: 0, estados: [], fallos: [] };
  if (typeof base !== "string" || base.length > 261 || !BASE.test(base)) {
    resultado.fallos.push({ clase: "base_invalida", indice: -1 });
    return resultado;
  }
  if (typeof solicitar !== "function") {
    resultado.fallos.push({ clase: "solicitar_invalido", indice: -1 });
    return resultado;
  }

  // De una en una y todas, aunque alguna falle: interesa el estado de las cuatro.
  for (const [indice, ruta] of RUTAS.entries()) {
    const { estado, clase } = await pedir(`${base}${ruta}`, indice < CON_RAIZ_VACIA, solicitar);
    resultado.total++;
    resultado.estados.push(estado);
    if (clase !== null) resultado.fallos.push({ clase, indice });
    else {
      resultado.aceptadas++;
      if (estado === 200) resultado.raizVacia++;
    }
  }
  resultado.ok = resultado.fallos.length === 0;
  return resultado;
}
