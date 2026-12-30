import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildFocusAlerts, focusAlertTiming, focusAlertTextStart, isFocusIncidentText, focusAlertMatch } from '../src/focus-alerts.js';
import { parseAlerts, presentAlerts } from '../workers/live-proxy/src/alerts.js';
import { handleRequest, resetWorkerState } from '../workers/live-proxy/src/index.js';

const NOW = Date.parse('2026-12-30T15:00:00+01:00');
const sec = NOW / 1000;
const catalog = JSON.parse(await readFile(new URL('../data/avisos-rutas-cercanias.json', import.meta.url), 'utf8'));

function selection(extra = {}) {
  const stopCodes = ['51003', '51100', '51405'];
  return {
    scope: 'line', feed: 1, route: 'C1', codes: new Set(stopCodes), names: new Set(),
    points: [[37.39, -5.97], [37.38, -5.98], [36.53, -6.29]], path: null, progress: null,
    vehicle: null, lineVehicles: [], boardDelays: [], trainCodes: [],
    stopCodes, stopNames: ['Sevilla Santa Justa', 'San Bernardo', 'Cádiz'], ...extra,
  };
}
const freshAlerts = alerts => ({ status: 'ok', payload: { status: 'fresh', alerts } });

test('los avisos de ascensores y accesos no cuentan como avería', () => {
  assert.equal(isFocusIncidentText('Ascensor de la estación de Sueca se encuentra fuera de servicio.'), false);
  assert.equal(isFocusIncidentText('BIDEBIETA-BASAURI. Debido a obras en la infraestructura, habrá un nuevo acceso'), false);
  assert.equal(isFocusIncidentText('Línea C-1 Tren con salida a las 16:00h no presta servicio.'), true);
  assert.equal(isFocusIncidentText('Por obras de reforma integral en la línea C-9, se encuentra suspendido el servicio'), true);
});

test('un aviso que empieza más tarde se marca como más adelante', () => {
  assert.equal(focusAlertTiming({ periods: [[sec - 60, null]] }, sec), 'now');
  assert.equal(focusAlertTiming({ periods: [[sec + 3600, null]] }, sec), 'later');
  assert.equal(focusAlertTiming({ periods: [[sec - 7200, sec - 60]] }, sec), null);
  assert.equal(focusAlertTextStart('hoy 30 de diciembre desde las 18:00h hasta fin de servicio'), 18 * 60);
  assert.equal(focusAlertTextStart('sin hora'), null);
});

test('el route_id del aviso distingue núcleos con el mismo nombre de línea', () => {
  const cadiz = selection({ codes: new Set(['51405', '51406']) });
  const sevillaAlert = { routes: ['30T0001C1'], stops: [] };
  const cadizAlert = { routes: ['31T0001C1'], stops: [] };
  // Sevilla C1 shares stations with Sevilla; Cádiz C1 with Cádiz.
  const sevillaStops = catalog.groups[catalog.routes['30T0001C1']];
  const cadizStops = catalog.groups[catalog.routes['31T0001C1']];
  assert.ok(sevillaStops.length && cadizStops.length);
  assert.equal(focusAlertMatch(sevillaAlert, selection({ codes: new Set(sevillaStops) }), catalog).matched, true);
  assert.equal(focusAlertMatch(sevillaAlert, selection({ codes: new Set(cadizStops) }), catalog).matched, false);
  assert.equal(focusAlertMatch(cadizAlert, cadiz.codes.size ? selection({ codes: new Set(cadizStops) }) : cadiz, catalog).matched, true);
});

test('sin catálogo no se da por buena la ausencia de avisos', () => {
  const result = buildFocusAlerts(selection(), { alerts: freshAlerts([{ id: 'a', text: 'Línea C1 suspendido el servicio', routes: ['30T0001C1'], stops: [], periods: [] }]), catalog: null }, NOW);
  assert.ok(result.missing.includes('alerts'));
});

test('la demora del tren seguido avisa desde 5 minutos y se rotula estimada', () => {
  const base = { scope: 'train', vehicle: { label: '02140', delay_minutes: 4, latitude: 40, longitude: -3 } };
  assert.equal(buildFocusAlerts(selection(base), {}, NOW).items.length, 0);
  const hit = buildFocusAlerts(selection({ ...base, feed: 0, vehicle: { label: '02140', delay_minutes: 12, delay_estimated: true } }), { cancellations: { status: 'ok', payload: { status: 'fresh', records: [] } } }, NOW);
  assert.equal(hit.items[0].kind, 'delay');
  assert.equal(hit.items[0].estimated, true);
  assert.equal(hit.items[0].when, 'now');
});

test('en una línea se listan como mucho tres trenes con demora y el resto se resume', () => {
  const lineVehicles = [6, 20, 9, 5, 3].map((delay, i) => ({ label: String(100 + i), delay_minutes: delay }));
  const result = buildFocusAlerts(selection({ lineVehicles }), { alerts: freshAlerts([]), catalog }, NOW);
  assert.deepEqual(result.items.filter(i => i.kind === 'delay').map(i => i.minutes), [20, 9, 6]);
  assert.equal(result.items.find(i => i.kind === 'delayMore').count, 1);
});

test('una demora mayor en una parada posterior se muestra como más adelante', () => {
  const result = buildFocusAlerts(selection({
    scope: 'journey', feed: 0, progress: 0.2,
    vehicle: { label: '13010', delay_minutes: 2 },
    boardDelays: [{ index: 2, fraction: 0.8, delay: 15, estimated: true, station: 'Cádiz' }],
  }), { cancellations: { status: 'ok', payload: { status: 'fresh', records: [] } } }, NOW);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].when, 'later');
  assert.equal(result.items[0].kind, 'boardDelay');
});

test('las LTV solo aparecen si la fuente de Adif es reciente', () => {
  const record = { speed_kmh: 80, from: 'A', to: 'B', location: { latitude: 37.39, longitude: -5.97 } };
  const recent = buildFocusAlerts(selection({ feed: 0 }), { cancellations: { status: 'ok', payload: { status: 'fresh', records: [] } }, ltv: { status: 'ok', freshness: 'recent', payload: { records: [record] } } }, NOW);
  assert.equal(recent.items[0]?.kind, 'ltv');
  const stale = buildFocusAlerts(selection({ feed: 0 }), { cancellations: { status: 'ok', payload: { status: 'fresh', records: [] } }, ltv: { status: 'ok', freshness: 'stale', payload: { records: [record] } } }, NOW);
  assert.equal(stale.items.length, 0);
  assert.equal(stale.missing.includes('ltv'), false);
});

test('si fallan los avisos de Cercanías se indica la fuente, sin decir que todo está bien', () => {
  const result = buildFocusAlerts(selection(), { alerts: { status: 'error' }, catalog }, NOW);
  assert.deepEqual(result.missing, ['alerts']);
  const ok = buildFocusAlerts(selection(), { alerts: freshAlerts([]), catalog }, NOW);
  assert.deepEqual(ok.missing, []);
  assert.equal(ok.items.length, 0);
});

test('el Worker compacta el feed de avisos de Cercanías', async () => {
  const feed = { header: { timestamp: String(sec) }, entity: [
    { id: 'AVISO_1', alert: { activePeriod: [{ start: String(sec - 10) }], informedEntity: [{ routeId: '30T0001C1' }, { stopId: '051003' }], descriptionText: { translation: [{ text: 'Hola\n mundo', language: 'es' }] } } },
    { id: 'AVISO_2', alert: { informedEntity: [], descriptionText: { translation: [{ text: 'sin entidad', language: 'es' }] } } },
  ] };
  const parsed = parseAlerts(feed, sec);
  assert.equal(parsed.alerts.length, 1);
  assert.deepEqual(parsed.alerts[0].stops, ['51003']);
  assert.equal(parsed.alerts[0].text, 'Hola mundo');
  assert.equal(presentAlerts(parsed, sec).status, 'fresh');
  assert.equal(presentAlerts(parsed, sec + 7200).status, 'stale');
  assert.equal(presentAlerts({ error: true }, sec).count, null);

  resetWorkerState();
  const response = await handleRequest(new Request('https://worker.test/api/alertas-cercanias', { headers: { Origin: 'https://vialab.pages.dev' } }), {}, {
    fetchImpl: async url => { assert.equal(url, 'https://gtfsrt.renfe.com/alerts.json'); return new Response(JSON.stringify(feed)); },
    clock: () => sec,
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://vialab.pages.dev');
  const body = await response.json();
  assert.equal(body.kind, 'renfe-cercanias-alerts');
  assert.equal(body.count, 1);
  resetWorkerState();
});
