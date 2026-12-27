// Resolve Renfe AV cancellations from GTFS-RT plus a compact static catalog.
// Same conservative rules as cancelaciones.py: no guessed dates or causes.
export const TRIP_UPDATES_URL = 'https://gtfsrt.renfe.com/trip_updates_LD.json';
export const TRIP_UPDATES_DATASET = 'https://data.renfe.com/dataset/horarios-viaje-alta-velocidad-larga-media-distancia';
export const STATIC_DATASET = 'https://data.renfe.com/dataset/horarios-de-alta-velocidad-larga-distancia-y-media-distancia';
export const EXPRESS = new Set(['AVE', 'AVE INT', 'AVLO', 'AVANT', 'AVANT EXP']);
export const CACHE_SECONDS = 30;
export const FRESH_SECONDS = 90;
export const FUTURE_TOLERANCE = 30;
export const HORIZON_SECONDS = 24 * 3600;
export const MAX_ENTITIES = 20_000;
export const CATALOG_CACHE_SECONDS = 6 * 3600;

const madridOffset = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Madrid', timeZoneName: 'shortOffset', hour: 'numeric', hourCycle: 'h23',
});
const madridCivil = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function finite(value) {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') return null;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

export function stamp(value) {
  const number = finite(value);
  return number !== null && number > 0 && number < 253402300800 ? Math.trunc(number) : null;
}

function clean(value, limit = 150) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  if (typeof value === 'boolean') return '';
  return String(value).trim().slice(0, limit);
}

export function isRecent(value, now) {
  return value !== null && -FUTURE_TOLERANCE <= now - value && now - value <= FRESH_SECONDS;
}

function offsetMinutes(ms) {
  const label = madridOffset.formatToParts(new Date(ms)).find(part => part.type === 'timeZoneName')?.value;
  const match = typeof label === 'string' && label.match(/^GMT(?:(\+|-)(\d{1,2})(?::(\d{2}))?)?$/);
  if (!match) return null;
  const minutes = match[1] ? (match[1] === '+' ? 1 : -1) * (Number(match[2]) * 60 + Number(match[3] || 0)) : 0;
  return Math.abs(minutes) > 14 * 60 ? null : minutes;
}

function madridWall(ms) {
  const parts = Object.fromEntries(madridCivil.formatToParts(new Date(ms)).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  if (!parts.year || !parts.month || !parts.day) return null;
  return {
    y: Number(parts.year), m: Number(parts.month), d: Number(parts.day),
    hh: Number(parts.hour), mm: Number(parts.minute), ss: Number(parts.second),
  };
}

function parseDay(value) {
  const text = clean(value, 8);
  if (!/^\d{8}$/.test(text)) return null;
  const y = Number(text.slice(0, 4)), m = Number(text.slice(4, 6)), d = Number(text.slice(6, 8));
  const utc = Date.UTC(y, m - 1, d);
  const date = new Date(utc);
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return { y, m, d, key: text, iso: `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}` };
}

function addDays(day, count) {
  const utc = Date.UTC(day.y, day.m - 1, day.d + count);
  const date = new Date(utc);
  return parseDay(`${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}`);
}

function weekdayMon0(day) {
  return (new Date(Date.UTC(day.y, day.m - 1, day.d)).getUTCDay() + 6) % 7;
}

function daySpan(start, end) {
  return Math.round((Date.UTC(end.y, end.m - 1, end.d) - Date.UTC(start.y, start.m - 1, start.d)) / 86400000);
}

function gtfsSeconds(value) {
  const match = clean(value).match(/^(\d{1,2}):(\d{2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]), minute = Number(match[2]), second = Number(match[3]);
  return hour < 48 && minute < 60 && second < 60 ? hour * 3600 + minute * 60 + second : null;
}

function localHourOffset(day, hour) {
  const utcGuess = Date.UTC(day.y, day.m - 1, day.d, hour, 0, 0);
  const first = offsetMinutes(utcGuess);
  if (first === null) return null;
  return offsetMinutes(utcGuess - first * 60000);
}

function dstUnstable(day) {
  const offsets = new Set([0, 12, 23].map(hour => localHourOffset(day, hour)));
  return offsets.has(null) || offsets.size > 1;
}

/** Reject DST transition days instead of guessing feed clock semantics. */
export function localInstant(day, seconds) {
  if (!day || seconds === null) return null;
  const extraDays = Math.floor(seconds / 86400);
  const remain = seconds % 86400;
  const civil = extraDays ? addDays(day, extraDays) : day;
  if (!civil) return null;
  if (dstUnstable(day) || dstUnstable(civil)) return null;
  const hour = Math.floor(remain / 3600), minute = Math.floor((remain % 3600) / 60), second = remain % 60;
  const utcGuess = Date.UTC(civil.y, civil.m - 1, civil.d, hour, minute, second);
  const first = offsetMinutes(utcGuess);
  if (first === null) return null;
  const instant = utcGuess - first * 60000;
  const secondOffset = offsetMinutes(instant);
  if (secondOffset === null || secondOffset !== first) return null;
  const wall = madridWall(instant);
  if (!wall || wall.y !== civil.y || wall.m !== civil.m || wall.d !== civil.d || wall.hh !== hour || wall.mm !== minute || wall.ss !== second) return null;
  return instant / 1000;
}

function serviceActive(day, calendar, exceptions) {
  const exception = exceptions?.[day.key];
  if (exception === '1') return true;
  if (exception === '2') return false;
  if (exception === 'ambiguous') return null;
  if (!calendar) return false;
  const start = parseDay(calendar.start), end = parseDay(calendar.end);
  if (!start || !end) return null;
  const flags = calendar.weekdays;
  if (typeof flags !== 'string' || flags.length !== 7) return null;
  return daySpan(start, day) >= 0 && daySpan(day, end) >= 0 && flags[weekdayMon0(day)] === '1';
}

function unambiguousServiceDay(calendar, exceptions) {
  const candidates = new Set();
  if (calendar) {
    const start = parseDay(calendar.start), end = parseDay(calendar.end);
    if (!start || !end || daySpan(start, end) < 0 || daySpan(start, end) > 730) return null;
    for (let day = start; daySpan(day, end) >= 0; day = addDays(day, 1)) candidates.add(day.key);
  }
  for (const [raw, value] of Object.entries(exceptions || {})) {
    if (value === '1' || value === 'ambiguous') {
      const day = parseDay(raw);
      if (!day) return null;
      candidates.add(day.key);
    }
  }
  if (!calendar && !Object.keys(exceptions || {}).length) return null;
  const active = [];
  for (const key of [...candidates].sort()) {
    const day = parseDay(key);
    const value = serviceActive(day, calendar, exceptions || {});
    if (value === null) return null;
    if (value) active.push(day);
    if (active.length > 1) return null;
  }
  return active[0] || null;
}

function station(stop) {
  if (!stop) return { name: 'Estación no identificada', location: null };
  const lat = finite(stop.lat), lon = finite(stop.lon);
  const inside = lat !== null && lon !== null && ((lat >= 35 && lat <= 44.4 && lon >= -9.8 && lon <= 4.6) || (lat >= 27.4 && lat <= 29.8 && lon >= -18.5 && lon <= -13));
  return { name: clean(stop.name) || 'Estación sin nombre', location: inside ? { latitude: lat, longitude: lon } : null };
}

export function validCatalog(payload) {
  return payload && payload.kind === 'renfe-av-cancellation-catalog'
    && payload.trips && typeof payload.trips === 'object' && Object.keys(payload.trips).length
    && payload.known_trips && typeof payload.known_trips === 'object'
    && payload.stops && typeof payload.stops === 'object'
    && payload.calendars && typeof payload.calendars === 'object'
    && payload.exceptions && typeof payload.exceptions === 'object';
}

export function parseCancellations(payload) {
  if (!payload || typeof payload !== 'object' || !payload.header || typeof payload.header !== 'object') {
    throw new Error('Cabecera GTFS-RT no válida');
  }
  const header = stamp(payload.header.timestamp);
  if (header === null) throw new Error('Feed de cancelaciones sin fecha válida');
  const entities = payload.entity ?? [];
  if (!Array.isArray(entities) || entities.length > MAX_ENTITIES) throw new Error('Entidades GTFS-RT no válidas');
  const trips = new Map();
  let missingId = 0;
  for (const entity of entities) {
    if (!entity || typeof entity !== 'object') throw new Error('Entidad GTFS-RT inválida');
    if (!('tripUpdate' in entity) && !('trip_update' in entity)) continue;
    const update = 'tripUpdate' in entity ? entity.tripUpdate : entity.trip_update;
    if (!update || typeof update !== 'object') throw new Error('TripUpdate GTFS-RT inválida');
    const trip = update.trip;
    if (!trip || typeof trip !== 'object') throw new Error('TripDescriptor GTFS-RT inválido');
    const tripId = clean(trip.tripId || trip.trip_id);
    let relationship = clean(trip.scheduleRelationship ?? trip.schedule_relationship).toUpperCase();
    relationship = { 0: 'SCHEDULED', 3: 'CANCELED' }[relationship] || relationship;
    if (!tripId) {
      if (relationship === 'CANCELED') missingId += 1;
      continue;
    }
    const start = clean(trip.startDate || trip.start_date, 20);
    const key = `${tripId}\t${start}`;
    const group = trips.get(key) || { trip_id: tripId, start_date: start, relationships: new Set(), timestamps: [] };
    group.relationships.add(relationship || 'SCHEDULED');
    const individual = stamp(update.timestamp);
    if (individual !== null) group.timestamps.push(individual);
    trips.set(key, group);
  }
  const idDates = new Map();
  for (const group of trips.values()) {
    const dates = idDates.get(group.trip_id) || new Set();
    dates.add(group.start_date);
    idDates.set(group.trip_id, dates);
  }
  const candidates = [];
  let conflicting = 0;
  for (const group of trips.values()) {
    if (!group.relationships.has('CANCELED')) continue;
    if (group.relationships.size > 1 || (idDates.get(group.trip_id).has('') && idDates.get(group.trip_id).size > 1)) {
      conflicting += 1;
      continue;
    }
    candidates.push({
      trip_id: group.trip_id,
      start_date: group.start_date,
      individual_timestamp: group.timestamps.length ? Math.max(...group.timestamps) : null,
    });
  }
  const incrementality = clean(payload.header.incrementality).toUpperCase();
  if (!['', '0', '1', 'FULL_DATASET', 'DIFFERENTIAL'].includes(incrementality)) {
    throw new Error('Incrementalidad GTFS-RT desconocida');
  }
  return {
    header_timestamp: header, candidates, conflicting, missing_id: missingId,
    differential: incrementality === 'DIFFERENTIAL' || incrementality === '1',
  };
}

export function resolveTrips(catalog, candidates, now) {
  if (!validCatalog(catalog)) throw new Error('Catálogo GTFS Renfe no disponible');
  const records = [];
  let missing = 0, ambiguous = 0;
  const ambiguousTimes = new Set(catalog.ambiguous_trips || []);
  for (const item of candidates) {
    const tripId = item.trip_id;
    const selected = catalog.trips[tripId];
    if (!selected) {
      if (!(tripId in catalog.known_trips) || !catalog.known_trips[tripId]) missing += 1;
      continue;
    }
    if (!EXPRESS.has(selected.service_name) || ambiguousTimes.has(tripId)) {
      ambiguous += 1;
      continue;
    }
    const calendar = catalog.calendars[selected.service_id];
    const exceptions = catalog.exceptions[selected.service_id] || {};
    if ((selected.service_id in catalog.calendars && calendar == null) || (!(selected.service_id in catalog.calendars) && !(selected.service_id in catalog.exceptions))) {
      ambiguous += 1;
      continue;
    }
    const departureSeconds = gtfsSeconds(selected.departure_time);
    if (departureSeconds === null) {
      ambiguous += 1;
      continue;
    }
    let possible;
    if (item.start_date) {
      const candidateDay = parseDay(item.start_date);
      if (!candidateDay) {
        ambiguous += 1;
        continue;
      }
      possible = [candidateDay];
    } else {
      const unique = unambiguousServiceDay(calendar, exceptions);
      if (!unique) {
        ambiguous += 1;
        continue;
      }
      possible = [unique];
    }
    const eligible = [];
    let uncertain = false;
    for (const day of possible) {
      const active = serviceActive(day, calendar, exceptions);
      const departure = localInstant(day, departureSeconds);
      if (active === null || (active && departure === null)) {
        uncertain = true;
        continue;
      }
      if (active && now <= departure && departure <= now + HORIZON_SECONDS) eligible.push([day, departure]);
    }
    if (eligible.length > 1 || uncertain) {
      ambiguous += 1;
      continue;
    }
    if (!eligible.length) continue;
    const [day, departure] = eligible[0];
    const origin = station(catalog.stops[selected.origin_id]);
    const destination = station(catalog.stops[selected.destination_id]);
    records.push({
      id: `${tripId}:${day.iso}`, trip_id: tripId, service_name: selected.service_name,
      service_date: day.iso, planned_departure: departure,
      origin: origin.name, destination: destination.name, location: origin.location,
      individual_timestamp: item.individual_timestamp !== null && item.individual_timestamp <= now + FUTURE_TOLERANCE ? item.individual_timestamp : null,
    });
  }
  records.sort((a, b) => a.planned_departure - b.planned_departure || a.trip_id.localeCompare(b.trip_id));
  return { records, missing, ambiguous };
}

export function collectCancellations(parsed, catalog, catalogFetchedAt, now, clock = () => now) {
  if (!isRecent(parsed.header_timestamp, now)) {
    return { status: 'stale', header_timestamp: parsed.header_timestamp, fetched_at: Math.trunc(now) };
  }
  if (!validCatalog(catalog)) throw new Error('GTFS estático Renfe no disponible');
  const currentTime = clock();
  const candidates = [];
  let oldIndividual = 0;
  for (const item of parsed.candidates) {
    if (item.individual_timestamp !== null && !isRecent(item.individual_timestamp, currentTime)) oldIndividual += 1;
    else candidates.push(item);
  }
  const resolved = resolveTrips(catalog, candidates, clock());
  const noIndividual = resolved.records.filter(record => record.individual_timestamp === null).length;
  const partial = resolved.missing || resolved.ambiguous || parsed.conflicting || parsed.missing_id || parsed.differential || oldIndividual || noIndividual;
  return {
    status: partial ? 'partial' : 'fresh',
    header_timestamp: parsed.header_timestamp,
    fetched_at: Math.trunc(now),
    records: resolved.records,
    unmatched_trips: resolved.missing,
    ambiguous_trips: resolved.ambiguous + parsed.conflicting + parsed.missing_id,
    stale_individual_updates: oldIndividual,
    missing_individual_timestamps: noIndividual,
    catalog_fetched_at: catalogFetchedAt,
  };
}

export function presentCancellations(cached, now) {
  const result = { ...cached, records: Array.isArray(cached.records) ? cached.records.map(record => ({ ...record })) : [] };
  if (['fresh', 'partial'].includes(result.status) && !isRecent(result.header_timestamp, now)) result.status = 'stale';
  if (['fresh', 'partial'].includes(result.status)) {
    const within = result.records.filter(record => now <= record.planned_departure && record.planned_departure <= now + HORIZON_SECONDS);
    const valid = within.filter(record => record.individual_timestamp === null || isRecent(record.individual_timestamp, now));
    const newlyOld = within.length - valid.length;
    result.records = valid;
    result.stale_individual_updates = (result.stale_individual_updates || 0) + newlyOld;
    result.missing_individual_timestamps = valid.filter(record => record.individual_timestamp === null).length;
    if (newlyOld || result.missing_individual_timestamps) result.status = 'partial';
    result.count = result.records.length;
  } else {
    result.records = [];
    result.count = null;
  }
  Object.assign(result, {
    kind: 'renfe-av-cancellations', generated_at: Math.trunc(now), fresh_seconds: FRESH_SECONDS,
    horizon_seconds: HORIZON_SECONDS, source_url: TRIP_UPDATES_DATASET, static_url: STATIC_DATASET,
    attribution: 'Origen de los datos: Renfe Operadora · CC BY 4.0',
  });
  return result;
}
