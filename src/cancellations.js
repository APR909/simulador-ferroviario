// GTFS-RT reported trip cancellations, located at the scheduled ORIGIN only.
// These are not incident causes or coordinates of an infrastructure failure.
import { shouldUseLocalApi, markLocalApiMissing, liveApiUrl } from './host.js?v=34';
import { t, localeTag, formatLocaleNumber } from './i18n.js';

export const CANCELLATION_POLL_MS=30000;
const CANCELLATION_WINDOW=24*60*60;
function cancellationClock() {
  return new Intl.DateTimeFormat(localeTag(),{
    timeZone:'Europe/Madrid',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',
  });
}
const cancellationEl=id=>document.getElementById(id);
function cancellationTime(value) {
  if (!Number.isFinite(value) || value<=0) return t('date.unspecified');
  const date=new Date(value*1000);
  return Number.isFinite(date.getTime()) ? t('ltv.madrid',{time:cancellationClock().format(date)}) : t('date.unspecified');
}
function cancellationNode(tag,text,className='') {
  const node=document.createElement(tag);if(className)node.className=className;node.textContent=text;return node;
}
function cancellationRow(parent,label,text) {
  const row=document.createElement('p');row.append(cancellationNode('b',`${label}: `),document.createTextNode(String(text)));parent.append(row);
}
function cancellationExternal(label,url) {
  const a=cancellationNode('a',label,'infra-osm-link');a.href=url;a.target='_blank';a.rel='noopener noreferrer';return a;
}
function cancellationRecordValid(record) {
  if (!record || typeof record.id!=='string' || !record.id || typeof record.trip_id!=='string' || !record.trip_id ||
      typeof record.origin!=='string' || typeof record.destination!=='string' ||
      !['AVE','AVE INT','AVLO','AVANT','AVANT EXP'].includes(record.service_name) ||
      !Number.isFinite(record.planned_departure) || record.planned_departure<=0 ||
      !(record.individual_timestamp===null || (Number.isFinite(record.individual_timestamp) && record.individual_timestamp>0))) return false;
  if (record.location===null) return true;
  const p=record.location;
  return p && Number.isFinite(p.latitude) && p.latitude>=-90 && p.latitude<=90 &&
    Number.isFinite(p.longitude) && p.longitude>=-180 && p.longitude<=180;
}
export function validCancellationPayload(payload) {
  if (!payload || payload.kind!=='renfe-av-cancellations' || !['fresh','partial','stale','error'].includes(payload.status) ||
      !Number.isFinite(payload.generated_at) || !Array.isArray(payload.records)) return false;
  if (['stale','error'].includes(payload.status)) return payload.count===null && payload.records.length===0;
  if (!Number.isFinite(payload.header_timestamp) || payload.header_timestamp<=0 ||
      payload.count!==payload.records.length || payload.records.length>20000 || !payload.records.every(cancellationRecordValid)) return false;
  return new Set(payload.records.map(r=>r.id)).size===payload.records.length;
}
/** Re-age the feed itself, never the HTTP response; hide old cancellation pins. */
export function cancellationFreshness(payload,now) {
  if (!payload || payload.status==='error') return 'error';
  if (payload.status==='stale') return 'stale';
  const age=now-payload.header_timestamp;
  if (!Number.isFinite(age) || age < -30 || age>90) return 'stale';
  return payload.status;
}
export function cancellationRecordRecent(record,now) {
  if (record.individual_timestamp===null) return true; // retain with unknown-age warning
  const age=now-record.individual_timestamp;
  return Number.isFinite(age) && age>=-30 && age<=90;
}
export function cancellationPopup(record,payload) {
  const popup=cancellationNode('div','','national-popup infra-popup cancel-popup');
  popup.append(cancellationNode('small',t('cancel.popupKicker')));
  popup.append(cancellationNode('strong',t('cancel.departed',{service:record.service_name})));
  cancellationRow(popup,t('cancel.plannedRoute'),`${record.origin} → ${record.destination}`);
  cancellationRow(popup,t('cancel.plannedDep'),cancellationTime(record.planned_departure));
  cancellationRow(popup,t('cancel.tripId'),record.trip_id);
  cancellationRow(popup,t('cancel.feedTime'),cancellationTime(payload.header_timestamp));
  cancellationRow(popup,t('cancel.individual'),cancellationTime(record.individual_timestamp));
  popup.append(cancellationNode('p',t('cancel.popupCaution'), 'infra-caution'));
  popup.append(cancellationExternal(t('cancel.osmLink'),'https://data.renfe.com/dataset/horarios-viaje-alta-velocidad-larga-media-distancia'));
  return popup;
}

export function initializeCancellations(map) {
  const el=cancellationEl, layer=L.layerGroup().addTo(map);
  let payload=null, mode='loading', receivedAt=0, lastAttemptAt=0, busy=false, markerById=new Map(),lastKey='';
  const enabled=()=>Boolean(el('cancelToggle').checked);
  const now=()=>payload ? payload.generated_at+Math.max(0,(performance.now()-receivedAt)/1000) : Date.now()/1000;
  const networkCapable=()=>/^https?:$/.test(window.location.protocol);
  const cancellationApi=()=>liveApiUrl('api/cancelaciones-av');
  function setStaticNotice(visible) {
    const panel=document.querySelector('.national-cancellations');
    if (panel) panel.classList.toggle('is-static-unavailable', visible);
  }
  function render() {
    const current=now();let freshness=payload ? cancellationFreshness(payload,current) : mode;
    const within=['fresh','partial'].includes(freshness) ? payload.records.filter(r=>r.planned_departure>=current && r.planned_departure<=current+CANCELLATION_WINDOW) : [];
    const active=within.filter(r=>cancellationRecordRecent(r,current));
    const newlyOld=within.length-active.length,missingDates=active.filter(r=>r.individual_timestamp===null).length;
    if(freshness==='fresh' && (newlyOld || missingDates))freshness='partial';
    const key=JSON.stringify([mode,freshness,enabled(),payload?.header_timestamp,payload?.generated_at,active.map(r=>r.id),newlyOld,missingDates]);
    if(key===lastKey)return;
    lastKey=key;layer.clearLayers();markerById=new Map();
    const list=el('cancelList');list.replaceChildren();
    if (!payload || !['fresh','partial'].includes(freshness)) {
      const staticHost=mode==='static';
      const status=mode==='loading' ? t('status.loading') : staticHost ? t('cancel.badgeStatic') : mode==='offline' ? t('cancel.badgeOffline') : freshness==='stale' ? t('cancel.badgeStale') : t('cancel.badgeNone');
      el('cancelBadge').textContent=status;el('cancelBadge').className='live-badge offline';el('cancelCount').textContent='—';
      el('cancelSourceDate').textContent=payload?.header_timestamp ? t('cancel.feedDate',{time:cancellationTime(payload.header_timestamp)}) : t('cancel.noFeedDate');
      el('cancelCoverage').textContent=staticHost
        ? t('cancel.staticCoverage')
        : mode==='offline' ? t('cancel.offlineCoverage') :
        freshness==='stale' ? t('cancel.staleCoverage') : t('cancel.errorCoverage');
      el('cancelListSummary').textContent=t('cancel.noData');
      list.append(cancellationNode('p', staticHost ? t('cancel.staticEmpty') : t('cancel.errorEmpty'),'cancel-list-empty'));
      setStaticNotice(staticHost);
      el('cancelRefresh').hidden=staticHost;
      return;
    }
    setStaticNotice(false);
    el('cancelRefresh').hidden=false;
    el('cancelBadge').textContent=freshness==='partial' ? t('cancel.badgePartial') : t('cancel.badgeFresh');
    el('cancelBadge').className=`live-badge ${freshness==='partial'?'partial':'fresh'}`;
    el('cancelCount').textContent=formatLocaleNumber(active.length);
    el('cancelSourceDate').textContent=t('cancel.feedPartial',{time:cancellationTime(payload.header_timestamp)});
    const unmatched=Math.max(0,Number(payload.unmatched_trips)||0),ambiguous=Math.max(0,Number(payload.ambiguous_trips)||0);
    const old=Math.max(0,Number(payload.stale_individual_updates)||0)+newlyOld;
    el('cancelCoverage').textContent=freshCoverage(unmatched,ambiguous,freshness,old,missingDates);
    el('cancelListSummary').textContent=t('cancel.listCount',{n:active.length});
    if(!active.length) list.append(cancellationNode('p',t('cancel.none'),'cancel-list-empty'));
    for(const record of active) {
      if(record.location) {
        const icon=L.divIcon({className:'cancel-marker',html:'<span class="cancel-pin">×</span>',iconSize:[28,28],iconAnchor:[14,14]});
        const marker=L.marker([record.location.latitude,record.location.longitude],{
          icon,zIndexOffset:1500,title:t('cancel.markerTitle',{origin:record.origin}),
          alt:t('cancel.markerAlt',{origin:record.origin}),
        }).bindPopup(cancellationPopup(record,payload));
        markerById.set(record.id,marker);if(enabled())marker.addTo(layer);
        const button=cancellationNode('button',`${record.service_name} · ${record.origin} → ${record.destination} · ${cancellationTime(record.planned_departure)}`,'ltv-list-button');button.type='button';
        button.addEventListener('click',()=>{
          el('cancelToggle').checked=true;if(!layer.hasLayer(marker))render();
          map.setView([record.location.latitude,record.location.longitude],Math.max(map.getZoom(),11),{animate:false});
          markerById.get(record.id)?.openPopup();
          if(window.matchMedia('(max-width:650px)').matches)el('nationalMap').scrollIntoView({behavior:'smooth',block:'center'});
        });list.append(button);
      } else {
        list.append(cancellationNode('p',t('cancel.noCoords',{service:record.service_name,origin:record.origin,destination:record.destination,time:cancellationTime(record.planned_departure)}),'cancel-list-empty'));
      }
    }
  }
  async function refresh() {
    if(busy)return;lastAttemptAt=performance.now();
    if(!networkCapable()){payload=null;mode='offline';render();return;}
    const apiUrl=cancellationApi();
    if(!apiUrl){payload=null;mode='static';render();return;}
    busy=true;el('cancelRefresh').disabled=true;
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),25000);
    try {
      const response=await fetch(apiUrl,{cache:'no-store',signal:controller.signal});
      if(response.status===404 && shouldUseLocalApi()){markLocalApiMissing();payload=null;mode='static';return;}
      if(!response.ok)throw new Error(`HTTP ${response.status}`);
      const data=await response.json();if(!validCancellationPayload(data))throw new Error(t('cancel.invalid'));
      // Count the entire request duration against freshness; never extend it
      // by assuming a delayed response was generated at arrival time.
      payload=data;receivedAt=lastAttemptAt;mode='server';
    } catch (_) {payload=null;mode=cancellationApi() ? 'error' : 'static';}
    finally {clearTimeout(timer);busy=false;el('cancelRefresh').disabled=false;render();}
  }
  el('cancelToggle').addEventListener('change',render);el('cancelRefresh').addEventListener('click',refresh);
  if(!cancellationApi()){mode='static';render();}
  setInterval(()=>{if(!document.hidden&&!el('nationalView').hidden)refresh();},CANCELLATION_POLL_MS);
  setInterval(()=>{if(!document.hidden&&!el('nationalView').hidden)render();},5000);
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden&&!el('nationalView').hidden&&performance.now()-lastAttemptAt>=CANCELLATION_POLL_MS)refresh();
  });
  refresh();
  window.addEventListener?.('vialab:langchange',()=>{lastKey='';render();});
  return {show(){if(!lastAttemptAt||performance.now()-lastAttemptAt>=CANCELLATION_POLL_MS)refresh();else render();}};
}
function freshCoverage(unmatched,ambiguous,status,old,missingDates) {
  const excluded=[];
  if(ambiguous)excluded.push(t('cancel.ambiguous',{n:ambiguous}));
  if(unmatched)excluded.push(t('cancel.unmatched',{n:unmatched}));
  if(old)excluded.push(t('cancel.old',{n:old}));
  const omitted=excluded.length ? t('cancel.notLocated',{list:excluded.join(' · ')}) : '';
  const unknown=missingDates ? t('cancel.missingDates',{n:missingDates}) : '';
  return omitted+unknown+(!omitted&&!unknown&&status==='partial'?t('cancel.partialFeed'):'')+
    t('cancel.scope');
}
