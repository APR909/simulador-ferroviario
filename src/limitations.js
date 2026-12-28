// ADIF LTV: a published snapshot of temporary speed restrictions, NOT live
// disruption alerts, physical railway signals, or simulator instructions.
import { shouldUseLocalApi, markLocalApiMissing, liveApiUrl } from './host.js?v=35';
import { clusterByGrid, clusterIcon, shouldClusterMarkers } from './cluster.js';
import { t, localeTag, formatLocaleNumber } from './i18n.js';

export const LTV_POLL_MS = 300000;
const LTV_PAGE = 'https://www.arcgis.com/home/item.html?id=5e62ef71f0614bb3b007df238607e8bf';
const LTV_VIEWER = 'https://ltv-adif.hub.arcgis.com/';
const LTV_ATTRIBUTION = '© Administrador de infraestructuras ferroviarias';
function ltvClock() {
  return new Intl.DateTimeFormat(localeTag(), {
    timeZone:'Europe/Madrid',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',
  });
}
function ltvDayFormat() {
  return new Intl.DateTimeFormat(localeTag(), {timeZone:'Europe/Madrid',day:'2-digit',month:'2-digit'});
}

export function ltvDisplayTime(value) {
  if (!Number.isFinite(value) || value<=0) return t('date.unknown');
  const date=new Date(value*1000);
  return Number.isFinite(date.getTime()) ? t('ltv.madrid',{time:ltvClock().format(date)}) : t('date.unknown');
}
function ltvDay(value) {
  if (!Number.isFinite(value) || value<=0) return t('date.unknown');
  const date=new Date(value*1000);
  return Number.isFinite(date.getTime()) ? ltvDayFormat().format(date) : t('date.unknown');
}
function ltvNumber(value) {
  return Number.isFinite(value) ? formatLocaleNumber(value,{minimumFractionDigits:3,maximumFractionDigits:3}) : t('value.unspecified');
}
function ltvSpeed(value) {
  return Number.isFinite(value) ? `${formatLocaleNumber(value)} km/h` : t('speed.unspecified');
}
function ltvValidRecord(record, needsPoint) {
  if (!record || typeof record.id!=='string' || !record.id || typeof record.line_code!=='string') return false;
  if (!needsPoint) return record.location===null;
  const point=record.location;
  return point && Number.isFinite(point.latitude) && point.latitude>=-90 && point.latitude<=90 &&
    Number.isFinite(point.longitude) && point.longitude>=-180 && point.longitude<=180;
}

/** Validate API or bundled snapshot. An unavailable source is not an empty list. */
export function validLtvSnapshot(payload) {
  if (!payload || payload.kind!=='adif-ltv' || !['recent','stale','unknown'].includes(payload.status) ||
      !Array.isArray(payload.records) || !Array.isArray(payload.unlocated) || payload.count!==payload.records.length ||
      !Number.isFinite(payload.generated_at) || !Number.isFinite(payload.fetched_at)) return false;
  if (!payload.records.every(record=>ltvValidRecord(record,true)) ||
      !payload.unlocated.every(record=>ltvValidRecord(record,false))) return false;
  const ids=[...payload.records,...payload.unlocated].map(record=>record.id);
  return new Set(ids).size===ids.length;
}

/** Age the *source* data, not the HTTP response or the browser query time. */
export function ltvFreshness(payload, now) {
  const edited=payload?.source_edited_at, effective=payload?.file_effective_at;
  const limit=Number.isFinite(payload?.stale_seconds) && payload.stale_seconds>0 ? payload.stale_seconds : 21600;
  if (!Number.isFinite(now) || !Number.isFinite(edited) || !Number.isFinite(effective) ||
      edited<=0 || effective<=0 || edited>now+60 || effective>now+60) return 'unknown';
  return now-Math.min(edited,effective)>limit ? 'stale' : 'recent';
}

function ltvElement(tag,text,className='') {
  const node=document.createElement(tag); if (className) node.className=className;
  node.textContent=text; return node;
}
function ltvRow(parent,label,value) {
  const row=document.createElement('p'); row.append(ltvElement('b',`${label}: `),document.createTextNode(String(value))); parent.append(row);
}
function ltvExternalLink(label,url) {
  const link=ltvElement('a',label,'infra-osm-link');
  link.href=url; link.target='_blank'; link.rel='noopener noreferrer'; return link;
}

export function ltvPopup(record,payload,mode,freshness) {
  const popup=document.createElement('div'); popup.className='national-popup infra-popup ltv-popup';
  popup.append(ltvElement('small',t('ltv.popupKicker')));
  popup.append(ltvElement('strong',t('ltv.lineSpeed',{line:record.line_code || t('ltv.noCode'),speed:ltvSpeed(record.speed_kmh)})));
  if (record.line_name) ltvRow(popup,t('ltv.line'),record.line_name);
  ltvRow(popup,t('ltv.pkRange'),`${ltvNumber(record.pk_start)} → ${ltvNumber(record.pk_end)}`);
  if (record.tracks) ltvRow(popup,t('ltv.tracks'),record.tracks);
  if (record.from || record.to) ltvRow(popup,t('ltv.deps'),`${record.from || '—'} → ${record.to || '—'}`);
  if (Number.isFinite(record.ltv_id)) ltvRow(popup,t('ltv.id'),record.ltv_id);
  ltvRow(popup,t('ltv.lastEdit'),ltvDisplayTime(payload.source_edited_at));
  ltvRow(popup,t('ltv.fileDate'),ltvDisplayTime(payload.file_effective_at));
  const ageText=mode!=='server' ? t('ltv.ageBundled')
    : freshness==='stale' ? t('ltv.ageStale')
    : freshness==='unknown' ? t('ltv.ageUnknown')
    : t('ltv.ageRecent');
  popup.append(ltvElement('p',t('ltv.popupCaution',{age:ageText}), 'infra-caution'));
  popup.append(ltvExternalLink(t('ltv.openViewer'),LTV_VIEWER));
  popup.append(ltvElement('p',LTV_ATTRIBUTION));
  return popup;
}

/** Add a separately styled, optional ADIF snapshot layer to the national map. */
export function initializeLimitations(map) {
  const el=id=>document.getElementById(id);
  const layer=L.layerGroup().addTo(map);
  map.attributionControl.addAttribution(`&copy; <a href="${LTV_PAGE}" target="_blank" rel="noopener noreferrer">Administrador de infraestructuras ferroviarias</a>`);
  let snapshot=null, mode='loading', receivedAt=0, lastAttemptAt=0, busy=false, markerById=new Map(), lastRenderKey='';
  const clusterLayer=L.layerGroup().addTo(map);
  function hideMarker(marker) {
    marker.setOpacity(0);
    const element=marker.getElement?.();
    if (element) { element.style.pointerEvents='none'; element.setAttribute('aria-hidden','true'); }
  }
  function showMarker(marker) {
    marker.setOpacity(1);
    const element=marker.getElement?.();
    if (element) { element.style.pointerEvents=''; element.removeAttribute('aria-hidden'); }
  }
  function refreshLtvClusters() {
    clusterLayer.clearLayers();
    const markers=[...markerById.values()].filter(marker=>layer.hasLayer(marker));
    if (!enabled() || !shouldClusterMarkers(map.getZoom()) || markers.length<2) {
      for (const marker of markers) showMarker(marker);
      return;
    }
    const items=markers.map(marker=>{
      const latlng=marker.getLatLng();
      return {lat:latlng.lat,lon:latlng.lng,marker};
    });
    const clusters=clusterByGrid((lat,lon)=>map.latLngToContainerPoint([lat,lon]), items);
    for (const cluster of clusters) {
      if (cluster.count===1) { showMarker(cluster.items[0].marker); continue; }
      for (const item of cluster.items) hideMarker(item.marker);
      const marker=L.marker([cluster.lat,cluster.lon],{
        icon:clusterIcon(cluster.count,'ltv'),
        zIndexOffset:1100,
        title:t('ltv.clusterTitle',{n:cluster.count}),
        alt:t('ltv.clusterAlt',{n:cluster.count}),
        keyboard:true,
      });
      marker.on('click',()=>map.setView([cluster.lat,cluster.lon], Math.min(map.getZoom()+2, 12), {animate:false}));
      marker.addTo(clusterLayer);
    }
  }
  const enabled=()=>Boolean(el('ltvToggle').checked);
  const clockNow=()=>mode==='server' && snapshot ? snapshot.generated_at+Math.max(0,(performance.now()-receivedAt)/1000) : Date.now()/1000;
  const networkCapable=()=>/^https?:$/.test(window.location.protocol);
  const badge=(freshness)=>{
    if (!snapshot) return [t('ltv.badgeNone'),'offline'];
    if (freshness==='stale') return [t('ltv.badgeStale'),'offline'];
    if (freshness==='unknown') return [t('ltv.badgeUnknown'),'offline'];
    if (mode!=='server') return [t('ltv.badgeSnapshot'),'offline'];
    return [t('ltv.badgeRecent'),'partial'];
  };

  function render() {
    const stateKey=JSON.stringify([mode,enabled(),snapshot?.generated_at,snapshot?.fetched_at,snapshot?.count,
      snapshot ? ltvFreshness(snapshot,clockNow()) : 'none']);
    if (stateKey===lastRenderKey) return;
    lastRenderKey=stateKey;
    layer.clearLayers(); markerById=new Map();
    const list=el('ltvList'),unlocatedList=el('ltvUnlocatedList');
    list.replaceChildren();unlocatedList.replaceChildren();
    if (!snapshot) {
      el('ltvBadge').textContent=mode==='loading' ? t('status.loading') : t('ltv.badgeNone');
      el('ltvBadge').className='live-badge offline';
      el('ltvCount').textContent='—';
      el('ltvSourceDate').textContent=t('ltv.sourceFail');
      el('ltvFileDate').textContent=t('ltv.noFileDate');
      el('ltvQueryDate').textContent=mode==='loading' ? t('ltv.loading') : t('ltv.noSnapshot');
      el('ltvMapStatus').textContent=t('ltv.mapNone');
      el('ltvMapStatus').className='ltv-map-status warning';
      el('ltvMapStatus').hidden=!enabled();
      el('ltvListSummary').textContent=t('ltv.noRecords');
      el('ltvUnlocatedSummary').textContent=t('ltv.noRecords');
      el('ltvCoverage').textContent=t('ltv.unknownCount');
      clusterLayer.clearLayers();
      return;
    }
    const freshness=ltvFreshness(snapshot,clockNow());
    const [text,style]=badge(freshness);
    el('ltvBadge').textContent=text;el('ltvBadge').className=`live-badge ${style}`;
    el('ltvCount').textContent=formatLocaleNumber(snapshot.records.length);
    el('ltvSourceDate').textContent=t('ltv.lastEditShort',{time:ltvDisplayTime(snapshot.source_edited_at)});
    el('ltvFileDate').textContent=t('ltv.fileShort',{time:ltvDisplayTime(snapshot.file_effective_at)});
    const sourceLabel=mode==='server' ? t('ltv.queryServer') : mode==='bundled' ? t('ltv.queryBundled') : t('ltv.queryFailed');
    el('ltvQueryDate').textContent=t('ltv.queryLine',{source:sourceLabel,time:ltvDisplayTime(snapshot.fetched_at)});
    el('ltvMapStatus').textContent=enabled()
      ? (freshness==='stale' ? t('ltv.mapStale',{day:ltvDay(snapshot.source_edited_at)}) : mode!=='server' ? t('ltv.mapSnapshot',{day:ltvDay(snapshot.source_edited_at)}) : freshness==='unknown' ? t('ltv.mapUnknown',{day:ltvDay(snapshot.source_edited_at)}) : t('ltv.mapLive',{day:ltvDay(snapshot.source_edited_at)}))
      : t('ltv.mapHidden');
    el('ltvMapStatus').className='ltv-map-status warning';
    el('ltvMapStatus').hidden=!enabled();
    const unknown=Math.max(0,Number(snapshot.unknown_classification)||0);
    el('ltvCoverage').textContent=t('ltv.coverageLine',{stale:freshness==='stale' ? t('ltv.coverageStale') : '',unlocated:snapshot.unlocated.length,unknown:unknown ? t('ltv.unknownPk',{n:unknown}) : '',catalog:ltvDisplayTime(snapshot.catalog_edited_at)});
    el('ltvListSummary').textContent=t('ltv.listCount',{n:snapshot.records.length});
    el('ltvUnlocatedSummary').textContent=t('ltv.unlocatedCount',{n:snapshot.unlocated.length});
    for (const record of snapshot.records) {
      // The icon markup contains only a validated number, never remote text.
      const speed=Number.isFinite(record.speed_kmh) && record.speed_kmh>=0 && record.speed_kmh<=500 ? String(Math.round(record.speed_kmh)) : '?';
      const icon=L.divIcon({className:'ltv-marker',html:`<span class="ltv-pin">${speed}</span>`,iconSize:[28,28],iconAnchor:[14,14]});
      const marker=L.marker([record.location.latitude,record.location.longitude],{
        icon,zIndexOffset:1000,title:t('ltv.markerTitle',{line:record.line_code,speed:ltvSpeed(record.speed_kmh)}),
        alt:t('ltv.markerAlt',{line:record.line_code}),
      }).bindPopup(ltvPopup(record,snapshot,mode,freshness));
      markerById.set(record.id,marker);
      if (enabled()) marker.addTo(layer);
    }
    refreshLtvClusters();
    for (const record of snapshot.records) {
      const marker=markerById.get(record.id);
      if (!marker) continue;
      const button=ltvElement('button',t('ltv.listItem',{line:record.line_code,pk:ltvNumber(record.pk_start),speed:ltvSpeed(record.speed_kmh)}),'ltv-list-button');
      button.type='button'; button.addEventListener('click',()=>{
        el('ltvToggle').checked=true;
        // Recreate only if the layer was hidden; preserve correct popup content.
        if (!layer.hasLayer(marker)) render();
        const target=markerById.get(record.id);
        map.setView([record.location.latitude,record.location.longitude],Math.max(map.getZoom(),11),{animate:false});
        target?.openPopup();
        if (window.matchMedia('(max-width:650px)').matches) el('nationalMap').scrollIntoView({behavior:'smooth',block:'center'});
      });
      list.append(button);
    }
    for (const record of snapshot.unlocated) {
      const item=ltvElement('li',t('ltv.unlocatedItem',{line:record.line_code || '—',start:ltvNumber(record.pk_start),end:ltvNumber(record.pk_end),speed:ltvSpeed(record.speed_kmh)}));
      unlocatedList.append(item);
    }
    if (!snapshot.unlocated.length) unlocatedList.append(ltvElement('li',t('ltv.unlocatedEmpty')));
  }

  async function refresh() {
    if (busy) return;
    lastAttemptAt=performance.now();
    if (!networkCapable()) {mode=snapshot ? 'bundled' : 'offline';render();return;}
    const apiUrl=liveApiUrl('api/limitaciones');
    if (!apiUrl) {mode=snapshot ? 'bundled' : 'offline';render();return;}
    busy=true;el('ltvRefresh').disabled=true;
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),45000);
    try {
      const response=await fetch(apiUrl,{cache:'no-store',signal:controller.signal});
      if (response.status===404 && shouldUseLocalApi()) {markLocalApiMissing();mode=snapshot ? 'bundled' : 'offline';return;}
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload=await response.json();
      if (!validLtvSnapshot(payload)) throw new Error(t('ltv.invalid'));
      snapshot=payload;mode='server';receivedAt=lastAttemptAt;
    } catch (_) { mode=snapshot ? (shouldUseLocalApi() ? 'offline' : 'bundled') : 'error'; }
    finally {clearTimeout(timeout);busy=false;el('ltvRefresh').disabled=false;render();}
  }
  el('ltvToggle').addEventListener('change',render);
  el('ltvRefresh').addEventListener('click',refresh);
  map.on('zoomend', refreshLtvClusters);
  map.on('moveend', refreshLtvClusters);
  setInterval(()=>{if (!document.hidden && !el('nationalView').hidden) refresh();},LTV_POLL_MS);
  setInterval(()=>{if (snapshot && !document.hidden && !el('nationalView').hidden) render();},60000);
  document.addEventListener('visibilitychange',()=>{
    if (!document.hidden && !el('nationalView').hidden && performance.now()-lastAttemptAt>=LTV_POLL_MS) refresh();
  });
  (async()=>{
    try {
      const embedded=window.RAIL_LTV_SAMPLE;
      const response=embedded ? null : await fetch('./data/limitaciones-adif.json');
      if (response && !response.ok) throw new Error(t('ltv.snapshotMissing'));
      const data=embedded || await response.json();
      if (!validLtvSnapshot(data)) throw new Error(t('ltv.snapshotInvalid'));
      snapshot=data;mode='bundled';render();
    } catch (_) {mode='error';render();}
    await refresh();
  })();
  window.addEventListener?.('vialab:langchange',()=>{ lastRenderKey=''; render(); });
  return {show(){ if (mode==='loading') return; if (!lastAttemptAt || performance.now()-lastAttemptAt>=LTV_POLL_MS) refresh(); else render(); }};
}
