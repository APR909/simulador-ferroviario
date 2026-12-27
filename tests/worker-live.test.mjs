import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCancellations, resolveTrips, collectCancellations, presentCancellations, localInstant } from '../workers/live-proxy/src/cancellations.js';
import { catalogRanges, onHighSpeedLine, classifyRecords, collectLimitations, presentLimitations, SOURCES, localSourceTime } from '../workers/live-proxy/src/limitations.js';
import { handleRequest, resetWorkerState } from '../workers/live-proxy/src/index.js';

const NOW = Math.trunc(Date.parse('2026-10-30T08:00:00Z') / 1000); // 09:00 Madrid

function catalogFixture({ geometry = true } = {}) {
  return {
    kind: 'renfe-av-cancellation-catalog',
    known_trips: { 't-one': 'AVE', 't-repeat': 'AVE', 't-explicit': 'AVE', 't-nogeo': 'AVE', 't-md': 'MD' },
    trips: {
      't-one': { service_name: 'AVE', service_id: 's-one', departure_time: '11:00:00', origin_id: 'a', destination_id: 'b' },
      't-repeat': { service_name: 'AVE', service_id: 's-repeat', departure_time: '11:00:00', origin_id: 'a', destination_id: 'b' },
      't-explicit': { service_name: 'AVE', service_id: 's-repeat', departure_time: '11:00:00', origin_id: 'a', destination_id: 'b' },
      't-nogeo': { service_name: 'AVE', service_id: 's-one', departure_time: '11:00:00', origin_id: 'a', destination_id: 'b' },
    },
    ambiguous_trips: [],
    calendars: {
      's-one': { start: '20261030', end: '20261030', weekdays: '1111111' },
      's-repeat': { start: '20261029', end: '20261103', weekdays: '1111111' },
    },
    exceptions: {},
    stops: {
      a: { name: 'Origen A', lat: geometry ? '40.4' : '', lon: geometry ? '-3.7' : '' },
      b: { name: 'Destino B', lat: '37.39', lon: '-5.99' },
    },
  };
}

function entity(trip, relationship = 'CANCELED', start = null, individual = null) {
  const descriptor = { tripId: trip, scheduleRelationship: relationship };
  if (start !== null) descriptor.startDate = start;
  const update = { trip: descriptor };
  if (individual !== null) update.timestamp = String(individual);
  return { id: `id-${trip}`, tripUpdate: update };
}

function feed(...entities) {
  return { header: { timestamp: String(NOW) }, entity: entities };
}

test('el Worker no asigna una cancelación repetida sin fecha al día siguiente', () => {
  const parsed = parseCancellations(feed(entity('t-one'), entity('t-repeat'), entity('t-explicit', 'CANCELED', '20261030'), entity('t-md')));
  const resolved = resolveTrips(catalogFixture(), parsed.candidates, NOW);
  assert.deepEqual(resolved.records.map(record => record.trip_id).sort(), ['t-explicit', 't-one']);
  assert.equal(resolved.missing, 0);
  assert.equal(resolved.ambiguous, 1);
  assert.ok(resolved.records.every(record => record.service_name === 'AVE'));
  assert.ok(resolved.records.every(record => record.location.latitude === 40.4));
});

test('un viaje cancelado sin coordenadas permanece en la lista', () => {
  const parsed = parseCancellations(feed(entity('t-nogeo')));
  const resolved = resolveTrips(catalogFixture({ geometry: false }), parsed.candidates, NOW);
  assert.equal(resolved.records.length, 1);
  assert.equal(resolved.records[0].location, null);
});

test('el Worker rechaza el día de cambio de hora igual que el servidor local', () => {
  const dst = { y: 2026, m: 10, d: 25, key: '20261025', iso: '2026-10-25' };
  assert.equal(localInstant(dst, 2 * 3600 + 30 * 60), null);
  assert.equal(localInstant(dst, 4 * 3600), null);
  const next = { y: 2026, m: 10, d: 26, key: '20261026', iso: '2026-10-26' };
  assert.equal(typeof localInstant(next, 4 * 3600), 'number');
});

test('un feed atrasado no se presenta como recuento cero de cancelaciones', () => {
  const parsed = parseCancellations(feed(entity('t-one', 'CANCELED', null, NOW)));
  const collected = collectCancellations(parsed, catalogFixture(), NOW, NOW, () => NOW);
  const fresh = presentCancellations(collected, NOW);
  assert.equal(fresh.count, 1);
  assert.equal(fresh.kind, 'renfe-av-cancellations');
  const stale = presentCancellations(collected, NOW + 91);
  assert.equal(stale.status, 'stale');
  assert.equal(stale.count, null);
  assert.deepEqual(stale.records, []);
});

function ltvFeature(table, oid, attrs = {}, geometry = null) {
  const source = SOURCES[table];
  const defaults = Object.fromEntries(source.fields.map(field => [field, null]));
  defaults[source.id_field] = oid;
  Object.assign(defaults, attrs);
  const feature = { attributes: defaults };
  if (geometry) feature.geometry = geometry;
  return feature;
}

function ltvRows() {
  return {
    mapped: [
      ltvFeature('mapped', 1, { LTVID: 100, CODLINEA: '010', DESCLINEA: 'Fixture AV', PKINI: 10.1, PKFIN: 10.5, RESTRICCIONVELOCIDAD: 80, VIAS: 'I', DESCPSINI: 'A', DESCPSFIN: 'B' }, { x: -3.8, y: 40.1 }),
      ltvFeature('mapped', 2, { LTVID: 101, CODLINEA: '010', DESCLINEA: 'Fixture AV', PKINI: 12, PKFIN: 12.3, RESTRICCIONVELOCIDAD: 100, VIAS: 'II' }, { x: 0, y: 0 }),
      ltvFeature('mapped', 3, { LTVID: 102, CODLINEA: '100', DESCLINEA: 'Fixture convencional', PKINI: 10, PKFIN: 11, RESTRICCIONVELOCIDAD: 90 }, { x: -3.7, y: 40.2 }),
      ltvFeature('mapped', 4, { LTVID: 103, CODLINEA: '010', PKINI: null, PKFIN: 11 }, { x: -3.9, y: 40.2 }),
    ],
    unlocated: [ltvFeature('unlocated', 1, { LTVID: 105, CODLINEA: '010', PKINI: 14, PKFIN: 14.1, RESTRICCIONVELOCIDAD: 60, OBSERVACIONES: 'Sin geometría fiable' })],
    load: [ltvFeature('load', 1, { FICHERO_LTV_VIGOR: '2026-10-26', FECHA_LTV_VIGOR: Date.parse('2026-10-26T00:00:00Z'), HORA_LTV_VIGOR: '09:00:00.152+01:00', FECHA_LTV_CARGA: Date.parse('2026-10-26T00:00:00Z'), HORA_LTV_CARGA: '07:46:03.945+01:00' })],
    tracks: [ltvFeature('tracks', 44, { COD_LINEA: '010 - LINEA DE PRUEBA', COD_TIPO_R: 'A', PKI: 0, PKD: 50 })],
  };
}

function fakeArcgis(rows = ltvRows()) {
  return async url => {
    const parsed = new URL(url);
    const name = Object.keys(SOURCES).find(key => url.startsWith(`${SOURCES[key].url}?`) || url.startsWith(`${SOURCES[key].url}/query?`));
    assert.ok(name, url);
    const source = SOURCES[name];
    if (!parsed.pathname.endsWith('/query')) {
      return {
        fields: source.fields.map(field => ({ name: field })),
        geometryType: source.geometry ? 'esriGeometryPoint' : null,
        editingInfo: { dataLastEditDate: (NOW - 10) * 1000, schemaLastEditDate: (NOW - 10) * 1000 },
      };
    }
    if (parsed.searchParams.get('returnIdsOnly') === 'true') {
      return { objectIdFieldName: source.id_field, objectIds: rows[name].map(row => row.attributes[source.id_field]) };
    }
    const wanted = new Set(parsed.searchParams.get('objectIds').split(',').map(Number));
    const features = rows[name].filter(row => wanted.has(row.attributes[source.id_field]));
    const response = { features };
    if (source.geometry) response.spatialReference = { wkid: 4326 };
    return response;
  };
}

test('LTV del Worker clasifica solo tramos AV y no inventa un punto', async () => {
  const ranges = catalogRanges(ltvRows().tracks);
  assert.equal(onHighSpeedLine({ CODLINEA: '010', PKINI: 9, PKFIN: 11 }, ranges), 'av');
  assert.equal(onHighSpeedLine({ CODLINEA: '100', PKINI: 9, PKFIN: 11 }, ranges), 'other');
  const classified = classifyRecords(ltvRows().mapped, ltvRows().unlocated, ranges);
  assert.deepEqual(classified.points.map(record => record.ltv_id), [100]);
  assert.equal(classified.unlocated.length, 2);
  assert.ok(classified.unlocated.every(record => record.location === null));
  const snapshot = presentLimitations(await collectLimitations(fakeArcgis(), NOW), NOW);
  assert.equal(snapshot.kind, 'adif-ltv');
  assert.equal(snapshot.count, 1);
  assert.equal(snapshot.attribution, '© Administrador de infraestructuras ferroviarias');
  assert.ok(Math.abs(localSourceTime(Date.parse('2026-10-26T00:00:00Z'), '09:00:00.152+01:00') - Date.parse('2026-10-26T08:00:00.152Z') / 1000) < 0.001);
});

test('el Worker solo sirve rutas fijas y no reenvía URL del cliente', async () => {
  resetWorkerState();
  const requested = [];
  const fetchImpl = async url => {
    requested.push(String(url));
    if (String(url).includes('trip_updates_LD.json')) {
      return new Response(JSON.stringify(feed(entity('t-one'))), { status: 200 });
    }
    if (String(url).includes('cancelaciones-catalogo.json')) {
      return new Response(JSON.stringify(catalogFixture()), { status: 200 });
    }
    throw new Error(`URL inesperada ${url}`);
  };
  const denied = await handleRequest(new Request('https://worker.test/api/cancelaciones-av?url=https://evil.example/', {
    headers: { Origin: 'https://apr909.github.io' },
  }), {}, { fetchImpl, clock: () => NOW });
  assert.equal(denied.status, 200);
  assert.equal(denied.headers.get('Access-Control-Allow-Origin'), 'https://apr909.github.io');
  const payload = await denied.json();
  assert.equal(payload.count, 1);
  assert.ok(requested.every(url => !url.includes('evil.example')));
  const missing = await handleRequest(new Request('https://worker.test/proxy?url=https://evil.example/'), {}, { fetchImpl, clock: () => NOW });
  assert.equal(missing.status, 404);
  const local = await handleRequest(new Request('https://worker.test/health', {
    headers: { Origin: 'http://127.0.0.1:8001' },
  }), {}, { fetchImpl, clock: () => NOW });
  assert.equal(local.headers.get('Access-Control-Allow-Origin'), 'http://127.0.0.1:8001');
  assert.equal(local.headers.get('Cache-Control'), 'no-store');
  const deniedOrigin = await handleRequest(new Request('https://worker.test/health', {
    headers: { Origin: 'http://localhost:8080' },
  }), {}, { fetchImpl, clock: () => NOW });
  assert.equal(deniedOrigin.headers.get('Access-Control-Allow-Origin'), null);
  resetWorkerState();
});

test('el Worker empaqueta el catálogo de respaldo como módulo JavaScript', async () => {
  const source = await import('node:fs/promises').then(fs => fs.readFile(new URL('../workers/live-proxy/src/index.js', import.meta.url), 'utf8'));
  assert.match(source, /from '\.\/bundled-catalog\.js'/);
  assert.doesNotMatch(source, /with \{ type: 'json' \}/);
  const catalog = (await import('../workers/live-proxy/src/bundled-catalog.js')).default;
  assert.equal(catalog.kind, 'renfe-av-cancellation-catalog');
  assert.ok(Object.keys(catalog.trips).length > 0);
});

test('si Pages aún no publica el catálogo, el Worker usa la copia incluida', async () => {
  resetWorkerState();
  const fetchImpl = async url => {
    if (String(url).includes('trip_updates_LD.json')) {
      return new Response(JSON.stringify(feed(entity('t-one'))), { status: 200 });
    }
    if (String(url).includes('cancelaciones-catalogo.json')) {
      return new Response('missing', { status: 404 });
    }
    throw new Error(`URL inesperada ${url}`);
  };
  const response = await handleRequest(new Request('https://worker.test/api/cancelaciones-av'), {}, { fetchImpl, clock: () => NOW });
  const payload = await response.json();
  assert.equal(payload.kind, 'renfe-av-cancellations');
  assert.notEqual(payload.status, 'error');
  resetWorkerState();
});
