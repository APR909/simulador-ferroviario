import test from 'node:test';
import assert from 'node:assert/strict';
import { indexTimetable } from '../src/timetable.js';
import { buildTimetableLines, vehicleOnTimetableLine, lineBoardPasses, mergeLineCirculations, pickDefaultTimetableLine, isReplacementBusLine } from '../src/timetable-lines.js';

const when = Date.parse('2026-10-31T10:00:00+01:00');

function sample() {
  return {
    schema: 1, timezone: 'Europe/Madrid', start_date: '2026-10-30', days: 4,
    sources: [{ id: 'av', included_from: '2026-10-30', included_until: '2026-11-02' }, { id: 'cer', included_from: '2026-10-30', included_until: '2026-11-02' }],
    stops: [
      ['51003', 'Sevilla-Santa Justa', 37.3924, -5.9748],
      ['51100', 'San Bernardo', 37.3775, -5.9795],
      ['51405', 'Cádiz', 36.529, -6.288],
      ['13200', 'Bilbao-Abando', 43.260, -2.928],
      ['13400', 'Santurtzi', 43.329, -3.032],
      ['17000', 'Madrid-Chamartín', 40.472, -3.683],
      ['60000', 'Sevilla-Santa Justa AV', 37.392, -5.975],
    ],
    trips: [
      [1, '23502', 'C1', '4', [0, 9 * 3600, 9 * 3600, 1, 9 * 3600 + 600, 9 * 3600 + 600]],
      [1, '23503', 'C1', '4', [3, 9 * 3600, 9 * 3600, 4, 9 * 3600 + 900, 9 * 3600 + 900]],
      [0, '02071', 'AVE', '4', [5, 8 * 3600, 8 * 3600, 2, 11 * 3600, 11 * 3600]],
      [0, '02072', 'AVE', '4', [2, 12 * 3600, 12 * 3600, 5, 15 * 3600, 15 * 3600]],
    ],
  };
}

test('separa la misma línea de Cercanías cuando no comparte estaciones', () => {
  const lines = buildTimetableLines(indexTimetable(sample()));
  const cercanias = lines.filter(line => line.kind === 'commuter');
  assert.equal(cercanias.length, 2);
  assert.equal(new Set(cercanias.map(line => line.label)).size, 2);
  assert.ok(cercanias.every(line => line.route === 'C1' && line.label.startsWith('C1 · ')));
  const sevilla = cercanias.find(line => line.codes.has('51003'));
  assert.equal(sevilla.codes.has('13200'), false);
});

test('agrupa los dos sentidos de un corredor AV y no mezcla otro destino', () => {
  const lines = buildTimetableLines(indexTimetable(sample()));
  const ave = lines.filter(line => line.kind === 'long_distance');
  assert.equal(ave.length, 1);
  assert.match(ave[0].label, /AVE/);
  assert.equal(ave[0].patterns.length, 2);
  assert.equal(vehicleOnTimetableLine({ type: 'long_distance', origin_code: '17000', destination_code: '51405', service_name: 'AVE' }, ave[0]), true);
  assert.equal(vehicleOnTimetableLine({ type: 'long_distance', origin_code: '17000', destination_code: '51003', service_name: 'AVE' }, ave[0]), false);
});

test('un Cercanías solo entra en la línea de su núcleo', () => {
  const lines = buildTimetableLines(indexTimetable(sample()));
  const sevilla = lines.find(line => line.kind === 'commuter' && line.codes.has('51003'));
  const bilbao = lines.find(line => line.kind === 'commuter' && line.codes.has('13200'));
  const vehicle = { type: 'commuter', line: 'C1', origin_code: '51003', destination_code: '51100' };
  assert.equal(vehicleOnTimetableLine(vehicle, sevilla), true);
  assert.equal(vehicleOnTimetableLine(vehicle, bilbao), false);
});

test('el tablón muestra la estimada y no convierte una hora programada en estimación', () => {
  const line = buildTimetableLines(indexTimetable(sample())).find(item => item.codes.has('51003'));
  const board = {
    updatedAt: when,
    arrivals: [],
    departures: [
      { trainCode: '23502', stationCode: '51003', originCode: '51003', destinationCode: '51100', trafficType: 'CERCANIAS', line: 'C1', plannedTime: when + 10 * 60000, delayMinutes: 6, timeType: 'ESTIMATED', timestamp: when, destinationName: 'San Bernardo' },
      { trainCode: '23508', stationCode: '51003', originCode: '51003', destinationCode: '51100', trafficType: 'CERCANIAS', line: 'C1', plannedTime: when + 20 * 60000, delayMinutes: 0, timeType: 'SCHEDULED', timestamp: when, destinationName: 'San Bernardo' },
      { trainCode: '23509', stationCode: '51003', originCode: '13200', destinationCode: '13400', trafficType: 'CERCANIAS', line: 'C1', plannedTime: when + 15 * 60000, delayMinutes: 4, timeType: 'ESTIMATED', timestamp: when, destinationName: 'Santurtzi' },
      { trainCode: '02071', stationCode: '51003', originCode: '17000', destinationCode: '51405', trafficType: 'AVLDMD', commercialProduct: 'AVE', plannedTime: when + 12 * 60000, delayMinutes: 3, timeType: 'ESTIMATED', timestamp: when },
    ],
  };
  const result = lineBoardPasses(board, line, '51003', when);
  assert.equal(result.status, 'ok');
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0].basis, 'estimada');
  assert.equal(result.rows[0].time, when + 16 * 60000);
  assert.equal(result.rows[1].basis, 'programada');
  assert.equal(result.rows[1].time, when + 20 * 60000);
  assert.equal(lineBoardPasses({ ...board, updatedAt: when - 180000 }, line, '51003', when).status, 'stale');
});

test('un tren detectado y su horario aparecen una sola vez', () => {
  const vehicle = { id: 'ld-02151', label: '02151', type: 'long_distance' };
  const journey = { key: 'ave:02151:1', pattern: { code: '02151' }, departure: when, arrival: when + 3600000 };
  const other = { key: 'ave:02152:1', pattern: { code: '02152' }, departure: when, arrival: when + 3600000 };
  const matches = new Map([[vehicle.id, { key: journey.key }]]);
  const rows = mergeLineCirculations([vehicle], [journey, other], matches);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].status, 'detected');
  assert.equal(rows[0].vehicle.id, 'ld-02151');
  assert.equal(rows[0].journey.key, journey.key);
  assert.equal(rows[1].status, 'scheduled');
  assert.equal(rows[1].journey.key, other.key);
});

test('el mismo número con ceros a la izquierda también se unifica si es único', () => {
  const vehicle = { id: 'c-2151', label: '02151', type: 'commuter' };
  const journey = { key: 'cer:2151:1', pattern: { code: '2151' }, departure: when, arrival: when + 1800000 };
  const rows = mergeLineCirculations([vehicle], [journey], new Map());
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'detected');
  assert.equal(rows[0].journey.key, journey.key);
});

test('la línea por defecto evita el BUS y prefiere un servicio ferroviario detectado', () => {
  const lines = [
    { id: 'bus', kind: 'commuter', route: 'BUS', label: 'BUS · Feve-León', stations: [{}, {}, {}, {}], patterns: [{}, {}] },
    { id: 'c1', kind: 'commuter', route: 'C1', label: 'C1 · Madrid', stations: [{}, {}, {}, {}, {}], patterns: [{}, {}, {}], codes: new Set(['100']), feed: 1 },
    { id: 'r1', kind: 'commuter', route: 'R1', label: 'R1 · Costa', stations: [{}, {}], patterns: [{}], codes: new Set(['200']), feed: 1 },
  ];
  assert.equal(isReplacementBusLine(lines[0]), true);
  assert.equal(pickDefaultTimetableLine(lines, { kind: 'commuter' }).id, 'c1');
  const detected = pickDefaultTimetableLine(lines, {
    kind: 'commuter',
    vehicles: [{ type: 'commuter', line: 'R1', origin_code: '200', destination_code: '200' }],
  });
  assert.equal(detected.id, 'r1');
});
