import { initializeNationalMap } from './national.js?v=40';
import { initializeTimetableView } from './timetable-ui.js?v=38';
import { initializeTheme } from './theme.js?v=12';
import { initializeI18n, t } from './i18n.js';

initializeI18n();
initializeTheme();

function bindNationalLayersSheet() {
  const toggle = document.getElementById('nationalLayersToggle');
  const sidebar = document.getElementById('nationalSidebar');
  if (!toggle || !sidebar) return;
  const mobile = window.matchMedia('(max-width:650px)');
  const setOpen = open => {
    sidebar.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = t(open ? 'national.layersClose' : 'national.layersOpen');
  };
  toggle.addEventListener('click', () => setOpen(!sidebar.classList.contains('is-open')));
  mobile.addEventListener?.('change', () => { if (!mobile.matches) setOpen(false); });
  window.addEventListener('vialab:langchange', () => {
    toggle.textContent = t(sidebar.classList.contains('is-open') ? 'national.layersClose' : 'national.layersOpen');
  });
}
bindNationalLayersSheet();

const $ = id => document.getElementById(id);
const BASE_ATTRIBUTION = '<a href="https://openfreemap.org/" target="_blank" rel="noopener noreferrer">OpenFreeMap</a> &copy; <a href="https://openmaptiles.org/" target="_blank" rel="noopener noreferrer">OpenMapTiles</a> &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>';

/**
 * OpenFreeMap serves vector tiles without an API key. If the renderer or
 * network is unavailable we keep the included railway data on the grid,
 * instead of displaying blocked raster-tile images.
 */
async function initializeBasemap(targetMap, status, retry) {
  status.textContent = t('basemap.connecting');
  status.parentElement.classList.remove('unavailable');
  retry.hidden = true;
  let layer = null;
  let timeout = null;
  let styleTimeout = null;
  let finished = false;
  let ready = false;
  let failures = 0;
  let addedAttribution = false;
  let themeListener = null;
  let switchingStyle = false;
  const styleForTheme = () => document.documentElement.dataset.theme === 'dark'
    ? 'https://tiles.openfreemap.org/styles/dark'
    : 'https://tiles.openfreemap.org/styles/positron';
  let activeStyle = styleForTheme();

  const fallback = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timeout);
    clearTimeout(styleTimeout);
    if (themeListener) window.removeEventListener('vialab:themechange', themeListener);
    if (layer && targetMap.hasLayer(layer)) {
      try { targetMap.removeLayer(layer); } catch (_) { layer.getContainer?.()?.remove(); }
    }
    if (addedAttribution) targetMap.attributionControl.removeAttribution(BASE_ATTRIBUTION);
    status.textContent = t('basemap.unavailable');
    status.parentElement.classList.add('unavailable');
    retry.hidden = false;
  };

  try {
    // MapLibre 6 requires WebGL2. The railway overlays themselves do not.
    const probe = document.createElement('canvas').getContext('webgl2');
    if (!probe) { fallback(); return; }
    probe.getExtension('WEBGL_lose_context')?.loseContext();

    // Standalone HTML provides Blob URLs; the modular app loads local files.
    const embedded = window.RAIL_BASEMAP_URLS || {};
    const libraryUrl = embedded.library || new URL('../vendor/maplibre-gl.mjs', import.meta.url).href;
    const workerUrl = embedded.worker || new URL('../vendor/maplibre-gl-worker.mjs', import.meta.url).href;
    const pluginUrl = embedded.plugin || new URL('../vendor/leaflet-maplibre-gl.js?v=16', import.meta.url).href;
    const maplibre = await import(libraryUrl);
    maplibre.setWorkerUrl(workerUrl);
    window.maplibregl = maplibre;
    await import(pluginUrl);
    if (typeof L.maplibreGL !== 'function') throw new Error(t('basemap.adapter'));

    layer = L.maplibreGL({
      style: activeStyle,
      interactive: false,
      attributionControl: false,
      renderWorldCopies: false
    });
    layer.addTo(targetMap);
    const vectorMap = layer.getMaplibreMap();
    themeListener = () => {
      const next = styleForTheme();
      if (finished || !ready || next === activeStyle) return;
      activeStyle = next;
      failures = 0;
      switchingStyle = true;
      status.textContent = t('basemap.switching');
      clearTimeout(styleTimeout);
      styleTimeout = setTimeout(() => { if (switchingStyle) fallback(); }, 10000);
      try { vectorMap.setStyle(next); } catch (_) { fallback(); }
    };
    window.addEventListener('vialab:themechange', themeListener);
    const missingImage = { width: 1, height: 1, data: new Uint8Array(4) };
    const resolveMissingImage = id => {
      if (!id || vectorMap.hasImage(id)) return;
      // OpenFreeMap styles reference sprite icons that are not always packed.
      try { vectorMap.addImage(id, missingImage); } catch (_) { /* already added */ }
    };
    vectorMap.setMissingStyleImageResolver(resolveMissingImage);
    vectorMap.on('styleimagemissing', event => resolveMissingImage(event?.id));
    vectorMap.on('style.load', () => {
      if (finished) return;
      switchingStyle = false;
      clearTimeout(styleTimeout);
      if (ready) status.textContent = t('basemap.ready');
      if (activeStyle.endsWith('/dark')) {
        // The upstream dark style uses very dim labels. Lift the place names
        // without changing the source tiles or painting over railway layers.
        for (const layer of vectorMap.getStyle()?.layers || []) {
          if (layer.type === 'symbol' && layer.id.startsWith('place_')) vectorMap.setPaintProperty(layer.id,'text-color','#a9bdb2');
          else if (layer.type === 'symbol' && layer.id.startsWith('highway_name')) vectorMap.setPaintProperty(layer.id,'text-color','#8b9c94');
          else if (layer.id === 'water_name') vectorMap.setPaintProperty(layer.id,'text-color','#7e959b');
        }
      }
    });
    vectorMap.on('load', () => {
      if (finished) return;
      ready = true;
      clearTimeout(timeout);
      if (!addedAttribution) {
        targetMap.attributionControl.addAttribution(BASE_ATTRIBUTION);
        addedAttribution = true;
      }
      status.textContent = t('basemap.ready');
      themeListener(); // Apply a theme change made while the first style loaded.
    });
    vectorMap.on('error', event => {
      failures++;
      console.warn(t('basemap.resource'), event.error?.message || t('basemap.unknown'));
      // A failed style, or repeated failed tile/glyph loads, means the base
      // is unusable. Keep trains and track overlays instead.
      if (!ready || switchingStyle || failures >= 4) fallback();
    });
    vectorMap.on('webglcontextlost', fallback);
    timeout = setTimeout(() => { if (!ready) fallback(); }, 15000);
  } catch (error) {
    console.warn(t('basemap.start'), error.message);
    fallback();
  }
}

let nationalPromise=null, timetablePromise=null, timetableController=null, activeView='espana';
async function changeView(view,updateHash=true) {
  if (!['espana','itinerarios'].includes(view)) return;
  activeView=view;
  if (view!=='itinerarios' && timetableController) timetableController.hide();
  $('nationalView').hidden=view!=='espana'; $('timetableView').hidden=view!=='itinerarios';
  for (const [id,current] of [['showNational','espana'],['showTimetable','itinerarios']]) {
    $(id).classList.toggle('active',view===current); $(id).setAttribute('aria-pressed',String(view===current));
  }
  if (updateHash) {
    try {
      const next=`#${view}`;
      if (location.hash!==next) history.pushState({view},'',next);
    } catch (_) { /* file:// sandbox */ }
  }
  const skip=document.getElementById('skipLink');
  if (skip) {
    skip.setAttribute('href', view==='itinerarios' ? '#timetableMap' : '#nationalMap');
    skip.textContent = t(view==='itinerarios' ? 'skip.timetable' : 'skip.national');
  }
  if (view==='espana') {
    if (!nationalPromise) nationalPromise=initializeNationalMap(initializeBasemap);
    try {
      const controller=await nationalPromise;
      if (activeView==='espana') controller.show();
    } catch (error) {
      $('nationalNotice').textContent=t('network.startError',{error:error.message});
      console.error(error);
      nationalPromise=null;
    }
  } else {
    if (!timetablePromise) timetablePromise=initializeTimetableView(initializeBasemap);
    try {
      const controller=await timetablePromise;
      timetableController=controller;
      if (activeView==='itinerarios') controller.show();else controller.hide();
    } catch (error) {
      $('timetableDatasetStatus').textContent=t('timeline.startError',{error:error.message});
      console.error(error);
      timetablePromise=null;
    }
  }
}
$('showNational').addEventListener('click',()=>changeView('espana'));
$('showTimetable').addEventListener('click',()=>changeView('itinerarios'));
function viewFromHash() {
  return location.hash==='#itinerarios' ? 'itinerarios' : 'espana';
}
function syncViewFromHash() {
  const view=viewFromHash();
  changeView(view,false);
  try { history.replaceState({view},'',`#${view}`); } catch (_) { /* file:// sandbox */ }
}
syncViewFromHash();
window.addEventListener('popstate',syncViewFromHash);
window.addEventListener('hashchange',syncViewFromHash);
