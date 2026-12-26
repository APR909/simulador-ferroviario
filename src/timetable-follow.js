// Presentation helpers for a followed itinerary. Observations stay separate
// from the published schedule: a timetable alone never proves a stop was passed.
import { t } from './i18n.js';

export function normalizeStationName(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function stationNamesMatch(left, right) {
  const a = normalizeStationName(left), b = normalizeStationName(right);
  return Boolean(a && b && a === b);
}

/** Prefer the live service label when a detected train is being followed. */
export function followedTrainName(vehicle, journey) {
  if (vehicle) {
    const service = vehicle.service_name || (vehicle.type === 'commuter' || vehicle.source === 'cercanias' ? 'Cercanías' : 'Renfe');
    return `${service} · ${vehicle.label || vehicle.id || t('train.fallback')}`;
  }
  if (journey?.pattern) return `${journey.pattern.route || 'Renfe'} · ${journey.pattern.code}`;
  return t('train.generic');
}

export function timetablePatternLabel(journey) {
  if (!journey?.pattern) return '';
  return `${journey.pattern.route || 'Renfe'} · ${journey.pattern.code}`;
}

function distanceMeters(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const p1 = lat1 * rad, p2 = lat2 * rad;
  const dp = (lat2 - lat1) * rad, dl = (lon2 - lon1) * rad;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Progress labels use only published observations.
 * Schedule times are ignored so a planned arrival is never treated as a passage.
 */
export function stopProgressKind(visit, index, visits, vehicle, { nearMeters = 2000 } = {}) {
  if (!vehicle || !visit?.station) return 'unobserved';
  const nextIndex = visits.findIndex(item => stationNamesMatch(item.station?.name, vehicle.next_station));
  const near = vehicle.time_basis === 'vehicle'
    && Number.isFinite(vehicle.latitude) && Number.isFinite(vehicle.longitude)
    && Number.isFinite(visit.station.latitude) && Number.isFinite(visit.station.longitude)
    && distanceMeters(vehicle.latitude, vehicle.longitude, visit.station.latitude, visit.station.longitude) <= nearMeters;
  if (near) return 'near';
  if (nextIndex < 0) return 'unobserved';
  if (index === nextIndex) return 'next';
  if (index < nextIndex) return 'before';
  return 'after';
}

export function stopProgressLabel(visit, index, visits, vehicle, options = {}) {
  const kind = stopProgressKind(visit, index, visits, vehicle, options);
  return t(`progress.${kind === 'unobserved' ? 'unobserved' : kind}`);
}

export function liveTimeDiffers(plannedMs, live) {
  if (!live || !Number.isFinite(plannedMs) || !Number.isFinite(live.time)) return false;
  if (Number.isInteger(live.delayMinutes) && live.delayMinutes !== 0) return true;
  return Math.abs(live.time - plannedMs) >= 30000;
}
