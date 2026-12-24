import test from 'node:test';
import assert from 'node:assert/strict';
import { clusterByPixel, shouldClusterMarkers, CLUSTER_ZOOM } from '../src/cluster.js';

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

test('solo agrupa por debajo del zoom de detalle y rechaza radios inválidos', () => {
  assert.equal(shouldClusterMarkers(6), true);
  assert.equal(shouldClusterMarkers(CLUSTER_ZOOM), false);
  assert.equal(shouldClusterMarkers(11), false);
  assert.throws(() => clusterByPixel(project, [], 0));
});
