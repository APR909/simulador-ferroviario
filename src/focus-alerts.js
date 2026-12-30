// Focus-mode alerts: incidents and delays affecting the selected line, journey
// or train, now or further ahead. Sources are the ones the app already uses
// (Renfe GTFS-RT delays, AV cancellations, Adif LTV) plus Renfe Cercanías
// service alerts. Nothing here claims the route is clear when a source failed.

export const FOCUS_DELAY_MINUTES = 5;
export const FOCUS_LTV_METERS = 1500;
const MAX_ITEMS = 4;

export function focusStationCode(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const raw = String(value).trim();
  return /^\d+$/.test(raw) ? raw.replace(/^0+(?=\d)/, '') : '';
}

const alertRouteKey = value => String(value || '').trim().toLocaleUpperCase('es-ES');

/** Service incidents only: lifts, accessibility and fare notes are not "averías". */
export function isFocusIncidentText(text) {
  const value = String(text || '').toLocaleLowerCase('es-ES');
  if (/ascensor|igogailu|accesib|movilidad reducida|\bpmr\b/.test(value)) return false;
  if (/t[ií]tulos de viaje|bicicletas/.test(value)) return false;
  // Works on station accesses (new entrances, lifts) do not affect circulation.
  if (/acceso|sarbide|vest[ií]bulo/.test(value) && !/demora|retras|suspend|no circula|no presta|sin servicio|suprim|sin parada|no efectuar/.test(value)) return false;
  return /demora|retras|aver[ií]a|incidenc|suspend|no circula|no presta|sin servicio|suprim|obras|limitaci|cortad|corte|interrump|autob[uú]s|transporte alternativo|no efectuar|sin parada/.test(value);
}

const madridClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Renfe often leaves the period open and writes the start time in the text,
 * e.g. "desde las 18:00h hasta fin de servicio". Returns minutes of day or null. */
export function focusAlertTextStart(text) {
  const m = String(text || '').toLocaleLowerCase('es-ES').match(/(?:desde|a partir de) las? (\d{1,2})[:.](\d{2})/);
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

function madridMinutes(nowSec) {
  const [h, m] = madridClock.format(new Date(nowSec * 1000)).split(':').map(Number);
  return h * 60 + m;
}

/** 'now' if any period is active, 'later' if every remaining period starts later, null if expired. */
export function focusAlertTiming(alert, nowSec) {
  const periods = Array.isArray(alert?.periods) ? alert.periods : [];
  if (!periods.length) return 'now';
  let later = false;
  for (const period of periods) {
    const [start, end] = Array.isArray(period) ? period : [null, null];
    if (Number.isFinite(end) && end < nowSec) continue;
    if (Number.isFinite(start) && start > nowSec + 60) { later = true; continue; }
    return 'now';
  }
  return later ? 'later' : null;
}

function validCatalog(catalog) {
  return Boolean(catalog && catalog.kind === 'renfe-cercanias-alert-routes' && catalog.routes && catalog.groups);
}

/** Does a Cercanías alert concern the selected route? */
export function focusAlertMatch(alert, selection, catalog) {
  const codes = selection.codes;
  const hitStops = (alert.stops || []).map(focusStationCode).filter(code => code && codes.has(code));
  if (hitStops.length) return { matched: true, stops: hitStops };
  if (!(alert.routes || []).length || selection.feed !== 1) return { matched: false, stops: [] };
  if (!validCatalog(catalog)) return { matched: false, stops: [], unknown: true };
  for (const routeId of alert.routes) {
    const key = catalog.routes[routeId];
    if (!key) continue;
    const name = String(key).split('|')[1] || '';
    if (alertRouteKey(name) !== alertRouteKey(selection.route)) continue;
    const stops = catalog.groups[key] || [];
    if (stops.some(stop => codes.has(focusStationCode(stop)))) return { matched: true, stops: [] };
  }
  return { matched: false, stops: [] };
}

function meters(a, b) {
  const rad = Math.PI / 180;
  const dp = (b[0] - a[0]) * rad, dl = (b[1] - a[1]) * rad;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dl / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function distanceToRoute(point, selection) {
  const path = selection.path?.length > 1 ? selection.path : selection.points;
  if (!path?.length) return Infinity;
  let best = Infinity;
  for (let i = 0; i < path.length; i++) {
    const a = path[i], b = path[Math.min(i + 1, path.length - 1)];
    // Sample the segment coarsely; routes are dense enough for a 1.5 km test.
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      best = Math.min(best, meters(point, p));
    }
  }
  return best;
}

function alongRoute(point, selection) {
  const path = selection.path?.length > 1 ? selection.path : selection.points;
  if (!path?.length) return null;
  let best = Infinity, bestIndex = 0;
  path.forEach((p, i) => { const d = meters(point, p); if (d < best) { best = d; bestIndex = i; } });
  return bestIndex / Math.max(1, path.length - 1);
}

function trainCode(value) {
  const code = focusStationCode(value);
  return code;
}

function cancellationMatches(record, selection) {
  const trip = String(record.trip_id || '');
  const trains = new Set((selection.trainCodes || []).map(trainCode).filter(Boolean));
  const tripTrain = trip.match(/^(\d+?)(?:20\d{2}-\d{2}-\d{2})?$/)?.[1] || '';
  if (selection.scope !== 'line' && trains.size && tripTrain && trains.has(trainCode(tripTrain))) return true;
  if (selection.scope === 'line' || !trains.size) {
    const names = selection.names;
    const origin = String(record.origin || '').trim().toLocaleLowerCase('es-ES');
    const destination = String(record.destination || '').trim().toLocaleLowerCase('es-ES');
    return Boolean(origin && destination && names.has(origin) && names.has(destination));
  }
  return false;
}

function delayItem(vehicle, when, scope) {
  return { when, kind: 'delay', scope, minutes: vehicle.delay_minutes, estimated: Boolean(vehicle.delay_estimated),
    train: String(vehicle.label || ''), point: Number.isFinite(vehicle.latitude) ? [vehicle.latitude, vehicle.longitude] : null };
}

/**
 * selection: { scope:'line'|'journey'|'train', feed, route, codes:Set, names:Set, points, path,
 *   progress: fraction 0..1 or null, trainCodes:[], vehicle, lineVehicles:[], boardDelays:[{index,fraction,delay,estimated,station}] }
 * sources: { alerts:{status,payload}, catalog, cancellations:{status,payload}, ltv:{status,freshness,payload} }
 */
export function buildFocusAlerts(selection, sources, now = Date.now()) {
  const items = [];
  const missing = [];
  if (!selection) return { items, missing, more: 0 };
  const nowSec = now / 1000;
  const aheadOf = fraction => selection.progress !== null && selection.progress !== undefined && fraction !== null && fraction > selection.progress + 0.02;

  // 1. Delay of the followed train, or of trains on the selected line.
  const vehicle = selection.vehicle;
  if (vehicle && Number.isInteger(vehicle.delay_minutes) && vehicle.delay_minutes >= FOCUS_DELAY_MINUTES) {
    items.push(delayItem(vehicle, 'now', 'train'));
  }
  if (selection.scope === 'line') {
    const delayed = (selection.lineVehicles || []).filter(v => Number.isInteger(v.delay_minutes) && v.delay_minutes >= FOCUS_DELAY_MINUTES)
      .sort((a, b) => b.delay_minutes - a.delay_minutes);
    for (const v of delayed.slice(0, 3)) items.push(delayItem(v, 'now', 'line'));
    if (delayed.length > 3) items.push({ when: 'now', kind: 'delayMore', count: delayed.length - 3 });
  } else if (!vehicle && selection.scope === 'journey') {
    // No detected train: use the board delays of the journey itself.
  }
  if (selection.scope !== 'line') {
    const boards = (selection.boardDelays || []).filter(b => Number.isInteger(b.delay) && b.delay >= FOCUS_DELAY_MINUTES);
    const own = vehicle && Number.isInteger(vehicle.delay_minutes) ? vehicle.delay_minutes : null;
    const later = boards.filter(b => aheadOf(b.fraction) && (own === null || b.delay >= own + FOCUS_DELAY_MINUTES))
      .sort((a, b) => b.delay - a.delay)[0];
    if (later) items.push({ when: 'later', kind: 'boardDelay', minutes: later.delay, estimated: later.estimated !== false, station: later.station, point: later.point || null });
    else if (!vehicle && boards.length) {
      const worst = boards.slice().sort((a, b) => b.delay - a.delay)[0];
      items.push({ when: aheadOf(worst.fraction) ? 'later' : 'now', kind: 'boardDelay', minutes: worst.delay, estimated: worst.estimated !== false, station: worst.station, point: worst.point || null });
    }
  }

  // 2. Renfe Cercanías service alerts.
  const alerts = sources?.alerts;
  if (selection.feed === 1) {
    if (!alerts || alerts.status !== 'ok' || !['fresh'].includes(alerts.payload?.status)) missing.push('alerts');
    else {
      let unknown = false;
      const seenTexts = new Set();
      for (const alert of alerts.payload.alerts || []) {
        if (!isFocusIncidentText(alert.text)) continue;
        const timing = focusAlertTiming(alert, nowSec);
        if (!timing) continue;
        const match = focusAlertMatch(alert, selection, sources.catalog);
        if (match.unknown) unknown = true;
        if (!match.matched) continue;
        const textKey = String(alert.text).replace(/^(actualizaci[oó]n)\s*/i, '').toLocaleLowerCase('es-ES');
        if (seenTexts.has(textKey)) continue;
        seenTexts.add(textKey);
        let when = timing;
        const textStart = focusAlertTextStart(alert.text);
        if (when === 'now' && textStart !== null && textStart > madridMinutes(nowSec) + 1) when = 'later';
        const stop = match.stops[0] || '';
        let point = null, station = '';
        if (stop) {
          const index = selection.stopCodes.indexOf(stop);
          if (index >= 0) {
            point = selection.points[index] || null;
            station = selection.stopNames[index] || '';
            const fraction = index / Math.max(1, selection.stopCodes.length - 1);
            if (when === 'now' && aheadOf(fraction)) when = 'later';
            if (selection.progress !== null && selection.progress !== undefined && fraction < selection.progress - 0.02 && selection.scope !== 'line') continue;
          }
        }
        items.push({ when, kind: 'alert', text: alert.text, station, point, id: alert.id });
      }
      if (unknown && !sources.catalog) missing.push('alerts');
    }
  }

  // 3. AV/LD/MD cancellations (scheduled origin station).
  if (selection.feed === 0) {
    const canc = sources?.cancellations;
    if (!canc || canc.status !== 'ok' || !['fresh', 'partial'].includes(canc.payload?.status)) missing.push('cancellations');
    else {
      for (const record of canc.payload.records || []) {
        if (!cancellationMatches(record, selection)) continue;
        const when = Number.isFinite(record.planned_departure) && record.planned_departure > nowSec + 15 * 60 ? 'later' : 'now';
        items.push({ when, kind: 'cancel', train: String(record.trip_id || '').replace(/20\d{2}-\d{2}-\d{2}$/, ''), origin: record.origin, destination: record.destination,
          departure: record.planned_departure, point: record.location ? [record.location.latitude, record.location.longitude] : null });
      }
    }
  }

  // 4. Adif temporary speed restrictions, only from a recent source.
  if (selection.feed === 0) {
    const ltv = sources?.ltv;
    // A stale LTV snapshot (DATO ANTIGUO) is not used and is not an incident source.
    if (ltv && ltv.status === 'ok' && ltv.freshness === 'recent') {
      const near = (ltv.payload.records || []).map(record => ({ record, distance: record.location ? distanceToRoute([record.location.latitude, record.location.longitude], selection) : Infinity }))
        .filter(item => item.distance <= FOCUS_LTV_METERS)
        .sort((a, b) => (a.record.speed_kmh ?? 999) - (b.record.speed_kmh ?? 999));
      for (const { record } of near.slice(0, 2)) {
        const point = [record.location.latitude, record.location.longitude];
        items.push({ when: aheadOf(alongRoute(point, selection)) ? 'later' : 'now', kind: 'ltv', speed: record.speed_kmh, from: record.from, to: record.to, line: record.line_name, point });
      }
    }
  }

  const corridor = selection.corridor;
  if (corridor) {
    const labels = new Set(corridor.labels || []);
    if (selection.scope === 'line') {
      for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        if (item.kind === 'delay' && item.scope === 'line' && labels.has(String(item.train || ''))) items.splice(i, 1);
        if (item.kind === 'delayMore' && corridor.coversLineDelays) items.splice(i, 1);
      }
    }
    items.push({ when: corridor.later ? 'later' : 'now', kind: 'corridor', from: corridor.from, to: corridor.to,
      affected: corridor.affected, total: corridor.total, threshold: corridor.threshold, estimated: corridor.estimated,
      cancelled: corridor.cancelled, point: null });
  }

  const order = { now: 0, later: 1 };
  items.sort((a, b) => order[a.when] - order[b.when] || (a.kind === 'corridor' ? -1 : b.kind === 'corridor' ? 1 : 0));
  const kept = items.slice(0, MAX_ITEMS);
  if (corridor && !kept.some(item => item.kind === 'corridor')) {
    kept[kept.length - 1] = items.find(item => item.kind === 'corridor');
  }
  return { items: kept, missing: [...new Set(missing)], more: Math.max(0, items.length - kept.length) };
}
