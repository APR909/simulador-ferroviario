import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canDrawRadarSnap,
  decodeRadarTrackPath,
  displayPosition,
  isGpsObservation,
  motionTrackPath,
  parseRadarPlacement,
  sampleTrackPath,
  SHORT_SNAP_METERS,
} from '../src/live-placement.js';

test('el punto dibujado es el snapped solo si Radar lo encaja y no es sintético', () => {
  const published = { latitude: 40.4, longitude: -3.7, snap_state: 'snapped', fix_source: 'gps', snapped_latitude: 40.4001, snapped_longitude: -3.7002 };
  assert.equal(canDrawRadarSnap(published), true);
  assert.deepEqual(displayPosition(published), { latitude: 40.4001, longitude: -3.7002, projected: true });
  assert.equal(canDrawRadarSnap({ ...published, snap_state: 'unsnapped' }), false);
  assert.equal(canDrawRadarSnap({ ...published, snap_state: 'ambiguous' }), false);
  assert.equal(canDrawRadarSnap({ ...published, fix_source: 'synthetic' }), false);
  assert.deepEqual(displayPosition({ ...published, fix_source: 'synthetic' }), { latitude: 40.4, longitude: -3.7, projected: false });
});

test('una posición sintética o de feed no se trata como GPS', () => {
  assert.equal(isGpsObservation({ fix_source: 'gps', time_basis: 'vehicle' }), true);
  assert.equal(isGpsObservation({ fix_source: 'synthetic', time_basis: 'synthetic' }), false);
  assert.equal(isGpsObservation({ fix_source: 'feed', time_basis: 'feed' }), false);
  assert.equal(isGpsObservation({ time_basis: 'vehicle' }), true);
});

test('trackPath se decodifica hacia atrás desde el punto snapped', () => {
  const decoded = decodeRadarTrackPath(40.4, -3.7, [100, 0, 100, 0]);
  assert.equal(decoded.length, 3);
  assert.deepEqual(decoded.at(-1), [40.4, -3.7]);
  assert.ok(Math.abs(decoded[0][0] - 40.402) < 1e-9);
  const mid = sampleTrackPath(decoded, 0.5);
  assert.ok(mid.latitude < decoded[0][0] && mid.latitude > 40.4);
});

test('el movimiento usa trackPath y, si falta, la vía OSM cercana', () => {
  const previous = { latitude: 40.4, longitude: -3.7, snap_state: 'snapped', fix_source: 'gps', snapped_latitude: 40.4, snapped_longitude: -3.7 };
  const next = { latitude: 40.402, longitude: -3.7, snap_state: 'snapped', fix_source: 'gps', snapped_latitude: 40.402, snapped_longitude: -3.7, track_path: [-200, 0] };
  const radarPath = motionTrackPath(previous, next, []);
  assert.ok(radarPath?.length >= 2);
  const osm = [[1, 'rail', '', '', '', 'rail', [[40.4, -3.7], [40.401, -3.7], [40.402, -3.7]], {}]];
  const osmPath = motionTrackPath({ ...previous, track_path: null }, { ...next, track_path: null }, osm);
  assert.ok(osmPath?.length >= 2);
  const far = motionTrackPath(
    { latitude: 40.4, longitude: -3.7, fix_source: 'gps' },
    { latitude: 40.5, longitude: -3.7, fix_source: 'gps' },
    [[1, 'rail', '', '', '', 'rail', [[41.0, -3.7], [41.1, -3.7]], {}]],
  );
  assert.equal(far, null);
  assert.equal(SHORT_SNAP_METERS, 50);
});

test('parseRadarPlacement conserva el punto publicado y descarta un snapped incompleto', () => {
  const parsed = parseRadarPlacement({
    fixSource: 'gps', snapState: 'snapped', snapped: { lat: 40.401, lon: -3.701, bearing: 90 },
    trackPath: [10, -4], trackTailM: 12, speedKmh: 80,
  }, 'long_distance');
  assert.equal(parsed.fix_source, 'gps');
  assert.equal(parsed.time_basis, 'vehicle');
  assert.equal(parsed.snapped_latitude, 40.401);
  const synthetic = parseRadarPlacement({ fixSource: 'synthetic', snapState: 'snapped', snapped: { lat: 1, lon: 1 } }, 'long_distance');
  assert.equal(synthetic.time_basis, 'synthetic');
  const broken = parseRadarPlacement({ snapState: 'snapped' }, 'commuter');
  assert.equal(broken.snap_state, 'unsnapped');
  assert.equal(broken.time_basis, 'feed');
});
