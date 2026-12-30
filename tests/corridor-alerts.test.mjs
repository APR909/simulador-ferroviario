import test from 'node:test';
import assert from 'node:assert/strict';
import { detectCorridorIncidents, corridorIncidentForRoute } from '../src/corridor-alerts.js';

const now = 1_800_000_000;

function train(label, delay, codes, extra = {}) {
  return { id: label, label, delay, estimated: extra.estimated ?? true, codes, names: codes, feed: extra.feed ?? 0 };
}

// Madrid-Andalucía shared stretch: Córdoba is common to Sevilla, Málaga and Granada.
const madrid = '60000', cordoba = '50500', sevilla = '51003', malaga = '54413', granada = '05000';

test('groups Madrid-Sevilla, Madrid-Malaga and Madrid-Granada on the shared stretch', () => {
  const trains = [
    train('1', 40, [madrid, cordoba, sevilla]),
    train('2', 35, [madrid, cordoba, malaga]),
    train('3', 30, [madrid, cordoba, granada]),
    train('4', 5, [madrid, cordoba, sevilla]),
    train('5', 2, [sevilla, cordoba, malaga]),
  ];
  const found = detectCorridorIncidents(trains, [], now);
  const hit = corridorIncidentForRoute(found, [madrid, cordoba, sevilla]);
  assert.ok(hit, 'expected a corridor incident');
  assert.equal(hit.affected, 3);
  assert.equal(hit.total, 4);
  assert.ok(hit.share >= 0.6);
  assert.equal(corridorIncidentForRoute(found, ['71801', '60000']), null);
});

test('does not flag a corridor when only one train is heavily delayed', () => {
  const trains = [
    train('1', 40, [madrid, cordoba, sevilla]),
    train('2', 4, [madrid, cordoba, malaga]),
    train('3', 6, [madrid, cordoba, granada]),
    train('4', 0, [madrid, cordoba, sevilla]),
  ];
  assert.equal(detectCorridorIncidents(trains, [], now).length, 0);
});

test('does not flag when the delayed share is small', () => {
  const trains = [
    train('1', 40, [madrid, cordoba, sevilla]),
    train('2', 35, [madrid, cordoba, malaga]),
    train('3', 30, [madrid, cordoba, granada]),
    train('4', 2, [madrid, cordoba, sevilla]),
    train('5', 1, [madrid, cordoba, malaga]),
    train('6', 3, [madrid, cordoba, granada]),
  ];
  assert.equal(detectCorridorIncidents(trains, [], now).length, 0);
});

test('estimated delays use the stricter 25 minute threshold', () => {
  const estimated = [
    train('1', 22, [madrid, cordoba, sevilla], { estimated: true }),
    train('2', 23, [madrid, cordoba, malaga], { estimated: true }),
    train('3', 24, [madrid, cordoba, granada], { estimated: true }),
  ];
  assert.equal(detectCorridorIncidents(estimated, [], now).length, 0);
  const published = estimated.map(item => ({ ...item, estimated: false }));
  const found = detectCorridorIncidents(published, [], now);
  assert.equal(found.length > 0, true);
  assert.equal(found[0].threshold, 20);
});

test('ignores cancellations outside the time window and counts nearby ones', () => {
  const trains = [
    train('1', 40, [madrid, cordoba, sevilla]),
    train('2', 4, [madrid, cordoba, malaga]),
    train('3', 2, [madrid, cordoba, granada]),
  ];
  const old = [{ train: '9', departure: now - 8 * 3600, codes: [madrid, cordoba, sevilla], names: [] }];
  const future = [{ train: '8', departure: now + 6 * 3600, codes: [madrid, cordoba, malaga], names: [] }];
  assert.equal(detectCorridorIncidents(trains, [...old, ...future], now).length, 0);
  const near = [
    { train: '7', departure: now - 30 * 60, codes: [madrid, cordoba, sevilla], names: [] },
    { train: '6', departure: now + 20 * 60, codes: [madrid, cordoba, malaga], names: [] },
  ];
  const found = detectCorridorIncidents(trains, near, now);
  const hit = corridorIncidentForRoute(found, [madrid, cordoba, granada]);
  assert.ok(hit);
  assert.equal(hit.affected, 3);
  assert.equal(hit.cancelled, 2);
});

test('ignores Cercanías trains', () => {
  const trains = [
    train('1', 40, [madrid, cordoba, sevilla], { feed: 1 }),
    train('2', 35, [madrid, cordoba, malaga], { feed: 1 }),
    train('3', 30, [madrid, cordoba, granada], { feed: 1 }),
  ];
  assert.equal(detectCorridorIncidents(trains, [], now).length, 0);
});

test('unknown delays stay in the denominator', () => {
  const trains = [
    train('1', 40, [madrid, cordoba, sevilla]),
    train('2', 35, [madrid, cordoba, malaga]),
    train('3', 30, [madrid, cordoba, granada]),
    train('4', null, [madrid, cordoba, sevilla]),
    train('5', null, [madrid, cordoba, malaga]),
    train('6', null, [madrid, cordoba, granada]),
  ];
  assert.equal(detectCorridorIncidents(trains, [], now).length, 0);
});
