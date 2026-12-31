# Publicación de las bibliotecas en DEV

`cli.mjs` prepara la carpeta que se sube al alojamiento estático de DEV y comprueba lo que este sirve. Necesita Node 22, sin instalar paquetes.

No publica, no guarda nada fuera de las carpetas que se le indican y no usa credenciales. Solo `verificar` usa la red, con peticiones GET públicas.

## Una publicación

- `publicable/sitio/`: lo único que se sube. Lleva las bibliotecas, `staticwebapp.config.json` y un `index.html` sin contenido.
- `privado/publicacion.json`: el manifiesto. Lleva el formato, el inventario, el lote vigente, la revisión y la publicación anterior. No se sube.
- `trabajo/`: pasos intermedios. Se puede descartar.

El `id` de una publicación es el SHA-256 de su manifiesto. Para poder continuar desde ella o volver a ella hay que archivar `publicable/` y `privado/`.

### Formato

El formato del manifiesto fija la configuración que corresponde al sitio, y `comprobar` no admite otra:

- `2`: el de toda publicación que se forme, también al volver a una de formato 1. Añade `Strict-Transport-Security: max-age=10886400` a lo que sirve el sitio. Sin ella, Azure pone la suya, que alcanza a los subdominios.
- `1`: sin esa cabecera. Solo se lee: vale como `--anterior` o `--elegida`.

En el formato 2, `verificar` exige esa cabecera, una sola vez y con ese valor exacto, en todas las respuestas, también en la portada. Azure no la pone en sus propios 404, así que puede faltar en el 404 de una ruta que no debe existir; si viene, tiene que ser la misma. En `https` cuenta las que no cumplen: `https_ausente`, `https_repetido` o `https_distinto`. En el formato 1 no la mira y `https` es `null`.

## Órdenes

```sh
# La primera, a partir de un sitio ya montado y del inventario aprobado de su origen
node cli.mjs iniciar --sitio DIR --inventario FICHERO --salida NUEVA [--revision SHA]

# Manifiesto, ficheros exactos, bytes, SRI, configuración y portada
node cli.mjs comprobar --publicacion DIR [--id ID]

# La siguiente, con los dist de subscriptions, chatbot y widget ya compilados
node cli.mjs preparar --anterior DIR --paquetes PACKAGES --revision SHA --salida NUEVA [--aprobadas FICHERO]

# Volver al lote de una publicación archivada, sin compilar
node cli.mjs volver --anterior DIR --elegida DIR --salida NUEVA

# Lo que sirve la web, comparado con el manifiesto
node cli.mjs verificar --publicacion DIR --url https://DOMINIO [--anterior DIR]
```

Las carpetas se dan con su ruta absoluta y sin enlaces. `--salida` no debe existir. Ninguna orden borra ni sobrescribe.

## Reglas

- Las versiones publicadas de `subs` y `chatbot` no se retiran ni cambian. Para publicar otro contenido hay que subir la versión del paquete. Si solo cambia la fecha de los `sri-hashes`, se conservan los publicados.
- `chatbot/latest/locales/` conserva los idiomas de las entregas anteriores.
- `widget/v1/assets/` conserva los ficheros de la publicación anterior, solo una generación.
- Caben 2.000 ficheros y 60 MiB en total.

## Resultado

Cada orden escribe una línea JSON, sin rutas, direcciones ni contenido, y sale con uno de estos códigos:

- `0`: hecho.
- `1`: rechazado, con `paso`, `clase` y `fallos`.
- `2`: orden mal escrita.
- `3`: hay contenido nuevo que debe aprobar una persona. La lista queda en `privado/revisables.json` de la carpeta de salida. Tras revisarla, se repite la orden con esa lista en `--aprobadas` y otra `--salida`. Un indicio de credencial no se puede aprobar.

## Pruebas

```sh
node --test --test-concurrency=2 .github/scripts/sdk-dev/probar-*.mjs
```

Los datos son inventados y no se usa la red.
