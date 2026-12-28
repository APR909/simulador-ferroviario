import test from 'node:test';
import assert from 'node:assert/strict';
import { clusterByPixel, clusterByGrid, shouldClusterMarkers, shouldClusterTrains, CLUSTER_ZOOM } from '../src/cluster.js';

const project = (lat, lon) => ({ x: lon * 10, y: lat * 10 });

test('agrupa puntos cercanos y deja aislados los que no se solapan', () => {
  const clusters = clusterByPixel(project, [
    { id: 'a', lat: 40.40, lon: -3.70 },
    { id: 'b', lat: 40.41, lon: -3.71 },
    { id: 'c', lat: 37.39, lon: -5.98 },
  ], 5);
  assert.equal(clusters.length, 2);
  const grouped = clusters.find(cluster => cluster.count === 2);
  const single = clusters.find(cluster => cluster.count === 1);
  assert.deepEqual(grouped.items.map(item => item.id).sort(), ['a', 'b']);
  assert.equal(single.items[0].id, 'c');
});

test('la rejilla no encadena un corredor entero en un solo grupo', () => {
  const line = Array.from({length: 12}, (_, i) => ({ id: `t${i}`, lat: 40, lon: -4 + i * 0.4 }));
  const chained = clusterByPixel(project, line, 5);
  const grid = clusterByGrid(project, line, 8);
  assert.equal(chained.length, 1, 'el radio creciente sí puede encadenar el corredor');
  assert.ok(grid.length > 1, 'la rejilla debe partir el corredor en celdas');
  assert.equal(grid.reduce((sum, cluster) => sum + cluster.count, 0), line.length);
  assert.ok(grid.every(cluster => cluster.count < line.length));
});

test('solo agrupa por debajo del zoom de detalle y rechaza radios inválidos', () => {
  assert.equal(shouldClusterMarkers(6), true);
  assert.equal(shouldClusterMarkers(CLUSTER_ZOOM), false);
  assert.equal(shouldClusterMarkers(11), false);
  assert.throws(() => clusterByPixel(project, [], 0));
});

test('los trenes solo se agrupan cuando los marcadores se tapan', () => {
  const spread = [
    { id: 'a', lat: 40.4, lon: -3.7 },
    { id: 'b', lat: 37.4, lon: -6.0 },
  ];
  const stacked = [
    { id: 'c', lat: 40.40, lon: -3.70 },
    { id: 'd', lat: 40.41, lon: -3.71 },
  ];
  assert.equal(shouldClusterTrains(project, spread, 5), false);
  assert.equal(shouldClusterTrains(project, stacked, 5), true);
  assert.equal(shouldClusterTrains(project, [spread[0]], 5), false);
});
