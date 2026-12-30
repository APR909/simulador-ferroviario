// Public CORS proxy for Via Lab feeds that GitHub Pages cannot read.
// Fixed upstream URLs only. No secrets. Not an open proxy.
import {
  CACHE_SECONDS as CANCEL_CACHE_SECONDS, CATALOG_CACHE_SECONDS, TRIP_UPDATES_URL,
  collectCancellations, parseCancellations, presentCancellations, validCatalog,
} from './cancellations.js';
import {
  CACHE_SECONDS as LTV_CACHE_SECONDS, collectLimitations, presentLimitations,
} from './limitations.js';
import { createRtCache } from './renfe-rt.js';
import { ALERTS_URL, ALERTS_CACHE_SECONDS, parseAlerts, presentAlerts } from './alerts.js';
import bundledCatalog from './bundled-catalog.js';

const USER_AGENT = 'ViaLab-Espana/0.20.0 (educational live proxy)';
const MAX_JSON_BYTES = 8_000_000;
const ALLOWED_ORIGINS = new Set([
  'https://apr909.github.io',
  'https://vialab.pages.dev',
  'http://localhost:8000',
  'http://127.0.0.1:8000',
  'http://localhost:8001',
  'http://127.0.0.1:8001',
]);

const state = {
  catalog: null,
  catalogFetchedAt: 0,
  catalogAttempt: 0,
  cancellations: null,
  cancellationsAttempt: 0,
  limitations: null,
  limitationsAttempt: 0,
  alerts: null,
  alertsAttempt: 0,
};

const rtCache = createRtCache();
// /api/renfe-rt returns both in one request; the others serve a single part.
const RT_ROUTES = new Map([
  ['/api/renfe-rt', ['positions', 'updates']],
  ['/api/renfe/posiciones', ['positions']],
  ['/api/renfe/retrasos', ['updates']],
]);
const PAGES_PREVIEW_ORIGIN = /^https:\/\/[a-z0-9-]+\.vialab\.pages\.dev$/;

function pagesOrigin(env) {
  const value = typeof env?.PAGES_ORIGIN === 'string' ? env.PAGES_ORIGIN.trim().replace(/\/$/, '') : '';
  return value.startsWith('https://') ? value : 'https://apr909.github.io/simulador-ferroviario';
}

function catalogUrls(env) {
  const urls = [
    `${pagesOrigin(env)}/data/cancelaciones-catalogo.json`,
    'https://apr909.github.io/simulador-ferroviario/data/cancelaciones-catalogo.json',
    'https://raw.githubusercontent.com/APR909/simulador-ferroviario/main/data/cancelaciones-catalogo.json',
  ];
  return [...new Set(urls)];
}

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const headers = {
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Accept, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (ALLOWED_ORIGINS.has(origin) || origin.endsWith('.github.io') || PAGES_PREVIEW_ORIGIN.test(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function jsonResponse(request, body, status = 200) {
  return rawJsonResponse(request, JSON.stringify(body), status);
}

function rawJsonResponse(request, text, status = 200) {
  return new Response(text, {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...corsHeaders(request),
    },
  });
}

async function readJson(url, fetchImpl) {
  const response = await fetchImpl(url, {
    headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > MAX_JSON_BYTES) throw new Error('Respuesta demasiado grande');
  return JSON.parse(new TextDecoder().decode(buffer));
}

async function loadCatalog(env, fetchImpl, nowMs) {
  if (state.catalog && nowMs - state.catalogAttempt < CATALOG_CACHE_SECONDS * 1000) {
    return { catalog: state.catalog, fetched_at: state.catalogFetchedAt };
  }
  state.catalogAttempt = nowMs;
  let lastError = null;
  for (const url of catalogUrls(env)) {
    try {
      const payload = await readJson(url, fetchImpl);
      if (!validCatalog(payload)) throw new Error('Catálogo de cancelaciones no válido');
      state.catalog = payload;
      state.catalogFetchedAt = Math.trunc(nowMs / 1000);
      return { catalog: state.catalog, fetched_at: state.catalogFetchedAt };
    } catch (error) {
      lastError = error;
    }
  }
  if (state.catalog) return { catalog: state.catalog, fetched_at: state.catalogFetchedAt };
  if (validCatalog(bundledCatalog)) {
    state.catalog = bundledCatalog;
    state.catalogFetchedAt = Number(bundledCatalog.generated_at) || Math.trunc(nowMs / 1000);
    return { catalog: state.catalog, fetched_at: state.catalogFetchedAt };
  }
  throw lastError || new Error('Catálogo de cancelaciones no disponible');
}

async function cancellationsSnapshot(env, fetchImpl, clock) {
  const nowMs = clock() * 1000;
  if (!state.cancellations || nowMs - state.cancellationsAttempt >= CANCEL_CACHE_SECONDS * 1000) {
    state.cancellationsAttempt = nowMs;
    try {
      const parsed = parseCancellations(await readJson(TRIP_UPDATES_URL, fetchImpl));
      const catalog = await loadCatalog(env, fetchImpl, clock() * 1000);
      state.cancellations = collectCancellations(parsed, catalog.catalog, catalog.fetched_at, clock(), clock);
    } catch (_) {
      state.cancellations = { status: 'error', fetched_at: Math.trunc(clock()) };
    }
  }
  return presentCancellations(state.cancellations, clock());
}

async function alertsSnapshot(fetchImpl, clock) {
  const nowMs = clock() * 1000;
  if (!state.alerts || nowMs - state.alertsAttempt >= ALERTS_CACHE_SECONDS * 1000) {
    state.alertsAttempt = nowMs;
    try {
      state.alerts = parseAlerts(await readJson(ALERTS_URL, fetchImpl), clock());
    } catch (_) {
      // Keep the last good feed; presentAlerts marks it stale by its own header.
      if (!state.alerts) state.alerts = { error: true };
    }
  }
  return presentAlerts(state.alerts, clock());
}

async function limitationsSnapshot(fetchImpl, clock) {
  const nowMs = clock() * 1000;
  if (!state.limitations || nowMs - state.limitationsAttempt >= LTV_CACHE_SECONDS * 1000) {
    state.limitationsAttempt = nowMs;
    try {
      state.limitations = await collectLimitations(url => readJson(url, fetchImpl), clock());
    } catch (_) {
      state.limitations = { error: 'No se pudo consultar o validar la fuente ADIF.', fetched_at: Math.trunc(clock()) };
    }
  }
  return presentLimitations(state.limitations, clock());
}

export function resetWorkerState() {
  rtCache.reset();
  state.catalog = null;
  state.catalogFetchedAt = 0;
  state.catalogAttempt = 0;
  state.cancellations = null;
  state.cancellationsAttempt = 0;
  state.limitations = null;
  state.limitationsAttempt = 0;
  state.alerts = null;
  state.alertsAttempt = 0;
}

export async function handleRequest(request, env = {}, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const clock = options.clock || (() => Date.now() / 1000);
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }
  if (request.method !== 'GET') {
    return jsonResponse(request, { error: 'Método no permitido' }, 405);
  }
  const url = new URL(request.url);
  if (url.pathname === '/' || url.pathname === '/health') {
    return jsonResponse(request, {
      service: 'vialab-live',
      endpoints: ['/api/cancelaciones-av', '/api/limitaciones', '/api/alertas-cercanias', ...RT_ROUTES.keys()],
      attribution: 'Renfe Operadora · Adif · fuentes públicas fijas',
    });
  }
  try {
    const rtKinds = RT_ROUTES.get(url.pathname);
    if (rtKinds) return rawJsonResponse(request, await rtCache.snapshot(fetchImpl, clock, USER_AGENT, rtKinds));
    if (url.pathname === '/api/cancelaciones-av') {
      return jsonResponse(request, await cancellationsSnapshot(env, fetchImpl, clock));
    }
    if (url.pathname === '/api/alertas-cercanias') {
      return jsonResponse(request, await alertsSnapshot(fetchImpl, clock));
    }
    if (url.pathname === '/api/limitaciones') {
      return jsonResponse(request, await limitationsSnapshot(fetchImpl, clock));
    }
  } catch (_) {
    return jsonResponse(request, { error: 'Fuente no disponible' }, 502);
  }
  return jsonResponse(request, { error: 'No encontrado' }, 404);
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
