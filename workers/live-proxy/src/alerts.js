// Official Renfe Cercanías GTFS-RT service alerts, compacted for the browser.
// https://gtfsrt.renfe.com/alerts.json · CC BY 4.0. Only fixed public URL.
import { stamp } from './cancellations.js';

export const ALERTS_URL = 'https://gtfsrt.renfe.com/alerts.json';
export const ALERTS_CACHE_SECONDS = 60;
export const ALERTS_STALE_SECONDS = 3600;
const MAX_ALERTS = 2000;
const MAX_TEXT = 700;

const seconds = value => {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
};
const code = value => (typeof value === 'string' ? value.trim().slice(0, 40) : '');

function alertText(alert) {
  const translations = alert?.descriptionText?.translation;
  if (!Array.isArray(translations)) return '';
  const chosen = translations.find(item => item?.language === 'es') || translations[0];
  return typeof chosen?.text === 'string' ? chosen.text.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT) : '';
}

/** Compact the feed. Throws when the envelope is not a GTFS-RT feed. */
export function parseAlerts(payload, now) {
  const header = stamp(payload?.header?.timestamp);
  const entities = payload?.entity ?? [];
  if (!header || !Array.isArray(entities) || entities.length > MAX_ALERTS) throw new Error('Feed de avisos no válido');
  const alerts = [];
  for (const entity of entities) {
    const alert = entity?.alert;
    if (!alert || typeof alert !== 'object') continue;
    const text = alertText(alert);
    if (!text) continue;
    const routes = new Set(), stops = new Set();
    for (const item of Array.isArray(alert.informedEntity) ? alert.informedEntity : []) {
      const route = code(item?.routeId ?? item?.route_id), stop = code(item?.stopId ?? item?.stop_id);
      if (route) routes.add(route);
      if (stop) stops.add(stop.replace(/^0+(?=\d)/, ''));
    }
    if (!routes.size && !stops.size) continue;
    const periods = (Array.isArray(alert.activePeriod) ? alert.activePeriod : [])
      .map(period => [seconds(period?.start), seconds(period?.end)])
      .filter(([start, end]) => start !== null || end !== null);
    alerts.push({ id: code(entity.id) || String(alerts.length), text, routes: [...routes], stops: [...stops], periods });
  }
  return { header, alerts, fetched_at: Math.trunc(now) };
}

export function presentAlerts(snapshot, now) {
  const base = { kind: 'renfe-cercanias-alerts', generated_at: Math.trunc(now), cache_seconds: ALERTS_CACHE_SECONDS,
    source_url: ALERTS_URL, attribution: 'Origen de los datos: Renfe Operadora', license: 'CC BY 4.0' };
  if (!snapshot || snapshot.error) return { ...base, status: 'error', header_timestamp: null, count: null, alerts: [] };
  const age = now - snapshot.header;
  const status = age > ALERTS_STALE_SECONDS || age < -300 ? 'stale' : 'fresh';
  return { ...base, status, header_timestamp: snapshot.header, fetched_at: snapshot.fetched_at, count: snapshot.alerts.length, alerts: snapshot.alerts };
}
