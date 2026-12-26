// Browser checks for Itinerarios focus mode.
// Run after starting servidor.py on port 8000: node tests/browser-focus.mjs
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const url = process.env.VIALAB_URL || 'http://127.0.0.1:8000';
const now = Date.parse('2026-10-31T00:30:00+01:00');
const first = Date.parse('2026-10-30T23:50:00+01:00');
const last = Date.parse('2026-10-31T00:50:00+01:00');
const fixture = {
  schema: 1, timezone: 'Europe/Madrid', start_date: '2026-10-30', days: 4, generated_at: '2026-10-31T00:00:00Z',
  sources: [
    { id: 'av', label: 'AV', included_from: '2026-10-30', included_until: '2026-11-02' },
    { id: 'cer', label: 'Cercanías', included_from: '2026-10-30', included_until: '2026-11-02' },
  ],
  stops: [['51003', 'Sevilla Santa Justa', 37.3924, -5.9748], ['51100', 'San Bernardo', 37.3775, -5.9795], ['51405', 'Cádiz', 36.529, -6.288]],
  trips: [
    [0, '01307', 'Media Distancia', '1', [0, 23 * 3600 + 50 * 60, 23 * 3600 + 50 * 60, 1, 24 * 3600 + 5 * 60, 24 * 3600 + 7 * 60, 2, 24 * 3600 + 50 * 60, 24 * 3600 + 50 * 60]],
    [1, '23502', 'C1', '1', [0, 23 * 3600 + 40 * 60, 23 * 3600 + 40 * 60, 1, 24 * 3600 + 50 * 60, 24 * 3600 + 50 * 60]],
  ],
};

async function mockNetwork(page) {
  await page.route('**/data/itinerarios-renfe.json', route => route.fulfill({ json: fixture }));
  await page.route('**/api/trenes**', route => route.fulfill({ status: 404, body: 'static' }));
  await page.route('https://radardetrenes.com/api/v1/fleet?type=all', async route => {
    const current = await page.evaluate(() => Date.now()).catch(() => now);
    const time = new Date(current).toISOString();
    const trains = [{
      id: 'md-01307', trainCode: '01307', type: 'long_distance', latitude: 37.385, longitude: -5.976, timestamp: time,
      originCode: '51003', destinationCode: '51405', originName: 'Sevilla Santa Justa', destinationName: 'Cádiz',
      productName: 'Media Distancia', nextStationName: 'San Bernardo',
    }];
    return route.fulfill({ json: { updatedAt: time, count: trains.length, trains } });
  });
  await page.route('https://radardetrenes.com/api/v1/stations/*/board-renfe', async route => {
    const code = route.request().url().split('/').at(-2);
    const current = await page.evaluate(() => Date.now());
    const base = { trainCode: '01307', stationCode: code, originCode: '51003', destinationCode: '51405', trafficType: 'AVLDMD', timestamp: current };
    const dep = code === '51003' ? [{ ...base, plannedTime: first, timeType: 'REAL', delayMinutes: 5 }] : [];
    const arr = code === '51100' ? [{ ...base, plannedTime: Date.parse('2026-10-31T00:05:00+01:00'), timeType: 'ESTIMATED', delayMinutes: 8 }] : [];
    const lastArr = code === '51405' ? [{ ...base, plannedTime: last, timeType: 'ESTIMATED', delayMinutes: 10 }] : [];
    return route.fulfill({ json: { updatedAt: current, departures: dep, arrivals: [...arr, ...lastArr] } });
  });
}

function overlap(a, b) {
  return a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
}

async function boxes(page, selector) {
  return page.locator(selector).evaluate(node => {
    const rect = node.getBoundingClientRect();
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
  });
}

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const timer = setInterval(() => {
      if (!window.L || window.L.__vialabWrapped) return;
      window.L.__vialabWrapped = true;
      const original = window.L.map;
      window.L.map = function (...args) {
        const map = original.apply(this, args);
        (window.__vialabMaps ??= []).push(map);
        return map;
      };
      clearInterval(timer);
    }, 5);
  });
  await page.clock.install({ time: new Date(now) });
  await mockNetwork(page);
  await page.goto(`${url}/?lang=es#itinerarios`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.locator('#timetableRange:not([disabled])').waitFor({ timeout: 45000 });
  assert.equal(await page.locator('#timetableMapFocus').isDisabled(), true);

  await page.locator('#timetableTabLine').click();
  await page.locator('#timetableLineSelect:not([disabled])').waitFor({ timeout: 45000 });
  const lineValues = await page.locator('#timetableLineSelect option').evaluateAll(options => options.map(option => option.textContent));
  const sevilla = lineValues.find(label => label.includes('Sevilla') || label.includes('San Bernardo') || label.startsWith('C1'));
  await page.locator('#timetableLineSelect').selectOption({ label: sevilla });
  await page.locator('#timetableLineFocus:not([disabled])').waitFor({ timeout: 15000 });
  await page.locator('#timetableLineFocus').click();
  await page.locator('#timetableFocus:not([hidden])').waitFor({ timeout: 10000 });
  const desktopMap = await boxes(page, '.timetable-map-wrap');
  assert.ok(desktopMap.width >= 1270 && desktopMap.height >= 790, 'el modo foco debe ocupar el viewport de escritorio');
  assert.ok(await page.locator('#timetableFocusStops .timetable-focus-stop').count() >= 2, 'el submenú debe listar las paradas');
  assert.match(await page.locator('#timetableFocusStops').innerText(), /min/);
  await page.locator('#timetableFocusToggle').click();
  assert.equal(await page.locator('#timetableFocusBody').isVisible(), false);
  await page.locator('#timetableFocusToggle').click();
  assert.equal(await page.locator('#timetableFocusRefresh').isVisible(), true);
  await page.keyboard.press('Escape');
  await page.locator('#timetableFocus').waitFor({ state: 'hidden', timeout: 5000 });
  await page.waitForTimeout(250);
  const restored = await page.evaluate(() => {
    const wrap = document.querySelector('.timetable-map-wrap'), mapEl = document.getElementById('timetableMap');
    const leaflet = window.__vialabMaps?.find(item => item.getContainer?.() === mapEl);
    const size = leaflet?.getSize?.();
    return { wrapW: wrap.clientWidth, wrapH: wrap.clientHeight, mapW: mapEl.clientWidth, mapH: mapEl.clientHeight, leafletW: size?.x ?? 0, leafletH: size?.y ?? 0 };
  });
  assert.ok(Math.abs(restored.wrapW - restored.mapW) <= 2 && Math.abs(restored.wrapH - restored.mapH) <= 2, 'al salir el mapa debe recuperar su contenedor');
  assert.ok(Math.abs(restored.mapW - restored.leafletW) <= 3 && Math.abs(restored.mapH - restored.leafletH) <= 3, 'Leaflet debe invalidar el tamaño al salir');

  await page.locator('#timetableTabTimeline').click();
  await page.locator('#timetableResults .timetable-result').filter({ hasText: '01307' }).click();
  await page.locator('#timetableJourneyFocus:not([disabled])').waitFor({ timeout: 15000 });
  await page.locator('#timetableJourneyFocus').click();
  await page.locator('#timetableFocus:not([hidden])').waitFor({ timeout: 10000 });
  await page.locator('#timetableFocusNext').filter({ hasText: /Próxima parada|Siguiente parada|Salida/ }).waitFor({ timeout: 15000 });
  assert.match(await page.locator('#timetableFocusBasis').innerText(), /GPS publicada|horario publicado|tablón actual/);
  assert.ok(await page.locator('#timetableMap .timetable-selected-train').count() >= 1, 'el modo foco debe mostrar el icono ámbar');
  const routePoints = await page.evaluate(() => {
    const mapEl = document.getElementById('timetableMap');
    const leaflet = window.__vialabMaps?.find(item => item.getContainer?.() === mapEl);
    let longest = 0;
    leaflet?.eachLayer?.(layer => {
      const latlngs = layer.getLatLngs?.();
      const flat = Array.isArray(latlngs?.[0]) ? latlngs.flat(Infinity) : latlngs;
      if (Array.isArray(flat)) longest = Math.max(longest, flat.length);
    });
    return longest;
  });
  assert.ok(routePoints > 8, 'el modo foco debe dibujar un trazado continuo, no solo la cuerda entre paradas');
  await page.locator('#timetableFocusExit').click();
  await page.locator('#timetableFocus').waitFor({ state: 'hidden', timeout: 5000 });
  assert.deepEqual(errors.filter(message => !/Failed to load resource|net::ERR|openfreemap|WebGL/i.test(message)), []);
  console.log('OK · modo foco en escritorio, línea, viaje, Escape y redimensionado');
  await page.close();

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const mobileErrors = [];
  mobile.on('pageerror', error => mobileErrors.push(error.message));
  await mobile.clock.install({ time: new Date(now) });
  await mockNetwork(mobile);
  await mobile.goto(`${url}/?lang=es#itinerarios`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await mobile.locator('#timetableTabLine').click();
  await mobile.locator('#timetableLineSelect:not([disabled])').waitFor({ timeout: 45000 });
  const mobileLines = await mobile.locator('#timetableLineSelect option').evaluateAll(options => options.map(option => option.textContent));
  await mobile.locator('#timetableLineSelect').selectOption({ label: mobileLines.find(label => label.startsWith('C1') || label.includes('Sevilla')) });
  await mobile.locator('#timetableLineFocus:not([disabled])').click();
  await mobile.locator('#timetableFocus:not([hidden])').waitFor({ timeout: 10000 });
  const mobileMap = await boxes(mobile, '.timetable-map-wrap');
  assert.ok(mobileMap.width >= 380 && mobileMap.height >= 830, 'el modo foco móvil debe ocupar 390×844');
  assert.equal(await mobile.locator('#timetableFocusToggle').getAttribute('aria-expanded'), 'false');
  await mobile.locator('#timetableFocusToggle').click();
  assert.equal(await mobile.locator('#timetableFocusRefresh').isVisible(), true);
  const exitBox = await boxes(mobile, '#timetableFocusExit');
  const zoomBox = await boxes(mobile, '.timetable-map-wrap .leaflet-control-zoom');
  const refreshBox = await boxes(mobile, '#timetableFocusRefresh');
  assert.equal(overlap(exitBox, zoomBox), false, 'Salir no debe tapar el zoom');
  assert.equal(overlap(refreshBox, zoomBox), false, 'Actualizar ahora no debe tapar el zoom');
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  await mobile.locator('#timetableFocusExit').click();
  await mobile.locator('#timetableFocus').waitFor({ state: 'hidden', timeout: 5000 });
  assert.deepEqual(mobileErrors, []);
  console.log('OK · modo foco móvil sin botones tapados');
  await mobile.close();
} finally {
  await browser.close();
}
