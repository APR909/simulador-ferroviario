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

async function installMapHook(page) {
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
}

function controlVisible(box, viewport) {
  return box && box.width >= 20 && box.height >= 20
    && box.left >= -1 && box.top >= -1
    && box.right <= viewport.width + 1 && box.bottom <= viewport.height + 1;
}

async function assertFocusControls(page, viewport, label) {
  const selectors = [
    '#timetableFocusExit',
    '#timetableFocusRefreshHud',
    '#timetableFocusToggle',
    '#timetableFocusRefresh',
    '.timetable-map-wrap .leaflet-control-zoom-in',
    '.timetable-map-wrap .leaflet-control-zoom-out',
  ];
  for (const selector of selectors) {
    const box = await boxes(page, selector);
    assert.equal(controlVisible(box, viewport), true, `${label}: ${selector} debe seguir visible y dentro del viewport`);
    const clickable = await page.locator(selector).evaluate(node => {
      const rect = node.getBoundingClientRect();
      const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return Boolean(top && (top === node || node.contains(top)));
    });
    assert.equal(clickable, true, `${label}: ${selector} debe seguir siendo pulsable`);
  }
}

async function maxVisibleStationGap(page) {
  return page.evaluate(() => {
    const mapEl = document.getElementById('timetableMap');
    const leaflet = window.__vialabMaps?.find(item => item.getContainer?.() === mapEl);
    if (!leaflet) return { error: 'mapa ausente', maxGap: Infinity };
    const mapRect = mapEl.getBoundingClientRect();
    const stations = [];
    const lines = [];
    leaflet.eachLayer(layer => {
      if (layer.getLatLng && Number.isFinite(layer.options?.radius)) stations.push(layer.getLatLng());
      if (layer.getLatLngs) lines.push(layer);
    });
    const route = lines.find(layer => {
      const latlngs = layer.getLatLngs?.();
      const flat = Array.isArray(latlngs?.[0]) ? latlngs.flat(Infinity) : latlngs;
      return Array.isArray(flat) && flat.length > 8;
    }) || lines[0];
    const path = route?.getElement?.() || route?._path;
    if (!path?.getTotalLength || !path.getScreenCTM) return { error: 'trazado SVG ausente', maxGap: Infinity, stations: stations.length };
    const svg = path.ownerSVGElement;
    const length = path.getTotalLength();
    const samples = [];
    const steps = Math.min(500, Math.max(60, Math.floor(length / 6)));
    for (let i = 0; i <= steps; i++) {
      const point = path.getPointAtLength(length * i / steps);
      const svgPoint = svg.createSVGPoint();
      svgPoint.x = point.x; svgPoint.y = point.y;
      const screen = svgPoint.matrixTransform(path.getScreenCTM());
      samples.push({ x: screen.x - mapRect.left, y: screen.y - mapRect.top });
    }
    let maxGap = 0, visible = 0;
    for (const latlng of stations) {
      const expected = leaflet.latLngToContainerPoint(latlng);
      if (expected.x < 8 || expected.y < 8 || expected.x > mapRect.width - 8 || expected.y > mapRect.height - 8) continue;
      visible += 1;
      let best = Infinity;
      for (const sample of samples) best = Math.min(best, Math.hypot(sample.x - expected.x, sample.y - expected.y));
      maxGap = Math.max(maxGap, best);
    }
    const latlngs = route.getLatLngs?.();
    const flat = Array.isArray(latlngs?.[0]) ? latlngs.flat(Infinity) : latlngs;
    let routeGap = 0, routeVisible = 0;
    for (const latlng of flat || []) {
      if (!latlng || !Number.isFinite(latlng.lat)) continue;
      const expected = leaflet.latLngToContainerPoint(latlng);
      if (expected.x < 8 || expected.y < 8 || expected.x > mapRect.width - 8 || expected.y > mapRect.height - 8) continue;
      routeVisible += 1;
      let best = Infinity;
      for (const sample of samples) best = Math.min(best, Math.hypot(sample.x - expected.x, sample.y - expected.y));
      routeGap = Math.max(routeGap, best);
      if (routeVisible >= 12) break;
    }
    return { maxGap: Math.max(maxGap, routeGap), visible: Math.max(visible, routeVisible), samples: samples.length, zoom: leaflet.getZoom() };
  });
}

async function zoomWithButtons(page) {
  await page.locator('.timetable-map-wrap .leaflet-control-zoom-in').click();
  await page.waitForTimeout(450);
  await page.locator('.timetable-map-wrap .leaflet-control-zoom-out').click();
  await page.waitForTimeout(450);
}

async function zoomWithWheel(page) {
  const box = await page.locator('#timetableMap').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -350);
  await page.waitForTimeout(450);
  await page.mouse.wheel(0, 350);
  await page.waitForTimeout(450);
}

async function measureFocusBudget(page, throttle = 4) {
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  await page.evaluate(() => {
    window.__focusLongTasks = [];
    try {
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) window.__focusLongTasks.push(entry.duration);
      }).observe({ type: 'longtask', buffered: false });
    } catch (_) {}
  });
  await page.waitForTimeout(3200);
  const idle = await page.evaluate(() => {
    const tasks = window.__focusLongTasks || [];
    return { count: tasks.length, max: tasks.length ? Math.max(...tasks) : 0 };
  });
  const zoomMs = await page.evaluate(async () => {
    const mapEl = document.getElementById('timetableMap');
    const leaflet = window.__vialabMaps.find(item => item.getContainer?.() === mapEl);
    const started = performance.now();
    leaflet.setZoom(leaflet.getZoom() + 0.5, { animate: true });
    await new Promise(resolve => leaflet.once('zoomend', resolve));
    return performance.now() - started;
  });
  await client.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await client.detach();
  return { idle, zoomMs };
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
  await page.locator('#timetableRange:not([disabled])').waitFor({ state: 'attached', timeout: 45000 });
  assert.equal(await page.locator('#timetableMapFocus').isDisabled(), true);

  await page.locator('#timetableTabLine').click();
  await page.locator('#timetableLineList .timetable-line-option').first().waitFor({ timeout: 45000 });
  const lineValues = await page.locator('#timetableLineList .timetable-line-option').evaluateAll(options=>options.map(option=>option.dataset.lineLabel));
  const sevilla = lineValues.find(label => label.includes('Sevilla') || label.includes('San Bernardo') || label.startsWith('C1'));
  await page.locator(`#timetableLineList [data-line-label="${sevilla}"]`).click();
  await page.locator('#timetableMapFocus:not([disabled])').waitFor({ timeout: 15000 });
  await page.locator('#timetableMapFocus').click();
  await page.locator('#timetableFocus:not([hidden])').waitFor({ timeout: 10000 });
  const desktopMap = await boxes(page, '.timetable-map-wrap');
  assert.ok(desktopMap.width >= 1270 && desktopMap.height >= 790, 'el modo foco debe ocupar el viewport de escritorio');
  assert.ok(await page.locator('#timetableFocusStops .timetable-focus-stop').count() >= 2, 'el submenú debe listar las paradas');
  assert.match(await page.locator('#timetableFocusStops').innerText(), /min/);
  await page.locator('#timetableFocusToggle').click();
  assert.equal(await page.locator('#timetableFocusBody').isVisible(), false);
  await page.locator('#timetableFocusToggle').click();
  assert.equal(await page.locator('#timetableFocusRefresh').isVisible(), true);
  assert.equal(await page.locator('#timetableFocusRefreshHud').isVisible(), true);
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
  await page.locator('#timetableMapFocus:not([disabled])').waitFor({ timeout: 15000 });
  await page.locator('#timetableMapFocus').click();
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
  const dashed = await page.evaluate(() => [...document.querySelectorAll('#timetableMap path')].filter(path => path.getAttribute('stroke-dasharray')).length);
  assert.equal(dashed, 0, 'el modo foco no debe dejar la cuerda discontinua de estaciones');
  assert.equal(await page.locator('#timetableFocusRefreshHud').isVisible(), true);
  await page.locator('#timetableFocusRefreshHud').click();
  await page.waitForTimeout(400);
  assert.equal(await page.locator('#timetableFocus:not([hidden])').count(), 1);
  assert.ok(await page.locator('#timetableMap .timetable-selected-train').count() >= 1, 'tras actualizar, el tren seguido debe seguir en el mapa');
  await page.locator('#timetableFocusExit').click();
  await page.locator('#timetableFocus').waitFor({ state: 'hidden', timeout: 5000 });
  assert.deepEqual(errors.filter(message => !/Failed to load resource|net::ERR|openfreemap|WebGL/i.test(message)), []);
  console.log('OK · modo foco en escritorio, línea, viaje, Escape y redimensionado');
  await page.close();

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const mobileErrors = [];
  mobile.on('pageerror', error => mobileErrors.push(error.message));
  await installMapHook(mobile);
  await mobile.clock.install({ time: new Date(now) });
  await mockNetwork(mobile);
  await mobile.goto(`${url}/?lang=es#itinerarios`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await mobile.waitForFunction(() => {
    const range = document.getElementById('timetableRange');
    return Boolean(range && !range.disabled);
  }, null, { timeout: 45000 });
  await mobile.locator('#timetableTabLine').click();
  await mobile.locator('#timetableLineList .timetable-line-option').first().waitFor({ timeout: 45000 });
  const mobileLines = await mobile.locator('#timetableLineList .timetable-line-option').evaluateAll(options=>options.map(option=>option.dataset.lineLabel));
  await mobile.locator(`#timetableLineList [data-line-label="${mobileLines.find(label => label.startsWith('C1') || label.includes('Sevilla'))}"]`).click();
  await mobile.locator('#timetableTabMap').click();
  await mobile.locator('#timetableMapFocus:not([disabled])').click();
  await mobile.locator('#timetableFocus:not([hidden])').waitFor({ timeout: 10000 });
  const mobileMap = await boxes(mobile, '.timetable-map-wrap');
  assert.ok(mobileMap.width >= 380 && mobileMap.height >= 830, 'el modo foco móvil debe ocupar 390×844');
  assert.equal(await mobile.locator('#timetableFocusToggle').getAttribute('aria-expanded'), 'false');
  await mobile.locator('#timetableFocusToggle').click();
  assert.equal(await mobile.locator('#timetableFocusRefresh').isVisible(), true);
  assert.equal(await mobile.locator('#timetableFocusRefreshHud').isVisible(), true);
  const exitBox = await boxes(mobile, '#timetableFocusExit');
  const zoomBox = await boxes(mobile, '.timetable-map-wrap .leaflet-control-zoom');
  const refreshBox = await boxes(mobile, '#timetableFocusRefresh');
  const refreshHudBox = await boxes(mobile, '#timetableFocusRefreshHud');
  assert.equal(overlap(exitBox, zoomBox), false, 'Salir no debe tapar el zoom');
  assert.equal(overlap(refreshBox, zoomBox), false, 'Actualizar ahora no debe tapar el zoom');
  assert.equal(overlap(refreshHudBox, zoomBox), false, 'Actualizar ahora de la barra no debe tapar el zoom');
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  await mobile.locator('#timetableFocusExit').click();
  await mobile.locator('#timetableFocus').waitFor({ state: 'hidden', timeout: 5000 });
  assert.deepEqual(mobileErrors, []);
  console.log('OK · modo foco móvil sin botones tapados');
  await mobile.close();

  for (const viewport of [
    { name: 'desktop', width: 1280, height: 800, mobile: false },
    { name: 'mobile', width: 390, height: 844, mobile: true },
  ]) {
    const page = await browser.newPage({
      viewport: { width: viewport.width, height: viewport.height },
      isMobile: viewport.mobile,
      hasTouch: viewport.mobile,
    });
    const zoomErrors = [];
    page.on('pageerror', error => zoomErrors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') zoomErrors.push(message.text()); });
    await installMapHook(page);
    await page.clock.install({ time: new Date(now) });
    await mockNetwork(page);
    await page.goto(`${url}/?lang=es#itinerarios`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForFunction(() => {
      const range = document.getElementById('timetableRange');
      return Boolean(range && !range.disabled);
    }, null, { timeout: 45000 });
    await page.locator('#timetableTabLine').click();
    await page.locator('#timetableLineList .timetable-line-option').first().waitFor({ timeout: 45000 });
    const labels = await page.locator('#timetableLineList .timetable-line-option').evaluateAll(options=>options.map(option=>option.dataset.lineLabel));
    await page.locator(`#timetableLineList [data-line-label="${labels.find(label => label.startsWith('C1') || label.includes('Sevilla'))}"]`).click();
    if (viewport.mobile) await page.locator('#timetableTabMap').click();
    await page.locator('#timetableMapFocus:not([disabled])').click();
    await page.locator('#timetableFocus:not([hidden])').waitFor({ timeout: 10000 });
    await page.clock.resume();
    if (viewport.mobile) await page.locator('#timetableFocusToggle').click();
    await page.waitForTimeout(1200);
    await assertFocusControls(page, viewport, `${viewport.name} foco inicial`);
    const beforeGap = await maxVisibleStationGap(page);
    assert.ok(beforeGap.visible >= 1, `${viewport.name}: debe haber paradas visibles antes del zoom`);
    assert.ok(beforeGap.maxGap <= 18, `${viewport.name}: el trazado debe coincidir con las paradas antes del zoom (${beforeGap.maxGap})`);

    const budget = await measureFocusBudget(page, viewport.mobile ? 6 : 4);
    assert.ok(budget.idle.max < 450, `${viewport.name}: el modo foco no debe bloquear el hilo principal (${budget.idle.max.toFixed(0)} ms)`);
    assert.ok(budget.zoomMs < 2500, `${viewport.name}: el zoom animado debe terminar sin atascos (${budget.zoomMs.toFixed(0)} ms)`);

    await zoomWithButtons(page);
    await assertFocusControls(page, viewport, `${viewport.name} tras botones +/-`);
    const buttonGap = await maxVisibleStationGap(page);
    assert.ok(buttonGap.visible >= 1, `${viewport.name}: deben quedar paradas visibles tras +/-`);
    assert.ok(buttonGap.maxGap <= 18, `${viewport.name}: el trazado debe seguir alineado tras +/- (${buttonGap.maxGap})`);

    await zoomWithWheel(page);
    await assertFocusControls(page, viewport, `${viewport.name} tras rueda`);
    const wheelGap = await maxVisibleStationGap(page);
    assert.ok(wheelGap.maxGap <= 18, `${viewport.name}: el trazado debe seguir alineado tras la rueda (${wheelGap.maxGap})`);

    if (viewport.mobile) {
      const box = await page.locator('#timetableMap').boundingBox();
      const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
      const client = await page.context().newCDPSession(page);
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx - 36, y: cy }, { x: cx + 36, y: cy }] });
      await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: cx - 80, y: cy }, { x: cx + 80, y: cy }] });
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(500);
      await client.detach();
      await assertFocusControls(page, viewport, 'mobile tras pellizco');
      const pinchGap = await maxVisibleStationGap(page);
      assert.ok(pinchGap.maxGap <= 18, `mobile: el trazado debe seguir alineado tras el pellizco (${pinchGap.maxGap})`);
    }

    await page.screenshot({ path: `/opt/cursor/artifacts/focus-zoom-${viewport.name}.png`, fullPage: false });
    const unexpected = zoomErrors.filter(message => !/Failed to load resource|net::ERR|openfreemap|WebGL|favicon/i.test(message));
    assert.deepEqual(unexpected, []);
    console.log(`OK · modo foco ${viewport.name}: rendimiento, zoom y alineación`);
    await page.close();
  }

  const normal = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await installMapHook(normal);
  await normal.clock.install({ time: new Date(now) });
  await mockNetwork(normal);
  await normal.goto(`${url}/?lang=es#itinerarios`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await normal.locator('#timetableRange:not([disabled])').waitFor({ state: 'attached', timeout: 45000 });
  await normal.locator('#timetableTabLine').click();
  await normal.locator('#timetableLineList .timetable-line-option').first().waitFor({ timeout: 45000 });
  const normalLabels = await normal.locator('#timetableLineList .timetable-line-option').evaluateAll(options=>options.map(option=>option.dataset.lineLabel));
  await normal.locator(`#timetableLineList [data-line-label="${normalLabels.find(label => label.startsWith('C1') || label.includes('Sevilla'))}"]`).click();
  await normal.waitForTimeout(600);
  await zoomWithButtons(normal);
  const normalZoom = await boxes(normal, '.timetable-map-wrap .leaflet-control-zoom-in');
  assert.equal(controlVisible(normalZoom, { width: 1280, height: 800 }), true, 'fuera del modo foco el zoom debe seguir visible');
  await normal.close();
} finally {
  await browser.close();
}
