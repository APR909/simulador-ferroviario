// Extra map information sits on its own pane. It is independent of OSM
// track layers and never invents live trains, restrictions or geometry.
import { t } from './i18n.js';
export const OVERLAY_KIND = 'vialab-overlay';
export const OVERLAY_MAX_FEATURES = 500;
export const OVERLAY_MAX_LINE_POINTS = 400;
export const OVERLAY_URL = './data/mapa-overlay.json';

const FEATURE_KINDS = new Set(['point', 'line']);

function overlayText(value, max = 120) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function overlayPoint(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

/** Accept only a published overlay document. Missing geometry stays missing. */
export function parseOverlayDocument(payload) {
  if (!payload || payload.kind !== OVERLAY_KIND || !Array.isArray(payload.features)) {
    throw new Error('Capa extra no válida');
  }
  if (payload.features.length > OVERLAY_MAX_FEATURES) throw new Error('Capa extra demasiado grande');
  const features = [];
  for (const raw of payload.features) {
    if (!raw || !FEATURE_KINDS.has(raw.kind)) continue;
    const id = overlayText(raw.id, 80);
    const label = overlayText(raw.label, 80);
    if (raw.kind === 'point') {
      if (!overlayPoint(raw.lat, raw.lon)) continue;
      features.push({ kind: 'point', id, label, lat: raw.lat, lon: raw.lon });
      continue;
    }
    if (!Array.isArray(raw.points) || raw.points.length < 2 || raw.points.length > OVERLAY_MAX_LINE_POINTS) continue;
    const points = [];
    for (const point of raw.points) {
      if (!Array.isArray(point) || !overlayPoint(point[0], point[1])) { points.length = 0; break; }
      points.push([point[0], point[1]]);
    }
    if (points.length >= 2) features.push({ kind: 'line', id, label, points });
  }
  return {
    kind: OVERLAY_KIND,
    name: overlayText(payload.name, 80),
    attribution: overlayText(payload.attribution, 160),
    source_date: overlayText(payload.source_date, 32) || null,
    features,
  };
}

export async function loadPublishedOverlay({ refresh = false } = {}) {
  if (!refresh && globalThis.RAIL_OVERLAY_SAMPLE) return parseOverlayDocument(globalThis.RAIL_OVERLAY_SAMPLE);
  const url = refresh ? `${OVERLAY_URL}?t=${Date.now()}` : OVERLAY_URL;
  const response = await fetch(url, { cache: refresh ? 'no-store' : 'default' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return parseOverlayDocument(await response.json());
}

function overlayPopup(feature) {
  const popup = document.createElement('div');
  popup.className = 'national-popup overlay-popup';
  const kicker = document.createElement('small');
  kicker.textContent = feature.kind === 'line' ? t('overlay.line') : t('overlay.point');
  popup.append(kicker);
  const title = document.createElement('strong');
  title.textContent = feature.label || feature.id || t('overlay.unlabeled');
  popup.append(title);
  return popup;
}

/** Draw only the features present in the overlay document. */
export function drawOverlayFeatures(layer, overlay, pane = 'nat-overlay') {
  layer.clearLayers();
  if (!overlay?.features?.length) return 0;
  for (const feature of overlay.features) {
    if (feature.kind === 'point') {
      L.circleMarker([feature.lat, feature.lon], {
        pane, radius: 5, weight: 2, color: '#fff', fillColor: '#3d6f8f', fillOpacity: .95,
      }).bindPopup(overlayPopup(feature)).addTo(layer);
    } else {
      L.polyline(feature.points, {
        pane, color: '#3d6f8f', weight: 2.2, opacity: .9, lineCap: 'round', lineJoin: 'round',
      }).bindPopup(overlayPopup(feature)).addTo(layer);
    }
  }
  return overlay.features.length;
}

export function createOverlayHost(map) {
  if (!map.getPane('nat-overlay')) {
    map.createPane('nat-overlay');
    map.getPane('nat-overlay').style.zIndex = '435';
  }
  const layer = L.layerGroup();
  let current = null;
  let enabled = false;
  function sync() {
    if (enabled && current?.features?.length) {
      drawOverlayFeatures(layer, current);
      if (!map.hasLayer(layer)) layer.addTo(map);
    } else if (map.hasLayer(layer)) {
      map.removeLayer(layer);
      layer.clearLayers();
    }
  }
  return {
    setDocument(document) { current = document; sync(); return current; },
    setEnabled(value) { enabled = Boolean(value); sync(); },
    isEnabled() { return enabled; },
    document() { return current; },
    count() { return current?.features?.length || 0; },
  };
}
