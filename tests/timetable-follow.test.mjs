import test from 'node:test';
import assert from 'node:assert/strict';
import { followedTrainName, stopProgressLabel, liveTimeDiffers, stationNamesMatch, timetableFleetDotStyle } from '../src/timetable-follow.js';

const visits = [
  { station: { name: 'Madrid-Chamartín-Clara Campoamor', latitude: 40.472, longitude: -3.682 } },
  { station: { name: 'Leganés', latitude: 40.328, longitude: -3.765 } },
  { station: { name: 'Badajoz', latitude: 38.879, longitude: -6.970 } },
];

test('el nombre seguido prioriza el servicio observado y no el del horario', () => {
  const vehicle = { type: 'long_distance', label: '00192', service_name: 'Alvia' };
  const journey = { pattern: { route: 'Intercity', code: '00192' } };
  assert.equal(followedTrainName(vehicle, journey), 'Alvia · 00192');
  assert.equal(followedTrainName(null, journey), 'Intercity · 00192');
});

test('el progreso usa la próxima publicada o la posición, nunca solo el horario', () => {
  const vehicle = { next_station: 'Leganés', latitude: 40.40, longitude: -3.70, time_basis: 'vehicle' };
  assert.equal(stopProgressLabel(visits[0], 0, visits, vehicle), 'Anterior a la próxima publicada');
  assert.equal(stopProgressLabel(visits[1], 1, visits, vehicle), 'Próxima publicada');
  assert.equal(stopProgressLabel(visits[2], 2, visits, vehicle), 'Posterior a la próxima publicada');
  assert.equal(stopProgressLabel(visits[1], 1, visits, { ...vehicle, next_station: '' }), 'Paso no observado');
  assert.equal(stopProgressLabel(visits[0], 0, visits, {
    next_station: '', latitude: 40.472, longitude: -3.682, time_basis: 'vehicle',
  }), 'Cerca de la posición observada');
  assert.equal(stopProgressLabel(visits[0], 0, visits, {
    next_station: '', latitude: 40.472, longitude: -3.682, time_basis: 'feed',
  }), 'Paso no observado');
  assert.equal(stationNamesMatch('Leganés', 'leganes'), true);
});

test('una hora estimada igual a la programada no se considera distinta', () => {
  const planned = Date.parse('2026-12-24T15:17:00Z');
  assert.equal(liveTimeDiffers(planned, { time: planned, delayMinutes: 0 }), false);
  assert.equal(liveTimeDiffers(planned, { time: planned + 5 * 60000, delayMinutes: 5 }), true);
});

test('el color del punto sigue el tipo de servicio y no el origen de la posición', () => {
  const commuterFeed = timetableFleetDotStyle({ type: 'commuter', fix_source: 'feed', time_basis: 'feed' });
  const commuterGps = timetableFleetDotStyle({ type: 'commuter', fix_source: 'gps', time_basis: 'vehicle' });
  const longFeed = timetableFleetDotStyle({ type: 'long_distance', fix_source: 'feed', time_basis: 'feed' });
  assert.equal(commuterFeed.fillColor, commuterGps.fillColor);
  assert.notEqual(longFeed.fillColor, commuterFeed.fillColor);
  const synthetic = timetableFleetDotStyle({ type: 'long_distance', fix_source: 'synthetic' });
  assert.equal(synthetic.color, longFeed.fillColor);
  assert.ok(synthetic.dashArray && synthetic.fillOpacity < longFeed.fillOpacity);
  const line = timetableFleetDotStyle({ type: 'commuter' }, { mode: 'line' });
  const dim = timetableFleetDotStyle({ type: 'commuter' }, { mode: 'dim' });
  assert.ok(line.radius > dim.radius && line.fillOpacity > dim.fillOpacity);
});
