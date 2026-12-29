// Official Renfe GTFS-RT positions and trip updates, compacted for the browser.
// The join with the static timetable happens in the browser to keep CPU low.
import { stamp, isRecent } from './cancellations.js';

export const RT_CACHE_SECONDS = 15;
export const RT_STALE_LIMIT_SECONDS = 600;
export const RT_ATTRIBUTION = 'Origen de los datos: Renfe Operadora';
export const RT_FEEDS = {
  cercanias: {
    positions: 'https://gtfsrt.renfe.com/vehicle_positions.json',
    updates: 'https://gtfsrt.renfe.com/trip_updates.json',
    dataset: 'https://data.renfe.com/dataset/ubicacion-vehiculos',
  },
  larga_distancia: {
    positions: 'https://gtfsrt.renfe.com/vehicle_positions_LD.json',
    updates: 'https://gtfsrt.renfe.com/trip_updates_LD.json',
    dataset: 'https://data.renfe.com/dataset/posicion-vehiculos-av-ld-md',
    clockFix: true,
  },
};
const MAX_RT_ENTITIES = 20000;
const MAX_RT_BYTES = 8_000_000;
const rtMadrid = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Madrid', timeZoneName: 'shortOffset', hour: 'numeric', hourCycle: 'h23' });

const str = value => (typeof value === 'string' ? value.trim().slice(0, 100) : '');
const num = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);

function rtEnvelope(payload) {
  const header = stamp(payload?.header?.timestamp);
  const entities = payload?.entity ?? [];
  if (!header || !Array.isArray(entities) || entities.length > MAX_RT_ENTITIES) throw new Error('Feed GTFS-RT no válido');
  return { header, entities };
}

function madridOffsetSeconds(seconds) {
  const label = rtMadrid.formatToParts(new Date(seconds * 1000)).find(part => part.type === 'timeZoneName')?.value || '';
  const match = label.match(/^GMT\+(\d)$/);
  return match ? Number(match[1]) * 3600 : 0;
}

/** Renfe's AV/LD/MD positions header runs exactly one Madrid UTC offset behind
 * the file's own Last-Modified. Correct it only when both sources agree. */
export function rtClockCorrection(header, lastModified) {
  if (!Number.isFinite(lastModified)) return 0;
  const offset = madridOffsetSeconds(lastModified);
  return offset && Math.abs(lastModified - header - offset) <= 10 ? offset : 0;
}

/** Row: [id, tripIds, lat, lon, observedAt|null, status, stopId, label]. */
export function parseRtPositions(payload, lastModified = NaN, clockFix = false) {
  const { header, entities } = rtEnvelope(payload);
  const correction = clockFix ? rtClockCorrection(header, lastModified) : 0;
  const byId = new Map(), ambiguous = new Set();
  for (const entity of entities) {
    const vehicle = entity?.vehicle, position = vehicle?.position;
    const lat = num(position?.latitude), lon = num(position?.longitude);
    if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const id = str(vehicle.vehicle?.id) || str(entity.id);
    if (!id) continue;
    let observed = null;
    if (vehicle.timestamp != null) {
      observed = stamp(vehicle.timestamp);
      if (observed === null) continue;
      observed += correction;
    }
    const trip = str(vehicle.trip?.tripId), stop = str(vehicle.stopId);
    const row = [id, trip ? [trip] : [], lat, lon, observed, str(vehicle.currentStatus), stop, str(vehicle.vehicle?.label)];
    const previous = byId.get(id);
    if (!previous || (observed ?? 0) > (previous[4] ?? 0)) { byId.set(id, row); ambiguous.delete(id); continue; }
    if ((observed ?? 0) < (previous[4] ?? 0)) continue;
    if (previous[2] !== lat || previous[3] !== lon) { ambiguous.add(id); continue; }
    if (trip && !previous[1].includes(trip)) previous[1].push(trip);
    if (!previous[6] && stop) { previous[6] = stop; previous[5] = row[5]; }
  }
  for (const id of ambiguous) byId.delete(id);
  return { header_timestamp: header + correction, clock_correction: correction, ambiguous: ambiguous.size, rows: [...byId.values()] };
}

/** Row: [tripId, startDate, startTime, canceled, delay|null, [[stopId, time|null, delay|null, skipped]]]. */
export function parseRtUpdates(payload) {
  const { header, entities } = rtEnvelope(payload);
  const rows = [];
  for (const entity of entities) {
    const update = entity?.tripUpdate, trip = update?.trip, id = str(trip?.tripId);
    if (!id) continue;
    const stops = [];
    for (const stop of Array.isArray(update.stopTimeUpdate) ? update.stopTimeUpdate.slice(0, 300) : []) {
      const code = str(stop?.stopId);
      if (!code) continue;
      const event = stop.arrival || stop.departure;
      stops.push([code, stamp(event?.time), num(event?.delay), stop.scheduleRelationship === 'SKIPPED' ? 1 : 0]);
    }
    rows.push([id, str(trip.startDate), str(trip.startTime), trip.scheduleRelationship === 'CANCELED' ? 1 : 0, num(update.delay), stops]);
  }
  return { header_timestamp: header, rows };
}

export function createRtCache() {
  const entries = new Map();

  async function load(url, parse, fetchImpl, clock, userAgent) {
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/json', 'User-Agent': userAgent },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    if (text.length > MAX_RT_BYTES) throw new Error('Respuesta demasiado grande');
    const lastModified = Date.parse(response.headers?.get?.('last-modified') || '') / 1000;
    const parsed = parse(JSON.parse(text), lastModified);
    return { ...parsed, fetched_at: Math.trunc(clock()), json: JSON.stringify(parsed.rows) };
  }

  async function refresh(url, parse, fetchImpl, clock, userAgent) {
    const entry = entries.get(url) || { attempt: -Infinity, good: null, failed: false };
    entries.set(url, entry);
    const now = clock();
    if (now - entry.attempt >= RT_CACHE_SECONDS || now < entry.attempt) {
      // Workers must not await another request's I/O, so a cold concurrent
      // request fetches on its own and a warm one reuses the cached rows.
      if (entry.good) entry.attempt = now;
      try {
        entry.good = await load(url, parse, fetchImpl, clock, userAgent);
        entry.failed = false;
      } catch (_) {
        entry.failed = true;
      }
      entry.attempt = now;
    }
    const good = entry.good;
    if (!good || (entry.failed && clock() - good.fetched_at > RT_STALE_LIMIT_SECONDS)) {
      return '{"status":"error","stale":false,"rows":[]}';
    }
    const stale = entry.failed || !isRecent(good.header_timestamp, clock());
    const { json, rows, ...meta } = good;
    const head = JSON.stringify({ ...meta, status: stale ? 'stale' : 'fresh', stale });
    return `${head.slice(0, -1)},"rows":${json}}`;
  }

  /** Serialized JSON; cached rows are spliced in without re-encoding. */
  async function snapshot(fetchImpl, clock, userAgent, kinds = ['positions', 'updates']) {
    const parts = await Promise.all(Object.entries(RT_FEEDS).map(async ([key, feed]) => {
      const sections = await Promise.all(kinds.map(async kind => {
        const parse = kind === 'positions' ? (p, m) => parseRtPositions(p, m, feed.clockFix) : parseRtUpdates;
        return `"${kind}":${await refresh(feed[kind], parse, fetchImpl, clock, userAgent)}`;
      }));
      return `"${key}":{"dataset":"${feed.dataset}",${sections.join(',')}}`;
    }));
    const head = JSON.stringify({ generated_at: Math.trunc(clock()), cache_seconds: RT_CACHE_SECONDS,
      attribution: RT_ATTRIBUTION, license: 'https://creativecommons.org/licenses/by/4.0/' });
    return `${head.slice(0, -1)},"feeds":{${parts.join(',')}}}`;
  }
  return { snapshot, reset: () => entries.clear() };
}
