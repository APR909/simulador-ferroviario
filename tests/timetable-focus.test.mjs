import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  buildFocusTrackPath,
  estimateFocusProgress,
  focusCanEnter,
  focusJourneyStops,
  focusNextStopSummary,
  focusRouteLatLngs,
  focusSegmentLabel,
  formatFocusMinutes,
  locateFocusTrain,
  makeFocusGpsMotion,
  nearestFocusPointOnPath,
  sampleFocusGpsMotion,
} from '../src/timetable-focus.js';
import { indexTimetable } from '../src/timetable.js';
import { buildTimetableLines } from '../src/timetable-lines.js';

const curved = [
  [1, 'highspeed', 'AVE', '', '', 'rail', [[40.40, -3.70], [40.93, -2.62], [41.65, -0.91]], {}],
];
const stops = [[40.40, -3.70], [41.65, -0.91]];

test('el tren interpolado sigue la vía OSM curva y no la cuerda', () => {
  const path = buildFocusTrackPath(stops, curved, { kind: '' });
  assert.equal(path.source, 'osm');
  const mid = locateFocusTrain({
    path,
    stops: [
      { arrival: 0, departure: 0, arrivalBasis: 'programada', departureBasis: 'programada' },
      { arrival: 1000, departure: 1000, arrivalBasis: 'programada', departureBasis: 'programada' },
    ],
    progress: { status: 'enroute', fromIndex: 0, toIndex: 1, fraction: 0.5, dwell: false },
  });
  assert.equal(mid.basis, 'horario');
  const chordMid = [(stops[0][0] + stops[1][0]) / 2, (stops[0][1] + stops[1][1]) / 2];
  const onCurve = nearestFocusPointOnPath(curved[0][6], mid.point[0], mid.point[1]);
  const chordDistance = nearestFocusPointOnPath([chordMid, chordMid], mid.point[0], mid.point[1]).distance;
  assert.ok(onCurve.distance < 400, `debe quedar sobre la vía, no a ${onCurve.distance.toFixed(0)} m`);
  assert.ok(chordDistance > 2000, 'el punto medio de la cuerda no representa el trazado');
  assert.match(mid.sourceLabel, /horario publicado/);
  assert.match(mid.sourceLabel, /no demuestra/);
});

test('si falta la vía OSM el avance cae a la cuerda entre paradas', () => {
  const path = buildFocusTrackPath(stops, [], { kind: '' });
  assert.equal(path.source, 'chord');
  const mid = locateFocusTrain({
    path,
    progress: { status: 'enroute', fromIndex: 0, toIndex: 1, fraction: 0.5, dwell: false },
    stops: [
      { arrivalBasis: 'programada', departureBasis: 'programada' },
      { arrivalBasis: 'programada', departureBasis: 'programada' },
    ],
  });
  const expected = [(stops[0][0] + stops[1][0]) / 2, (stops[0][1] + stops[1][1]) / 2];
  assert.ok(Math.abs(mid.point[0] - expected[0]) < 0.02);
  assert.match(mid.sourceLabel, /cuerda entre estaciones/);
});

test('un GPS cercano se proyecta sobre la vía y se etiqueta como observación', () => {
  const path = buildFocusTrackPath(stops, curved, { kind: '' });
  const located = locateFocusTrain({
    path,
    vehicle: { latitude: 40.93, longitude: -2.62, time_basis: 'vehicle' },
  });
  assert.equal(located.basis, 'gps');
  assert.equal(located.snapped, true);
  assert.ok(located.snapMeters < 250);
  assert.match(located.sourceLabel, /GPS publicada por RadarDeTrenes/);
  assert.match(located.sourceLabel, /proyectada/);
});

test('entre dos GPS el avance estimado sigue la vía OSM y no la cuerda', () => {
  const bend = [
    [1, 'rail', 'curva', '', '', 'rail', [[40.400, -3.700], [40.406, -3.694], [40.412, -3.700]], {}],
  ];
  const bendStops = [[40.400, -3.700], [40.412, -3.700]];
  const path = buildFocusTrackPath(bendStops, bend, { kind: '' });
  const previous = { latitude: 40.400, longitude: -3.700, observed_at: 1000, time_basis: 'vehicle', trip_id: 'ave' };
  const next = { latitude: 40.412, longitude: -3.700, observed_at: 1030, time_basis: 'vehicle', trip_id: 'ave' };
  const segment = makeFocusGpsMotion({ previous, next, path, fromPoint: bendStops[0], monotonicNow: 5000 });
  assert.ok(segment);
  assert.equal(segment.kind, 'path');
  const mid = sampleFocusGpsMotion(segment, 20000);
  assert.equal(mid.estimated, true);
  const onCurve = nearestFocusPointOnPath(bend[0][6], mid.point[0], mid.point[1]);
  const chordMid = [(bendStops[0][0] + bendStops[1][0]) / 2, (bendStops[0][1] + bendStops[1][1]) / 2];
  assert.ok(onCurve.distance < 80, `el avance debe seguir la vía, no a ${onCurve.distance.toFixed(0)} m`);
  assert.ok(nearestFocusPointOnPath([chordMid, chordMid], mid.point[0], mid.point[1]).distance > 250);
  const end = sampleFocusGpsMotion(segment, 40000);
  assert.equal(end.estimated, false);
  assert.ok(focusDistanceMetersSafe(end.point, path.points.at(-1)) < 50);
});

function focusDistanceMetersSafe(a, b) {
  const rad = Math.PI / 180;
  const p1 = a[0] * rad, p2 = b[0] * rad;
  const dp = (b[0] - a[0]) * rad, dl = (b[1] - a[1]) * rad;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

test('no interpola el foco sin hora GPS individual, con salto o hacia atrás', () => {
  const path = buildFocusTrackPath(stops, curved, { kind: '' });
  const previous = { latitude: 40.400, longitude: -3.700, observed_at: 1000, time_basis: 'vehicle', trip_id: 'ave' };
  const next = { latitude: 40.406, longitude: -3.694, observed_at: 1030, time_basis: 'vehicle', trip_id: 'ave' };
  assert.equal(makeFocusGpsMotion({ previous: { ...previous, time_basis: 'feed' }, next, path, monotonicNow: 0 }), null);
  assert.equal(makeFocusGpsMotion({ previous, next: { ...next, time_basis: 'feed' }, path, monotonicNow: 0 }), null);
  assert.equal(makeFocusGpsMotion({ previous, next: { ...next, observed_at: 1000 }, path, monotonicNow: 0 }), null);
  assert.equal(makeFocusGpsMotion({ previous, next: { ...next, observed_at: 1091 }, path, monotonicNow: 0 }), null);
  assert.equal(makeFocusGpsMotion({ previous, next: { ...next, trip_id: 'otro' }, path, monotonicNow: 0 }), null);
  assert.equal(makeFocusGpsMotion({ previous, next: { ...next, latitude: 42.8, longitude: -1.6 }, path, monotonicNow: 0 }), null);
});

test('un GPS lejos de la vía no se desplaza al trazado', () => {
  const path = buildFocusTrackPath(stops, curved, { kind: '' });
  const located = locateFocusTrain({
    path,
    vehicle: { latitude: 42.8, longitude: -1.6 },
  });
  assert.equal(located.snapped, false);
  assert.deepEqual(located.point, [42.8, -1.6]);
  assert.match(located.sourceLabel, /no se desplaza/);
});

test('un GPS a unos 200 m de la vía no se proyecta en el modo foco', () => {
  const path = buildFocusTrackPath(stops, curved, { kind: '' });
  const located = locateFocusTrain({
    path,
    vehicle: { latitude: 40.9318, longitude: -2.62, time_basis: 'vehicle', fix_source: 'gps' },
  });
  assert.ok(located.snapMeters > 50, `el punto de prueba debe quedar fuera de 50 m, no a ${located.snapMeters}`);
  assert.equal(located.snapped, false);
  assert.deepEqual(located.point, [40.9318, -2.62]);
});

test('el modo foco usa el snapped de Radar y no trata una posición sintética como GPS', () => {
  const path = buildFocusTrackPath(stops, curved, { kind: '' });
  const radar = locateFocusTrain({
    path,
    vehicle: {
      latitude: 40.9302, longitude: -2.62, time_basis: 'vehicle', fix_source: 'gps',
      snap_state: 'snapped', snapped_latitude: 40.93, snapped_longitude: -2.62,
    },
  });
  assert.equal(radar.snapped, true);
  assert.deepEqual(radar.point, [40.93, -2.62]);
  assert.match(radar.sourceLabel, /proyección/);
  const synthetic = locateFocusTrain({
    path,
    vehicle: { latitude: 40.93, longitude: -2.62, fix_source: 'synthetic', time_basis: 'synthetic', snap_state: 'snapped', snapped_latitude: 40.93, snapped_longitude: -2.62 },
  });
  assert.equal(synthetic.basis, 'synthetic');
  assert.equal(synthetic.snapped, false);
  assert.deepEqual(synthetic.point, [40.93, -2.62]);
  assert.match(synthetic.sourceLabel, /No es un GPS/);
});

test('el estimado entre paradas y la cuenta atrás usan tablón si está vigente', () => {
  const now = Date.parse('2026-10-31T00:10:00+01:00');
  const firstDeparture = 23 * 3600 + 50 * 60;
  const journey = {
    serviceStart: Date.parse('2026-10-30T23:50:00+01:00') - firstDeparture * 1000,
    pattern: {
      visits: [
        { station: { name: 'Sevilla Santa Justa', latitude: 37.39, longitude: -5.97 }, arrival: 23 * 3600 + 50 * 60, departure: 23 * 3600 + 50 * 60 },
        { station: { name: 'San Bernardo', latitude: 37.38, longitude: -5.98 }, arrival: 24 * 3600 + 5 * 60, departure: 24 * 3600 + 7 * 60 },
        { station: { name: 'Cádiz', latitude: 36.53, longitude: -6.29 }, arrival: 24 * 3600 + 50 * 60, departure: 24 * 3600 + 50 * 60 },
      ],
    },
  };
  const boardValues = new Map([
    ['1:arrivals', { kind: 'estimada', time: Date.parse('2026-10-31T00:18:00+01:00'), delayMinutes: 13, updatedAt: now, validUntil: now + 60000 }],
  ]);
  const stopsLive = focusJourneyStops(journey, boardValues, now);
  assert.equal(stopsLive[1].arrivalBasis, 'estimada');
  assert.equal(focusSegmentLabel(stopsLive[0], stopsLive[1]), '28 min');
  const progress = estimateFocusProgress(stopsLive, now);
  assert.equal(progress.status, 'enroute');
  assert.equal(progress.nextIndex, 1);
  const summary = focusNextStopSummary({ stops: stopsLive, progress, now });
  assert.match(summary.label, /Próxima parada: San Bernardo/);
  assert.match(summary.label, /estimada/);
  assert.equal(formatFocusMinutes(6 * 60000), '6 min');
});

test('la próxima publicada del GPS manda sobre el horario para el rótulo', () => {
  const now = Date.parse('2026-10-31T00:10:00+01:00');
  const stopsLive = [
    { index: 0, name: 'Sevilla Santa Justa', arrival: now - 600000, departure: now - 600000, arrivalBasis: 'programada', departureBasis: 'programada' },
    { index: 1, name: 'San Bernardo', arrival: now + 360000, departure: now + 420000, arrivalBasis: 'programada', departureBasis: 'programada' },
  ];
  const summary = focusNextStopSummary({
    stops: stopsLive,
    progress: estimateFocusProgress(stopsLive, now),
    vehicle: { next_station: 'San Bernardo' },
    now,
  });
  assert.match(summary.label, /próxima publicada/);
  assert.equal(focusCanEnter({ lineId: 'cer:C1:1' }), true);
  assert.equal(focusCanEnter({}), false);
  assert.match(focusNextStopSummary({ vehicle: { next_station: 'Miranda de Ebro' } }).label, /Miranda de Ebro/);
});

test('un hueco corto entre tramos OSM se une en un solo trazado', () => {
  const split = [
    [1, 'rail', 'norte', '', '', 'rail', [[37.390, -5.980], [37.200, -5.990]], {}],
    [2, 'rail', 'sur', '', '', 'rail', [[37.1994, -5.990], [36.530, -6.290]], {}],
  ];
  const path = buildFocusTrackPath([[37.390, -5.980], [36.530, -6.290]], split, { kind: '' });
  assert.equal(path.source, 'osm');
  assert.equal(focusRouteLatLngs(path).length, 1);
  assert.ok(path.points.length > 3);
});

test('si el tramo cae a la cuerda no se devuelven fragmentos OSM sueltos', () => {
  const stray = [
    [1, 'rail', 'lejos', '', '', 'rail', [[36.92, -6.08], [36.85, -6.10], [36.78, -6.12]], {}],
  ];
  const path = buildFocusTrackPath([[37.3775, -5.9795], [36.529, -6.288]], stray, { kind: '' });
  assert.equal(path.source, 'chord');
  assert.deepEqual(focusRouteLatLngs(path), []);
});

test('el modo foco reutiliza el trazado y no aplica filtros CSS al pane de Leaflet', async () => {
  const ui = await readFile(new URL('../src/timetable-ui.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('../styles.css', import.meta.url), 'utf8');
  const tick = ui.slice(ui.indexOf('function tickFocusView'), ui.indexOf('function setFocusCollapsed'));
  assert.match(tick, /updateFocusMarkers\(\)/);
  assert.doesNotMatch(tick, /drawFocusLayer\(/);
  assert.doesNotMatch(tick, /rebuildFocusPath\(/);
  assert.match(ui, /state\.focus\.pathKey===key/);
  assert.match(ui, /makeFocusGpsMotion/);
  assert.match(ui, /hideFocusScheduleChords/);
  assert.match(ui, /timetableFocusRefreshHud/);
  assert.match(ui, /mapIsZooming\(\)/);
  assert.doesNotMatch(css, /\.leaflet-pane \.vialab-line-selected\{[^}]*filter:/);
  assert.doesNotMatch(css, /#timetableView\.is-focus \.timetable-map-wrap\{[^}]*100vw/);
});

test('C4 Bilbao y el AVE Madrid–Barcelona se cosen sin bloquear el cálculo', async () => {
  const data = JSON.parse(await readFile(new URL('../data/espana-osm.json', import.meta.url), 'utf8'));
  const itineraries = JSON.parse(await readFile(new URL('../data/itinerarios-renfe.json', import.meta.url), 'utf8'));
  const lines = buildTimetableLines(indexTimetable(itineraries));
  const samples = [
    lines.find(line => line.label === 'C4 · Bilbao la Concordia'),
    lines.find(line => /Atocha/.test(line.label) && /Barcelona-Sants/.test(line.label)),
  ];
  for (const line of samples) {
    assert.ok(line, 'la instantánea de horarios debe incluir la línea de prueba');
    const points = (line.spine?.visits || []).map(visit => [visit.station.latitude, visit.station.longitude]).filter(point => point.every(Number.isFinite));
    const started = performance.now();
    const path = buildFocusTrackPath(points, data.features, { kind: line.kind });
    const elapsed = performance.now() - started;
    assert.equal(path.source, 'osm', `${line.label} debe seguir la vía OSM`);
    assert.equal(focusRouteLatLngs(path).length, 1);
    assert.ok(elapsed < 3000, `${line.label} tardó ${elapsed.toFixed(0)} ms`);
  }
});

test('San Bernardo–Cádiz sigue la vía OSM continua y no la cuerda diagonal', async () => {
  const data = JSON.parse(await readFile(new URL('../data/espana-osm.json', import.meta.url), 'utf8'));
  const stops = [[37.3775, -5.9795], [36.529, -6.288]];
  const path = buildFocusTrackPath(stops, data.features, { kind: '' });
  assert.equal(path.source, 'osm');
  assert.equal(focusRouteLatLngs(path).length, 1);
  const lebrija = [36.918, -6.078];
  const onTrack = nearestFocusPointOnPath(path.points, lebrija[0], lebrija[1]);
  const chordMid = [(stops[0][0] + stops[1][0]) / 2, (stops[0][1] + stops[1][1]) / 2];
  assert.ok(onTrack.distance < 2500, `el trazado debe pasar cerca de Lebrija, no a ${onTrack.distance.toFixed(0)} m`);
  assert.ok(nearestFocusPointOnPath(path.points, chordMid[0], chordMid[1]).distance > 2000, 'el trazado no debe ser la cuerda diagonal');
});
