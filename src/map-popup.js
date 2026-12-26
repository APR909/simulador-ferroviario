/** Keep Leaflet popups readable above the custom map overlay cards. */

const OVERLAY_SELECTOR = '.map-card, .map-legend, .map-notice, .ltv-map-status, .timetable-map-notice, .timetable-base, .leaflet-control-zoom, .timetable-focus-top, .timetable-focus-panel';

function overlayBoxes(map) {
  const wrap = map.getContainer()?.closest('.map-wrap');
  if (!wrap) return [];
  return [...wrap.querySelectorAll(OVERLAY_SELECTOR)].filter(element => {
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    // On mobile the OSM card is static, but the zoom control still covers the popup close button.
    return element.classList.contains('leaflet-control-zoom') || style.position !== 'static';
  }).map(element => element.getBoundingClientRect());
}

function overlap(a, b) {
  const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return x > 1 && y > 1 ? { x, y } : null;
}

function nudgePopupClear(map, popup) {
  const popupEl = popup?.getElement?.();
  if (!popupEl) return;
  for (let attempt = 0; attempt < 3; attempt++) {
    const popupRect = popupEl.getBoundingClientRect();
    let panX = 0, panY = 0;
    for (const box of overlayBoxes(map)) {
      const hit = overlap(popupRect, box);
      if (!hit) continue;
      const overlayMidX = (box.left + box.right) / 2;
      const overlayMidY = (box.top + box.bottom) / 2;
      const popupMidX = (popupRect.left + popupRect.right) / 2;
      const popupMidY = (popupRect.top + popupRect.bottom) / 2;
      // Leaflet panBy moves the centre in projected pixels: negative y shifts
      // the visible content, including the popup, downward on screen.
      if (hit.y <= hit.x) panY += overlayMidY <= popupMidY ? -(hit.y + 14) : (hit.y + 14);
      else panX += overlayMidX <= popupMidX ? -(hit.x + 14) : (hit.x + 14);
    }
    if (!panX && !panY) return;
    map.panBy([panX, panY], { animate: false });
  }
}

export function bindPopupOverlayGuard(map) {
  const wrap = map.getContainer()?.closest('.map-wrap');
  map.on('popupopen', event => {
    wrap?.classList.add('has-map-popup');
    requestAnimationFrame(() => nudgePopupClear(map, event.popup));
  });
  map.on('popupclose', () => {
    wrap?.classList.remove('has-map-popup');
  });
}
