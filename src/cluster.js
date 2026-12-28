// Pixel clustering for dense national markers. Isolated points stay
// individual so a single observed train is never hidden inside a fake group.
export const CLUSTER_ZOOM = 8;
export const CLUSTER_RADIUS_PX = 44;
export const CLUSTER_CELL_PX = 56;
export const TRAIN_OVERLAP_PX = 72;

export function shouldClusterMarkers(zoom, limit = CLUSTER_ZOOM) {
  return Number.isFinite(zoom) && zoom < limit;
}

/** Cluster trains only when markers would actually cover each other. */
export function shouldClusterTrains(project, items, radius = TRAIN_OVERLAP_PX) {
  if (typeof project !== 'function' || !Array.isArray(items) || items.length < 2) return false;
  return clusterByPixel(project, items, radius).some(cluster => cluster.count >= 2);
}

/**
 * Group items whose projected points fall within `radius` pixels.
 * Each item needs numeric `lat` and `lon`. A cluster of one is returned
 * as a singleton so callers can keep the original marker.
 */
export function clusterByPixel(project, items, radius = CLUSTER_RADIUS_PX) {
  if (typeof project !== 'function' || !Array.isArray(items) || !Number.isFinite(radius) || radius <= 0) {
    throw new Error('Agrupación no válida');
  }
  const points = [];
  for (const item of items) {
    if (!item || !Number.isFinite(item.lat) || !Number.isFinite(item.lon)) continue;
    const point = project(item.lat, item.lon);
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    points.push({ item, point });
  }
  const used = new Array(points.length).fill(false);
  const clusters = [];
  for (let i = 0; i < points.length; i++) {
    if (used[i]) continue;
    const group = [points[i]];
    used[i] = true;
    let grew = true;
    while (grew) {
      grew = false;
      for (let j = 0; j < points.length; j++) {
        if (used[j]) continue;
        if (group.some(member => Math.hypot(member.point.x - points[j].point.x, member.point.y - points[j].point.y) <= radius)) {
          group.push(points[j]);
          used[j] = true;
          grew = true;
        }
      }
    }
    const lat = group.reduce((sum, member) => sum + member.item.lat, 0) / group.length;
    const lon = group.reduce((sum, member) => sum + member.item.lon, 0) / group.length;
    clusters.push({ lat, lon, count: group.length, items: group.map(member => member.item) });
  }
  return clusters;
}

/**
 * Grid clustering keeps each group inside one map cell. Unlike a growing
 * pixel radius, a chain of nearby trains cannot collapse the whole peninsula
 * into a single marker.
 */
export function clusterByGrid(project, items, cellSize = CLUSTER_CELL_PX) {
  if (typeof project !== 'function' || !Array.isArray(items) || !Number.isFinite(cellSize) || cellSize <= 0) {
    throw new Error('Agrupación no válida');
  }
  const buckets = new Map();
  for (const item of items) {
    if (!item || !Number.isFinite(item.lat) || !Number.isFinite(item.lon)) continue;
    const point = project(item.lat, item.lon);
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    const key = `${Math.floor(point.x / cellSize)}:${Math.floor(point.y / cellSize)}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(item);
  }
  return [...buckets.values()].map(group => ({
    lat: group.reduce((sum, item) => sum + item.lat, 0) / group.length,
    lon: group.reduce((sum, item) => sum + item.lon, 0) / group.length,
    count: group.length,
    items: group,
  }));
}

export function clusterIcon(count, kind = 'train') {
  const size = count >= 50 ? 42 : count >= 10 ? 36 : 32;
  const label = count > 99 ? '99+' : String(count);
  return L.divIcon({
    className: `cluster-marker cluster-${kind}`,
    html: `<span class="cluster-pin cluster-${kind}" aria-hidden="true">${label}</span>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}
