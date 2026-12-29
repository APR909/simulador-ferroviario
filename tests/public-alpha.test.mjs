import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('la publicación declara favicon, robots y sitemap para GitHub Pages', async () => {
  const html = await read('../index.html');
  assert.match(html, /rel="icon" href="favicon\.svg" type="image\/svg\+xml"/);
  assert.match(html, /rel="icon" href="favicon-32\.png" type="image\/png"/);
  assert.match(html, /rel="shortcut icon" href="favicon\.ico"/);
  assert.match(html, /rel="apple-touch-icon" href="apple-touch-icon\.png"/);
  const robots = await read('../robots.txt');
  assert.match(robots, /Sitemap: https:\/\/apr909\.github\.io\/simulador-ferroviario\/sitemap\.xml/);
  const sitemap = await read('../sitemap.xml');
  assert.match(sitemap, /<loc>https:\/\/apr909\.github\.io\/simulador-ferroviario\/<\/loc>/);
  for (const file of ['../favicon.svg', '../favicon.ico', '../favicon-32.png', '../apple-touch-icon.png']) {
    await access(new URL(file, import.meta.url));
  }
});

test('España e Itinerarios reutilizan la misma carga del extracto OSM nacional', async () => {
  const national = await read('../src/national.js');
  const route = await read('../src/route-track.js');
  const timetable = await read('../src/timetable-ui.js');
  assert.match(national, /loadSpainNetwork\(/);
  assert.doesNotMatch(national, /fetch\('\.\/data\/espana-osm\.json'\)/);
  assert.match(route, /export function loadSpainNetwork/);
  assert.match(timetable, /loadSpainNetwork\(/);
});

test('la publicación de Pages puede inyectar el Worker público en index y simulador', async () => {
  const workflow = await read('../.github/workflows/publicar-pages.yml');
  assert.match(workflow, /scripts\/preparar_publicacion\.py public/);
  const build = await read('../scripts/preparar_publicacion.py');
  assert.match(build, /https:\/\/vialab-live\.vialab-live\.workers\.dev/);
  assert.match(build, /index\.html', 'simulador\.html'/);
  const readme = await read('../README.md');
  assert.match(readme, /https:\/\/vialab-live\.vialab-live\.workers\.dev/);
  assert.doesNotMatch(readme, /vialab-live\.<subdominio>\.workers\.dev/);
});

test('el aviso de independencia es visible y las atribuciones se conservan', async () => {
  const html = await read('../index.html');
  assert.match(html, /Vía Lab es un proyecto independiente y no oficial, sin afiliación con Renfe ni Adif/);
  assert.match(html, /OPENSTREETMAP CONTRIBUTORS/);
  assert.match(html, /CC BY 4\.0/);
  assert.match(html, /Administrador de infraestructuras ferroviarias/);
  assert.match(html, /RadarDeTrenes/);
  assert.match(html, /class="cancel-static-note"/);
});
