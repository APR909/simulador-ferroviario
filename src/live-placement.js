// Use RadarDeTrenes fields the map previously ignored. The published
// latitude/longitude stay the observation. A snapped point is a projection
// onto OSM track, drawn only when snapState is snapped.

export const SHORT_SNAP_METERS = 50;
const TRACK_PATH_MATCH_METERS = 80;
const OSM_JOIN_METERS = 80;

export function placementDistanceMeters(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const p1 = lat1 * rad, p2 = lat2 * rad;
  const dp = (lat2 - lat1) * rad, dl = (lon2 - lon1) * rad;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function radarFixSource(value) {
  return value === 'gps' || value === 'feed' || value === 'synthetic' ? value : null;
}

export function radarSnapState(value) {
  return value === 'snapped' || value === 'unsnapped' || value === 'ambiguous' ? value : null;
}

/** Snapped drawing is allowed only for a real snap, never for a synthetic fix. */
export function canDrawRadarSnap(vehicle) {
  return vehicle?.snap_state === 'snapped'
    && vehicle.fix_source !== 'synthetic'
    && Number.isFinite(vehicle.snapped_latitude)
    && Number.isFinite(vehicle.snapped_longitude);
}

export function publishedPosition(vehicle) {
  if (!vehicle || !Number.isFinite(vehicle.latitude) || !Number.isFinite(vehicle.longitude)) return null;
  return { latitude: vehicle.latitude, longitude: vehicle.longitude };
}

export function displayPosition(vehicle) {
  if (canDrawRadarSnap(vehicle)) {
    return { latitude: vehicle.snapped_latitude, longitude: vehicle.snapped_longitude, projected: true };
  }
  const published = publishedPosition(vehicle);
  return published ? { ...published, projected: false } : null;
}

/** Interpolation is allowed for GPS fixes and for moving official Renfe fixes. */
export function canInterpolateObservation(vehicle) {
  return isGpsObservation(vehicle) || (vehicle?.source_provider === 'renfe' && vehicle.interpolable === true);
}

export function isGpsObservation(vehicle) {
  if (vehicle?.fix_source === 'gps') return true;
  if (vehicle?.fix_source === 'synthetic' || vehicle?.fix_source === 'feed') return false;
  return vehicle?.time_basis === 'vehicle';
}

/** Decode Radar trackPath: hundred-thousandths of a degree, newest first, back from the snapped point. */
export function decodeRadarTrackPath(lat, lon, trackPath) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Array.isArray(trackPath) || trackPath.length < 2 || trackPath.length % 2) return null;
  if (trackPath.length > 800) return null;
  const points = [[lat, lon]];
  let nextLat = lat, nextLon = lon;
  for (let i = 0; i < trackPath.length; i += 2) {
    const dLat = trackPath[i], dLon = trackPath[i + 1];
    if (!Number.isInteger(dLat) || !Number.isInteger(dLon) || Math.abs(dLat) > 200000 || Math.abs(dLon) > 200000) return null;
    nextLat += dLat / 1e5;
    nextLon += dLon / 1e5;
    if (nextLat < -90 || nextLat > 90 || nextLon < -180 || nextLon > 180) return null;
    points.push([nextLat, nextLon]);
  }
  return points.reverse();
}

export function polylineLengthMeters(points) {
  let total = 0;
  for (let i = 1; i < (points?.length || 0); i++) {
    total += placementDistanceMeters(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]);
  }
  return total;
}

function projectOnSegment(lat, lon, a, b) {
  const lat0 = (lat + a[0] + b[0]) / 3;
  const kx = 111320 * Math.cos(lat0 * Math.PI / 180), ky = 110540;
  const px = lon * kx, py = lat * ky;
  const x1 = a[1] * kx, y1 = a[0] * ky, x2 = b[1] * kx, y2 = b[0] * ky;
  const dx = x2 - x1, dy = y2 - y1, length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / length)) : 0;
  const point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  return { t, point, distance: placementDistanceMeters(lat, lon, point[0], point[1]) };
}

export function nearestPointOnPolyline(points, lat, lon) {
  if (!Array.isArray(points) || !points.length || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { point: null, distance: Infinity, along: 0, index: 0, t: 0 };
  }
  if (points.length === 1) {
    return { point: points[0], distance: placementDistanceMeters(lat, lon, points[0][0], points[0][1]), along: 0, index: 0, t: 0 };
  }
  let best = { point: points[0], distance: Infinity, along: 0, index: 0, t: 0 };
  let travelled = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const projected = projectOnSegment(lat, lon, a, b);
    const segment = placementDistanceMeters(a[0], a[1], b[0], b[1]);
    if (projected.distance < best.distance) {
      best = { point: projected.point, distance: projected.distance, along: travelled + projected.t * segment, index: i - 1, t: projected.t };
    }
    travelled += segment;
  }
  return best;
}

export function pointAtAlong(points, along) {
  if (!Array.isArray(points) || !points.length) return null;
  if (points.length === 1 || along <= 0) return points[0];
  let remaining = along;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const segment = placementDistanceMeters(a[0], a[1], b[0], b[1]);
    if (remaining <= segment || i === points.length - 1) {
      const t = segment ? Math.max(0, Math.min(1, remaining / segment)) : 0;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    remaining -= segment;
  }
  return points.at(-1);
}

function sliceAlong(points, fromAlong, toAlong) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const start = Math.min(fromAlong, toAlong), end = Math.max(fromAlong, toAlong);
  const sliced = [];
  const first = pointAtAlong(points, start);
  if (first) sliced.push(first);
  let travelled = 0;
  for (let i = 1; i < points.length; i++) {
    const segment = placementDistanceMeters(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]);
    const next = travelled + segment;
    if (next > start && travelled < end) sliced.push(points[i]);
    travelled = next;
  }
  const last = pointAtAlong(points, end);
  if (last && (sliced.length === 0 || sliced.at(-1)[0] !== last[0] || sliced.at(-1)[1] !== last[1])) sliced.push(last);
  if (fromAlong > toAlong) sliced.reverse();
  return sliced.length > 1 ? sliced : null;
}

function pathFitsEndpoints(points, from, to, maxMeters) {
  if (!points || points.length < 2 || !from || !to) return null;
  const start = nearestPointOnPolyline(points, from.latitude, from.longitude);
  const end = nearestPointOnPolyline(points, to.latitude, to.longitude);
  if (start.distance > maxMeters || end.distance > maxMeters) return null;
  if (Math.abs(end.along - start.along) < 1) return null;
  return sliceAlong(points, start.along, end.along);
}

function featurePoints(feature) {
  return Array.isArray(feature?.[6]) && feature[6].length > 1 ? feature[6] : null;
}

function featureNear(points, from, to, maxMeters) {
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const point of points) {
    if (!Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) continue;
    if (point[0] < minLat) minLat = point[0];
    if (point[0] > maxLat) maxLat = point[0];
    if (point[1] < minLon) minLon = point[1];
    if (point[1] > maxLon) maxLon = point[1];
  }
  if (!Number.isFinite(minLat)) return false;
  const padLat = maxMeters / 110540;
  const padLon = maxMeters / (111320 * Math.max(0.2, Math.cos(((from.latitude + to.latitude) / 2) * Math.PI / 180)));
  const near = (lat, lon) => lat >= minLat - padLat && lat <= maxLat + padLat && lon >= minLon - padLon && lon <= maxLon + padLon;
  return near(from.latitude, from.longitude) && near(to.latitude, to.longitude);
}

function osmFollowPath(features, from, to, maxMeters) {
  if (!Array.isArray(features) || !from || !to) return null;
  let best = null;
  for (const feature of features) {
    const group = feature?.[1];
    if (group !== 'highspeed' && group !== 'rail' && group !== 'narrow') continue;
    const points = featurePoints(feature);
    if (!points || !featureNear(points, from, to, maxMeters)) continue;
    const start = nearestPointOnPolyline(points, from.latitude, from.longitude);
    if (start.distance > maxMeters) continue;
    const end = nearestPointOnPolyline(points, to.latitude, to.longitude);
    if (end.distance > maxMeters) continue;
    const sliced = sliceAlong(points, start.along, end.along);
    if (!sliced) continue;
    const score = start.distance + end.distance;
    if (!best || score < best.score) best = { score, path: sliced };
  }
  if (best) return best.path;
  // Adjacent OSM fragments: join only when both ends stay on track and the gap is short.
  let fromBest = null, toBest = null;
  for (const feature of features) {
    const group = feature?.[1];
    if (group !== 'highspeed' && group !== 'rail' && group !== 'narrow') continue;
    const points = featurePoints(feature);
    if (!points || !featureNear(points, from, to, maxMeters)) continue;
    const start = nearestPointOnPolyline(points, from.latitude, from.longitude);
    const end = nearestPointOnPolyline(points, to.latitude, to.longitude);
    if (start.distance <= maxMeters && (!fromBest || start.distance < fromBest.distance)) fromBest = { points, ...start };
    if (end.distance <= maxMeters && (!toBest || end.distance < toBest.distance)) toBest = { points, ...end };
  }
  if (!fromBest || !toBest || fromBest.points === toBest.points) return null;
  const fromEnd = fromBest.along <= polylineLengthMeters(fromBest.points) / 2 ? fromBest.points[0] : fromBest.points.at(-1);
  const toEnd = toBest.along <= polylineLengthMeters(toBest.points) / 2 ? toBest.points[0] : toBest.points.at(-1);
  if (placementDistanceMeters(fromEnd[0], fromEnd[1], toEnd[0], toEnd[1]) > OSM_JOIN_METERS) return null;
  const first = sliceAlong(fromBest.points, fromBest.along, fromEnd === fromBest.points[0] ? 0 : polylineLengthMeters(fromBest.points));
  const second = sliceAlong(toBest.points, toEnd === toBest.points[0] ? 0 : polylineLengthMeters(toBest.points), toBest.along);
  if (!first || !second) return null;
  return first.concat(second.slice(1));
}

/** Prefer Radar trackPath, then the OSM extract. Never invent a path. */
export function motionTrackPath(previous, next, osmFeatures) {
  const from = displayPosition(previous), to = displayPosition(next);
  if (!from || !to) return null;
  if (canDrawRadarSnap(next) && Array.isArray(next.track_path)) {
    const decoded = decodeRadarTrackPath(next.snapped_latitude, next.snapped_longitude, next.track_path);
    const fitted = pathFitsEndpoints(decoded, from, to, TRACK_PATH_MATCH_METERS);
    if (fitted) return fitted;
  }
  return osmFollowPath(osmFeatures, from, to, SHORT_SNAP_METERS);
}

export function sampleTrackPath(path, fraction) {
  if (!Array.isArray(path) || path.length < 2) return null;
  const clamped = Math.min(1, Math.max(0, fraction));
  const point = pointAtAlong(path, polylineLengthMeters(path) * clamped);
  return point ? { latitude: point[0], longitude: point[1] } : null;
}

export function parseRadarPlacement(row, type) {
  const fix_source = radarFixSource(row?.fixSource);
  let snap_state = radarSnapState(row?.snapState);
  let snapped_latitude = null, snapped_longitude = null, bearing = null;
  const snapped = row?.snapped;
  if (snap_state === 'snapped' && snapped && Number.isFinite(snapped.lat) && Number.isFinite(snapped.lon)
      && snapped.lat >= -90 && snapped.lat <= 90 && snapped.lon >= -180 && snapped.lon <= 180) {
    snapped_latitude = snapped.lat;
    snapped_longitude = snapped.lon;
    if (Number.isFinite(snapped.bearing)) bearing = snapped.bearing;
  } else if (snap_state === 'snapped') {
    snap_state = 'unsnapped';
  }
  const track_path = Array.isArray(row?.trackPath) && row.trackPath.length <= 800 && row.trackPath.every(Number.isInteger)
    ? row.trackPath.slice() : null;
  const track_tail_m = Number.isInteger(row?.trackTailM) && row.trackTailM >= 0 && row.trackTailM <= 20000 ? row.trackTailM : null;
  const speed_kmh = Number.isFinite(row?.speedKmh) && row.speedKmh >= 0 && row.speedKmh <= 450 ? row.speedKmh : null;
  let time_basis = type === 'commuter' ? 'feed' : 'vehicle';
  if (fix_source === 'gps') time_basis = 'vehicle';
  else if (fix_source === 'feed') time_basis = 'feed';
  else if (fix_source === 'synthetic') time_basis = 'synthetic';
  return {
    fix_source, snap_state, snapped_latitude, snapped_longitude, bearing,
    track_path, track_tail_m, speed_kmh, time_basis,
  };
}
