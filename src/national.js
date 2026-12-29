import { LIVE_POLL_MS, summarizeLive, isExpressService } from './realtime.js?v=12';
import { fetchLivePositions } from './live-source.js?v=50';
import { createLiveMotionLayer, createLiveTrainIcon, liveIconKind, trainIndicator, trainRouteLabel } from './live-motion.js?v=50';
import { displayPosition, isGpsObservation } from './live-placement.js?v=50';
import { initializeInfrastructure, infrastructureTrackPopup } from './infrastructure.js?v=27';
import { initializeLimitations } from './limitations.js?v=50';
import { initializeCancellations } from './cancellations.js?v=50';
import { clusterByPixel, clusterIcon, shouldClusterTrains, TRAIN_OVERLAP_PX } from './cluster.js';
import { createOverlayHost, loadPublishedOverlay, parseOverlayDocument } from './map-overlay.js';
import { armSelectedLinePulse, selectedLineClass, loadSpainNetwork, loadSpainOverview } from './route-track.js?v=27';
import { bindPopupOverlayGuard } from './map-popup.js?v=28';
import { t, localeTag, formatLocaleNumber } from './i18n.js';

// National infrastructure is an OSM way extract, not a list of services.
const NATIONAL_STYLE = {
  service:{color:'#a8b9ac',weight:0.7,opacity:.32,pane:'nat-service'},
  rail:{color:'#6a877a',weight:1.05,opacity:.7,pane:'nat-rail'},
  narrow:{color:'#3d8d94',weight:1.05,opacity:.68,pane:'nat-narrow'},
  urban:{color:'#8d79a3',weight:0.9,opacity:.5,pane:'nat-urban'},
  highspeed:{color:'#c56b56',weight:1.55,opacity:.86,pane:'nat-highspeed'},
};
const NATIONAL_SIMPLE_TRACKS = ['highspeed','rail','narrow'];
const NATIONAL_ORDER = ['service','rail','narrow','urban','highspeed'];
const NATIONAL_DARK_COLORS={service:'#779588',rail:'#a2cbb7',narrow:'#68d0db',urban:'#d2aaf2',highspeed:'#ff9676'};
function nationalCurrentStyle(key, zoom = 6) {
  const base={...NATIONAL_STYLE[key], color:document.documentElement.dataset.theme==='dark' ? NATIONAL_DARK_COLORS[key] : NATIONAL_STYLE[key].color};
  if (zoom < 8) return {...base, weight:Math.max(0.65, base.weight * 0.72), opacity:Math.min(base.opacity, 0.78)};
  if (zoom >= 12) return {...base, weight:base.weight * 1.35, opacity:Math.min(1, base.opacity + 0.08)};
  return base;
}
const NATIONAL_REGIONS = {
  peninsula:{labelKey:'region.peninsulaLabel',bounds:[[35.05,-9.80],[44.20,4.60]]},
  canarias:{labelKey:'region.canarias',bounds:[[27.52,-18.35],[29.70,-13.05]]},
  toda:{labelKey:'region.toda',bounds:[[27.45,-18.50],[44.25,4.65]]},
};
const nationalEl = id => document.getElementById(id);
function nationalClock() {
  return new Intl.DateTimeFormat(localeTag(), {
    timeZone:'Europe/Madrid',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',
  });
}

export function isRecognizedExpress(serviceName) {
  return isExpressService(serviceName);
}

/** Return only observations allowed by the toggles; never invent a position. */
export function selectNationalVehicles(summary, options) {
  return summary.vehicles.filter(vehicle => {
    if (vehicle.source==='cercanias') return options.commuter && !options.expressOnly;
    if (vehicle.source==='larga_distancia') return options.longDistance && (!options.expressOnly || isRecognizedExpress(vehicle.service_name));
    return false;
  });
}

function nationalDisplayTime(value) {
  if (!Number.isFinite(value) || value<=0) return t('time.unknown');
  const d=new Date(value*1000);
  return Number.isFinite(d.getTime()) ? nationalClock().format(d) : t('time.unknown');
}
function nationalFeedStatus(feed) {
  if (feed.status==='stale') return t('feed.stale',{time:nationalDisplayTime(feed.header_timestamp)});
  if (feed.status==='error') return t('feed.unavailable');
  const notes=[];
  if (feed.excluded_stale) notes.push(t('feed.excludedStale',{n:feed.excluded_stale}));
  if (feed.excluded_ambiguous) notes.push(t('feed.excludedAmbiguous',{n:feed.excluded_ambiguous}));
  if (feed.excluded_reported_stale) notes.push(t('feed.excludedReported',{n:feed.excluded_reported_stale}));
  if (feed.feed_time_fallback) notes.push(t('feed.noGps',{n:feed.feed_time_fallback}));
  if (feed.excluded_invalid) notes.push(t('feed.excludedInvalid',{n:feed.excluded_invalid}));
  if (feed.stale) notes.push(t('feed.cached'));
  const prefix=feed.source_provider==='radar' ? t('feed.radarPrefix') : feed.source_provider==='renfe' ? t('feed.renfePrefix') : t('feed.prefix');
  if (feed.source_provider==='radar') {
    if(feed.access_mode==='browser')notes.push(t('feed.browser'));
    else if(feed.direct_status)notes.push(feed.direct_status==='partial' ? t('feed.directPartial') : t('feed.directStale'));
  }
  return `${prefix} ${nationalDisplayTime(feed.header_timestamp)}${notes.length ? ' · '+notes.join(' · ') : ''}`;
}
function nationalStatusClass(feed) { return feed.status==='fresh' ? 'feed-status-ok' : 'feed-status-warn'; }

/**
 * A grid prevents a click on one way from scanning every way in the country.
 * Geometry is still rendered as a few Canvas multipolylines, not 45k DOM nodes.
 */
function nationalIndexFeatures(features) {
  const grid=new Map(), wide=[], entries=[];
  const scale=2; // 0.5 degree cells
  for (const feature of features) {
    const points=feature[6]; if (!Array.isArray(points) || points.length<2) continue;
    let south=Infinity,north=-Infinity,west=Infinity,east=-Infinity;
    for (const point of points) {
      if (!Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) continue;
      south=Math.min(south,point[0]); north=Math.max(north,point[0]); west=Math.min(west,point[1]); east=Math.max(east,point[1]);
    }
    if (!Number.isFinite(south)) continue;
    const index=entries.length; entries.push({feature,south,north,west,east});
    const y0=Math.floor(south*scale),y1=Math.floor(north*scale),x0=Math.floor(west*scale),x1=Math.floor(east*scale);
    if ((y1-y0+1)*(x1-x0+1)>200) { wide.push(index); continue; }
    for (let y=y0;y<=y1;y++) for (let x=x0;x<=x1;x++) {
      const key=`${y},${x}`;
      if (!grid.has(key)) grid.set(key,[]);
      grid.get(key).push(index);
    }
  }
  return {grid,wide,entries,scale};
}
function nationalNearestFeature(map,index,latlng,isVisible) {
  const target=map.latLngToContainerPoint(latlng), tolerance=9;
  const cornerA=map.containerPointToLatLng([target.x-tolerance,target.y-tolerance]);
  const cornerB=map.containerPointToLatLng([target.x+tolerance,target.y+tolerance]);
  const south=Math.min(cornerA.lat,cornerB.lat),north=Math.max(cornerA.lat,cornerB.lat);
  const west=Math.min(cornerA.lng,cornerB.lng),east=Math.max(cornerA.lng,cornerB.lng);
  const candidates=new Set(index.wide);
  for (let y=Math.floor(south*index.scale);y<=Math.floor(north*index.scale);y++) {
    for (let x=Math.floor(west*index.scale);x<=Math.floor(east*index.scale);x++) {
      for (const i of index.grid.get(`${y},${x}`)||[]) candidates.add(i);
    }
  }
  let best=null,bestDistance=tolerance;
  for (const i of candidates) {
    const entry=index.entries[i], feature=entry.feature;
    if (!isVisible(feature[1]) || entry.north<south || entry.south>north || entry.east<west || entry.west>east) continue;
    let previous=null;
    for (const point of feature[6]) {
      const projected=map.latLngToContainerPoint(point);
      if (previous) {
        const distance=L.LineUtil.pointToSegmentDistance(target,previous,projected);
        if (distance<bestDistance) { bestDistance=distance; best=feature; }
      }
      previous=projected;
    }
  }
  return best;
}
function nationalTextElement(tag,text) {
  const element=document.createElement(tag); element.textContent=text; return element;
}
function nationalTrackPopup(feature) {
  const groups={highspeed:t('track.highspeed'),rail:t('track.rail'),narrow:t('track.narrow'),urban:t('track.urban'),service:t('track.service')};
  const tags={railway:feature[5],name:feature[2],ref:feature[3],maxspeed:feature[4],...(feature[7] || {})};
  return infrastructureTrackPopup({id:feature[0],tags,name:feature[2],groupLabel:groups[feature[1]] || t('track.osm')});
}
function nationalFixSourceLabel(vehicle) {
  if (vehicle.source_provider==='renfe') return t('popup.fixRenfe');
  if (vehicle.fix_source==='gps') return t('popup.fixGps');
  if (vehicle.fix_source==='feed') return t('popup.fixFeed');
  if (vehicle.fix_source==='synthetic') return t('popup.fixSynthetic');
  return t('popup.fixUnknown');
}
function nationalLivePopup(vehicle) {
  const popup=document.createElement('div'); popup.className='national-popup';
  const source=vehicle.source_provider==='radar' ? t('popup.radar') :
    vehicle.source==='cercanias' ? t('popup.commuter') : t('popup.long');
  popup.append(nationalTextElement('small',source));
  popup.append(nationalTextElement('strong',`${vehicle.service_name ? vehicle.service_name+' · ' : ''}${vehicle.label || vehicle.id || t('popup.vehicle')}`));
  popup.append(nationalTextElement('p',nationalFixSourceLabel(vehicle)));
  const basis=vehicle.fix_source==='synthetic' || vehicle.time_basis==='synthetic' ? t('popup.syntheticTime')
    : vehicle.time_basis==='feed' || vehicle.fix_source==='feed' ? t('popup.feedTime')
    : isGpsObservation(vehicle) ? t('popup.lastGps') : t('popup.publishedTime');
  popup.append(nationalTextElement('p',`${basis}: ${nationalDisplayTime(vehicle.observed_at)}`));
  popup.append(nationalTextElement('p',t('popup.lastPoint',{lat:vehicle.latitude.toFixed(5),lon:vehicle.longitude.toFixed(5)})));
  const shown=displayPosition(vehicle);
  if (shown?.projected) popup.append(nationalTextElement('p',t('popup.projected',{lat:shown.latitude.toFixed(5),lon:shown.longitude.toFixed(5)})));
  if (vehicle.snap_state && vehicle.snap_state!=='snapped') popup.append(nationalTextElement('p',t('popup.unsnapped',{state:vehicle.snap_state})));
  if (vehicle.origin || vehicle.destination) popup.append(nationalTextElement('p',t('popup.route',{origin:vehicle.origin || '—',destination:vehicle.destination || '—'})));
  if (vehicle.trip_id) popup.append(nationalTextElement('p',t('popup.trip',{id:vehicle.trip_id})));
  if (vehicle.service_name) popup.append(nationalTextElement('p',vehicle.source_provider==='radar' ? t('popup.radarType') : t('popup.gtfsType')));
  const caution=nationalTextElement('p',t('popup.motion'));
  caution.className='live-motion-caution';popup.append(caution);return popup;
}
function nationalVehicleMarker(vehicle) {
  const commuter=vehicle.source==='cercanias';
  const shown=displayPosition(vehicle) || vehicle;
  const marker=L.marker([shown.latitude,shown.longitude],{
    icon:createLiveTrainIcon(vehicle,'national'),zIndexOffset:2000,
    title:t('popup.trainTitle',{service:vehicle.service_name || (commuter ? 'Cercanías' : 'AV / LD / MD'),label:vehicle.label || vehicle.id}),
    alt:t('popup.trainAlt',{label:vehicle.label || vehicle.id}),
  }).bindPopup(nationalLivePopup(vehicle));
  marker.__liveKind=`${liveIconKind(vehicle)}:${trainIndicator(vehicle)}:${trainRouteLabel(vehicle)}`;return marker;
}
function updateNationalLiveMarker(marker,vehicle) {
  marker.setPopupContent(nationalLivePopup(vehicle));
  const kind=`${liveIconKind(vehicle)}:${trainIndicator(vehicle)}:${trainRouteLabel(vehicle)}`;
  if(kind!==marker.__liveKind){marker.setIcon(createLiveTrainIcon(vehicle,'national'));marker.__liveKind=kind;}
}

/** Initialize once, when the Spain tab is first made visible. */
export async function initializeNationalMap(setupBasemap) {
  const map=L.map('nationalMap',{zoomControl:false,preferCanvas:true,zoomSnap:.5,maxZoom:19}).setView([40,-4],6);
  L.control.zoom({position:'topright'}).addTo(map);
  bindPopupOverlayGuard(map);
  map.attributionControl.addAttribution('&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>');
  const layers={},renderers={};
  NATIONAL_ORDER.forEach((key,i)=>{
    map.createPane(NATIONAL_STYLE[key].pane);
    map.getPane(NATIONAL_STYLE[key].pane).style.zIndex=String(401+i);
    renderers[key]=L.canvas({pane:NATIONAL_STYLE[key].pane,padding:.25});
  });
  map.createPane('nat-stations'); map.getPane('nat-stations').style.zIndex='430';
  map.createPane('nat-selected'); map.getPane('nat-selected').style.zIndex='440';
  const stationRenderer=L.canvas({pane:'nat-stations',padding:.2});
  const selectedRenderer=L.svg({pane:'nat-selected',padding:.5});
  const stationLayer=L.layerGroup().addTo(map),liveLayer=L.layerGroup().addTo(map),trainClusterLayer=L.layerGroup().addTo(map);
  let selectedTrack=null, selectedTrackFeature=null;
  let dataset=null, overview=null, featureIndex=null, livePayload=null, liveReceivedAt=0, liveBusy=false, lastLiveKey='';
  let lastRequestAt=0,liveTimer=null;
  const nationalAnimate=nationalEl('nationalAnimate');
  if(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)nationalAnimate.checked=false;
  const nationalMotion=createLiveMotionLayer({layer:liveLayer,createMarker:nationalVehicleMarker,updateMarker:updateNationalLiveMarker,
    isVisible:()=>!nationalEl('nationalView').hidden,isEnabled:()=>nationalAnimate.checked,osmFeatures:()=>dataset?.features});
  nationalAnimate.addEventListener('change',()=>nationalMotion.setEnabled(nationalAnimate.checked));
  const limitations=initializeLimitations(map);
  const cancellations=initializeCancellations(map);
  const overlayHost=createOverlayHost(map);
  const overlayToggle=nationalEl('nationalOverlayToggle');
  const overlayStatus=nationalEl('nationalOverlayStatus');
  const overlayFile=nationalEl('nationalOverlayFile');
  function setOverlayStatus(document, error) {
    if (!overlayStatus) return;
    if (error) { overlayStatus.textContent=t('overlay.loadError'); return; }
    if (!document) { overlayStatus.textContent=t('overlay.waiting'); return; }
    overlayStatus.textContent=document.features.length
      ? t('overlay.loaded',{n:document.features.length,name:document.name || t('overlay.heading')})
      : t('overlay.empty');
  }
  async function applyOverlayDocument(document) {
    overlayHost.setDocument(document);
    if (overlayToggle) overlayToggle.disabled=!document.features.length;
    if (overlayToggle && !document.features.length) overlayToggle.checked=false;
    overlayHost.setEnabled(Boolean(overlayToggle?.checked));
    setOverlayStatus(document);
  }
  overlayToggle?.addEventListener('change',()=>overlayHost.setEnabled(overlayToggle.checked));
  overlayFile?.addEventListener('change',async()=>{
    const file=overlayFile.files?.[0];
    if (!file) return;
    try {
      if (file.size>1_000_000) throw new Error('overlay too large');
      const parsed=parseOverlayDocument(JSON.parse(await file.text()));
      await applyOverlayDocument(parsed);
      if (parsed.features.length && overlayToggle) { overlayToggle.checked=true; overlayHost.setEnabled(true); }
    } catch (_) { setOverlayStatus(overlayHost.document(), true); }
    overlayFile.value='';
  });
  loadPublishedOverlay().then(applyOverlayDocument).catch(()=>setOverlayStatus(null, true));
  const tracksMaster=nationalEl('nationalTracks');
  function syncTracksMaster() {
    if (!tracksMaster) return;
    tracksMaster.checked=NATIONAL_SIMPLE_TRACKS.every(key=>nationalEl(`nationalLayer-${key}`)?.checked);
  }
  tracksMaster?.addEventListener('change',()=>{
    const want=tracksMaster.checked;
    for (const key of NATIONAL_SIMPLE_TRACKS) {
      const input=nationalEl(`nationalLayer-${key}`) || document.querySelector(`[data-national-layer="${key}"]`);
      if (!input || input.checked===want) continue;
      input.checked=want;
      input.dispatchEvent(new Event('change'));
    }
    tracksMaster.checked=want;
  });
  const ltvToggle=nationalEl('ltvToggle');
  const ltvChip=nationalEl('ltvMapStatus');
  function syncLtvChip() { if (ltvChip) ltvChip.hidden=!ltvToggle?.checked; }
  ltvToggle?.addEventListener('change', syncLtvChip);
  syncLtvChip();
  let nationalInfraReady=null;
  const ensureNationalInfrastructure=()=>{
    if (!nationalInfraReady) nationalInfraReady=initializeInfrastructure(map,'national');
    return nationalInfraReady;
  };
  const maybeLoadNationalInfrastructure=()=>{
    if (map.getZoom()>=12) ensureNationalInfrastructure();
  };
  map.on('zoomend', maybeLoadNationalInfrastructure);
  const exampleButton=nationalEl('nationalInfraExample');
  if (exampleButton) {
    exampleButton.disabled=false;
    exampleButton.addEventListener('click', async()=>{
      const previous=exampleButton.textContent;
      exampleButton.disabled=true;
      exampleButton.textContent=t('infra.exampleLoading');
      try {
        const infra=await ensureNationalInfrastructure();
        if (!infra?.locateExample?.()) throw new Error(t('infra.exampleMissing'));
      } catch (error) {
        nationalEl('nationalInfraStatus').textContent=error.message || t('infra.exampleError');
      } finally {
        exampleButton.disabled=false;
        exampleButton.textContent=t('infra.example');
      }
    });
  }
  function nationalSelectedColor() {
    return document.documentElement.dataset.theme==='dark' ? '#ffe08a' : '#c97832';
  }
  function clearSelectedTrack() {
    if (selectedTrack) { map.removeLayer(selectedTrack); selectedTrack=null; }
    selectedTrackFeature=null;
  }
  function showSelectedTrack(feature) {
    clearSelectedTrack();
    if (!feature || !Array.isArray(feature[6]) || feature[6].length<2) return;
    armSelectedLinePulse(`track:${feature[0]}`);
    selectedTrackFeature=feature;
    selectedTrack=L.polyline(feature[6],{
      pane:'nat-selected', renderer:selectedRenderer, color:nationalSelectedColor(),
      weight:6, opacity:1, className:selectedLineClass(), interactive:false, lineCap:'round', lineJoin:'round',
    }).addTo(map);
  }
  function restyleNationalTracks() {
    const zoom=map.getZoom();
    for (const key of NATIONAL_ORDER) if (layers[key]) layers[key].setStyle(nationalCurrentStyle(key, zoom));
    if (selectedTrackFeature) showSelectedTrack(selectedTrackFeature);
  }
  window.addEventListener('vialab:themechange', restyleNationalTracks);
  map.on('zoomend', restyleNationalTracks);
  window.matchMedia?.('(prefers-reduced-motion: reduce)')?.addEventListener?.('change',()=>{
    if (selectedTrackFeature) showSelectedTrack(selectedTrackFeature);
  });
  const isVisible=key=>Boolean(nationalEl(`nationalLayer-${key}`)?.checked);
  const setRegion=key=>{
    const region=NATIONAL_REGIONS[key]; if (!region) return;
    map.fitBounds(region.bounds,{padding:[25,25],animate:false});
    nationalEl('nationalArea').textContent=t(region.labelKey);
    for (const button of document.querySelectorAll('[data-national-region]')) {
      button.classList.toggle('active',button.dataset.nationalRegion===key);
      button.setAttribute('aria-pressed',String(button.dataset.nationalRegion===key));
    }
  };
  for (const button of document.querySelectorAll('[data-national-region]')) button.addEventListener('click',()=>setRegion(button.dataset.nationalRegion));
  for (const input of document.querySelectorAll('[data-national-layer]')) {
    input.id=`nationalLayer-${input.dataset.nationalLayer}`;
    input.addEventListener('change',()=>{
      const layer=layers[input.dataset.nationalLayer]; if (!layer) return;
      if (input.checked) layer.addTo(map); else map.removeLayer(layer);
      if (!input.checked && selectedTrackFeature?.[1]===input.dataset.nationalLayer) { clearSelectedTrack(); armSelectedLinePulse(''); }
      syncTracksMaster();
    });
  }
  syncTracksMaster();
  const legend=nationalEl('nationalLegend'), legendToggle=nationalEl('nationalLegendToggle'), legendBody=nationalEl('nationalLegendBody');
  const mobileLegend=window.matchMedia('(max-width:650px)');
  function setLegendOpen(open) {
    if (!legend || !legendToggle || !legendBody) return;
    legend.classList.toggle('is-collapsed', !open);
    legendBody.hidden=!open;
    legendToggle.setAttribute('aria-expanded', String(open));
    legendToggle.textContent=open ? t('legend.hide') : t('legend.show');
  }
  setLegendOpen(false);
  legendToggle?.addEventListener('click',()=>setLegendOpen(legendBody.hidden));
  mobileLegend.addEventListener?.('change', ()=>setLegendOpen(false));
  function updateSourceStatus() {
    const set=(key,text,state)=>{
      const node=document.querySelector(`#sourceStatus [data-source="${key}"]`);
      if (!node) return;
      node.textContent=text;
      node.dataset.state=state;
    };
    const shownNetwork=dataset || overview;
    const osmDate=shownNetwork?.source_date || t('date.unknown');
    set('osm', t('source.osmDate',{date:osmDate}), shownNetwork ? 'ok' : 'warn');
    const liveBadge=nationalEl('nationalLiveBadge');
    const liveText=liveBadge?.textContent || '';
    set('renfe', t('source.renfeBadge',{badge:liveText || t('source.noData')}), liveBadge?.classList.contains('fresh') || liveBadge?.classList.contains('partial') ? 'ok' : 'warn');
    const ltvBadge=nationalEl('ltvBadge');
    const ltvText=ltvBadge?.textContent || '';
    const ltvDate=nationalEl('ltvMapStatus')?.textContent || '';
    set('ltv', ltvDate.replace(/^(LTV ADIF|ADIF TSR) · /,'') ? t('source.ltvBadge',{badge:ltvDate.replace(/^(LTV ADIF|ADIF TSR) · /,'')}) : t('source.ltvBadge',{badge:ltvText}), ltvBadge?.classList.contains('offline') ? 'warn' : 'ok');
    const cancelBadge=nationalEl('cancelBadge');
    const cancelText=cancelBadge?.textContent || '';
    set('cancel', t('source.cancelBadge',{badge:cancelText}), cancelBadge?.classList.contains('fresh') || cancelBadge?.classList.contains('partial') ? 'ok' : 'warn');
  }
  setInterval(()=>{ if (!nationalEl('nationalView').hidden) updateSourceStatus(); }, 4000);
  setRegion('peninsula');
  nationalEl('nationalBaseRetry').addEventListener('click',()=>setupBasemap(map,nationalEl('nationalBaseStatus'),nationalEl('nationalBaseRetry')));
  setupBasemap(map,nationalEl('nationalBaseStatus'),nationalEl('nationalBaseRetry'));

  function renderStations() {
    if (!dataset) return;
    stationLayer.clearLayers();
    if (map.getZoom()<9) { nationalEl('nationalStationsStatus').textContent=t('stations.wait'); return; }
    const bounds=map.getBounds(),seen=new Set(); let count=0, limited=false;
    for (const station of dataset.stations || []) {
      const [id,lat,lon,name,kind]=station;
      if (!bounds.contains([lat,lon])) continue;
      const key=`${name}:${lat.toFixed(3)}:${lon.toFixed(3)}`;
      if (seen.has(key)) continue; seen.add(key);
      if (count>=600) { limited=true; break; }
      const caption=nationalTextElement('span',name);
      L.circleMarker([lat,lon],{pane:'nat-stations',renderer:stationRenderer,radius:2.6,weight:1,color:'#fff',fillColor:'#536f61',fillOpacity:.95,bubblingMouseEvents:false})
        .bindTooltip(caption).bindPopup(nationalTextElement('span',`${name} · ${kind} OSM ${id}`)).addTo(stationLayer);
      count++;
    }
    nationalEl('nationalStationsStatus').textContent=t('stations.visible',{n:count,extra:limited ? t('stations.limit') : ''});
  }
  map.on('moveend',renderStations);
  function setTrainMarkerVisible(marker, visible) {
    marker.setOpacity(visible ? 1 : 0);
    const element=marker.getElement?.();
    if (!element) return;
    element.style.pointerEvents=visible ? '' : 'none';
    if (visible) element.removeAttribute('aria-hidden');
    else element.setAttribute('aria-hidden','true');
  }
  function refreshTrainClusters() {
    trainClusterLayer.clearLayers();
    const markers=[];
    liveLayer.eachLayer(layer=>{ if (layer.getLatLng) markers.push(layer); });
    const items=markers.map(marker=>{
      const latlng=marker.getLatLng();
      return {lat:latlng.lat,lon:latlng.lng,marker};
    });
    const project=(lat,lon)=>map.latLngToContainerPoint([lat,lon]);
    if (!shouldClusterTrains(project, items, TRAIN_OVERLAP_PX)) {
      for (const marker of markers) setTrainMarkerVisible(marker,true);
      return;
    }
    const clusters=clusterByPixel(project, items, TRAIN_OVERLAP_PX);
    for (const cluster of clusters) {
      if (cluster.count===1) { setTrainMarkerVisible(cluster.items[0].marker,true); continue; }
      for (const item of cluster.items) setTrainMarkerVisible(item.marker,false);
      const marker=L.marker([cluster.lat,cluster.lon],{
        icon:clusterIcon(cluster.count,'train'),
        zIndexOffset:2100,
        title:t('cluster.trainsTitle',{n:cluster.count}),
        alt:t('cluster.trainsAlt',{n:cluster.count}),
        keyboard:true,
      });
      marker.on('click',()=>map.setView([cluster.lat,cluster.lon], Math.min(map.getZoom()+2, 11), {animate:false}));
      marker.addTo(trainClusterLayer);
    }
  }
  map.on('zoomend', refreshTrainClusters);
  map.on('moveend', refreshTrainClusters);
  map.on('click',event=>{
    if (event.infrastructureHandled || !featureIndex) return;
    const selected=nationalNearestFeature(map,featureIndex,event.latlng,isVisible);
    if (selected) {
      showSelectedTrack(selected);
      L.popup().setLatLng(event.latlng).setContent(nationalTrackPopup(selected)).openOn(map);
    } else { clearSelectedTrack(); armSelectedLinePulse(''); }
  });

  function liveUnavailable(message) {
    livePayload=null; nationalMotion.clear(); lastLiveKey='';
    nationalEl('nationalExpressCount').textContent=t('live.expressWait');
    nationalEl('nationalAVCount').textContent='—'; nationalEl('nationalCCCount').textContent='—';
    nationalEl('nationalAVStatus').textContent=t('feed.unavailable'); nationalEl('nationalCCStatus').textContent=t('feed.unavailable');
    nationalEl('nationalAVStatus').className='feed-status-warn'; nationalEl('nationalCCStatus').className='feed-status-warn';
    nationalEl('nationalLiveBadge').textContent=t('live.noData'); nationalEl('nationalLiveBadge').className='live-badge offline';
    nationalEl('nationalLiveUpdated').textContent=message;
    nationalEl('nationalExpressOnly').disabled=true; nationalEl('nationalExpressOnly').checked=false;
    nationalEl('nationalServiceInfo').textContent=t('live.serviceInfo');
  }
  function renderLive() {
    if (!livePayload) return;
    const now=livePayload.generated_at+Math.max(0,(performance.now()-liveReceivedAt)/1000);
    const summary=summarizeLive(livePayload,now);
    const partial=summary.usable<2 || [summary.cercanias,summary.larga].some(feed=>feed.status==='partial');
    nationalEl('nationalLiveBadge').textContent=!summary.usable ? t('live.noRecent') : partial ? t('live.partial') : t('live.recent');
    nationalEl('nationalLiveBadge').className=`live-badge ${!summary.usable ? 'offline' : partial ? 'partial' : 'fresh'}`;
    for (const [feed,countId,statusId] of [[summary.larga,'nationalAVCount','nationalAVStatus'],[summary.cercanias,'nationalCCCount','nationalCCStatus']]) {
      nationalEl(countId).textContent=feed.count===null ? '—' : String(feed.count);
      nationalEl(statusId).textContent=nationalFeedStatus(feed);
      nationalEl(statusId).className=nationalStatusClass(feed);
    }
    const classified=summary.larga.vehicles.filter(vehicle=>Boolean(vehicle.service_name)).length;
    const express=summary.larga.vehicles.filter(vehicle=>isRecognizedExpress(vehicle.service_name)).length;
    const catalogStatus=livePayload.service_catalog?.status;
    const canFilter=['available','radar_product'].includes(catalogStatus) && classified>0;
    nationalEl('nationalExpressCount').textContent=summary.larga.count===null ? t('live.expressWait') :
      t('live.expressCount',{n:express});
    nationalEl('nationalExpressOnly').disabled=!canFilter;
    if (!canFilter) nationalEl('nationalExpressOnly').checked=false;
    nationalEl('nationalServiceInfo').textContent=canFilter
      ? t('live.classified',{classified,total:summary.larga.vehicles.length,by:catalogStatus==='radar_product'?t('live.byRadar'):t('live.byGtfs')})
      : t('live.serviceInfo');
    const lastFetch=Math.max(summary.cercanias.fetched_at||0,summary.larga.fetched_at||0);
    nationalEl('nationalLiveUpdated').textContent=t('live.queried',{time:nationalDisplayTime(lastFetch)});
    updateSourceStatus();
    const options={longDistance:nationalEl('nationalLongDistance').checked,commuter:nationalEl('nationalCommuter').checked,expressOnly:nationalEl('nationalExpressOnly').checked};
    const selected=selectNationalVehicles(summary,options);
    const key=JSON.stringify(selected.map(v=>[v.source,v.source_provider,v.id,v.label,v.latitude,v.longitude,v.observed_at,v.time_basis,v.fix_source,v.snap_state,v.snapped_latitude,v.snapped_longitude,v.service_name,v.trip_id,v.origin,v.destination,v.origin_code,v.destination_code]));
    if (key!==lastLiveKey) {
      const state=nationalMotion.update(selected);
      nationalEl('nationalMotionStatus').textContent=state.suppressed
        ? t('live.suppressed',{n:state.suppressed})
        : t('live.motion');
      lastLiveKey=key;
    }
    refreshTrainClusters();
  }
  function scheduleLiveRefresh() {
    clearTimeout(liveTimer);liveTimer=null;
    if (!document.hidden && !nationalEl('nationalView').hidden) {
      liveTimer=setTimeout(()=>{
        if (!document.hidden && !nationalEl('nationalView').hidden) refreshLive();
      },LIVE_POLL_MS);
    }
  }
  async function refreshLive() {
    if (liveBusy) return;
    liveBusy=true; lastRequestAt=performance.now(); nationalEl('nationalLiveRefresh').disabled=true;
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),20000);
    try {
      const payload=await fetchLivePositions('espana',{signal:controller.signal});
      // Count the full request duration conservatively as part of the age.
      livePayload=payload; liveReceivedAt=lastRequestAt; renderLive();
    } catch (_) { liveUnavailable(t('live.fetchError')); }
    finally { clearTimeout(timeout);liveBusy=false;nationalEl('nationalLiveRefresh').disabled=false;scheduleLiveRefresh(); }
  }
  nationalEl('nationalLiveRefresh').addEventListener('click',refreshLive);
  for (const id of ['nationalLongDistance','nationalCommuter','nationalExpressOnly']) nationalEl(id).addEventListener('change',renderLive);
  // Schedule from the end of the previous fetch, not a fixed interval started
  // before it. Otherwise a poll can repeatedly land just before the shared
  // 30-second cache expires and postpone new observations by another cycle.
  setInterval(()=>{if (!document.hidden && !nationalEl('nationalView').hidden) renderLive();},5000);
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden) {clearTimeout(liveTimer);liveTimer=null;}
    else if (!nationalEl('nationalView').hidden) {renderLive();nationalMotion.resume();refreshLive();}
  });

  function osmSnapshotAgeDays(dateText) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateText || '')) return null;
    const stamp=Date.parse(`${dateText}T00:00:00Z`);
    if (!Number.isFinite(stamp)) return null;
    return Math.floor((Date.now()-stamp)/86400000);
  }
  function osmDateLabel(dateText) {
    const date=dateText || t('date.unknown');
    const age=osmSnapshotAgeDays(dateText);
    return age!==null && age>14 ? t('osm.snapshotOld',{date}) : t('osm.snapshotDate',{date});
  }
  function drawNationalGroup(key,lines) {
    if (layers[key]) map.removeLayer(layers[key]);
    const style=nationalCurrentStyle(key, map.getZoom());
    layers[key]=L.polyline(lines,{...style,renderer:renderers[key],interactive:false,smoothFactor:1.2});
    if (isVisible(key)) layers[key].addTo(map);
  }
  function labelNationalNetwork() {
    const shown=dataset || overview;
    for (const key of NATIONAL_ORDER) nationalEl(`count-${key}`).textContent=formatLocaleNumber(shown.counts[key]||0);
    nationalEl('nationalWayCount').textContent=formatLocaleNumber(dataset ? dataset.features.length : overview.total);
    nationalEl('nationalDataDate').textContent=osmDateLabel(shown.source_date);
    if (!nationalEl('nationalNotice').parentElement.classList.contains('error')) nationalEl('nationalNotice').textContent=t('osm.ready');
  }
  function markNationalNetworkReady() {
    labelNationalNetwork();
    updateSourceStatus();
    nationalEl('nationalNotice').textContent=t('osm.ready');
    nationalEl('nationalNotice').parentElement.classList.remove('error');
    nationalEl('nationalNotice').parentElement.hidden=true;
  }
  async function applyNationalDataset(next) {
    if (!Array.isArray(next.features) || !next.counts) throw new Error(t('network.invalid'));
    dataset=next;
    const grouped=Object.fromEntries(NATIONAL_ORDER.map(key=>[key,[]]));
    for (const feature of dataset.features) if (grouped[feature[1]] && Array.isArray(feature[6])) grouped[feature[1]].push(feature[6]);
    for (const key of NATIONAL_ORDER) {
      drawNationalGroup(key,grouped[key]);
      // Let the browser paint between large classes of railway ways.
      await new Promise(resolve=>requestAnimationFrame(resolve));
    }
    featureIndex=nationalIndexFeatures(dataset.features);
    markNationalNetworkReady();
    renderStations();
    maybeLoadNationalInfrastructure();
  }
  const osmRefreshButton=nationalEl('nationalOsmRefresh');
  const osmRefreshStatus=nationalEl('nationalOsmRefreshStatus');
  async function refreshOsmSnapshot() {
    if (!osmRefreshButton) return;
    osmRefreshButton.disabled=true;
    if (osmRefreshStatus) osmRefreshStatus.textContent=t('osm.reloading');
    try {
      const next=await loadSpainNetwork({refresh:true});
      await applyNationalDataset(next);
      const infra=await ensureNationalInfrastructure();
      if (infra?.reload) await infra.reload();
      const infraDate=infra?.sourceDate?.() || next.source_date;
      if (osmRefreshStatus) {
        osmRefreshStatus.textContent=t('osm.reloaded',{ways:next.source_date || t('date.unknown'),infra:infraDate || t('date.unknown')});
      }
    } catch (error) {
      if (osmRefreshStatus) osmRefreshStatus.textContent=t('osm.reloadError',{error:error.message});
    } finally {
      osmRefreshButton.disabled=false;
    }
  }
  osmRefreshButton?.addEventListener('click',refreshOsmSnapshot);

  // The first positions do not depend on the OSM network.
  const firstLive=!document.hidden && !nationalEl('nationalView').hidden ? refreshLive() : null;
  async function loadNationalNetwork() {
    try {
      const preview=await loadSpainOverview();
      if (preview && !dataset) {
        overview=preview;
        for (const key of NATIONAL_ORDER) drawNationalGroup(key,preview.lines[key] || []);
        markNationalNetworkReady();
        // Leave the bandwidth to the first trains before fetching the full network.
        await firstLive;
      }
      if (!dataset) await applyNationalDataset(await loadSpainNetwork());
      nationalEl('nationalInfraStatus').textContent=t('infra.loadingCounts');
      ensureNationalInfrastructure().then(()=>{
        if (map.getZoom()<12) nationalEl('nationalInfraStatus').textContent=t('infra.zoom',{zoom:12});
      }).catch(()=>{
        nationalEl('nationalInfraStatus').textContent=t('infra.loadError');
      });
    } catch (error) {
      nationalEl('nationalNotice').textContent=t('network.loadError',{error:error.message});
      nationalEl('nationalNotice').parentElement.classList.add('error');
      nationalEl('nationalNotice').parentElement.hidden=false;
      console.error(error);
    }
  }
  // Not awaited, so returning to this tab resumes live updates while the network loads.
  loadNationalNetwork();
  window.addEventListener('vialab:langchange',()=>{
    const active=document.querySelector('[data-national-region].active')?.dataset.nationalRegion || 'peninsula';
    nationalEl('nationalArea').textContent=t(NATIONAL_REGIONS[active]?.labelKey || 'region.peninsulaLabel');
    setLegendOpen(!legendBody?.hidden);
    if (dataset || overview) { labelNationalNetwork(); renderStations(); }
    if (livePayload) { lastLiveKey=''; renderLive(); }
    else if (nationalEl('nationalLiveUpdated')?.textContent) updateSourceStatus();
    refreshTrainClusters();
    setOverlayStatus(overlayHost.document());
    map.closePopup();
  });
  return {
    show() {
      requestAnimationFrame(()=>{map.invalidateSize({animate:false});renderStations();refreshTrainClusters();maybeLoadNationalInfrastructure();});
      limitations.show();cancellations.show();nationalMotion.resume();
      if (!livePayload || performance.now()-lastRequestAt>=LIVE_POLL_MS) refreshLive();
      else {renderLive();scheduleLiveRefresh();}
    },
    map,
  };
}
