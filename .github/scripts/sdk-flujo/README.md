# Flujo de publicación en DEV

`deploy-dev.yml` publica las bibliotecas en la web estática de DEV. Cada publicación se guarda antes en un archivo privado de Azure Blob Storage, desde el que se puede volver sin compilar.

Las piezas que forman y comprueban una publicación están en [`../sdk-dev`](../sdk-dev/README.md). Aquí están el control de lo compilado (`admision.mjs`), el archivo (`archivo.mjs`), las operaciones (`flujo.mjs`) y sus órdenes (`cli.mjs`).

## Operaciones

- **`publicar`**: con cada push a `development`, o a mano. Si lo compilado es lo que ya está publicado, no sube nada, salvo que lo publicado sea de un [formato](../sdk-dev/README.md#formato) anterior.
- **`continuar`**: a mano. Sube otra vez la candidata pendiente y la verifica. No admite una de un formato anterior.
- **`volver`**: a mano, con el `id` de una publicación aceptada en `elegida`. No compila.

Se lanzan desde **Actions › Deploy to Dev CDN › Run workflow**, siempre sobre `development`.

Las ejecuciones van de una en una. GitHub solo guarda una en espera: si llega otra, sustituye a la que esperaba. Conviene lanzar `volver` cuando no haya ninguna esperando y comprobar que ha empezado.

Después de cada cambio, el estado guarda desde cuándo puede empezar otro que retire ficheros: 330 segundos después, cuando ya han caducado las copias en caché. Si hace falta, espera la publicación siguiente, antes de proponer nada. Volver a la anterior no retira ficheros, así que no espera.

Justo antes de proponer se comprueba que el commit sigue siendo la punta de `development`. Si no lo es, no se publica: lo hace la ejecución del siguiente.

## Lo que sale de la compilación

El artefacto de Actions es público y se guarda un día. Antes de subirlo, `admitir` comprueba los tres `dist`. No se sube nada si encuentra:

- `no_previsto`: un fichero que no está en la lista de `admision.mjs`. Si una biblioteca empieza a emitir ficheros con otro nombre, hay que añadirlo.
- `no_publicable`: un indicio de credencial.
- `sin_revisar`: contenido dudoso, como datos incrustados en base64, un mapa incrustado o una fuente con metadatos.

No hay forma de aprobarlo al lanzar la ejecución: se corrige en el código. Lo que ya está publicado no se ve afectado, y se puede volver a ello.

De `package.json` solo salen el nombre y la versión.

## Qué hacer si falla

**Falla en «Admitir lo compilado».** No ha salido nada. El registro solo da la clase y el recuento. Para saber qué es:

1. Una persona compila el mismo commit en su equipo, lanza `admitir` y busca en los `dist` lo que indica la clase. Lo que encuentre no se pega en issues, PR ni registros: el repositorio es público.
2. Si es una credencial, lo primero es revocarla.
3. Se corrige el origen con un PR. Por ejemplo, un recurso incrustado pasa a emitirse como fichero.

**Falla antes de «Subir a Azure Static Web Apps».** La web no ha cambiado. El resultado de «Preparar y archivar la candidata» dice por qué, con `paso` y `clase`:

- `contenido` / `sin_aprobar`: hay contenido dudoso que `admitir` tenía que haber parado. Hay que averiguar por qué antes de repetir.
- `repeticion` / `version_cambiada`: ha cambiado una biblioteca sin subir su versión. Hay que subirla en su `package.json`.
- `recuperacion`: no se podría volver a la vigente sin perder ficheros de la candidata, así que no se expone. Hay que cambiar la entrega.
- `web` / `no_sirve_la_vigente`: la web no tiene lo que consta como publicado. Hay que averiguar quién la ha cambiado antes de seguir.
- `paquetes` / `version_distinta`: lo compilado no dice las mismas versiones que el commit. Hay que averiguar por qué antes de repetir.
- `punta`: GitHub no ha respondido. Se puede repetir.
- `estado` / `candidata_pendiente`: hay una publicación a medias. Se resuelve como se explica a continuación.
- `archivo` / `condicion_no_cumplida`: otro ha cambiado el archivo a la vez. Hay que mirar el puntero antes de repetir.

**Falla al subir o después.** La candidata queda pendiente y no se publica nada más. No se vuelve atrás de forma automática. Solo hay dos salidas:

- **Fue algo pasajero:** `continuar`. Si responde `candidata` / `formato_anterior`, esa candidata ya no se puede subir: hay que usar `volver`.
- **Está mal, o no se sabe si llegó a servirse:** `volver` con el `id` de la vigente, que está en `actual.json`. Conserva las versiones y los recursos de la candidata, que alguien puede tener ya cargados. Esa vuelta se archivó antes de subirla.

Si `verificar` da fallos en `https` también en la repetición, la web no sirve la cabecera de la configuración publicada. Todas las publicaciones llevan la misma, así que `volver` no lo arregla: hay que averiguar por qué antes de repetir con `continuar`.

No se debe subir a mano la publicación vigente: dejarían de responder los ficheros de la candidata.

Con una candidata pendiente, `volver` rechaza un lote más antiguo si con él se perdiera alguna ruta (`vuelta` / `perderia_rutas`). Primero se vuelve a la vigente y, una vez aceptada, al otro.

## Archivo

Contenedor `sdk-versiones`, donde solo se añade:

- `publicaciones/<id>.tar.gz`: la publicación completa.
- `candidatas/<id>-<ejecución>-<intento>.json`: lo que se iba a subir y el `id` de su recuperación.
- `aceptadas/<id>.json`: lo que se subió y se verificó.

Contenedor `sdk-estado`, con un solo blob: `actual.json`. Dice cuál es la publicación `vigente`, si hay una `candidata` pendiente y, en `noAntes`, desde cuándo se pueden retirar ficheros. Se cambia con la condición de su `ETag`. No se debe editar a mano.

## Configuración

Entorno `azure-sdk-dev` de GitHub, limitado a la rama `development`. Todo son secretos del entorno, porque los registros de este repositorio son públicos y el valor de una variable se vería en ellos:

- `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` y `AZURE_SUBSCRIPTION_ID`: identidad federada del archivo. En `sdk-versiones` solo puede leer y añadir blobs (`read` y `add/action`); en `sdk-estado`, leer y escribir (`read` y `write`). La cuenta guarda las versiones de cada blob.
- `SDK_ARCHIVO_CUENTA`: nombre de la cuenta de almacenamiento.
- `SDK_WEB_URL`: `https://` y el dominio que Azure asignó a la web, sin barra final. El flujo tapa también el dominio suelto.
- `AZURE_STATIC_WEB_APPS_API_TOKEN`: token de despliegue de la web. Solo lo recibe el paso de subida.

Los registros llevan clases, recuentos y versiones de las bibliotecas. Los `id` y las huellas de lo archivado se miran en el archivo.

## Primera publicación

La hace una persona, una sola vez, fuera del flujo. La web ya debe servir esa publicación.

```sh
(
  set -e
  umask 077
  privada=$(mktemp -d)
  trap 'rm -f "$privada/acceso"; rmdir "$privada"' EXIT
  trap 'exit 1' HUP INT TERM
  az account get-access-token --resource https://storage.azure.com/ --query accessToken --output tsv > "$privada/acceso"
  export SDK_ARCHIVO_CUENTA=NOMBRE SDK_ARCHIVO_ACCESO="$privada/acceso"

  node .github/scripts/sdk-dev/cli.mjs comprobar --publicacion PUBLICACION --id ID
  node .github/scripts/sdk-dev/cli.mjs verificar --publicacion PUBLICACION --url https://DOMINIO
  node .github/scripts/sdk-flujo/cli.mjs sembrar --publicacion PUBLICACION --id ID --trabajo CARPETA_VACIA
)
```

`PUBLICACION` es la salida de `iniciar` e `ID`, el que dio. Si una orden falla, no se lanzan las siguientes. El acceso se guarda en una carpeta temporal privada, fuera del repositorio, que se retira al terminar. Las otras carpetas se dan con su ruta absoluta y sin enlaces, también fuera del repositorio. Si se corta, se puede repetir con otra `CARPETA_VACIA`: lo que ya estaba no se toca.

## Pruebas

```sh
node --test --test-concurrency=2 .github/scripts/sdk-flujo/probar-*.mjs
```

Usan datos inventados y dobles en memoria. No acreditan permisos, condiciones reales del almacenamiento ni la subida.
