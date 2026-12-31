// Fusiona el inventario publicado con una nueva entrega sin perder versiones ni locales históricos.
// Cálculo puro sobre inventarios: no lee ficheros, no usa red ni reloj y no publica nada.
import { generar } from './rutas.mjs';

const PRODUCTOS = ['subs', 'chatbot'];
const WIDGET = 'widget/v1';
const LOCALES = 'locales/';
// Llevan la fecha de compilación: lo único que puede variar al repetir una versión publicada.
const MANIFIESTOS = new Set(['sri-hashes.json', 'sri-hashes.txt']);

// Único error que sale de aquí: la fase y recuentos por clase, sin rutas ni valores.
class FusionDetenida extends Error {
  constructor(clase, fallos) {
    super(`fusión detenida en ${clase}: ${fallos.map((f) => `${f.clase}=${f.n}`).join(', ')}`);
    this.name = 'FusionDetenida';
    this.clase = clase;
    this.fallos = fallos;
  }
}

function crearCuenta() {
  const cuenta = new Map();
  return {
    anotar: (clase) => cuenta.set(clase, (cuenta.get(clase) ?? 0) + 1),
    cerrar(fase) {
      if (cuenta.size > 0) {
        throw new FusionDetenida(fase, [...cuenta].map(([clase, n]) => ({ clase, n })));
      }
    },
  };
}

// Valida con generar(), que comprueba el inventario completo, la caché, el CORS y los tipos.
function validar(inventario, fase) {
  try {
    return generar(inventario);
  } catch (error) {
    const fallos = Array.isArray(error?.fallos)
      ? error.fallos.map(({ clase, n }) => ({ clase, n }))
      : [{ clase: 'inesperado', n: 1 }];
    throw new FusionDetenida(fase, fallos);
  }
}

// "producto/version" => (ruta relativa => entrada)
function agrupar(inventario) {
  const carpetas = new Map();
  for (const entrada of inventario) {
    const [producto, version, ...resto] = entrada.ruta.split('/');
    const carpeta = `${producto}/${version}`;
    if (!carpetas.has(carpeta)) carpetas.set(carpeta, new Map());
    carpetas.get(carpeta).set(resto.join('/'), entrada);
  }
  return carpetas;
}

const mismoContenido = (a, b) => a.bytes === b.bytes && a.sha256 === b.sha256;
const esLatest = (carpeta) => carpeta.endsWith('/latest');
const esLocale = (producto, relativa) => producto === 'chatbot' && relativa.startsWith(LOCALES);

// En la entrega, latest es una copia de la versión. Solo chatbot puede añadir locales históricos.
function comprobarAlias(producto, version, latest, anotar) {
  for (const [relativa, entrada] of version) {
    const copia = latest.get(relativa);
    if (copia === undefined) anotar('alias_faltante');
    else if (!mismoContenido(entrada, copia) || entrada.tipo !== copia.tipo) anotar('alias_distinto');
  }
  for (const relativa of latest.keys()) {
    if (!version.has(relativa) && !esLocale(producto, relativa)) anotar('alias_sobrante');
  }
}

// Una versión publicada solo puede repetirse igual, salvo sus dos manifiestos.
function comprobarRepetida(publicada, version, anotar) {
  for (const [relativa, original] of publicada) {
    const repetida = version.get(relativa);
    if (repetida === undefined) anotar('version_incompleta');
    else if (!MANIFIESTOS.has(relativa) && !mismoContenido(original, repetida)) anotar('version_cambiada');
  }
  for (const relativa of version.keys()) {
    if (!publicada.has(relativa)) anotar('version_ampliada');
  }
}

function comprobarLocales(historico, version, latest, anotar) {
  for (const [relativa, entrada] of latest) {
    if (!relativa.startsWith(LOCALES)) continue;
    const original = historico.get(relativa);
    if (original === undefined) {
      if (!version.has(relativa)) anotar('locale_desconocida');
    } else if (!mismoContenido(original, entrada)) {
      anotar('locale_cambiada');
    }
  }
}

// Carpetas que solo difieren en mayúsculas: en algunos discos serían la misma.
function contarCarpetasAmbiguas(inventario) {
  const carpetas = new Set();
  for (const { ruta } of inventario) {
    const partes = ruta.split('/');
    for (let i = 1; i < partes.length; i++) carpetas.add(partes.slice(0, i).join('/'));
  }
  return carpetas.size - new Set([...carpetas].map((c) => c.toLowerCase())).size;
}

/**
 * Devuelve {inventario, conservadas, nuevas, retiradas}, con el inventario ordenado por ruta.
 * conservadas: rutas con el mismo contenido que antes. nuevas: el resto del resultado.
 * retiradas: el resto del anterior. Una ruta que cambia de contenido cuenta en las dos últimas.
 * Lanza un error con `clase` (anterior, lote, cambios o resultado) y `fallos: [{clase, n}]`.
 */
export function fusionar(anterior, lote) {
  const { routes } = validar(anterior, 'anterior');
  validar(lote, 'lote');
  const previo = agrupar(anterior);
  const nuevo = agrupar(lote);

  const enLote = crearCuenta();
  const entregas = [];
  for (const producto of PRODUCTOS) {
    const versiones = [...nuevo.keys()].filter((c) => c.startsWith(`${producto}/`) && !esLatest(c));
    if (versiones.length !== 1) {
      enLote.anotar('versiones_inesperadas');
      continue;
    }
    const [carpeta] = versiones;
    const version = nuevo.get(carpeta);
    const latest = nuevo.get(`${producto}/latest`); // existe: tiene ficheros obligatorios
    comprobarAlias(producto, version, latest, enLote.anotar);
    entregas.push({ producto, carpeta, version, latest, publicada: previo.get(carpeta) });
  }
  enLote.cerrar('lote');

  const enCambios = crearCuenta();
  for (const { producto, version, latest, publicada } of entregas) {
    if (publicada !== undefined) comprobarRepetida(publicada, version, enCambios.anotar);
    if (producto === 'chatbot') {
      comprobarLocales(previo.get('chatbot/latest'), version, latest, enCambios.anotar);
    }
  }
  enCambios.cerrar('cambios');

  // Caché y CORS salen de las reglas de rutas.mjs, no de cada inventario.
  const resultado = new Map();
  const poner = (ruta, { bytes, sha256, tipo }) => {
    const { headers } = routes.find(({ route }) => `/${ruta}`.startsWith(route.slice(0, -1)));
    resultado.set(ruta, {
      ruta,
      bytes,
      sha256,
      tipo,
      cache: headers['Cache-Control'],
      cors: headers['Access-Control-Allow-Origin'] ?? '',
    });
  };

  for (const [carpeta, entradas] of previo) {
    const deVersion = !esLatest(carpeta) && carpeta !== WIDGET;
    for (const [relativa, entrada] of entradas) {
      if (deVersion || (carpeta === 'chatbot/latest' && relativa.startsWith(LOCALES))) {
        poner(entrada.ruta, entrada);
      }
    }
  }
  for (const { producto, carpeta, version, latest, publicada } of entregas) {
    const vigente = publicada ?? version;
    if (publicada === undefined) {
      for (const [relativa, entrada] of version) poner(`${carpeta}/${relativa}`, entrada);
    }
    for (const [relativa, entrada] of latest) {
      const ruta = `${producto}/latest/${relativa}`;
      if (resultado.has(ruta)) continue; // locale histórico, ya conservado
      // Los manifiestos de latest son copia de los de la versión que queda publicada.
      poner(ruta, MANIFIESTOS.has(relativa) ? vigente.get(relativa) : entrada);
    }
  }
  for (const entrada of nuevo.get(WIDGET).values()) poner(entrada.ruta, entrada);

  const inventario = [...resultado.values()].sort((a, b) => (a.ruta < b.ruta ? -1 : 1));
  validar(inventario, 'resultado');
  const ambiguas = contarCarpetasAmbiguas(inventario);
  if (ambiguas > 0) throw new FusionDetenida('resultado', [{ clase: 'carpetas_ambiguas', n: ambiguas }]);

  const conservadas = anterior.filter((entrada) => {
    const final = resultado.get(entrada.ruta);
    return final !== undefined && mismoContenido(entrada, final);
  }).length;
  return {
    inventario,
    conservadas,
    nuevas: inventario.length - conservadas,
    retiradas: anterior.length - conservadas,
  };
}
