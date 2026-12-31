// Comprueba en el texto de deploy-dev.yml y pr-checks.yml las condiciones de custodia que no se pueden perder.
// No sustituye a una ejecución real. Uso: node probar-workflow.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const leer = (nombre) => readFileSync(new URL(`../../workflows/${nombre}`, import.meta.url), 'utf8');
const DESPLIEGUE = leer('deploy-dev.yml');
const PR = leer('pr-checks.yml');
const separador = '\n  # Tiene la identidad del archivo';
const [COMPILAR, PUBLICAR] = DESPLIEGUE.slice(DESPLIEGUE.indexOf('\njobs:\n')).split(separador);
const pasos = (trabajo) => trabajo.split(/\n(?=      - (?:name|uses):|      # )/);
const contar = (texto, patron) => [...texto.matchAll(patron)].length;

test('solo se publica desde development, en orden y sin cortar lo que está en curso', () => {
  const disparadores = DESPLIEGUE.slice(DESPLIEGUE.indexOf('\non:\n'), DESPLIEGUE.indexOf('\npermissions:'));
  assert.match(disparadores, /\n  push:\n    branches:\n      - development\n/);
  assert.doesNotMatch(disparadores, /pull_request|schedule|repository_dispatch|workflow_run|workflow_call/);
  assert.match(DESPLIEGUE, /\nconcurrency:\n  group: deploy-dev-\$\{\{ github\.ref \}\}\n  cancel-in-progress: false\n/);
  assert.equal(contar(DESPLIEGUE, /github\.ref == 'refs\/heads\/development'/g), 2);
  assert.match(DESPLIEGUE, /\npermissions: \{\}\n/);
});

test('la compilación no tiene identidad, entorno ni secretos', () => {
  assert.match(COMPILAR, /pnpm install --frozen-lockfile/);
  assert.doesNotMatch(COMPILAR, /secrets\.|environment:|id-token|Azure\//);
  assert.match(PUBLICAR, /\n    environment: azure-sdk-dev\n/);
  assert.doesNotMatch(PUBLICAR, /\b(?:pnpm|npm|npx|yarn)\b/);
});

test('del trabajo que compila solo sale lo que admite el control', () => {
  const orden = ['cli.mjs admitir', 'tar -cf', 'actions/upload-artifact@'].map((texto) => COMPILAR.indexOf(texto));
  assert.ok(orden.every((posicion) => posicion > 0));
  assert.deepEqual(orden, [...orden].sort((a, b) => a - b));
  assert.match(COMPILAR, /tar -cf "\$RUNNER_TEMP\/compilado\.tar" -C "\$RUNNER_TEMP\/admitido" packages\n/);
  // No hay forma de dejar pasar algo dudoso al lanzar la ejecución.
  const entradas = [...DESPLIEGUE.matchAll(/\n      (\w+):\n        description:/g)].map(([, nombre]) => nombre);
  assert.deepEqual(entradas, ['operacion', 'elegida']);
  assert.equal(contar(DESPLIEGUE, /actions\/upload-artifact@/g), 1);
  assert.match(COMPILAR, /\n          path: \$\{\{ runner\.temp \}\}\/compilado\.tar\n/);
});

test('el registro no lleva huellas de publicaciones ni el dominio de la web', () => {
  // GitHub imprime el env de cada paso: lo que escribe quien lanza la ejecución se lee del evento.
  assert.doesNotMatch(DESPLIEGUE, /\$\{\{ inputs\.elegida \}\}/);
  assert.doesNotMatch(DESPLIEGUE, /outputs\.id\b|cat "\$RUNNER_TEMP\/(?:flujo|comprobada)/);
  assert.match(PUBLICAR, /cli\.mjs comprobar [^\n]+\\\n +> "\$RUNNER_TEMP\/comprobada\.json"/);
  const tapar = PUBLICAR.indexOf('echo "::add-mask::$dominio"');
  assert.ok(tapar > 0 && tapar < PUBLICAR.indexOf('Azure/login@'));
  assert.ok(PUBLICAR.includes('echo "::add-mask::${dominio%%.*}"'));
});

test('cada secreto llega solo a los pasos que lo usan', () => {
  assert.doesNotMatch(DESPLIEGUE, /\bvars\./, 'el valor de una variable se vería en el registro público');
  const conToken = pasos(PUBLICAR).filter((paso) => paso.includes('secrets.AZURE_STATIC_WEB_APPS_API_TOKEN'));
  assert.equal(conToken.length, 1);
  assert.match(conToken[0], /uses: Azure\/static-web-apps-deploy@[0-9a-f]{40} /);
  assert.match(conToken[0], /app_location: entrega\/publicable\/sitio\n/);
  const cabecera = PUBLICAR.slice(0, PUBLICAR.indexOf('\n    steps:'));
  assert.doesNotMatch(cabecera, /secrets\./);
  // Las órdenes reciben los valores por el entorno, nunca escritos dentro del guion.
  for (const [, guion] of DESPLIEGUE.matchAll(/\n        run: ([\s\S]*?)(?=\n\n|\n      - |$)/g)) {
    assert.doesNotMatch(guion, /\$\{\{/);
  }
  assert.doesNotMatch(DESPLIEGUE, /AWS_|aws-actions|\baws \w+/);
});

test('se comprueba antes de subir, se verifica después y se acepta al final', () => {
  const orden = ['cli.mjs "$OPERACION"', 'sdk-dev/cli.mjs comprobar', 'Azure/static-web-apps-deploy@',
    'sdk-flujo/cli.mjs verificar', 'sdk-flujo/cli.mjs aceptar'].map((texto) => PUBLICAR.indexOf(texto));
  assert.ok(orden.every((posicion) => posicion > 0));
  assert.deepEqual(orden, [...orden].sort((a, b) => a - b));
  assert.match(PUBLICAR, /sdk-dev\/cli\.mjs comprobar --publicacion "\$GITHUB_WORKSPACE\/entrega" --id "\$id" /);
  assert.match(PUBLICAR, /sdk-flujo\/cli\.mjs verificar --entrega "\$GITHUB_WORKSPACE\/entrega" \\\n +--anterior /);
  assert.doesNotMatch(DESPLIEGUE, /continue-on-error/);
  // Solo se espera, y una vez, si la primera verificación falla.
  assert.equal(contar(DESPLIEGUE, /\bsleep\b/g), 1);
  assert.match(PUBLICAR, /if ! verificar; then\n[^\n]+\n            sleep 330\n            verificar\n/);
});

test('las comprobaciones de los PR incluyen estas pruebas y no usan secretos', () => {
  for (const ruta of ['.github/scripts/sdk-dev/**', '.github/scripts/sdk-flujo/**', '.github/workflows/deploy-dev.yml']) {
    assert.ok(PR.includes(`      - '${ruta}'\n`));
  }
  assert.match(PR, /node --test --test-concurrency=2 \.github\/scripts\/sdk-dev\/probar-\*\.mjs \.github\/scripts\/sdk-flujo\/probar-\*\.mjs/);
  assert.doesNotMatch(PR, /secrets\.|id-token|environment:|pull_request_target/);
});
