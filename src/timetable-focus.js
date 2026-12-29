// Focus-mode helpers for Itinerarios. Track geometry comes from OSM when a
// connected corridor exists; otherwise the stop chord is used and labelled.
// A timetable or board estimate never becomes a GPS observation.

import { isTimetableBoardValueFresh } from './timetable.js?v=50';
import { stationNamesMatch } from './timetable-follow.js?v=50';
import { corridorFeatures, preferCorridorGroups } from './route-track.js?v=27';
import { t, basisLabel } from './i18n.js';
import { canDrawRadarSnap, decodeRadarTrackPath, displayPosition, isGpsObservation, canInterpolateObservation, nearestPointOnPolyline, SHORT_SNAP_METERS } from './live-placement.js?v=50';

const SNAP_STATION_METERS = 2500;
const SNAP_GPS_METERS = SHORT_SNAP_METERS;
const JOIN_METERS = 80;
const MAX_PATH_RATIO = 4;
const MAX_PATH_EXTRA_METERS = 8000;
const CORRIDOR_WIDTHS_METERS = [10000, 15000, 20000, 25000, 30000];
const COMMUTER_CORRIDOR_WIDTHS_METERS = [8000, 12000, 18000, 24000];

export function focusDistanceMeters(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const p1 = lat1 * rad, p2 = lat2 * rad;
  const dp = (lat2 - lat1) * rad, dl = (lon2 - lon1) * rad;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function focusToXY(lat, lon, lat0) {
  const kx = 111320 * Math.cos(lat0 * Math.PI / 180), ky = 110540;
  return [lon * kx, lat * ky];
}

function focusProjectOnSegment(lat, lon, a, b) {
  const lat0 = (lat + a[0] + b[0]) / 3;
  const p = focusToXY(lat, lon, lat0), p1 = focusToXY(a[0], a[1], lat0), p2 = focusToXY(b[0], b[1], lat0);
  const dx = p2[0] - p1[0], dy = p2[1] - p1[1], length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((p[0] - p1[0]) * dx + (p[1] - p1[1]) * dy) / length)) : 0;
  const point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  return { t, point, distance: focusDistanceMeters(lat, lon, point[0], point[1]) };
}

export function focusPolylineLength(points) {
  let total = 0;
  for (let i = 1; i < (points?.length || 0); i++) {
    const a = points[i - 1], b = points[i];
    if (!a || !b) continue;
    total += focusDistanceMeters(a[0], a[1], b[0], b[1]);
  }
  return total;
}

export function nearestFocusPointOnPath(points, lat, lon) {
  if (!Array.isArray(points) || points.length < 1 || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { point: null, distance: Infinity, along: 0, index: 0, t: 0 };
  }
  if (points.length === 1) {
    return { point: points[0], distance: focusDistanceMeters(lat, lon, points[0][0], points[0][1]), along: 0, index: 0, t: 0 };
  }
  let best = { point: points[0], distance: Infinity, along: 0, index: 0, t: 0 };
  let travelled = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const projected = focusProjectOnSegment(lat, lon, a, b);
    const segment = focusDistanceMeters(a[0], a[1], b[0], b[1]);
    if (projected.distance < best.distance) {
      best = { point: projected.point, distance: projected.distance, along: travelled + projected.t * segment, index: i - 1, t: projected.t };
    }
    travelled += segment;
  }
  return best;
}

export function focusPointAtAlong(points, along) {
  if (!Array.isArray(points) || !points.length) return null;
  if (points.length === 1 || along <= 0) return points[0];
  let remaining = along;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const segment = focusDistanceMeters(a[0], a[1], b[0], b[1]);
    if (remaining <= segment || i === points.length - 1) {
      const t = segment ? Math.max(0, Math.min(1, remaining / segment)) : 0;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    remaining -= segment;
  }
  return points.at(-1);
}

function nodeKey(point) {
  return `${point[0].toFixed(5)},${point[1].toFixed(5)}`;
}

// ~220 m cells. Gap joins look at 80 m; station snaps look at 2.5 km.
const INDEX_CELL_DEG = 0.002;

function cellCoord(value) {
  return Math.floor(value / INDEX_CELL_DEG);
}

function createNodeIndex() {
  return { cells: new Map() };
}

function indexAdd(index, key, point) {
  const cell = `${cellCoord(point[0])},${cellCoord(point[1])}`;
  if (!index.cells.has(cell)) index.cells.set(cell, []);
  index.cells.get(cell).push(key);
}

function indexQuery(graph, lat, lon, meters) {
  const padLat = meters / 110540 + INDEX_CELL_DEG;
  const padLon = meters / (111320 * Math.max(0.2, Math.cos(lat * Math.PI / 180))) + INDEX_CELL_DEG;
  const y0 = cellCoord(lat - padLat), y1 = cellCoord(lat + padLat);
  const x0 = cellCoord(lon - padLon), x1 = cellCoord(lon + padLon);
  const keys = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const bucket = graph.index.cells.get(`${y},${x}`);
      if (bucket) keys.push(...bucket);
    }
  }
  return keys;
}

function addEdge(graph, a, b) {
  if (!a || !b) return;
  const ka = nodeKey(a), kb = nodeKey(b);
  if (ka === kb) return;
  if (!graph.nodes.has(ka)) {
    graph.nodes.set(ka, a);
    indexAdd(graph.index, ka, a);
  }
  if (!graph.nodes.has(kb)) {
    graph.nodes.set(kb, b);
    indexAdd(graph.index, kb, b);
  }
  const meters = focusDistanceMeters(a[0], a[1], b[0], b[1]);
  if (!graph.edges.has(ka)) graph.edges.set(ka, []);
  if (!graph.edges.has(kb)) graph.edges.set(kb, []);
  graph.edges.get(ka).push({ to: kb, meters });
  graph.edges.get(kb).push({ to: ka, meters });
  graph.components = null;
}

function bridgeCorridorGaps(graph, endpoints) {
  const seen = new Set();
  for (const endpoint of endpoints) {
    if (!endpoint) continue;
    const endpointKey = nodeKey(endpoint);
    if (seen.has(endpointKey)) continue;
    seen.add(endpointKey);
    // Only nearby nodes can close an 80 m OSM gap. Scanning the whole
    // corridor made long lines freeze the page for tens of seconds.
    for (const key of indexQuery(graph, endpoint[0], endpoint[1], JOIN_METERS)) {
      if (key === endpointKey) continue;
      const point = graph.nodes.get(key);
      const meters = focusDistanceMeters(endpoint[0], endpoint[1], point[0], point[1]);
      if (meters > 0 && meters <= JOIN_METERS && !hasTrackEdge(graph, endpointKey, key)) addEdge(graph, endpoint, point);
    }
  }
}

function hasTrackEdge(graph, fromKey, toKey) {
  return (graph.edges.get(fromKey) || []).some(edge => edge.to === toKey);
}

function createTrackGraph() {
  return { nodes: new Map(), edges: new Map(), index: createNodeIndex(), components: null };
}

function appendTrackFeatures(graph, features, endpoints) {
  for (const feature of features || []) {
    const line = feature?.[6];
    if (!Array.isArray(line) || line.length < 2) continue;
    for (let i = 1; i < line.length; i++) addEdge(graph, line[i - 1], line[i]);
    endpoints.push(line[0], line.at(-1));
  }
}

function buildTrackGraph(features) {
  const graph = createTrackGraph();
  const endpoints = [];
  appendTrackFeatures(graph, features, endpoints);
  // OSM ways often stop short of the next way. Bridge those small gaps so the
  // corridor stays one path instead of leaving floating fragments.
  bridgeCorridorGaps(graph, endpoints);
  return graph;
}

function nearestGraphNode(graph, lat, lon, maxMeters) {
  let best = null, bestDistance = maxMeters;
  for (const key of indexQuery(graph, lat, lon, maxMeters)) {
    const point = graph.nodes.get(key);
    const distance = focusDistanceMeters(lat, lon, point[0], point[1]);
    if (distance <= bestDistance) {
      best = key;
      bestDistance = distance;
    }
  }
  return best;
}

function graphComponents(graph) {
  if (graph.components) return graph.components;
  const parent = new Map();
  const find = key => {
    let current = key;
    while (parent.get(current) !== current) {
      const next = parent.get(current);
      parent.set(current, parent.get(next) ?? next);
      current = parent.get(current);
    }
    return current;
  };
  for (const key of graph.nodes.keys()) parent.set(key, key);
  for (const [from, edges] of graph.edges) {
    for (const edge of edges || []) {
      const left = find(from), right = find(edge.to);
      if (left !== right) parent.set(left, right);
    }
  }
  graph.components = { find };
  return graph.components;
}

function heapPush(heap, item) {
  heap.push(item);
  let index = heap.length - 1;
  while (index > 0) {
    const parent = (index - 1) >> 1;
    if (heap[parent][0] <= heap[index][0]) break;
    [heap[parent], heap[index]] = [heap[index], heap[parent]];
    index = parent;
  }
}

function heapPop(heap) {
  const first = heap[0];
  const last = heap.pop();
  if (!heap.length) return first;
  heap[0] = last;
  let index = 0;
  while (true) {
    const left = index * 2 + 1, right = left + 1;
    let smallest = index;
    if (left < heap.length && heap[left][0] < heap[smallest][0]) smallest = left;
    if (right < heap.length && heap[right][0] < heap[smallest][0]) smallest = right;
    if (smallest === index) break;
    [heap[smallest], heap[index]] = [heap[index], heap[smallest]];
    index = smallest;
  }
  return first;
}

function shortestTrackPath(graph, startKey, endKey) {
  if (!startKey || !endKey || !graph.nodes.has(startKey) || !graph.nodes.has(endKey)) return null;
  if (startKey === endKey) return [graph.nodes.get(startKey)];
  const dist = new Map([[startKey, 0]]);
  const prev = new Map();
  const heap = [[0, startKey]];
  while (heap.length) {
    const [best, current] = heapPop(heap);
    if (best !== dist.get(current)) continue;
    if (current === endKey) break;
    for (const edge of graph.edges.get(current) || []) {
      const next = best + edge.meters;
      if (next < (dist.get(edge.to) ?? Infinity)) {
        dist.set(edge.to, next);
        prev.set(edge.to, current);
        heapPush(heap, [next, edge.to]);
      }
    }
  }
  if (!prev.has(endKey) && startKey !== endKey) return null;
  const keys = [endKey];
  while (keys[0] !== startKey) {
    const parent = prev.get(keys[0]);
    if (!parent) return null;
    keys.unshift(parent);
  }
  return keys.map(key => graph.nodes.get(key));
}

function appendPath(target, extra) {
  for (const point of extra || []) {
    const last = target.at(-1);
    if (last && last[0] === point[0] && last[1] === point[1]) continue;
    target.push(point);
  }
}

function chordFallback(from, to) {
  return { points: [from, to], source: 'chord' };
}

function segmentTrackPath(from, to, graph) {
  const chord = focusDistanceMeters(from[0], from[1], to[0], to[1]);
  const start = nearestGraphNode(graph, from[0], from[1], SNAP_STATION_METERS);
  const end = nearestGraphNode(graph, to[0], to[1], SNAP_STATION_METERS);
  const path = shortestTrackPath(graph, start, end);
  if (!path || path.length < 2) return chordFallback(from, to);
  const length = focusPolylineLength(path);
  if (length > chord * MAX_PATH_RATIO + MAX_PATH_EXTRA_METERS) return chordFallback(from, to);
  const points = [];
  appendPath(points, [from]);
  appendPath(points, path);
  appendPath(points, [to]);
  return { points, source: 'osm' };
}

function corridorWidths(kind) {
  return kind === 'commuter' || kind === 'Cercanías' ? COMMUTER_CORRIDOR_WIDTHS_METERS : CORRIDOR_WIDTHS_METERS;
}

/** OSM ways the focus stitcher may use, already limited to the widest corridor. */
export function focusCorridorFeatures(stops, features, { kind = '' } = {}) {
  const points = (stops || []).filter(point => Array.isArray(point) && point.every(Number.isFinite));
  if (points.length < 2) return [];
  const groups = preferCorridorGroups(points, kind);
  if (!groups.length) return [];
  return corridorFeatures(features || [], points, { groups, maxMeters: corridorWidths(kind).at(-1) });
}

function stopsConnectOnGraph(stops, graph) {
  if (!graph.nodes.size) return false;
  const { find } = graphComponents(graph);
  for (let i = 1; i < stops.length; i++) {
    const start = nearestGraphNode(graph, stops[i - 1][0], stops[i - 1][1], SNAP_STATION_METERS);
    const end = nearestGraphNode(graph, stops[i][0], stops[i][1], SNAP_STATION_METERS);
    if (!start || !end || find(start) !== find(end)) return false;
  }
  return true;
}

function nearbyCorridorGraph(stops, features, kind) {
  const groups = preferCorridorGroups(stops, kind);
  const graph = createTrackGraph();
  if (!groups.length) return graph;
  const seen = new Set();
  const endpoints = [];
  // A straight station chord can sit far from the real railway. Widen the
  // corridor until consecutive stops connect, adding only the new OSM ways
  // instead of rebuilding the graph from scratch at every width.
  for (const maxMeters of corridorWidths(kind)) {
    const nearby = corridorFeatures(features || [], stops, { groups, maxMeters });
    const fresh = [];
    for (const feature of nearby) {
      if (seen.has(feature)) continue;
      seen.add(feature);
      fresh.push(feature);
    }
    appendTrackFeatures(graph, fresh, endpoints);
    bridgeCorridorGaps(graph, endpoints);
    if (stopsConnectOnGraph(stops, graph)) break;
  }
  return graph;
}

/** Stitch OSM ways between consecutive stops. Gaps fall back to the chord. */
export function buildFocusTrackPath(stops, features, { kind = '' } = {}) {
  const points = (stops || []).filter(point => Array.isArray(point) && point.every(Number.isFinite));
  if (points.length < 2) {
    return { points, source: 'none', segments: [], stopAlong: [], length: 0 };
  }
  const graph = nearbyCorridorGraph(points, features, kind);
  const path = [];
  const segments = [];
  for (let i = 1; i < points.length; i++) {
    const built = graph.nodes.size ? segmentTrackPath(points[i - 1], points[i], graph) : chordFallback(points[i - 1], points[i]);
    const start = path.length ? path.length - 1 : 0;
    appendPath(path, built.points);
    segments.push({ fromIndex: i - 1, toIndex: i, source: built.source, start, end: path.length - 1 });
  }
  const stopAlong = points.map(stop => nearestFocusPointOnPath(path, stop[0], stop[1]).along);
  const osmCount = segments.filter(segment => segment.source === 'osm').length;
  const source = osmCount === segments.length ? 'osm' : osmCount ? 'mixed' : 'chord';
  return { points: path, source, segments, stopAlong, length: focusPolylineLength(path) };
}

/** One drawable route: the stitched OSM path, never leftover corridor fragments. */
export function focusRouteLatLngs(path) {
  if (!path || path.source === 'chord' || path.source === 'none' || !Array.isArray(path.points) || path.points.length < 2) return [];
  return [path.points];
}

export function focusPathSourceLabel(path) {
  if (path?.source === 'osm') return t('focus.pathOsm');
  if (path?.source === 'mixed') return t('focus.pathMixed');
  if (path?.source === 'chord') return t('focus.pathChord');
  return t('focus.pathNone');
}

function liveBoardValue(boardValues, index, kind, now) {
  const value = boardValues?.get?.(`${index}:${kind}`);
  return isTimetableBoardValueFresh(value, now) ? value : null;
}

export function focusJourneyStops(journey, boardValues, now = Date.now()) {
  if (!journey?.pattern?.visits?.length || !Number.isFinite(journey.serviceStart)) return [];
  return journey.pattern.visits.map((visit, index) => {
    const plannedArrival = journey.serviceStart + visit.arrival * 1000;
    const plannedDeparture = journey.serviceStart + visit.departure * 1000;
    const liveArrival = liveBoardValue(boardValues, index, 'arrivals', now);
    const liveDeparture = liveBoardValue(boardValues, index, 'departures', now);
    return {
      index,
      name: visit.station?.name || t('focus.stopN', { n: index + 1 }),
      code: visit.station?.code || '',
      latitude: visit.station?.latitude,
      longitude: visit.station?.longitude,
      plannedArrival,
      plannedDeparture,
      arrival: liveArrival ? liveArrival.time : plannedArrival,
      departure: liveDeparture ? liveDeparture.time : plannedDeparture,
      arrivalBasis: liveArrival ? liveArrival.kind : 'programada',
      departureBasis: liveDeparture ? liveDeparture.kind : 'programada',
    };
  });
}

export function focusLineStops(line) {
  const visits = line?.spine?.visits || [];
  return visits.map((visit, index) => ({
    index,
    name: visit.station?.name || t('focus.stopN', { n: index + 1 }),
    code: visit.station?.code || '',
    latitude: visit.station?.latitude,
    longitude: visit.station?.longitude,
    plannedArrival: null,
    plannedDeparture: null,
    arrival: null,
    departure: null,
    arrivalBasis: 'programada',
    departureBasis: 'programada',
    segmentSeconds: index < visits.length - 1 ? Math.max(0, visits[index + 1].arrival - visit.departure) : null,
  }));
}

export function formatFocusMinutes(ms) {
  if (!Number.isFinite(ms)) return '—';
  if (ms < 0) return t('focus.past');
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return '<1 min';
  return `${minutes} min`;
}

export function focusSegmentLabel(fromStop, toStop) {
  if (Number.isFinite(fromStop?.segmentSeconds)) return formatFocusMinutes(fromStop.segmentSeconds * 1000);
  if (!fromStop || !toStop) return '—';
  const start = Number.isFinite(fromStop.departure) ? fromStop.departure : fromStop.arrival;
  const end = Number.isFinite(toStop.arrival) ? toStop.arrival : toStop.departure;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '—';
  return formatFocusMinutes(end - start);
}

export function focusSegmentBasis(fromStop, toStop) {
  const bases = [fromStop?.departureBasis, toStop?.arrivalBasis].filter(Boolean);
  if (bases.includes('real') || bases.includes('estimada')) return bases.includes('estimada') ? 'estimada' : 'real';
  return 'programada';
}

/** Progress uses board times when they are fresh; otherwise the published plan.
 * Neither source proves that the train is physically between those stops. */
export function estimateFocusProgress(stops, now = Date.now()) {
  if (!Array.isArray(stops) || !stops.length || !Number.isFinite(now)) {
    return { status: 'unknown', fromIndex: 0, toIndex: 0, fraction: 0, nextIndex: 0, remainingMs: null, dwell: false };
  }
  const first = stops[0], last = stops.at(-1);
  if (!Number.isFinite(first.departure) || !Number.isFinite(last.arrival)) {
    return { status: 'unknown', fromIndex: 0, toIndex: Math.min(1, stops.length - 1), fraction: 0, nextIndex: 0, remainingMs: null, dwell: false };
  }
  if (now < first.departure) {
    return { status: 'before', fromIndex: 0, toIndex: 0, fraction: 0, nextIndex: 0, remainingMs: first.departure - now, dwell: true };
  }
  if (now >= last.arrival) {
    return { status: 'after', fromIndex: stops.length - 1, toIndex: stops.length - 1, fraction: 1, nextIndex: stops.length - 1, remainingMs: 0, dwell: true };
  }
  for (let i = 0; i < stops.length; i++) {
    const stop = stops[i];
    const arrival = Number.isFinite(stop.arrival) ? stop.arrival : stop.departure;
    const departure = Number.isFinite(stop.departure) ? stop.departure : stop.arrival;
    if (now >= arrival && now < departure && i < stops.length - 1) {
      return { status: 'dwell', fromIndex: i, toIndex: i, fraction: 0, nextIndex: i + 1, remainingMs: departure - now, dwell: true };
    }
    const next = stops[i + 1];
    if (!next) break;
    const leave = Number.isFinite(stop.departure) ? stop.departure : stop.arrival;
    const arrive = Number.isFinite(next.arrival) ? next.arrival : next.departure;
    if (now >= leave && now < arrive) {
      const span = Math.max(1, arrive - leave);
      return {
        status: 'enroute',
        fromIndex: i,
        toIndex: i + 1,
        fraction: Math.max(0, Math.min(1, (now - leave) / span)),
        nextIndex: i + 1,
        remainingMs: arrive - now,
        dwell: false,
      };
    }
  }
  return { status: 'enroute', fromIndex: stops.length - 2, toIndex: stops.length - 1, fraction: 1, nextIndex: stops.length - 1, remainingMs: 0, dwell: false };
}

const FOCUS_MOTION_MAX_DURATION_MS = 30000;
const FOCUS_MOTION_MAX_GAP_SECONDS = 90;
const FOCUS_MOTION_MAX_SPEED_MPS = 120;
const FOCUS_MOTION_NOISE_METERS = 120;
const FOCUS_MOTION_MAX_PATH_RATIO = 4;
const FOCUS_MOTION_MAX_PATH_EXTRA_METERS = 800;

function sameFocusTrip(previous, next) {
  if (previous.trip_id && next.trip_id && previous.trip_id !== next.trip_id) return false;
  if (previous.origin_code && next.origin_code && previous.origin_code !== next.origin_code) return false;
  if (previous.destination_code && next.destination_code && previous.destination_code !== next.destination_code) return false;
  return true;
}

function focusGpsPair(vehicle) {
  const shown = displayPosition(vehicle);
  return shown ? [shown.latitude, shown.longitude] : null;
}

function focusObservedGps(vehicle) {
  return vehicle && Number.isFinite(vehicle.latitude) && Number.isFinite(vehicle.longitude)
    ? [vehicle.latitude, vehicle.longitude] : null;
}

/** Visual motion between two already received GPS fixes. Never extrapolates
 * past the latest observation. When both fixes sit near the drawn track, the
 * estimate follows that track instead of cutting the chord. */
export function makeFocusGpsMotion({ previous, next, path, fromPoint, monotonicNow } = {}) {
  if (!previous || !next || !canInterpolateObservation(previous) || !canInterpolateObservation(next) || !sameFocusTrip(previous, next)) return null;
  const seconds = next.observed_at - previous.observed_at;
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > FOCUS_MOTION_MAX_GAP_SECONDS || !Number.isFinite(monotonicNow)) return null;
  const prevGps = focusGpsPair(previous), nextGps = focusGpsPair(next);
  if (!prevGps || !nextGps) return null;
  if (prevGps[0] === nextGps[0] && prevGps[1] === nextGps[1]) return null;
  const gpsDistance = focusDistanceMeters(prevGps[0], prevGps[1], nextGps[0], nextGps[1]);
  const limit = FOCUS_MOTION_NOISE_METERS + FOCUS_MOTION_MAX_SPEED_MPS * seconds;
  if (!Number.isFinite(gpsDistance) || gpsDistance > limit) return null;
  const start = Array.isArray(fromPoint) && fromPoint.every(Number.isFinite) ? fromPoint : prevGps;
  const visibleDistance = focusDistanceMeters(start[0], start[1], nextGps[0], nextGps[1]);
  if (!Number.isFinite(visibleDistance) || visibleDistance > limit) return null;
  const duration = Math.max(1000, Math.min(FOCUS_MOTION_MAX_DURATION_MS, seconds * 1000));
  const radarPath = canDrawRadarSnap(next) && Array.isArray(next.track_path)
    ? decodeRadarTrackPath(next.snapped_latitude, next.snapped_longitude, next.track_path) : null;
  if (radarPath?.length > 1) {
    const fromRadar = nearestPointOnPolyline(radarPath, start[0], start[1]);
    const toRadar = nearestPointOnPolyline(radarPath, nextGps[0], nextGps[1]);
    if (fromRadar.distance <= 80 && toRadar.distance <= 80) {
      const pathDistance = Math.abs(toRadar.along - fromRadar.along);
      if (pathDistance > 0 && pathDistance <= limit && pathDistance <= gpsDistance * FOCUS_MOTION_MAX_PATH_RATIO + FOCUS_MOTION_MAX_PATH_EXTRA_METERS) {
        return {
          kind: 'path',
          pathPoints: radarPath,
          fromAlong: fromRadar.along,
          toAlong: toRadar.along,
          from: start,
          to: toRadar.point,
          startedAt: monotonicNow,
          duration,
        };
      }
    }
  }
  const canSnap = Boolean(path?.points?.length && path.source !== 'none');
  if (canSnap) {
    const fromSnap = nearestFocusPointOnPath(path.points, start[0], start[1]);
    const toSnap = nearestFocusPointOnPath(path.points, nextGps[0], nextGps[1]);
    const prevSnap = nearestFocusPointOnPath(path.points, prevGps[0], prevGps[1]);
    const snapped = fromSnap.distance <= SNAP_GPS_METERS && toSnap.distance <= SNAP_GPS_METERS && prevSnap.distance <= SNAP_GPS_METERS;
    if (snapped) {
      const pathDistance = Math.abs(toSnap.along - fromSnap.along);
      if (pathDistance > 0 && pathDistance <= limit && pathDistance <= gpsDistance * FOCUS_MOTION_MAX_PATH_RATIO + FOCUS_MOTION_MAX_PATH_EXTRA_METERS) {
        return {
          kind: 'path',
          pathPoints: path.points,
          fromAlong: fromSnap.along,
          toAlong: toSnap.along,
          from: start,
          to: toSnap.point,
          startedAt: monotonicNow,
          duration,
        };
      }
      return null;
    }
  }
  return {
    kind: 'gps',
    from: start,
    to: nextGps,
    startedAt: monotonicNow,
    duration,
  };
}

export function sampleFocusGpsMotion(segment, monotonicNow) {
  if (!segment || !Number.isFinite(monotonicNow) || !Number.isFinite(segment.startedAt) || !Number.isFinite(segment.duration) || segment.duration <= 0) return null;
  const fraction = Math.min(1, Math.max(0, (monotonicNow - segment.startedAt) / segment.duration));
  if (segment.kind === 'path') {
    const along = segment.fromAlong + (segment.toAlong - segment.fromAlong) * fraction;
    const point = focusPointAtAlong(segment.pathPoints, along);
    return point ? { point, fraction, estimated: fraction < 1 } : null;
  }
  if (!Array.isArray(segment.from) || !Array.isArray(segment.to)) return null;
  return {
    point: [
      segment.from[0] + (segment.to[0] - segment.from[0]) * fraction,
      segment.from[1] + (segment.to[1] - segment.from[1]) * fraction,
    ],
    fraction,
    estimated: fraction < 1,
  };
}

export function locateFocusTrain({ path, stops, progress, vehicle } = {}) {
  const published = focusObservedGps(vehicle);
  const gps = published;
  if (vehicle?.fix_source === 'synthetic' && published) {
    return {
      point: published,
      gps: published,
      basis: 'synthetic',
      snapped: false,
      snapMeters: Infinity,
      sourceLabel: t('focus.synthetic'),
    };
  }
  if (canDrawRadarSnap(vehicle)) {
    const point = [vehicle.snapped_latitude, vehicle.snapped_longitude];
    return {
      point,
      gps: published,
      basis: isGpsObservation(vehicle) ? 'gps' : 'feed',
      snapped: true,
      snapMeters: published ? focusDistanceMeters(published[0], published[1], point[0], point[1]) : 0,
      sourceLabel: t('focus.radarSnapped'),
    };
  }
  if (gps && path?.points?.length) {
    const snapped = nearestFocusPointOnPath(path.points, gps[0], gps[1]);
    const onTrack = snapped.distance <= SNAP_GPS_METERS && path.source !== 'none';
    return {
      point: onTrack ? snapped.point : gps,
      gps,
      basis: isGpsObservation(vehicle) ? 'gps' : (vehicle?.time_basis === 'feed' ? 'feed' : 'gps'),
      snapped: onTrack,
      snapMeters: snapped.distance,
      sourceLabel: onTrack
        ? t(isGpsObservation(vehicle) ? 'focus.gpsSnapped' : 'focus.feedSnapped', { path: focusPathSourceLabel(path) })
        : t(isGpsObservation(vehicle) ? 'focus.gpsOff' : vehicle.source_provider === 'renfe' ? 'focus.feedOffRenfe' : 'focus.feedOff'),
    };
  }
  if (gps) {
    return {
      point: gps,
      gps,
      basis: isGpsObservation(vehicle) ? 'gps' : (vehicle?.fix_source === 'feed' || vehicle?.time_basis === 'feed' ? 'feed' : 'gps'),
      snapped: false,
      snapMeters: Infinity,
      sourceLabel: t(isGpsObservation(vehicle) ? 'focus.gps' : vehicle.source_provider === 'renfe' ? 'focus.feedRenfe' : 'focus.feed'),
    };
  }
  if (!path?.points?.length || !progress || progress.status === 'unknown') {
    return { point: null, gps: null, basis: 'none', snapped: false, snapMeters: Infinity, sourceLabel: t('focus.noPosition') };
  }
  const fromAlong = path.stopAlong?.[progress.fromIndex] ?? 0;
  const toAlong = path.stopAlong?.[progress.toIndex] ?? path.length;
  const along = progress.dwell ? fromAlong : fromAlong + (toAlong - fromAlong) * progress.fraction;
  const estimated = progress.status === 'before' ? path.points[0] : progress.status === 'after' ? path.points.at(-1) : focusPointAtAlong(path.points, along);
  const usedBoard = (stops || []).some(stop => stop.arrivalBasis !== 'programada' || stop.departureBasis !== 'programada');
  return {
    point: estimated,
    gps: null,
    basis: usedBoard ? 'tablon' : 'horario',
    snapped: true,
    snapMeters: 0,
    sourceLabel: usedBoard
      ? t('focus.estBoard', { path: focusPathSourceLabel(path) })
      : t('focus.estPlan', { path: focusPathSourceLabel(path) }),
  };
}

export function focusNextStopSummary({ stops, progress, vehicle, now = Date.now() } = {}) {
  if (vehicle?.next_station && !stops?.length) {
    return {
      name: vehicle.next_station,
      index: -1,
      remainingMs: null,
      basis: 'publicada',
      observed: true,
      label: t('focus.nextPublished', { station: vehicle.next_station }),
    };
  }
  if (vehicle && !stops?.length) {
    return { name: '', index: -1, remainingMs: null, basis: '', observed: true, label: t('focus.noStopsTrain') };
  }
  if (vehicle?.next_station && stops?.length) {
    const index = stops.findIndex(stop => stationNamesMatch(stop.name, vehicle.next_station));
    if (index >= 0) {
      const stop = stops[index];
      const remaining = Number.isFinite(stop.arrival) ? stop.arrival - now : null;
      const basis = stop.arrivalBasis || 'programada';
      return {
        name: stop.name,
        index,
        remainingMs: remaining,
        basis,
        observed: true,
        label: Number.isFinite(remaining) && remaining >= 0
          ? t('focus.nextEta', { station: stop.name, eta: formatFocusMinutes(remaining), basis: basisLabel(basis) })
          : Number.isFinite(remaining)
            ? t('focus.nextPast', { station: stop.name, basis: basisLabel(basis) })
            : t('focus.nextPublished', { station: stop.name }),
      };
    }
    return {
      name: vehicle.next_station,
      index: -1,
      remainingMs: null,
      basis: 'publicada',
      observed: true,
      label: t('focus.nextPublished', { station: vehicle.next_station }),
    };
  }
  if (!progress || progress.status === 'unknown' || !stops?.length) {
    return { name: '', index: -1, remainingMs: null, basis: '', observed: false, label: t('focus.lineOnly') };
  }
  if (progress.status === 'after') {
    return { name: stops.at(-1).name, index: stops.length - 1, remainingMs: 0, basis: stops.at(-1).arrivalBasis, observed: false, label: t('focus.arrived', { basis: basisLabel(stops.at(-1).arrivalBasis), station: stops.at(-1).name }) };
  }
  const next = stops[progress.nextIndex] || stops[0];
  const remaining = progress.remainingMs;
  const prefix = progress.status === 'before' ? t('focus.prefixDepart') : progress.status === 'dwell' ? t('focus.prefixNext') : t('focus.prefixUpcoming');
  const target = progress.status === 'dwell' ? next : (progress.status === 'before' ? stops[0] : next);
  return {
    name: target.name,
    index: target.index,
    remainingMs: remaining,
    basis: target.arrivalBasis || 'programada',
    observed: false,
    label: t('focus.progress', { prefix, station: target.name, eta: formatFocusMinutes(remaining), basis: basisLabel(target.arrivalBasis || 'programada') }),
  };
}

export function focusCanEnter({ lineId = '', journey = null, liveId = null } = {}) {
  return Boolean(lineId || journey || liveId);
}
