// Pasa un inventario de confianza a los metadatos que tendrá en Azure: tipo, caché y CORS.
//
// Sirve solo para calcular lo ESPERADO a partir de un histórico o de una entrega. Nunca debe
// aplicarse a lo que responde Azure: taparía justo las diferencias que hay que detectar.
import { generar } from './rutas.mjs';

// Extensiones que rutas.mjs deja con el tipo de origen. El destino es el de inventariar.mjs, que no
// lo exporta; probar-politica.mjs comprueba que coinciden. Para .map y .ts es el tipo ya publicado;
// en `historicos` va el otro origen conocido, el que generaba antes inventariar.mjs.
const PASIVOS = new Map([
  ['.map', { destino: 'binary/octet-stream', historicos: ['application/json'] }],
  ['.ts', { destino: 'text/vnd.trolltech.linguist', historicos: ['text/plain'] }],
  ['.txt', { destino: 'text/plain', historicos: [] }],
  ['.woff', { destino: 'font/woff', historicos: [] }],
  ['.woff2', { destino: 'font/woff2', historicos: [] }],
]);

// Único error que sale de aquí: recuentos por clase, sin rutas ni valores.
class PoliticaDetenida extends Error {
  constructor(fallos) {
    super(`política detenida: ${fallos.map(({ clase, n }) => `${clase}=${n}`).join(', ')}`);
    this.name = 'PoliticaDetenida';
    this.fallos = fallos;
  }
}

// generar() valida el inventario completo y devuelve las reglas de caché, CORS y tipos fijos.
function validar(inventario) {
  try {
    return generar(inventario);
  } catch (error) {
    throw new PoliticaDetenida(Array.isArray(error?.fallos)
      ? error.fallos.map(({ clase, n }) => ({ clase, n }))
      : [{ clase: 'inesperado', n: 1 }]);
  }
}

const extensionDe = (ruta) => ruta.slice(ruta.lastIndexOf('.'));

function previsto({ ruta, tipo }) {
  const pasivo = PASIVOS.get(extensionDe(ruta));
  // Los tipos fijos ya los ha comprobado generar().
  return pasivo === undefined || tipo === pasivo.destino || pasivo.historicos.includes(tipo);
}

/**
 * Devuelve un inventario nuevo, en el mismo orden y con los mismos ruta, bytes y sha256, y con el
 * tipo, la caché y el CORS de destino. Aplicarlo otra vez no cambia nada.
 * Lanza un error con `fallos: [{clase, n}]` si el inventario de partida no es válido.
 */
export function politica(inventario) {
  const { routes, mimeTypes } = validar(inventario);
  const imprevistos = inventario.filter((entrada) => !previsto(entrada)).length;
  if (imprevistos > 0) throw new PoliticaDetenida([{ clase: 'mime_no_previsto', n: imprevistos }]);

  const resultado = inventario.map(({ ruta, bytes, sha256 }) => {
    const { headers } = routes.find(({ route }) => `/${ruta}`.startsWith(route.slice(0, -1)));
    const extension = extensionDe(ruta);
    return {
      ruta,
      bytes,
      sha256,
      tipo: PASIVOS.get(extension)?.destino ?? mimeTypes[extension],
      cache: headers['Cache-Control'],
      cors: headers['Access-Control-Allow-Origin'] ?? '',
    };
  });
  validar(resultado);
  return resultado;
}
