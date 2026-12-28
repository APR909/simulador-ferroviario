import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseOverlayDocument, OVERLAY_KIND } from '../src/map-overlay.js';
import { trainIndicator, escapeMarkerText } from '../src/live-motion.js';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('la capa extra publicada empieza vacía y no inventa geometría', async () => {
  const payload = JSON.parse(await read('../data/mapa-overlay.json'));
  const parsed = parseOverlayDocument(payload);
  assert.equal(parsed.kind, OVERLAY_KIND);
  assert.deepEqual(parsed.features, []);
});

test('la capa extra solo acepta puntos y trazos con coordenadas publicadas', () => {
  const parsed = parseOverlayDocument({
    kind: OVERLAY_KIND,
    name: 'Prueba',
    features: [
      { kind: 'point', id: 'a', label: 'Norte', lat: 40.4, lon: -3.7 },
      { kind: 'line', id: 'b', label: 'Eje', points: [[40.4, -3.7], [40.5, -3.6]] },
      { kind: 'point', id: 'bad', lat: 200, lon: 0 },
      { kind: 'train', id: 'inventado', lat: 40, lon: -4 },
    ],
  });
  assert.equal(parsed.features.length, 2);
  assert.equal(parsed.features[0].label, 'Norte');
  assert.throws(() => parseOverlayDocument({ kind: 'osm', features: [] }));
});

test('el indicador del tren usa el código publicado y escapa el marcado', () => {
  assert.equal(trainIndicator({ label: '03161', source: 'larga_distancia' }), '03161');
  assert.equal(trainIndicator({ label: '<img src=x>', source: 'cercanias' }), 'imgsrcx');
  assert.equal(trainIndicator({ source: 'larga_distancia', service_name: 'AVE' }), 'AV');
  assert.equal(escapeMarkerText('<b>x</b>'), '&lt;b&gt;x&lt;/b&gt;');
});

test('el marcador nacional es un punto de color sin el indicativo dibujado', async () => {
  const motion = await read('../src/live-motion.js');
  assert.match(motion, /national-marker-dot live-observed-pin/);
  assert.doesNotMatch(motion, /escapeMarkerText\(indicator\)/);
  assert.match(motion, /iconSize:\[18,18\]/);
  const national = await read('../src/national.js');
  assert.match(national, /bindPopup\(nationalLivePopup\(vehicle\)\)/);
  assert.match(national, /popup\.trainTitle/);
});

test('el mapa nacional declara la superposición y deja las LTV apagadas', async () => {
  const html = await read('../index.html');
  assert.match(html, /id="nationalOverlayToggle"/);
  assert.match(html, /id="nationalOverlayFile"/);
  assert.match(html, /id="nationalTracks"/);
  assert.match(html, /id="ltvToggle"(?![^>]*checked)/);
  assert.match(html, /id="cancelToggle"(?![^>]*checked)/);
  const national = await read('../src/national.js');
  assert.match(national, /shouldClusterTrains/);
  assert.match(national, /createOverlayHost/);
});
