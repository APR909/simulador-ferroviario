import { TIMETABLE_URL, TIMETABLE_WINDOW_MS, TIMETABLE_BOARD_REFRESH_MS, TIMETABLE_BOARD_MAX_AGE_MS, indexTimetable, findTimetableJourneys, formatTimetableTime, timetableSearchText, madridCalendarDate, matchBoardEvent, createBoardSource, isTimetableBoardFresh, isTimetableBoardValueFresh } from './timetable.js?v=50';
import { LIVE_POLL_MS, summarizeLive, recentTimestamp } from './realtime.js?v=12';
import { fetchRadarPositions } from './live-source.js?v=50';
import { sharedRenfeRt, loadRenfeRtIndex } from './renfe-rt.js?v=1';
import { displayPosition, isGpsObservation } from './live-placement.js?v=50';
import { matchLiveJourneys, liveIdForJourney, scheduledJourneyForTrain } from './live-journeys.js?v=50';
import { followedTrainName, stationNamesMatch, timetablePatternLabel, stopProgressLabel, stopProgressKind, liveTimeDiffers, timetableFleetDotStyle } from './timetable-follow.js?v=50';
import { buildTimetableLines, lineById, vehicleOnTimetableLine, lineBoardPasses, timetableStationCode, mergeLineCirculations, pickDefaultTimetableLine, searchTimetableLines, lineSearchTokens, timetableLineEndpoints, stationForLineQuery } from './timetable-lines.js?v=50';
import { loadSpainNetwork, armSelectedLinePulse, selectedLineClass } from './route-track.js?v=27';
import { bindPopupOverlayGuard } from './map-popup.js?v=28';
import { focusPointAtAlong, buildFocusTrackPath, estimateFocusProgress, focusDistanceMeters, nearestFocusPointOnPath, focusCanEnter, focusCorridorFeatures, focusJourneyStops, focusLineStops, focusNextStopSummary, focusPathSourceLabel, focusRouteLatLngs, focusSegmentBasis, focusSegmentLabel, locateFocusTrain, makeFocusGpsMotion, sampleFocusGpsMotion } from './timetable-focus.js?v=50';
import { t, localeTag, formatLocaleNumber, basisLabel } from './i18n.js';
import { liveApiUrl } from './host.js?v=50';
import { validLtvSnapshot, ltvFreshness } from './limitations.js?v=50';
import { validCancellationPayload, cancellationFreshness, cancellationRecordRecent } from './cancellations.js?v=50';
import { buildFocusAlerts, focusStationCode } from './focus-alerts.js?v=1';
import { detectCorridorIncidents, corridorIncidentForRoute, corridorStationName, corridorStationCode } from './corridor-alerts.js?v=1';

const timetableElement = id => document.getElementById(id);
function timetableLiveClock() {
  return new Intl.DateTimeFormat(localeTag(),{
    timeZone:'Europe/Madrid',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',
  });
}
function timetableBoardCode(value) {
  return typeof value==='string' && /^\d{1,8}$/.test(value) ? value.replace(/^0+(?=\d)/,'') : '';
}
function timetableDelayLabel(minutes) {
  return minutes===0 ? t('delay.none') : t('delay.minutes',{sign:minutes>0?'+':'',n:minutes});
}
function timetableNode(tag,text,className='') {
  const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;
}
function timetableDateLabel(value) {
  if(typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))return t('date.unknown');
  const [y,m,d]=value.split('-');return `${d}/${m}/${y}`;
}
function timetablePatternName(journey) {
  return timetablePatternLabel(journey);
}
function timetableStopEvent(journey,index,kind) {
  const stop=journey.pattern.visits[index];
  return journey.serviceStart+(kind==='arrivals'?stop.arrival:stop.departure)*1000;
}
const SELECTED_TRAIN_SVG='<svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M7.1 2.6h9.8A3.1 3.1 0 0 1 20 5.7v9.1a2.8 2.8 0 0 1-2.8 2.8H6.8A2.8 2.8 0 0 1 4 14.8V5.7A3.1 3.1 0 0 1 7.1 2.6z"/><rect x="6.3" y="5.1" width="11.4" height="5.3" rx="1.1" fill="#fff6e8"/><circle cx="8.3" cy="13.5" r="1.15" fill="#fff6e8"/><circle cx="15.7" cy="13.5" r="1.15" fill="#fff6e8"/><path d="M7.4 18.1 5.5 21.4M16.6 18.1l1.9 3.3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
function selectedTrainIcon({estimated=false}={}) {
  return L.divIcon({
    className:'timetable-selected-train-marker',
    html:`<span class="timetable-selected-train${estimated?' is-estimated':''}">${SELECTED_TRAIN_SVG}</span>`,
    iconSize:[32,32],
    iconAnchor:[16,16],
  });
}

/** An independent itinerary view: dashed chords join scheduled stops.
 * OSM tracks, when available, show the railway under a detected GPS point. */
export async function initializeTimetableView(setupBasemap) {
  const map=L.map('timetableMap',{zoomControl:false,preferCanvas:true,zoomSnap:.5,maxZoom:18}).setView([40,-4],6);
  L.control.zoom({position:'topright'}).addTo(map);
  bindPopupOverlayGuard(map);
  map.attributionControl.addAttribution('&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>');
  map.createPane('timetable-route'); map.getPane('timetable-route').style.zIndex='430';
  const routeRenderer=L.svg({pane:'timetable-route',padding:.5,updateWhenZooming:false});
  map.createPane('timetable-stops'); map.getPane('timetable-stops').style.zIndex='440';
  const stopRenderer=L.svg({pane:'timetable-stops',padding:.5,updateWhenZooming:false});
  map.createPane('timetable-line-trains'); map.getPane('timetable-line-trains').style.zIndex='450';
  const lineTrainRenderer=L.svg({pane:'timetable-line-trains',padding:.5,updateWhenZooming:false});
  const drawing=L.layerGroup().addTo(map),trackLayer=L.layerGroup().addTo(map),currentLayer=L.layerGroup().addTo(map),focusLayer=L.layerGroup().addTo(map),boardSource=createBoardSource({official:sharedRenfeRt});
  let spainNetwork=window.RAIL_SPAIN_SAMPLE||null;
  const state={index:null,timetableStatus:'loading',windowEnd:Date.now(),results:[],limit:12,selected:null,boardValues:new Map(),stationStates:new Map(),
    selectionVersion:0,active:false,poll:null,pollTimer:null,expiryTimer:null,lastCycle:null,firstCycle:false,retryAfter:0,markers:new Map(),statusBase:'',datasetMeta:null,
    current:{payload:null,vehicles:[],filtered:[],matches:new Map(),selectedId:null,selectedVehicle:null,selectedKey:null,selectedSignature:'',pendingMatch:false,limit:8,busy:false,sequence:0,timer:null,expiry:null,status:'loading'},
    line:{groups:[],selectedId:'',stationCode:'',kind:'commuter',query:'',searched:false,limit:8,results:[],listKey:'',board:null,status:'idle',sequence:0,timer:null,expiry:null,busy:false,checkedAt:null},
    focus:{active:false,collapsed:false,alertSources:{alerts:null,catalog:null,cancellations:null,ltv:null},alertAt:{},alertBusy:false,alertMarkers:[],alertKey:'',ticker:null,path:null,pathKey:'',restore:null,zooming:false,pendingDraw:false,route:null,routeKey:'',markers:[],motion:new Map(),lastVehicles:new Map(),motionRaf:null}};
  function selectedLiveVehicle() {
    return state.current.selectedId ? state.current.vehicles.find(v=>v.id===state.current.selectedId) || null : null;
  }
  function selectedTrainName(journey=state.selected) {
    return followedTrainName(selectedLiveVehicle(), journey);
  }
  setupBasemap(map,timetableElement('timetableBaseStatus'),timetableElement('timetableBaseRetry'));
  timetableElement('timetableBaseRetry').addEventListener('click',()=>setupBasemap(map,timetableElement('timetableBaseStatus'),timetableElement('timetableBaseRetry')));
  const timetableLayout=document.getElementById('timetableView');
  function timetableMapHasSize() {
    const wrap=document.querySelector('.timetable-map-wrap');
    return Boolean(wrap && wrap.clientWidth>2 && wrap.clientHeight>2 && !timetableElement('timetableView')?.hidden);
  }
  function mapIsZooming() {
    return Boolean(state.focus.zooming || map._animatingZoom);
  }
  function refreshTimetableMapSize() {
    if(!timetableMapHasSize() || mapIsZooming())return;
    map.invalidateSize({animate:false});
  }
  function syncFocusViewport() {
    const wrap=timetableMapWrap; if(!wrap)return;
    if(!state.focus.active) {
      wrap.style.left='';wrap.style.top='';wrap.style.width='';wrap.style.height='';
      return;
    }
    const view=window.visualViewport;
    if(!view)return;
    wrap.style.left=`${Math.round(view.offsetLeft)}px`;
    wrap.style.top=`${Math.round(view.offsetTop)}px`;
    wrap.style.width=`${Math.round(view.width)}px`;
    wrap.style.height=`${Math.round(view.height)}px`;
  }
  function scheduleTimetableMapRefresh(after) {
    requestAnimationFrame(()=>{
      refreshTimetableMapSize();
      if(typeof after==='function')after();
    });
  }
  const timetableMapWrap=document.querySelector('.timetable-map-wrap');
  if(timetableMapWrap && typeof ResizeObserver==='function') {
    new ResizeObserver(()=>{
      if(mapIsZooming())return;
      if(state.focus.active)syncFocusViewport();
      refreshTimetableMapSize();
    }).observe(timetableMapWrap);
  }
  map.on('zoomstart',()=>{state.focus.zooming=true;});
  map.on('zoomend',()=>{
    state.focus.zooming=false;
    if(state.focus.active)syncFocusViewport();
    const size=map.getSize(),container=map.getContainer();
    if(Math.abs(size.x-container.clientWidth)>2 || Math.abs(size.y-container.clientHeight)>2)refreshTimetableMapSize();
    if(state.focus.pendingDraw) {
      state.focus.pendingDraw=false;
      if(state.focus.active)updateFocusMarkers();
    }
  });
  const onViewportChange=()=>{
    if(!state.focus.active || mapIsZooming())return;
    syncFocusViewport();
    refreshTimetableMapSize();
  };
  window.visualViewport?.addEventListener('resize',onViewportChange);
  window.visualViewport?.addEventListener('scroll',onViewportChange);
  window.addEventListener('orientationchange',onViewportChange);
  let lastTimetablePanel='current',scrubReady=false;
  function setTimetableTab(tab) {
    if (!['current','line','timeline','map'].includes(tab)) tab='current';
    if (tab!=='map') lastTimetablePanel=tab;
    timetableLayout?.setAttribute('data-tab', tab);
    for (const button of document.querySelectorAll('[data-timetable-tab]')) {
      const selected=button.dataset.timetableTab===tab;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex=selected ? 0 : -1;
    }
    if (tab==='line') renderLinePanel();
    scheduleTimetableMapRefresh();
    if (scrubReady) updateScrubberVisibility();
  }
  for (const button of document.querySelectorAll('[data-timetable-tab]')) {
    button.addEventListener('click',()=>setTimetableTab(button.dataset.timetableTab));
  }
  setTimetableTab(window.matchMedia('(max-width:650px)').matches ? 'current' : 'current');

  const TIMETABLE_RANGE_MAX=1500,TIMETABLE_NOW_VALUE=1440,TIMETABLE_FUTURE_MS=60*60*1000;
  function updateClock() {
    const range=timetableElement('timetableRange'),value=Math.max(0,Math.min(TIMETABLE_RANGE_MAX,Number(range.value)||0));
    const instant=state.windowEnd-TIMETABLE_WINDOW_MS+value*60000;
    timetableElement('timetableTime').textContent=formatTimetableTime(instant);
    range.setAttribute('aria-valuetext',t('timeline.madrid',{time:formatTimetableTime(instant)}));
    timetableElement('timetableStart').textContent=formatTimetableTime(state.windowEnd-TIMETABLE_WINDOW_MS);
    timetableElement('timetableEnd').textContent=t('timeline.nowSuffix',{time:formatTimetableTime(state.windowEnd)})+' +1 h';
    syncScrubber(value,instant);
    return instant;
  }
  function currentDescription(journey) {
    const first=journey.pattern.visits[0].station.name,last=journey.pattern.visits.at(-1).station.name;
    return `${first} → ${last}`;
  }
  function makeResult(journey) {
    const button=timetableNode('button',undefined,'timetable-result');button.type='button';
    button.classList.toggle('selected',state.selected?.key===journey.key);
    button.setAttribute('aria-pressed',String(state.selected?.key===journey.key));
    const head=timetableNode('span',undefined,'timetable-result-head');
    head.append(timetableNode('strong',timetablePatternName(journey)),timetableNode('small',t('journey.scheduled')));
    button.append(head,timetableNode('span',currentDescription(journey),'timetable-result-route'),
      timetableNode('span',`${formatTimetableTime(journey.departure)} → ${formatTimetableTime(journey.arrival)}`,'timetable-result-time'));
    button.addEventListener('click',()=>selectJourney(journey));
    return button;
  }
  function renderList() {
    const container=timetableElement('timetableResults');container.replaceChildren();
    if(!state.results.length)container.append(timetableNode('p',t('journey.empty'),'timetable-empty'));
    else for(const journey of state.results.slice(0,state.limit))container.append(makeResult(journey));
    timetableElement('timetableMore').hidden=state.limit>=state.results.length;
    timetableElement('timetableMore').textContent=t('journey.more',{n:Math.max(0,state.results.length-state.limit)});
  }
  function resetSelection() {
    if(scrubReady)scheduleScrubIcon();
    state.selectionVersion++;stopAuto();state.selected=null;state.current.selectedId=null;state.current.selectedVehicle=null;state.current.selectedKey=null;state.current.selectedSignature='';state.current.pendingMatch=false;state.boardValues.clear();state.stationStates.clear();state.lastCycle=null;state.firstCycle=false;state.markers.clear();clearRouteDrawing();
    timetableElement('timetableJourneyHeading').textContent=t('detail.select');
    timetableElement('timetableJourneyMeta').textContent=t('detail.meta');
    timetableElement('timetableMapNotice').textContent=t('timetable.mapNotice');
    timetableElement('timetableBoardStatus').textContent=t('detail.boardWait');
    timetableElement('timetableBoardRefresh').disabled=true;
    const cell=timetableNode('td',t('detail.selectList'));cell.colSpan=3;
    const row=timetableNode('tr');row.append(cell);timetableElement('timetableStops').replaceChildren(row);
    renderCurrentList();renderCurrentMap();
    if(state.line.selectedId)drawLineOverview();
    else {armSelectedLinePulse('');scheduleTimetableMapRefresh();}
    updateFocusButtons();
    if(state.focus.active)refreshFocusView({fit:false});
  }
  function selectedLine() {
    return lineById(state.line.groups, state.line.selectedId);
  }
  function lineCanPoll() {
    return Boolean(state.active && !document.hidden && !timetableElement('timetableView').hidden && selectedLine() && state.line.stationCode);
  }
  function stopLinePolling() {
    clearTimeout(state.line.timer);state.line.timer=null;
    clearTimeout(state.line.expiry);state.line.expiry=null;
    state.line.sequence++;state.line.busy=false;
  }
  function updateLineRefreshButton() {
    const button=timetableElement('timetableLineRefresh');
    if(!button)return;
    button.disabled=!selectedLine() || !state.line.stationCode || state.line.busy || Date.now()<state.retryAfter || !state.active || document.hidden;
  }
  function scheduleLineExpiry() {
    clearTimeout(state.line.expiry);state.line.expiry=null;
    if(!state.active || document.hidden || !Number.isFinite(state.line.board?.updatedAt))return;
    const wait=state.line.board.updatedAt+TIMETABLE_BOARD_MAX_AGE_MS-Date.now()+1;
    state.line.expiry=setTimeout(()=>{state.line.expiry=null;renderLineBoard();},Math.max(1,Math.min(2147483000,wait)));
  }
  function showLineBoard() {
    renderLineBoard();
    if(state.line.board)scheduleLineExpiry();
    updateLineRefreshButton();
  }
  let routeDrawToken=0;
  function clearRouteDrawing() {
    routeDrawToken++;
    drawing.clearLayers();
    trackLayer.clearLayers();
  }
  function routeStroke() {
    return document.documentElement.dataset.theme==='dark' ? '#7ddec0' : '#1f7a68';
  }
  const corridorPathCache=new Map();
  const corridorPathPending=new Map();
  const EMPTY_FOCUS_PATH={points:[],source:'none',segments:[],stopAlong:[],length:0};
  let focusWorker=null,focusWorkerSeq=0;
  const focusWorkerWaiters=new Map();
  function trackPathKey(points,kind='') {
    return [kind, spainNetwork?.features?.length || 0, points.map(point=>point.join(',')).join(';')].join('|');
  }
  function rememberTrackPath(key,path) {
    corridorPathCache.set(key,path);
    if(corridorPathCache.size>24)corridorPathCache.delete(corridorPathCache.keys().next().value);
    return path;
  }
  function focusTrackWorker() {
    if(focusWorker)return focusWorker;
    try {
      focusWorker=new Worker(new URL('./timetable-focus-worker.js?v=36',import.meta.url),{type:'module'});
      focusWorker.onmessage=event=>{
        const waiter=focusWorkerWaiters.get(event.data?.id);
        if(!waiter)return;
        focusWorkerWaiters.delete(event.data.id);
        if(event.data.error)waiter.reject(new Error(event.data.error));
        else waiter.resolve(event.data.path);
      };
      focusWorker.onerror=()=>{
        for(const waiter of focusWorkerWaiters.values())waiter.reject(new Error('worker'));
        focusWorkerWaiters.clear();
        focusWorker?.terminate();
        focusWorker=null;
      };
    } catch {
      focusWorker=null;
    }
    return focusWorker;
  }
  function computeTrackPath(points,kind='') {
    const features=spainNetwork?.features || [];
    const worker=focusTrackWorker();
    if(!worker)return Promise.resolve(buildFocusTrackPath(points,features,{kind}));
    const subset=focusCorridorFeatures(points,features,{kind});
    const id=++focusWorkerSeq;
    return new Promise((resolve,reject)=>{
      focusWorkerWaiters.set(id,{resolve,reject});
      worker.postMessage({id,points,features:subset,kind});
    }).catch(()=>buildFocusTrackPath(points,features,{kind}));
  }
  function requestTrackPath(points,kind='') {
    const key=trackPathKey(points,kind);
    if(corridorPathCache.has(key))return Promise.resolve(corridorPathCache.get(key));
    if(corridorPathPending.has(key))return corridorPathPending.get(key);
    const pending=computeTrackPath(points,kind).then(path=>rememberTrackPath(key,path)).finally(()=>corridorPathPending.delete(key));
    corridorPathPending.set(key,pending);
    return pending;
  }
  function paintCorridor(path,pulseKey='') {
    const latlngs=focusRouteLatLngs(path);
    if(!latlngs.length)return false;
    if(pulseKey)armSelectedLinePulse(pulseKey);
    L.polyline(latlngs,{pane:'timetable-route',renderer:routeRenderer,color:routeStroke(),weight:4.5,opacity:.95,
      className:selectedLineClass(),interactive:false,lineCap:'round',lineJoin:'round'}).addTo(trackLayer);
    return true;
  }
  function drawCorridor(points,kind='',pulseKey='',onReady) {
    if(!spainNetwork?.features || points.length<2)return false;
    const key=trackPathKey(points,kind);
    if(corridorPathCache.has(key))return paintCorridor(corridorPathCache.get(key),pulseKey);
    const token=routeDrawToken;
    requestTrackPath(points,kind).then(path=>{
      if(token!==routeDrawToken)return;
      const tracked=paintCorridor(path,pulseKey);
      onReady?.(tracked,path);
    }).catch(()=>{
      if(token!==routeDrawToken)return;
      onReady?.(false,EMPTY_FOCUS_PATH);
    });
    return false;
  }
  function drawScheduleLine(points,style) {
    if(points.length<2)return;
    L.polyline(points,{pane:'timetable-route',renderer:routeRenderer,dashArray:'6 8',interactive:false,
      className:selectedLineClass(),lineCap:'round',...style}).addTo(drawing);
  }
  function redrawSelectedRoute({fit=false}={}) {
    if(state.selected)drawJourney(state.selected,{fit});
    else if(state.current.selectedId)drawUnmatchedCurrent(state.current.vehicles.find(v=>v.id===state.current.selectedId)||null,{focus:fit});
    else if(state.line.selectedId)drawLineOverview({fit});
  }
  function drawLineBoardStation() {
    for(const layer of drawing.getLayers())if(layer.__vialabBoardStation)drawing.removeLayer(layer);
    const line=selectedLine();
    if(!line || state.selected || state.current.selectedId)return;
    const station=line.stations.find(item=>timetableStationCode(item.code)===state.line.stationCode);
    if(!station || !Number.isFinite(station.latitude) || !Number.isFinite(station.longitude))return;
    const icon=timetableNode('span',undefined,'timetable-board-station');
    icon.append(timetableNode('span',t('line.boardStationMark',{station:station.name}),'timetable-board-station-label'));
    const marker=L.marker([station.latitude,station.longitude],{
      icon:L.divIcon({className:'timetable-board-station-marker',html:icon,iconSize:[18,18],iconAnchor:[9,9]}),
      interactive:false,keyboard:false,zIndexOffset:500,
    }).addTo(drawing);
    marker.__vialabBoardStation=state.line.stationCode;
  }
  function chooseLineStation(code) {
    const line=selectedLine();
    if(!line || !line.codes.has(code))return;
    state.line.stationCode=code;state.line.board=null;state.line.status='idle';state.line.checkedAt=null;
    timetableElement('timetableLineStation').value=code;
    stopLinePolling();renderLineBoard();drawLineBoardStation();
    if(lineCanPoll())refreshLineBoard();
  }
  function drawLineOverview({fit=true}={}) {
    const line=selectedLine();
    if(!line){armSelectedLinePulse('');return;}
    if(state.selected || state.current.selectedId)return;
    clearRouteDrawing();
    const visits=line.spine?.visits || [];
    const points=visits.map(visit=>[visit.station.latitude,visit.station.longitude]).filter(point=>point.every(Number.isFinite));
    const showLineTrack=tracked=>{
      if(!tracked)armSelectedLinePulse(`line:${line.id}`);
      timetableElement('timetableMapNotice').textContent=tracked
        ? t('line.overviewTracked',{label:line.route})
        : t('line.overviewChord',{label:line.route});
    };
    const tracked=drawCorridor(points,line.kind,`line:${line.id}`,showLineTrack);
    if(points.length>1)drawScheduleLine(points,{color:'#1f7a68',weight:3,opacity:tracked ? .7 : .85});
    const drawn=new Set();
    for(const visit of visits) {
      const code=timetableStationCode(visit.station.code);
      if(!Number.isFinite(visit.station.latitude) || !Number.isFinite(visit.station.longitude) || !code || drawn.has(code))continue;
      drawn.add(code);
      const marker=L.circleMarker([visit.station.latitude,visit.station.longitude],{pane:'timetable-stops',renderer:stopRenderer,className:'timetable-line-stop',
        radius:5,color:'#fff',weight:1.5,fillColor:'#1f7a68',fillOpacity:1,bubblingMouseEvents:false})
        .bindTooltip(timetableNode('span',visit.station.name)).addTo(drawing);
      marker.__vialabLineStop=code;
      marker.on('click',()=>{if(!state.focus.active)chooseLineStation(code);});
    }
    drawLineBoardStation();
    if(tracked || !spainNetwork?.features || points.length<2)showLineTrack(tracked);
    else timetableElement('timetableMapNotice').textContent=t('line.overviewChord',{label:line.route});
    if(fit)scheduleTimetableMapRefresh(()=>{
      if(points.length)map.fitBounds(L.latLngBounds(points),{padding:[35,35],maxZoom:11,animate:false});
    });
  }
  function fillLineList() {
    const list=timetableElement('timetableLineList'),more=timetableElement('timetableLineMore');
    const searching=lineSearchTokens(state.line.query).length>0;
    timetableElement('timetableLineKindWrap').hidden=searching;
    timetableElement('timetableLineKind').value=state.line.kind;
    timetableElement('timetableLineListLabel').textContent=searching ? t('line.resultsAll') : t('line.select');
    const lines=!state.index ? [] : searching ? searchTimetableLines(state.line.groups,state.line.query) : state.line.groups.filter(line=>line.kind===state.line.kind);
    state.line.results=lines;
    timetableElement('timetableLineCount').textContent=state.index ? formatLocaleNumber(lines.length) : '—';
    const key=`${state.line.kind}|${state.line.query}`;
    const scrollTop=key===state.line.listKey ? list.scrollTop : 0;
    const focused=list.contains(document.activeElement) ? document.activeElement.dataset.lineId : '';
    state.line.listKey=key;
    list.replaceChildren();
    const shown=lines.slice(0,state.line.limit);
    const current=selectedLine();
    if(!searching && current && lines.includes(current) && !shown.includes(current))shown.unshift(current);
    more.hidden=shown.length>=lines.length;
    more.textContent=t('line.moreN',{n:formatLocaleNumber(Math.max(0,lines.length-shown.length))});
    if(!state.index){list.append(timetableNode('p',state.timetableStatus==='error'?t('line.noTimetable'):t('line.loading'),'timetable-empty'));return;}
    if(!lines.length){list.append(timetableNode('p',t('line.noMatch'),'timetable-empty'));return;}
    for(const line of shown) {
      const selected=line.id===state.line.selectedId;
      const button=timetableNode('button',undefined,'timetable-line-option');button.type='button';
      button.dataset.lineId=line.id;button.dataset.lineLabel=line.label;
      button.classList.toggle('selected',selected);
      button.setAttribute('aria-pressed',String(selected));
      const ends=timetableLineEndpoints(line);
      const head=timetableNode('span',undefined,'timetable-line-option-head');
      head.append(timetableNode('strong',line.route),timetableNode('small',line.kind==='commuter'?t('current.commuter'):'AV / LD / MD'));
      button.append(head,timetableNode('span',ends.circular?t('line.circular',ends):`${ends.from} ↔ ${ends.to}`,'timetable-line-option-ends'));
      button.addEventListener('click',()=>chooseLine(line.id));
      list.append(button);
      if(focused===line.id)button.focus({preventScroll:true});
    }
    list.scrollTop=scrollTop;
  }
  function fillLineStations(line) {
    const select=timetableElement('timetableLineStation');
    select.replaceChildren();
    if(!line) {
      const option=timetableNode('option',t('line.choose'));option.value='';select.append(option);select.disabled=true;return;
    }
    for(const station of line.stations) {
      const option=timetableNode('option',station.name);option.value=timetableStationCode(station.code);select.append(option);
    }
    select.disabled=!line.stations.length;
    if(!line.codes.has(state.line.stationCode)) {
      const searched=stationForLineQuery(line,state.line.query);
      const anchor=line.stations.find(station=>station.name===line.anchor);
      state.line.stationCode=timetableStationCode((searched||anchor||line.stations[0])?.code);
    }
    select.value=state.line.stationCode;
  }
  function updateLineBoardStatus() {
    const status=timetableElement('timetableLineBoardStatus');
    if(!status)return;
    if(!selectedLine() || !state.line.stationCode){status.textContent=t('line.boardChoose');return;}
    if(state.line.busy){status.textContent=t('line.boardLoading');return;}
    if(state.line.status==='rate'){status.textContent=t('line.boardRate');return;}
    if(state.line.status==='error'){status.textContent=t('line.boardError');return;}
    if(state.line.status==='stale' || (state.line.status==='ready' && state.line.board && !isTimetableBoardFresh(state.line.board,Date.now()))){
      status.textContent=t('line.boardStale');return;
    }
    if(state.line.status==='ready' && Number.isFinite(state.line.checkedAt)){
      status.textContent=t('line.boardChecked',{time:timetableLiveClock().format(new Date(state.line.checkedAt))});return;
    }
    status.textContent=t('line.boardIdle');
  }
  function renderLineBoard() {
    const box=timetableElement('timetableLineBoard'),count=timetableElement('timetableLineBoardCount'),line=selectedLine();
    updateLineRefreshButton();
    updateLineBoardStatus();
    box.replaceChildren();
    if(!line){count.textContent='—';box.append(timetableNode('p',t('line.boardChoose'),'timetable-empty'));return;}
    if(state.line.status==='loading'){count.textContent='—';box.append(timetableNode('p',t('line.boardLoadingBox'),'timetable-empty'));return;}
    if(state.line.status==='stale'){count.textContent='—';box.append(timetableNode('p',t('line.boardStaleBox'),'timetable-empty'));return;}
    if(state.line.status==='rate'){count.textContent='—';box.append(timetableNode('p',t('line.boardRateBox'),'timetable-empty'));return;}
    if(state.line.status!=='ready'){count.textContent='—';box.append(timetableNode('p',t('line.boardNoRecent'),'timetable-empty'));return;}
    const result=lineBoardPasses(state.line.board,line,state.line.stationCode,Date.now());
    if(result.status!=='ok'){count.textContent='—';box.append(timetableNode('p',t('line.boardStaleBox'),'timetable-empty'));return;}
    count.textContent=String(result.rows.length);
    if(!result.rows.length){box.append(timetableNode('p',t('line.boardEmpty'),'timetable-empty'));return;}
    for(const row of result.rows) {
      const item=timetableNode('div',undefined,'timetable-line-pass');
      const delay=row.basis==='programada'?t('delay.noEstimate'):t('delay.minutes',{sign:row.delayMinutes>0?'+':'',n:row.delayMinutes});
      item.append(timetableNode('strong',row.label),timetableNode('span',`${row.origin} → ${row.destination}`),
        timetableNode('span',t('line.planned',{time:row.planned})),timetableNode('small',`${basisLabel(row.basis)} ${row.when} · ${delay}`,row.basis));
      box.append(item);
    }
    updateLineRefreshButton();
  }
  function renderLineTrains() {
    const box=timetableElement('timetableLineTrains'),count=timetableElement('timetableLineTrainCount'),line=selectedLine();
    box.replaceChildren();
    if(!line){count.textContent='—';box.append(timetableNode('p',t('line.noTrainsChoose'),'timetable-empty'));return;}
    const live=state.current.status==='ready'?state.current.vehicles.filter(vehicle=>vehicleOnTimetableLine(vehicle,line,state.current.matches.get(vehicle.id))):[];
    const scheduled=state.index?findTimetableJourneys(state.index,Date.now(),{av:line.feed===0,commuter:line.feed===1}).filter(journey=>line.patternIds.has(journey.pattern.id)):[];
    const rows=mergeLineCirculations(live,scheduled,state.current.matches);
    const detected=rows.filter(row=>row.status==='detected').length,planned=rows.filter(row=>row.status==='scheduled').length;
    count.textContent=t('line.counts',{detected,planned});
    if(state.current.status!=='ready')box.append(timetableNode('p',state.current.status==='paused'?t('line.fleetPaused'):t('line.noDetected'),'timetable-empty'));
    for(const row of rows.slice(0,24)) {
      const button=timetableNode('button',undefined,'timetable-line-train');button.type='button';
      if(row.status==='detected') {
        button.append(timetableNode('strong',currentName(row.vehicle)),timetableNode('span',currentRoute(row.vehicle)));
        if(row.journey && Number.isFinite(row.journey.departure) && Number.isFinite(row.journey.arrival))button.append(timetableNode('span',`${formatTimetableTime(row.journey.departure)} → ${formatTimetableTime(row.journey.arrival)}`));
        button.append(timetableNode('small',t('journey.detected')));
        button.addEventListener('click',()=>selectCurrent(row.vehicle.id));
      } else {
        button.append(timetableNode('strong',timetablePatternName(row.journey)),timetableNode('span',currentDescription(row.journey)),
          timetableNode('span',`${formatTimetableTime(row.journey.departure)} → ${formatTimetableTime(row.journey.arrival)}`),timetableNode('small',t('journey.byTimetable')));
        button.addEventListener('click',()=>selectJourney(row.journey));
      }
      box.append(button);
    }
    if(!rows.length)box.append(timetableNode('p',t('line.noneNow'),'timetable-empty'));
  }
  function maybeChooseDefaultLine() {
    if(state.line.selectedId || !state.index || state.line.query || state.line.searched)return false;
    if(timetableLayout?.getAttribute('data-tab')!=='line')return false;
    const picked=pickDefaultTimetableLine(state.line.groups,{
      kind:state.line.kind,
      vehicles:state.current.status==='ready'?state.current.vehicles:[],
      matches:state.current.matches,
    });
    if(!picked)return false;
    if(state.selected || state.current.selectedId){
      state.line.selectedId=picked.id;
      return false;
    }
    chooseLine(picked.id);
    return true;
  }
  function renderLinePanel() {
    const status=timetableElement('timetableLineStatus');
    if(!status)return;
    if(maybeChooseDefaultLine())return;
    fillLineList();
    const line=selectedLine();
    fillLineStations(line);
    timetableElement('timetableLineSearch').disabled=!state.index;
    if(!state.index)status.textContent=state.timetableStatus==='error'?t('line.noTimetable'):t('line.loadingSplit');
    else if(!line)status.textContent=t('line.chooseHint');
    else status.textContent=t('line.selectedHint',{label:line.label,n:line.stations.length});
    renderLineBoard();renderLineTrains();updateLineRefreshButton();updateFocusButtons();
    if(state.focus.active)refreshFocusView({fit:false});
  }
  async function refreshLineBoard({force=false}={}) {
    clearTimeout(state.line.timer);state.line.timer=null;
    if(!lineCanPoll() || state.line.busy)return;
    if(Date.now()<state.retryAfter){state.line.status='rate';renderLineBoard();updateLineRefreshButton();return;}
    const line=selectedLine(),code=state.line.stationCode,sequence=++state.line.sequence;
    state.line.busy=true;updateLineRefreshButton();
    if(state.line.status!=='ready'){state.line.status='loading';renderLineBoard();}
    try {
      const board=await boardSource.get(code,force?{force:true}:undefined);
      if(sequence!==state.line.sequence || !lineCanPoll() || selectedLine()!==line || state.line.stationCode!==code)return;
      state.line.board=board;state.line.checkedAt=Date.now();state.line.status=isTimetableBoardFresh(board,Date.now())?'ready':'stale';
      scheduleLineExpiry();
    } catch(error) {
      if(sequence!==state.line.sequence)return;
      state.line.board=null;state.line.checkedAt=null;state.line.status=error?.status===429?'rate':'error';
      if(error?.status===429) {
        state.retryAfter=Math.max(state.retryAfter,Date.now()+(error.retryAfterMs||120000));
        state.line.timer=setTimeout(updateLineRefreshButton,Math.max(1000,state.retryAfter-Date.now()));
      }
    } finally {
      if(sequence===state.line.sequence)state.line.busy=false;
      renderLineBoard();updateLineRefreshButton();
    }
  }
  function chooseLine(id) {
    state.line.selectedId=id||'';
    const chosen=selectedLine();
    if(chosen)state.line.kind=chosen.kind;
    state.line.stationCode='';
    state.line.board=null;state.line.status='idle';state.line.checkedAt=null;
    stopLinePolling();
    if(state.selected || state.current.selectedId)resetSelection();
    renderLinePanel();
    if(!state.selected && !state.current.selectedId){drawLineOverview();renderCurrentMap();}
    if(lineCanPoll())refreshLineBoard();
    scheduleTimetableMapRefresh(()=>{
      if(!state.selected && !state.current.selectedId)drawLineOverview();
    });
  }
  function updateResults({preserveSelection=false}={}) {
    const instant=updateClock();
    if(!state.index)return;
    const av=timetableElement('timetableAV').checked,commuter=timetableElement('timetableCommuter').checked;
    // 24 h mode: only journeys already finished or finishing within the next hour.
    const horizon=Date.now()+TIMETABLE_FUTURE_MS;
    state.results=findTimetableJourneys(state.index,instant,{query:timetableElement('timetableSearch').value,av,commuter}).filter(journey=>journey.arrival<=horizon);
    const day=madridCalendarDate(instant), sources=state.index.metadata.sources;
    const enabled=sources.filter((_,i)=>i===0?av:commuter);
    const missing=enabled.filter(source=>!day || !source.included_from || !source.included_until || day<source.included_from || day>source.included_until ||
      (Array.isArray(source.included_dates) && !source.included_dates.includes(day)));
    const archived=enabled.filter(source=>Array.isArray(source.archived_dates) && source.archived_dates.some(entry=>entry?.date===day));
    const status=timetableElement('timetableDatasetStatus');
    status.classList.toggle('warning',missing.length>0 || archived.length>0);
    const notices=(missing.length ? t('coverage.missing',{sources:missing.map(s=>s.label).join(t('coverage.and'))}) : '')+
      (archived.length ? t('coverage.archived',{sources:archived.map(s=>s.label).join(t('coverage.and'))}) : '');
    status.textContent=notices+state.statusBase;
    timetableElement('timetableCount').textContent=missing.length===enabled.length && enabled.length && !state.results.length ? '—' : formatLocaleNumber(state.results.length)+(missing.length?'*':'');
    const selectedIsListed=state.selected && state.results.some(j=>j.key===state.selected.key);
    if(state.selected && !selectedIsListed && !preserveSelection)resetSelection();
    else if(state.selected) {
      const journey=state.selected;
      const current=selectedLiveVehicle();
      const observation=state.current.selectedId ? ` · ${current && state.current.status==='ready' ? t('journey.detectedNow') : currentSelectionUnavailable()}` : '';
      const pattern=timetablePatternLabel(journey), liveName=selectedTrainName(journey);
      const patternNote=state.current.selectedId && pattern && pattern!==liveName ? t('journey.patternNote',{pattern}) : '';
      timetableElement('timetableJourneyHeading').textContent=liveName;
      timetableElement('timetableJourneyMeta').textContent=t('journey.meta',{route:currentDescription(journey),date:timetableDateLabel(journey.serviceDate),pattern:patternNote,observation})+
        (selectedIsListed?'':t('journey.kept'));
    }
    renderList();
  }

  // 24 h map scrubber: one time value shared with #timetableRange, shown under
  // the map. The selected journey's icon follows its scheduled times along the
  // drawn route; it is a timetable position, never a GPS observation.
  const scrubLayer=L.layerGroup().addTo(map);
  const scrub={marker:null,frame:null,path:null,pathKey:'',pendingKey:''};
  function timelineModeActive() {
    const tab=timetableLayout?.getAttribute('data-tab');
    return tab==='timeline' || (tab==='map' && lastTimetablePanel==='timeline');
  }
  function scrubInstant() {
    const value=Math.max(0,Math.min(TIMETABLE_RANGE_MAX,Number(timetableElement('timetableRange').value)||0));
    return state.windowEnd-TIMETABLE_WINDOW_MS+value*60000;
  }
  function syncScrubber(value,instant) {
    const scrubber=timetableElement('timetableScrub');
    if(!scrubber)return;
    scrubber.value=String(value);
    scrubber.disabled=timetableElement('timetableRange').disabled;
    const future=instant>Date.now()+30000;
    const text=formatTimetableTime(instant)+' · '+t(future?'scrub.future':'scrub.scheduled');
    timetableElement('timetableScrubTime').textContent=text;
    scrubber.setAttribute('aria-valuetext',t('timeline.madrid',{time:text}));
    timetableElement('timetableScrubStart').textContent=formatTimetableTime(state.windowEnd-TIMETABLE_WINDOW_MS);
  }
  function updateScrubberVisibility() {
    const box=timetableElement('timetableScrubber');
    if(!box)return;
    box.hidden=!timelineModeActive() || Boolean(state.focus?.active);
    scheduleScrubIcon();
  }
  function scrubStops(journey) {
    return journey.pattern.visits.map(visit=>({
      latitude:visit.station.latitude,longitude:visit.station.longitude,
      arrival:journey.serviceStart+visit.arrival*1000,departure:journey.serviceStart+visit.departure*1000,
      arrivalBasis:'programada',departureBasis:'programada'}));
  }
  function scrubPoint(journey,stops,instant) {
    const progress=estimateFocusProgress(stops,instant);
    const path=scrub.path;
    if(path?.points?.length>=2 && path.stopAlong?.length===stops.length) {
      if(progress.status==='before')return path.points[0];
      if(progress.status==='after')return path.points.at(-1);
      const from=path.stopAlong[progress.fromIndex]??0,to=path.stopAlong[progress.toIndex]??path.length;
      return focusPointAtAlong(path.points,progress.dwell?from:from+(to-from)*progress.fraction);
    }
    const a=stops[progress.fromIndex],b=stops[progress.toIndex];
    if(!a||!b)return null;
    const f=progress.dwell?0:progress.fraction;
    return [a.latitude+(b.latitude-a.latitude)*f,a.longitude+(b.longitude-a.longitude)*f];
  }
  function renderScrubIcon() {
    scrub.frame=null;
    const journey=state.selected;
    const box=timetableElement('timetableScrubber');
    if(!journey || !box || box.hidden) {
      if(scrub.marker){scrubLayer.clearLayers();scrub.marker=null;}
      return;
    }
    const points=journey.pattern.visits.map(v=>[v.station.latitude,v.station.longitude]);
    const kind=journey.pattern.feed===1?'commuter':'';
    const key=trackPathKey(points,kind);
    if(scrub.pathKey!==key) {
      scrub.pathKey=key;scrub.path=corridorPathCache.get(key)||null;
      if(!scrub.path && scrub.pendingKey!==key) {
        scrub.pendingKey=key;
        requestTrackPath(points,kind).then(path=>{
          if(scrub.pendingKey===key)scrub.pendingKey='';
          if(scrub.pathKey===key){scrub.path=path;scheduleScrubIcon();}
        }).catch(()=>{if(scrub.pendingKey===key)scrub.pendingKey='';});
      }
    }
    const stops=scrubStops(journey),instant=scrubInstant();
    const point=scrubPoint(journey,stops,instant);
    if(!point || !point.every(Number.isFinite))return;
    if(!scrub.marker) {
      scrub.marker=L.marker(point,{icon:selectedTrainIcon(),keyboard:false,interactive:true,zIndexOffset:950}).addTo(scrubLayer);
      scrub.marker.__vialabScrubTrain=true;
    } else scrub.marker.setLatLng(point);
    const basis=t(instant>Date.now()+30000?'scrub.future':'scrub.scheduled');
    const title=t('scrub.trainTitle',{name:timetablePatternLabel(journey),basis,time:formatTimetableTime(instant)});
    scrub.marker.setTooltipContent?.(title);
    if(!scrub.marker.getTooltip())scrub.marker.bindTooltip(title);
    const el=scrub.marker.getElement();
    if(el){el.title=title;el.dataset.scrubTime=String(Math.round(instant));el.dataset.scrubLat=point[0].toFixed(6);el.dataset.scrubLng=point[1].toFixed(6);}
  }
  function scheduleScrubIcon() {
    if(scrub.frame!==null)return;
    scrub.frame=requestAnimationFrame(renderScrubIcon);
  }
  scrubReady=true;updateScrubberVisibility();
  function updateJourneyMapNotice() {
    if(state.scheduledFallbackShown)return;
    const tracked=trackLayer.getLayers().length>0;
    timetableElement('timetableMapNotice').textContent=state.current.selectedId
      ? (tracked ? t('map.journeyTracked') : t('map.journeyLive'))
      : t('map.journeyPlan');
  }
  function drawJourney(journey,{fit=true}={}) {
    if(fit)state.scheduledFallbackShown=false;
    clearRouteDrawing();state.markers.clear();
    const coordinates=journey.pattern.visits.map(v=>[v.station.latitude,v.station.longitude]);
    const tracked=drawCorridor(coordinates,journey.pattern.feed===1?'commuter':'',`journey:${journey.key}`,ready=>{
      if(!ready)armSelectedLinePulse(`journey:${journey.key}`);
      updateJourneyMapNotice();
    });
    if(!tracked && (!spainNetwork?.features || coordinates.length<2))armSelectedLinePulse(`journey:${journey.key}`);
    drawScheduleLine(coordinates,{color:'#32a893',weight:3,opacity:tracked ? .45 : .55});
    journey.pattern.visits.forEach((visit,index)=>{
      const terminal=index===0||index===journey.pattern.visits.length-1;
      const marker=L.circleMarker([visit.station.latitude,visit.station.longitude],{radius:terminal?6:4,weight:2,color:'#fff',
        fillColor:terminal?'#f4efe4':'#3ab7a1',fillOpacity:1}).addTo(drawing);
      marker.bindTooltip(timetableNode('span',visit.station.name));
      marker.on('click',()=>{const row=timetableElement(`timetable-stop-${index}`);row?.scrollIntoView({block:'nearest'});});
      state.markers.set(index,marker);
    });
    const bounds=L.latLngBounds(coordinates);
    if(fit && bounds.isValid())requestAnimationFrame(()=>{map.invalidateSize({animate:false});map.fitBounds(bounds,{padding:[35,35],maxZoom:12,animate:false});});
    updateJourneyMapNotice();
  }
  function timetableTimeCell(journey,index,kind) {
    const cell=timetableNode('td'),last=journey.pattern.visits.length-1;
    if((kind==='arrivals' && index===0)||(kind==='departures' && index===last)) {cell.textContent='—';return cell;}
    const planned=timetableNode('div',undefined,'timetable-time-planned');
    planned.append(timetableNode('b',formatTimetableTime(timetableStopEvent(journey,index,kind))),timetableNode('small',t('basis.programada'),'programada'));
    cell.append(planned);
    const value=state.boardValues.get(`${index}:${kind}`),actual=isTimetableBoardValueFresh(value) ? value : null;
    if(actual) {
      const plannedMs=timetableStopEvent(journey,index,kind);
      if(liveTimeDiffers(plannedMs, actual)) {
        const live=timetableNode('div',undefined,`timetable-time-live ${actual.kind}`);
        live.append(timetableNode('b',formatTimetableTime(actual.time)),timetableNode('small',`${basisLabel(actual.kind)} · ${timetableDelayLabel(actual.delayMinutes)}`,actual.kind));
        live.title=t('time.liveTitle',{kind:basisLabel(actual.kind),delay:actual.delayMinutes,updated:formatTimetableTime(actual.updatedAt)});
        cell.append(live);
      } else {
        const same=timetableNode('small',t('time.same',{kind:basisLabel(actual.kind)}),`${actual.kind} timetable-time-same`);
        same.title=t('time.sameTitle',{kind:basisLabel(actual.kind),updated:formatTimetableTime(actual.updatedAt)});
        cell.append(same);
      }
    } else {
      const code=timetableBoardCode(journey.pattern.visits[index].station.code),status=state.stationStates.get(code);
      let message=state.poll ? t('time.consulting') : t('time.noLive');
      if(!code)message=t('time.noCode');
      else if(status==='omitted')message=t('time.omitted');
      else if(status==='error')message=t('time.boardError');
      else if(status==='rate')message=t('time.rate');
      else if(status==='stale')message=t('time.stale');
      else if(status==='ok')message=t('time.noMatch');
      cell.append(timetableNode('small',message,'timetable-no-live'));
    }
    return cell;
  }
  function renderStops() {
    const journey=state.selected;if(!journey)return;
    const body=timetableElement('timetableStops'),wrap=body.closest('.timetable-table-wrap'),scrollTop=wrap?.scrollTop || 0;
    const focused=document.activeElement?.closest?.('tr[id^="timetable-stop-"]')?.id;
    body.replaceChildren();
    journey.pattern.visits.forEach((visit,index)=>{
      const row=timetableNode('tr');row.id=`timetable-stop-${index}`;
      const stationCell=timetableNode('td'),button=timetableNode('button',visit.station.name,'timetable-stop-button');button.type='button';
      button.title=t('stop.center');
      button.addEventListener('click',()=>{
        map.setView([visit.station.latitude,visit.station.longitude],Math.max(map.getZoom(),10),{animate:false});
        state.markers.get(index)?.openTooltip();
      });
      stationCell.append(button);
      if(state.current.selectedId) {
        const vehicle=selectedLiveVehicle();
        const progress=stopProgressLabel(visit,index,journey.pattern.visits,vehicle);
        const kind=stopProgressKind(visit,index,journey.pattern.visits,vehicle);
        const note=timetableNode('small',progress,`timetable-stop-progress${kind==='next'||kind==='near'?' is-observed':''}`);
        stationCell.append(note);
        row.classList.toggle('is-next-stop', kind==='next' || kind==='near');
      }
      row.append(stationCell,timetableTimeCell(journey,index,'arrivals'),timetableTimeCell(journey,index,'departures'));
      body.append(row);
    });
    if(focused)timetableElement(focused)?.querySelector('button')?.focus({preventScroll:true});
    if(wrap)wrap.scrollTop=scrollTop;
  }
  function canPoll() {
    return Boolean(state.selected && state.active && !document.hidden && !timetableElement('timetableView').hidden);
  }
  function stopAuto() {
    clearTimeout(state.pollTimer);state.pollTimer=null;
    clearTimeout(state.expiryTimer);state.expiryTimer=null;
    const poll=state.poll;state.poll=null;poll?.controller.abort();
  }
  function updateBoardStatus() {
    const button=timetableElement('timetableBoardRefresh'),status=timetableElement('timetableBoardStatus'),now=Date.now();
    button.disabled=!canPoll() || Boolean(state.poll) || now<state.retryAfter;
    if(!state.selected){status.textContent=t('detail.boardWait');return;}
    if(!canPoll()){status.textContent=t('board.paused');return;}
    if(state.poll){status.replaceChildren(document.createTextNode(t('board.consulting')));return;}
    if(now<state.retryAfter){status.replaceChildren(document.createTextNode(t('board.rate')));return;}
    if(!state.lastCycle){status.replaceChildren(document.createTextNode(t('board.starting')));return;}
    const {fresh,stale,failed,omitted,at}=state.lastCycle;
    const matched=state.boardValues.size;
    let summary=t('board.summary',{time:timetableLiveClock().format(new Date(at)),fresh,matched});
    if(stale)summary+=t('board.staleN',{n:stale});
    if(failed)summary+=t('board.failedN',{n:failed});
    const details=document.createElement('details');details.className='timetable-board-details';
    const extra=[t('board.auto'),t('board.freshN',{n:fresh}),t('board.matchedN',{n:matched})];
    if(stale)extra.push(t('board.staleDetail',{n:stale}));
    if(failed)extra.push(t('board.failedDetail',{n:failed}));
    if(omitted)extra.push(t('board.omitted',{n:omitted}));
    details.append(timetableNode('summary',t('board.tech')),timetableNode('p',extra.join(' · ')+'.'));
    status.replaceChildren(document.createTextNode(summary),details);
  }
  function scheduleNextPoll() {
    clearTimeout(state.pollTimer);state.pollTimer=null;
    if(!canPoll())return;
    const delay=Math.max(TIMETABLE_BOARD_REFRESH_MS,state.retryAfter-Date.now());
    // Browsers cap setTimeout at a signed 32-bit millisecond interval.
    state.pollTimer=setTimeout(refreshBoards,Math.min(delay,2147483000));
  }
  function scheduleExpiry() {
    clearTimeout(state.expiryTimer);state.expiryTimer=null;
    if(!canPoll() || !state.boardValues.size)return;
    const expiry=Math.min(...[...state.boardValues.values()].map(value=>value.validUntil));
    state.expiryTimer=setTimeout(()=>{
      for(const [key,value] of state.boardValues)if(!isTimetableBoardValueFresh(value))state.boardValues.delete(key);
      renderStops();updateBoardStatus();scheduleExpiry();
    },Math.max(1,Math.min(2147483000,expiry-Date.now()+1)));
  }
  function pauseAuto() {
    stopAuto();state.boardValues.clear();state.stationStates.clear();state.lastCycle=null;
    renderStops();updateBoardStatus();
  }
  function selectJourney(journey,{liveId=null}={}) {
    if(!liveId)liveId=liveIdForJourney(state.current.matches,journey?.key);
    state.selectionVersion++;stopAuto();state.selected=journey;state.current.selectedId=liveId;if(scrubReady)scheduleScrubIcon();state.current.selectedKey=liveId ? journey.key : null;state.current.selectedSignature=liveId ? currentIdentity(state.current.vehicles.find(v=>v.id===liveId)) : '';state.current.pendingMatch=false;state.boardValues.clear();state.stationStates.clear();state.lastCycle=null;state.firstCycle=true;
    renderLinePanel();
    timetableElement('timetableJourneyHeading').textContent=selectedTrainName(journey);
    const pattern=timetablePatternLabel(journey);
    const liveName=selectedTrainName(journey);
    const patternNote=liveId && pattern && pattern!==liveName ? t('journey.patternNote',{pattern}) : '';
    timetableElement('timetableJourneyMeta').textContent=t('journey.meta',{route:currentDescription(journey),date:timetableDateLabel(journey.serviceDate),pattern:patternNote,observation:''});
    drawJourney(journey);renderStops();renderList();renderCurrentList();renderCurrentMap();updateBoardStatus();
    if(liveId)updateResults({preserveSelection:true});
    updateFocusButtons();
    if(state.focus.active)refreshFocusView({fit:true});
    if(canPoll())refreshBoards();
    if(window.matchMedia?.('(max-width:650px)').matches) {
      setTimetableTab('map');
      requestAnimationFrame(()=>timetableElement('timetableJourneyHeading')?.scrollIntoView({behavior:'smooth',block:'start'}));
    }
  }
  async function refreshBoards() {
    clearTimeout(state.pollTimer);state.pollTimer=null;
    if(!canPoll() || state.poll)return;
    if(Date.now()<state.retryAfter){updateBoardStatus();scheduleNextPoll();return;}
    const journey=state.selected,visits=journey.pattern.visits,now=Date.now();
    const token={version:state.selectionVersion,controller:new AbortController()};state.poll=token;
    // No bulk scrape: at most 12 unique numeric station codes, with no more
    // than three concurrent requests and a 30 s per-station cache.
    const candidates=visits.map((visit,index)=>({index,code:timetableBoardCode(visit.station.code),
      distance:Math.abs(timetableStopEvent(journey,index,'arrivals')-now)}))
      .filter(item=>item.code)
      .sort((a,b)=>a.distance-b.distance);
    const byCode=new Map();for(const item of candidates)if(!byCode.has(item.code))byCode.set(item.code,item);
    const codes=[...byCode.keys()].slice(0,12),boards=new Map(),failed=new Set();let cursor=0,rateLimited=false;
    renderStops();updateBoardStatus();
    async function worker() {
      while(cursor<codes.length && !token.controller.signal.aborted && !rateLimited) {
        const code=codes[cursor++];
        try {
          const board=await boardSource.get(code,{signal:token.controller.signal});
          if(!token.controller.signal.aborted)boards.set(code,board);
        } catch(error) {
          if(token.controller.signal.aborted || state.poll!==token)return;
          failed.add(code);
          if(error?.status===429){rateLimited=true;state.retryAfter=Math.max(state.retryAfter,Date.now()+(error.retryAfterMs||120000));}
        }
      }
    }
    await Promise.all(Array.from({length:Math.min(3,codes.length)},worker));
    if(state.poll!==token || token.version!==state.selectionVersion || !canPoll())return;
    state.poll=null;
    const checkedAt=Date.now(),stationStates=new Map(),values=new Map();let fresh=0,stale=0;
    for(const code of byCode.keys())stationStates.set(code,'omitted');
    for(const code of codes)stationStates.set(code,rateLimited?'rate':'error');
    for(const [code,board] of boards) {
      if(isTimetableBoardFresh(board,checkedAt)){stationStates.set(code,'ok');fresh++;}
      else{stationStates.set(code,'stale');stale++;}
    }
    for(const code of failed)stationStates.set(code,rateLimited?'rate':'error');
    for(let index=0;index<visits.length;index++) {
      const code=timetableBoardCode(visits[index].station.code),board=boards.get(code);
      if(!board || stationStates.get(code)!=='ok')continue;
      for(const kind of ['arrivals','departures']) {
        if((kind==='arrivals'&&index===0)||(kind==='departures'&&index===visits.length-1))continue;
        const event=matchBoardEvent(board,journey,index,kind,checkedAt);
        if(event)values.set(`${index}:${kind}`,event);
      }
    }
    state.stationStates=stationStates;state.boardValues=values;
    state.lastCycle={fresh,stale,failed:failed.size,omitted:Math.max(0,byCode.size-codes.length),at:checkedAt};
    renderStops();
    if(state.focus.active){refreshFocusAlertSources();refreshFocusView({fit:false});}
    // Keep the first station readable under the sticky header. Progress labels
    // already show the observed next stop without jumping the table.
    if(state.firstCycle) {
      const wrap=timetableElement('timetableStops')?.closest('.timetable-table-wrap');
      if(wrap)wrap.scrollTop=0;
    }
    state.firstCycle=false;
    updateBoardStatus();scheduleExpiry();scheduleNextPoll();
  }
  function currentCanPoll() {
    return state.active && !document.hidden && !timetableElement('timetableView').hidden;
  }
  function currentSearchText(vehicle) {
    return timetableSearchText([vehicle.label,vehicle.service_name,vehicle.line,vehicle.origin,vehicle.destination,vehicle.next_station].join(' '));
  }
  function currentIdentity(vehicle) {
    return vehicle ? JSON.stringify([vehicle.type,vehicle.label,vehicle.origin_code,vehicle.destination_code,Boolean(vehicle.route_ambiguous)]) : '';
  }
  function currentName(vehicle) {
    return `${vehicle.service_name || (vehicle.type==='commuter'?'Cercanías':'Renfe')} · ${vehicle.label}`;
  }
  function currentRoute(vehicle) {
    return `${vehicle.origin || t('current.originMissing')} → ${vehicle.destination || t('current.destinationMissing')}`;
  }
  function currentSelectionUnavailable() {
    switch(state.current.status) {
      case 'ready': return t('current.gone');
      case 'paused': return t('current.pausedSel');
      case 'loading': return t('current.loadingSel');
      default: return t('current.noRecentSel');
    }
  }
  // The selected train left the realtime snapshot and had no linked journey:
  // show its official scheduled stops, clearly marked as scheduled, without
  // asking station boards (no extra requests, no estimated or real times).
  function drawScheduledFallback(journey) {
    const remembered=state.current.selectedVehicle;
    timetableElement('timetableJourneyHeading').textContent=remembered ? currentName(remembered) : timetablePatternLabel(journey);
    timetableElement('timetableJourneyMeta').textContent=currentDescription(journey)+' · '+t('current.scheduledMeta',{date:timetableDateLabel(journey.serviceDate)})+' · '+currentSelectionUnavailable();
    timetableElement('timetableBoardStatus').textContent=t('current.scheduledBoard');
    timetableElement('timetableBoardRefresh').disabled=true;
    const body=timetableElement('timetableStops'),last=journey.pattern.visits.length-1;
    body.replaceChildren();
    journey.pattern.visits.forEach((visit,index)=>{
      const row=timetableNode('tr');row.id='timetable-stop-'+index;
      const cells=[timetableNode('td',visit.station.name)];
      for(const kind of ['arrivals','departures']) {
        const cell=timetableNode('td');
        if((kind==='arrivals' && index===0)||(kind==='departures' && index===last))cell.textContent='—';
        else {
          const planned=timetableNode('div',undefined,'timetable-time-planned');
          planned.append(timetableNode('b',formatTimetableTime(timetableStopEvent(journey,index,kind))),timetableNode('small',t('basis.programada'),'programada'));
          cell.append(planned);
        }
        cells.push(cell);
      }
      row.append(...cells);body.append(row);
    });
    state.scheduledFallbackShown=true;
    drawJourney(journey,{fit:false});
    timetableElement('timetableMapNotice').textContent=t('current.scheduledMap');
  }
  // Keep a selected, unmatched train truthful across loss and recovery. The
  // schematic is restored on reappearance without moving the user's map.
  function drawUnmatchedCurrent(vehicle,{focus=false}={}) {
    state.scheduledFallbackShown=false;
    clearRouteDrawing();
    if(!vehicle) {
      const scheduled=state.current.status==='ready' && state.index ? scheduledJourneyForTrain(state.index,state.current.selectedVehicle,Date.now()) : null;
      if(scheduled){drawScheduledFallback(scheduled);return;}
      armSelectedLinePulse('');
      timetableElement('timetableJourneyMeta').textContent=currentSelectionUnavailable();
      timetableElement('timetableMapNotice').textContent=t('current.noPosition');
      timetableElement('timetableBoardStatus').textContent=t('current.noBoard');
      const cell=timetableNode('td',t('current.noStops'));cell.colSpan=3;
      const row=timetableNode('tr');row.append(cell);timetableElement('timetableStops').replaceChildren(row);
      return;
    }
    const pending=!state.index && state.timetableStatus==='loading',unavailable=!state.index && state.timetableStatus==='error';
    timetableElement('timetableJourneyMeta').textContent=`${currentRoute(vehicle)} · ${pending?t('current.loadingTimetable'):unavailable?t('current.timetableUnavailable'):t('current.noUnique')}`;
    timetableElement('timetableBoardStatus').textContent=pending?t('current.loadingStops'):
      unavailable?t('current.noInvent'):t('current.unsafeStops');
    const cell=timetableNode('td',pending?t('current.loadingPlan'):unavailable?t('current.noPlan'):
      t('current.noMatchJourney'));cell.colSpan=3;
    const row=timetableNode('tr');row.append(cell);timetableElement('timetableStops').replaceChildren(row);
    const stops=state.index?.metadata?.stops || [],origin=timetableBoardCode(vehicle.origin_code),destination=timetableBoardCode(vehicle.destination_code);
    const start=!vehicle.route_ambiguous && origin ? stops.find(s=>timetableBoardCode(s[0])===origin) : null;
    const end=!vehicle.route_ambiguous && destination ? stops.find(s=>timetableBoardCode(s[0])===destination) : null;
    const shown=displayPosition(vehicle) || vehicle;
    const points=[[shown.latitude,shown.longitude]];
    if(start && end && [start[2],start[3],end[2],end[3]].every(Number.isFinite)) {
      const endpoints=[[start[2],start[3]],[end[2],end[3]]];
      const tracked=drawCorridor(endpoints,'',`current:${vehicle.id}`,ready=>{
        if(!ready)armSelectedLinePulse(`current:${vehicle.id}`);
        timetableElement('timetableMapNotice').textContent=trackLayer.getLayers().length
          ? t('current.unmatchedTracked')
          : t('current.unmatchedChord');
      });
      if(!tracked && (!spainNetwork?.features || endpoints.length<2))armSelectedLinePulse(`current:${vehicle.id}`);
      drawScheduleLine(endpoints,{color:'#32a893',weight:3,opacity:tracked ? .55 : .8});
      for(const point of endpoints)L.circleMarker(point,{radius:5,color:'#fff',weight:2,fillColor:'#f4efe4',fillOpacity:1}).addTo(drawing);
      points.push(...endpoints);
    }
    timetableElement('timetableMapNotice').textContent=trackLayer.getLayers().length
      ? t('current.unmatchedTracked')
      : t('current.unmatchedChord');
    if(focus) {
      scheduleTimetableMapRefresh(()=>{
        const bounds=L.latLngBounds(points);if(points.length>1)map.fitBounds(bounds,{padding:[35,35],maxZoom:10,animate:false});else map.setView(points[0],9,{animate:false});
      });
    } else scheduleTimetableMapRefresh();
  }
  function renderCurrentList() {
    const live=state.current,container=timetableElement('timetableCurrentResults'),count=timetableElement('timetableCurrentCount');
    const query=timetableSearchText(timetableElement('timetableCurrentSearch').value),type=timetableElement('timetableCurrentType').value;
    live.filtered=live.vehicles.filter(v=>(type==='all'||v.type===type) && (!query || currentSearchText(v).includes(query)));
    live.filtered.sort((a,b)=>String(a.label).localeCompare(String(b.label),'es',{numeric:true}));
    count.textContent=live.status==='ready' ? `${formatLocaleNumber(live.filtered.length)} / ${formatLocaleNumber(live.vehicles.length)}` : '—';
    container.replaceChildren();
    if(live.status==='ready' && !live.filtered.length)container.append(timetableNode('p',t('current.noFilter'),'timetable-empty'));
    else if(live.status!=='ready')container.append(timetableNode('p',live.status==='paused'?t('current.resume'):t('current.waitSnapshot'),'timetable-empty'));
    for(const vehicle of live.filtered.slice(0,live.limit)) {
      const button=timetableNode('button',undefined,'timetable-result timetable-current-result');button.type='button';
      button.classList.toggle('selected',live.selectedId===vehicle.id);button.setAttribute('aria-pressed',String(live.selectedId===vehicle.id));
      const head=timetableNode('span',undefined,'timetable-result-head');
      head.append(timetableNode('strong',currentName(vehicle)),timetableNode('small',t('journey.detected'),'timetable-current-badge'));
      button.append(head,timetableNode('span',currentRoute(vehicle),'timetable-result-route'));
      const detail=[vehicle.line,vehicle.next_station?t('current.next',{station:vehicle.next_station}):'',
        !Number.isInteger(vehicle.delay_minutes)?'':vehicle.delay_estimated?t('current.delayEstimated',{delay:t('delay.minutes',{sign:vehicle.delay_minutes>0?'+':'',n:vehicle.delay_minutes})}):t('current.delay',{delay:timetableDelayLabel(vehicle.delay_minutes)})].filter(Boolean).join(' · ');
      if(detail)button.append(timetableNode('span',detail,'timetable-result-time'));
      const matchLabel=live.matches.has(vehicle.id)?t('current.matchOk'):!state.index && state.timetableStatus==='loading'?t('current.matchLoading'):
        !state.index && state.timetableStatus==='error'?t('current.matchError'):t('current.matchNone');
      button.append(timetableNode('span',matchLabel,'timetable-current-match'));
      button.addEventListener('click',()=>selectCurrent(vehicle.id));container.append(button);
    }
    const more=timetableElement('timetableCurrentMore');more.hidden=live.status!=='ready' || live.limit>=live.filtered.length;
    more.textContent=t('journey.more',{n:Math.max(0,live.filtered.length-live.limit)});
  }
  function renderCurrentMap() {
    const live=state.current;currentLayer.clearLayers();
    const enabled=timetableElement('timetableCurrentMap').checked;
    if(!enabled || state.focus.active)return;
    const line=state.selected || live.selectedId ? null : selectedLine();
    const onLine=new Set(line ? live.vehicles.filter(v=>vehicleOnTimetableLine(v,line,live.matches.get(v.id))).map(v=>v.id) : []);
    const vehicles=live.filtered.slice(0,800).filter(v=>!onLine.has(v.id));
    const selectedVehicle=live.vehicles.find(v=>v.id===live.selectedId);
    if(selectedVehicle && !vehicles.some(v=>v.id===selectedVehicle.id))vehicles.push(selectedVehicle);
    vehicles.push(...live.vehicles.filter(v=>onLine.has(v.id)));
    for(const vehicle of vehicles) {
      const selected=vehicle.id===live.selectedId,notGps=!isGpsObservation(vehicle);
      const highlighted=onLine.has(vehicle.id);
      const mode=highlighted ? 'line' : line || live.selectedId ? 'dim' : 'normal';
      const shown=displayPosition(vehicle) || vehicle;
      const marker=selected
        ? L.marker([shown.latitude,shown.longitude],{
            icon:selectedTrainIcon(),keyboard:true,zIndexOffset:900,
            title:t('current.selectedTitle',{name:currentName(vehicle)}),
            alt:t('current.selectedAlt'),
          }).addTo(currentLayer)
        : L.circleMarker([shown.latitude,shown.longitude],{
            ...timetableFleetDotStyle(vehicle,{mode}),
            ...(highlighted ? {pane:'timetable-line-trains',renderer:lineTrainRenderer,className:'timetable-line-dot',bubblingMouseEvents:false} : {}),
          }).addTo(currentLayer);
      if(selected){marker.__vialabSelectedTrain=true;marker.setZIndexOffset?.(900);}
      marker.__vialabFleetDot={id:vehicle.id,mode};
      const tooltip=timetableNode('div');
      tooltip.append(timetableNode('strong',currentName(vehicle)),timetableNode('span',` · ${currentRoute(vehicle)}`));
      tooltip.append(timetableNode('small',vehicle.fix_source==='synthetic'?t('current.synthetic'):notGps?t('current.feedTime'):t('current.vehicleTime')));
      if(shown.projected)tooltip.append(timetableNode('small',t('current.projected')));
      marker.bindTooltip(tooltip);marker.on('click',()=>selectCurrent(vehicle.id));
    }
  }
  function updateCurrentStatus(summary=null) {
    const live=state.current,status=timetableElement('timetableCurrentStatus');
    if(!summary && live.payload)summary=summarizeLive(live.payload,Date.now()/1000);
    if(live.status==='paused'){status.textContent=t('current.paused');return;}
    if(live.status==='loading'){status.textContent=t('current.loadingFleet');return;}
    if(live.status==='rate'){status.textContent=t('current.rate');return;}
    if(live.status!=='ready'){status.textContent=t('current.unavailable');return;}
    const official=[summary?.cercanias,summary?.larga].filter(f=>['fresh','partial'].includes(f?.status)).every(f=>f.source_provider==='renfe');
    const observed=official ? live.vehicles.filter(v=>v.time_basis==='feed').length : summary?.cercanias?.feed_time_fallback ?? live.vehicles.filter(v=>v.time_basis==='feed').length;
    const times=[summary?.cercanias?.header_timestamp,summary?.larga?.header_timestamp].filter(Number.isFinite);
    const last=times.length ? timetableLiveClock().format(new Date(Math.min(...times)*1000)) : '—';
    status.textContent=t(official?'current.statusRenfe':'current.status',{time:last,n:observed,limit:live.filtered.length>800?t('current.mapLimit'):''});
  }
  function updateCurrentFromPayload() {
    const live=state.current,summary=live.payload ? summarizeLive(live.payload,Date.now()/1000) : null;
    live.status=summary?.usable?'ready':'stale';
    live.vehicles=summary?.usable ? summary.vehicles : [];
    live.matches=state.index ? matchLiveJourneys(state.index,live.vehicles,Date.now()) : new Map();
    const selectedVehicle=live.vehicles.find(v=>v.id===live.selectedId);
    if(selectedVehicle && live.selectedId)live.selectedVehicle=selectedVehicle;
    let releasedSelection=false;
    // A train id can be reused for another run. Never attach that new point to
    // an old selected itinerary if its route or unique service date changes.
    if(selectedVehicle && (currentIdentity(selectedVehicle)!==live.selectedSignature ||
       (live.selectedKey && live.matches.get(live.selectedId)?.key!==live.selectedKey))) {
      live.selectedId=null;live.selectedVehicle=null;live.selectedKey=null;live.selectedSignature='';live.pendingMatch=false;releasedSelection=true;
      if(!state.selected){
        drawUnmatchedCurrent(null);
        timetableElement('timetableJourneyMeta').textContent=t('current.identityLost');
      } else updateJourneyMapNotice();
    }
    // If a train was selected before the timetable was available, associate
    // it when both the GTFS and that same fresh identity are present. This
    // also works if the user temporarily left the view during the download.
    if(live.pendingMatch && state.index && live.selectedId && selectedVehicle) {
      const journey=live.matches.get(live.selectedId);live.pendingMatch=false;
      if(journey)selectJourney(journey,{liveId:live.selectedId});
    }
    // A journey opened from the timetable can be linked once its detected
    // train is known. Do not reattach in the same update that just released a
    // reused identity.
    if(state.selected && !live.selectedId && !releasedSelection) {
      const id=liveIdForJourney(live.matches,state.selected.key);
      const vehicle=id ? live.vehicles.find(item=>item.id===id) : null;
      if(vehicle) {
        live.selectedId=id;live.selectedKey=state.selected.key;live.selectedSignature=currentIdentity(vehicle);
        updateJourneyMapNotice();
      }
    }
    renderCurrentList();renderCurrentMap();updateCurrentStatus(summary);renderLineTrains();
    if(state.focus.active)refreshFocusView({fit:false});
    if(state.selected){updateResults({preserveSelection:true});renderStops();}
    else if(live.selectedId)drawUnmatchedCurrent(selectedVehicle || null);
    clearTimeout(live.expiry);live.expiry=null;
    if(live.status==='ready' && currentCanPoll()) {
      const deadlines=[summary.cercanias,summary.larga].filter(f=>['fresh','partial'].includes(f.status)).map(f=>f.header_timestamp*1000+90001);
      deadlines.push(...live.vehicles.map(v=>v.observed_at*1000+90001));
      if(deadlines.length)live.expiry=setTimeout(updateCurrentFromPayload,Math.max(1,Math.min(...deadlines)-Date.now()));
    }
  }
  function stopCurrentPolling() {
    const live=state.current;clearTimeout(live.timer);clearTimeout(live.expiry);live.timer=null;live.expiry=null;
    live.sequence++;live.busy=false;live.payload=null;live.vehicles=[];live.matches=new Map();live.status='paused';
    renderCurrentList();renderCurrentMap();updateCurrentStatus();
    if(state.selected && live.selectedId)updateResults({preserveSelection:true});
    else if(live.selectedId)drawUnmatchedCurrent(null);
  }
  async function refreshCurrentFleet({force=false}={}) {
    const live=state.current;if(!currentCanPoll()||live.busy)return;
    live.busy=true;const sequence=++live.sequence;
    if(!live.payload){
      live.status='loading';updateCurrentStatus();
      if(state.selected && live.selectedId)updateResults({preserveSelection:true});
      else if(live.selectedId)drawUnmatchedCurrent(null);
    }
    try {
      const payload=await fetchRadarPositions('espana',force?{force:true}:{});
      if(sequence!==live.sequence || !currentCanPoll())return;
      live.payload=payload;updateCurrentFromPayload();
      if(state.focus.active){refreshFocusAlertSources();renderFocusAlert();}
    } catch(error) {
      if(sequence!==live.sequence || !currentCanPoll())return;
      clearTimeout(live.expiry);live.expiry=null;
      live.payload=null;live.vehicles=[];live.matches=new Map();live.status=error?.status===429?'rate':'error';
      renderCurrentList();renderCurrentMap();updateCurrentStatus();
      if(state.selected && live.selectedId)updateResults({preserveSelection:true});
      else if(live.selectedId)drawUnmatchedCurrent(null);
    } finally {
      if(sequence===live.sequence){live.busy=false;clearTimeout(live.timer);if(currentCanPoll())live.timer=setTimeout(refreshCurrentFleet,LIVE_POLL_MS);}
    }
  }
  function selectCurrent(id) {
    const live=state.current,vehicle=live.vehicles.find(v=>v.id===id);if(!vehicle)return;
    scheduleScrubIcon();
    live.selectedId=id;live.selectedVehicle=vehicle;live.selectedKey=null;live.selectedSignature=currentIdentity(vehicle);live.pendingMatch=!state.index && state.timetableStatus==='loading';
    const journey=live.matches.get(id);
    state.windowEnd=Date.now();timetableElement('timetableRange').value='1440';
    if(journey) {
      selectJourney(journey,{liveId:id});
    } else {
      state.selectionVersion++;stopAuto();state.selected=null;state.boardValues.clear();state.stationStates.clear();state.lastCycle=null;state.markers.clear();clearRouteDrawing();
      timetableElement('timetableJourneyHeading').textContent=currentName(vehicle);
      timetableElement('timetableBoardRefresh').disabled=true;
      drawUnmatchedCurrent(vehicle,{focus:true});
      updateClock();renderList();renderCurrentList();renderCurrentMap();
      if(window.matchMedia?.('(max-width:650px)').matches) {
        setTimetableTab('map');
        requestAnimationFrame(()=>timetableElement('timetableJourneyHeading')?.scrollIntoView({behavior:'smooth',block:'start'}));
      }
    }
    updateFocusButtons();
    if(state.focus.active)refreshFocusView({fit:true});
  }
  function focusAvailable() {
    return focusCanEnter({lineId:state.line.selectedId,journey:state.selected,liveId:state.current.selectedId});
  }
  function updateFocusButtons() {
    const enabled=focusAvailable();
    for(const id of ['timetableMapFocus']) {
      const button=timetableElement(id);if(!button)continue;
      button.disabled=!enabled;
      button.setAttribute('aria-pressed',String(state.focus.active));
    }
  }
  function unmatchedFocusStops() {
    const vehicle=selectedLiveVehicle();
    if(!vehicle || vehicle.route_ambiguous)return [];
    const stops=state.index?.metadata?.stops || [];
    const origin=timetableBoardCode(vehicle.origin_code),destination=timetableBoardCode(vehicle.destination_code);
    const start=origin ? stops.find(stop=>timetableBoardCode(stop[0])===origin) : null;
    const end=destination ? stops.find(stop=>timetableBoardCode(stop[0])===destination) : null;
    const rows=[];
    if(start && [start[2],start[3]].every(Number.isFinite))rows.push({index:0,name:start[1],code:start[0],latitude:start[2],longitude:start[3],arrival:null,departure:null,arrivalBasis:'programada',departureBasis:'programada'});
    if(end && [end[2],end[3]].every(Number.isFinite))rows.push({index:rows.length,name:end[1],code:end[0],latitude:end[2],longitude:end[3],arrival:null,departure:null,arrivalBasis:'programada',departureBasis:'programada'});
    return rows;
  }
  function currentFocusStops() {
    if(state.selected)return focusJourneyStops(state.selected,state.boardValues,Date.now());
    if(state.current.selectedId)return unmatchedFocusStops();
    const line=selectedLine();
    if(line)return focusLineStops(line);
    return [];
  }
  function currentFocusKind() {
    if(state.selected)return state.selected.pattern.feed===1?'commuter':'';
    return selectedLine()?.kind || '';
  }
  function currentFocusPoints(stops=currentFocusStops()) {
    return stops.map(stop=>[stop.latitude,stop.longitude]).filter(point=>point.every(Number.isFinite));
  }
  function focusPathCacheKey(points=currentFocusPoints()) {
    return [currentFocusKind(), points.map(point=>point.join(',')).join(';'), spainNetwork?.features?.length || 0, state.selected?.key || '', state.line.selectedId || '', state.current.selectedId || ''].join('|');
  }
  function rebuildFocusPath() {
    const points=currentFocusPoints();
    const key=focusPathCacheKey(points);
    if(state.focus.path && state.focus.pathKey===key)return state.focus.path;
    const cacheKey=trackPathKey(points,currentFocusKind());
    if(corridorPathCache.has(cacheKey)) {
      state.focus.path=corridorPathCache.get(cacheKey);
      state.focus.pathKey=key;
      return state.focus.path;
    }
    requestTrackPath(points,currentFocusKind()).then(path=>{
      if(!state.focus.active || focusPathCacheKey()!==key)return;
      state.focus.path=path;
      state.focus.pathKey=key;
      renderFocusPanel();
      drawFocusLayer({fit:false});
    }).catch(()=>{});
    return state.focus.path || EMPTY_FOCUS_PATH;
  }
  function focusFollowedVehicles() {
    const selected=selectedLiveVehicle();
    if(selected)return [selected];
    const line=selectedLine();
    if(!line || state.current.status!=='ready')return [];
    return state.current.vehicles.filter(vehicle=>vehicleOnTimetableLine(vehicle,line,state.current.matches.get(vehicle.id)));
  }

  // --- Focus-mode alerts -------------------------------------------------
  const FOCUS_ALERT_POLL_MS={alerts:60000,cancellations:60000,ltv:300000};
  async function fetchFocusAlertJson(url) {
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),20000);
    try {
      const response=await fetch(url,{cache:'no-store',signal:controller.signal});
      if(!response.ok)throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } finally { clearTimeout(timeout); }
  }
  async function refreshFocusAlertSources() {
    if(!state.focus.active || state.focus.alertBusy)return;
    state.focus.alertBusy=true;
    const now=Date.now(),store=state.focus.alertSources,jobs=[];
    const due=key=>!state.focus.alertAt[key] || now-state.focus.alertAt[key]>=(FOCUS_ALERT_POLL_MS[key]||60000);
    const api=(path,key,check)=>{
      if(!due(key))return;
      state.focus.alertAt[key]=now;
      const url=liveApiUrl(path);
      if(!url){store[key]={status:'unavailable'};return;}
      jobs.push(fetchFocusAlertJson(url).then(payload=>{store[key]=check(payload)?{status:'ok',payload}:{status:'error'};})
        .catch(()=>{store[key]={status:'error'};}));
    };
    api('api/alertas-cercanias','alerts',payload=>payload?.kind==='renfe-cercanias-alerts' && Array.isArray(payload.alerts));
    api('api/cancelaciones-av','cancellations',validCancellationPayload);
    api('api/limitaciones','ltv',validLtvSnapshot);
    if(!store.catalog) {
      store.catalog=false;
      jobs.push((window.RAIL_ALERT_ROUTES ? Promise.resolve(window.RAIL_ALERT_ROUTES) : fetchFocusAlertJson('./data/avisos-rutas-cercanias.json'))
        .then(catalog=>{store.catalog=catalog?.kind==='renfe-cercanias-alert-routes'?catalog:null;})
        .catch(()=>{store.catalog=null;}));
    }
    try { await Promise.all(jobs); } finally { state.focus.alertBusy=false; }
    if(state.focus.active)renderFocusAlert();
  }

  const corridorMemo={fleet:null,matches:null,cancellations:null,index:null,minute:0,trains:[],cancels:[],found:[]};
  function corridorPatternStops(pattern) {
    const codes=[],names=[];
    for(const visit of pattern?.visits||[]) {
      const code=corridorStationCode(visit?.station?.code);
      if(!code)continue;
      codes.push(code);names.push(visit.station.name||code);
    }
    return {codes,names};
  }
  function corridorTrainCode(tripId) {
    const m=String(tripId||'').match(/^(\d{5})/);
    return m ? m[1].replace(/^0+(?=\d)/,'') : '';
  }
  function corridorStopsByTrainCode(label) {
    const code=String(label||'').replace(/^0+(?=\d)/,'');
    if(!code || !state.index?.patterns) return {codes:[],names:[]};
    const hits=[];
    for(const pattern of state.index.patterns) {
      if(pattern.feed!==0) continue;
      if(String(pattern.code||'').replace(/^0+(?=\d)/,'')!==code) continue;
      const stops=corridorPatternStops(pattern);
      if(stops.codes.length>=2) hits.push(stops);
    }
    if(!hits.length) return {codes:[],names:[]};
    if(hits.every(item=>item.codes.join('|')===hits[0].codes.join('|'))) return hits[0];
    return {codes:[],names:[]};
  }
  function corridorCancellationStops(record) {
    const code=corridorTrainCode(record.trip_id);
    const origin=String(record.origin||'').trim().toLocaleLowerCase('es-ES');
    const destination=String(record.destination||'').trim().toLocaleLowerCase('es-ES');
    if(!code || !state.index?.patterns) return {codes:[],names:[]};
    const hits=[];
    for(const pattern of state.index.patterns) {
      if(pattern.feed!==0)continue;
      const pcode=String(pattern.code||'').replace(/^0+(?=\d)/,'');
      if(pcode!==code)continue;
      const stops=corridorPatternStops(pattern);
      if(stops.names.length<2)continue;
      const first=String(stops.names[0]||'').trim().toLocaleLowerCase('es-ES');
      const last=String(stops.names.at(-1)||'').trim().toLocaleLowerCase('es-ES');
      if((first===origin && last===destination) || (first===destination && last===origin)) hits.push(stops);
    }
    if(hits.length===1)return hits[0];
    if(hits.length>1 && hits.every(item=>item.codes.join('|')===hits[0].codes.join('|')))return hits[0];
    return {codes:[],names:[]};
  }
  function focusCorridorItem(selection) {
    if(!state.focus.active || !selection || selection.feed!==0)return null;
    if(state.current.status!=='ready')return null;
    const fleet=state.current.payload;
    const canc=state.focus.alertSources.cancellations;
    const minute=Math.floor(Date.now()/60000);
    if(corridorMemo.fleet!==fleet || corridorMemo.matches!==state.current.matches || corridorMemo.cancellations!==canc || corridorMemo.index!==state.index || corridorMemo.minute!==minute) {
      const trains=[];
      for(const vehicle of state.current.vehicles) {
        const feed=vehicle.type==='commuter'||vehicle.source==='cercanias'?1:0;
        if(feed===1)continue;
        const journey=state.current.matches.get(vehicle.id);
        let stops=journey ? corridorPatternStops(journey.pattern) : {codes:[],names:[]};
        if(stops.codes.length<2) stops=corridorStopsByTrainCode(vehicle.label);
        if(stops.codes.length<2) {
          const a=corridorStationCode(vehicle.origin_code), b=corridorStationCode(vehicle.destination_code);
          if(a && b) stops={codes:[a,b],names:[vehicle.origin||a,vehicle.destination||b]};
        }
        trains.push({id:vehicle.id,label:String(vehicle.label||''),delay:vehicle.delay_minutes,estimated:Boolean(vehicle.delay_estimated),codes:stops.codes,names:stops.names,feed:0});
      }
      const cancels=[];
      if(canc?.status==='ok' && ['fresh','partial'].includes(canc.payload?.status)) {
        for(const record of canc.payload.records||[]) {
          const stops=corridorCancellationStops(record);
          cancels.push({train:corridorTrainCode(record.trip_id),departure:record.planned_departure,codes:stops.codes,names:stops.names});
        }
      }
      corridorMemo.fleet=fleet;corridorMemo.matches=state.current.matches;corridorMemo.cancellations=canc;corridorMemo.index=state.index;corridorMemo.minute=minute;
      corridorMemo.trains=trains;corridorMemo.cancels=cancels;
      corridorMemo.found=detectCorridorIncidents(trains,cancels,Date.now()/1000);
    }
    const routeCodes=[...(selection.stopCodes||[]),...(selection.codes||[])];
    const hit=corridorIncidentForRoute(corridorMemo.found,routeCodes);
    if(!hit)return null;
    const delayed=(selection.lineVehicles||[]).filter(v=>Number.isInteger(v.delay_minutes)&&v.delay_minutes>=5).map(v=>String(v.label||''));
    const labels=new Set(hit.labels||[]);
    return {
      from:corridorStationName(hit.a,corridorMemo.trains,corridorMemo.cancels),
      to:corridorStationName(hit.b,corridorMemo.trains,corridorMemo.cancels),
      affected:hit.affected,total:hit.total,threshold:hit.threshold,estimated:hit.estimated,cancelled:hit.cancelled,
      later:hit.later,labels:hit.labels,
      coversLineDelays:delayed.length>0 && delayed.every(label=>labels.has(label)),
    };
  }
  function focusAlertSelection() {
    const stops=currentFocusStops(),vehicle=selectedLiveVehicle(),line=selectedLine();
    const journey=state.selected;
    const scope=journey ? 'journey' : state.current.selectedId ? 'train' : line ? 'line' : '';
    if(!scope)return null;
    const feed=journey ? journey.pattern.feed : state.current.selectedId ? (vehicle?.type==='commuter'||vehicle?.source==='cercanias'?1:0) : line.feed;
    const route=journey ? journey.pattern.route : state.current.selectedId && !line ? (vehicle?.line || '') : line?.route || '';
    const codes=new Set(),names=new Set();
    const addStop=(code,name)=>{const c=focusStationCode(code);if(c)codes.add(c);if(name)names.add(String(name).trim().toLocaleLowerCase('es-ES'));};
    for(const stop of stops)addStop(stop.code,stop.name);
    if(scope==='line')for(const station of line.stations||[])addStop(station.code,station.name);
    if(scope==='train' && line)for(const station of line.stations||[])addStop(station.code,station.name);
    if(vehicle){addStop(vehicle.origin_code,vehicle.origin);addStop(vehicle.destination_code,vehicle.destination);}
    const points=stops.map(stop=>[stop.latitude,stop.longitude]);
    const path=state.focus.path?.points?.length>1 ? state.focus.path.points : null;
    let progress=null;
    if(scope!=='line' && stops.length>1) {
      if(vehicle) {
        const nextIndex=stops.findIndex(stop=>stationNamesMatch(stop.name,vehicle.next_station));
        const shown=displayPosition(vehicle);
        if(nextIndex>=0)progress=Math.max(0,nextIndex-0.5)/(stops.length-1);
        else if(shown && path) {
          const near=nearestFocusPointOnPath(path,shown.latitude,shown.longitude);
          if(Number.isFinite(near.along) && path.length>1)progress=near.along/Math.max(1,focusPathLength(path));
        }
      } else if(journey) {
        const estimate=estimateFocusProgress(stops,Date.now());
        if(estimate.status!=='unknown')progress=estimate.status==='before'?0:estimate.status==='after'?1:(estimate.fromIndex+(estimate.status==='enroute'?estimate.fraction:0))/(stops.length-1);
      }
    }
    const boardDelays=[];
    if(journey) {
      for(const [key,value] of state.boardValues) {
        if(!isTimetableBoardValueFresh(value) || !Number.isInteger(value.delayMinutes))continue;
        const index=Number(key.split(':')[0]),stop=stops[index];
        if(!stop)continue;
        boardDelays.push({index,fraction:index/(Math.max(1,stops.length-1)),delay:value.delayMinutes,estimated:value.kind!=='real',station:stop.name,
          point:[stop.latitude,stop.longitude].every(Number.isFinite)?[stop.latitude,stop.longitude]:null});
      }
    }
    const trainCodes=[journey?.pattern?.code,vehicle?.label].filter(Boolean);
    return {scope,feed,route,codes,names,points,path,progress,vehicle:scope==='line'?null:vehicle,
      lineVehicles:scope==='line'?focusFollowedVehicles():[],boardDelays,trainCodes,
      stopCodes:stops.map(stop=>focusStationCode(stop.code)),stopNames:stops.map(stop=>stop.name)};
  }
  function focusPathLength(points) {
    let total=0;
    for(let i=1;i<points.length;i++)total+=focusDistanceMeters(points[i-1][0],points[i-1][1],points[i][0],points[i][1]);
    return total;
  }
  function focusAlertText(item) {
    const delay=item.minutes!==undefined ? t('delay.minutes',{sign:item.minutes>0?'+':'',n:item.minutes}) : '';
    if(item.kind==='delay') {
      const label=item.estimated?t('focusAlert.estimatedDelay',{delay}):t('focusAlert.delay',{delay});
      return item.scope==='line' ? t('focusAlert.lineTrain',{train:item.train,delay:label}) : label;
    }
    if(item.kind==='delayMore')return t(item.count===1?'focusAlert.delayMoreOne':'focusAlert.delayMore',{n:item.count});
    if(item.kind==='boardDelay')return t('focusAlert.boardDelay',{station:item.station,delay:item.estimated?t('focusAlert.estimatedDelay',{delay}):t('focusAlert.delay',{delay})});
    if(item.kind==='cancel')return t('focusAlert.cancel',{train:item.train,origin:item.origin,destination:item.destination});
    if(item.kind==='ltv')return t('focusAlert.ltv',{speed:Number.isFinite(item.speed)?`${formatLocaleNumber(item.speed)} km/h`:t('speed.unspecified'),from:item.from||'',to:item.to||''});
    if(item.kind==='corridor'){const extra=(item.estimated?t('focusAlert.corridorEstimated'):'')+(item.cancelled?t('focusAlert.corridorCancelled'):'');return t('focusAlert.corridor',{from:item.from,to:item.to,affected:item.affected,total:item.total,min:item.threshold,extra});}
    const text=String(item.text||'');
    return text.length>220?`${text.slice(0,217).trim()}…`:text;
  }
  function renderFocusAlert() {
    const box=timetableElement('timetableFocusAlert');
    if(!box)return;
    const selection=state.focus.active?focusAlertSelection():null;
    if(!selection){box.hidden=true;box.replaceChildren();clearFocusAlertMarkers();state.focus.alertKey='';return;}
    const store=state.focus.alertSources,now=Date.now()/1000;
    const sources={
      alerts:store.alerts,
      catalog:store.catalog||null,
      cancellations:store.cancellations?.status==='ok' ? {status:['fresh','partial'].includes(cancellationFreshness(store.cancellations.payload,now))?'ok':'stale',
        payload:{...store.cancellations.payload,records:(store.cancellations.payload.records||[]).filter(record=>cancellationRecordRecent(record,now))}} : store.cancellations,
      ltv:store.ltv?.status==='ok' ? {status:'ok',payload:store.ltv.payload,freshness:ltvFreshness(store.ltv.payload,now)} : store.ltv,
    };
    if(store.catalog===false)sources.catalog=undefined;
    selection.corridor=focusCorridorItem(selection);
    const result=buildFocusAlerts(selection,sources,Date.now());
    const key=JSON.stringify([result,selection.scope]);
    if(key!==state.focus.alertKey) {
      state.focus.alertKey=key;
      box.replaceChildren();
      const loading=['alerts','cancellations','ltv'].some(name=>store[name]===null) || store.catalog===false;
      if(!result.items.length && !result.missing.length){box.hidden=true;}
      else {
        box.hidden=false;
        if(result.items.length) {
          box.classList.toggle('is-later',!result.items.some(item=>item.when==='now'));
          box.append(timetableNode('strong',t('focusAlert.title'),'timetable-focus-alert-title'));
          const list=timetableNode('ul');
          for(const item of result.items) {
            const li=timetableNode('li');
            li.append(timetableNode('span',t(item.when==='later'?'focusAlert.later':'focusAlert.now'),`timetable-focus-alert-when is-${item.when}`));
            li.append(timetableNode('span',focusAlertText(item)));
            if(item.kind==='alert' && item.station)li.append(timetableNode('small',` · ${item.station}`));
            list.append(li);
          }
          box.append(list);
          if(result.more)box.append(timetableNode('small',t(result.more===1?'focusAlert.moreOne':'focusAlert.more',{n:result.more})));
        } else box.classList.remove('is-later');
        if(result.missing.length) {
          const names=result.missing.map(name=>t(`focusAlert.source.${name}`)).join(', ');
          box.append(timetableNode('small',loading && !result.items.length ? t('focusAlert.checking') : t('focusAlert.missing',{sources:names}),'timetable-focus-alert-missing'));
        }
      }
    }
    drawFocusAlertMarkers(result.items);
  }
  function clearFocusAlertMarkers() {
    for(const marker of state.focus.alertMarkers)focusLayer.removeLayer(marker);
    state.focus.alertMarkers=[];
  }
  function drawFocusAlertMarkers(items) {
    clearFocusAlertMarkers();
    if(!state.focus.active)return;
    const seen=new Set();
    for(const item of items) {
      if(!item.point || !item.point.every(Number.isFinite))continue;
      const id=item.point.map(v=>v.toFixed(4)).join(',');
      if(seen.has(id))continue;
      seen.add(id);
      const marker=L.circleMarker(item.point,{pane:'timetable-stops',radius:9,weight:3,color:item.when==='later'?'#d9901a':'#c0392b',fillColor:'#fff',fillOpacity:.9,interactive:false,className:'timetable-focus-alert-marker'}).addTo(focusLayer);
      state.focus.alertMarkers.push(marker);
    }
  }
  function renderFocusPanel() {
    const stops=currentFocusStops(),now=Date.now(),vehicle=selectedLiveVehicle();
    renderFocusAlert();
    const progress=state.selected?estimateFocusProgress(stops,now):null;
    const summary=focusNextStopSummary({stops,progress,vehicle,now});
    const next=timetableElement('timetableFocusNext');
    if(next)next.textContent=summary.label;
    const path=state.focus.path || rebuildFocusPath();
    const located=locateFocusTrain({path,stops,progress,vehicle});
    const basis=timetableElement('timetableFocusBasis');
    if(basis)basis.textContent=`${focusBasisLabel(located,path,vehicle)} ${t('focus.track',{path:focusPathSourceLabel(path)})}`;
    const list=timetableElement('timetableFocusStops');
    if(list) {
      list.replaceChildren();
      if(!stops.length)list.append(timetableNode('p',t('focus.noStops'),'timetable-empty'));
      stops.forEach((stop,index)=>{
        const button=timetableNode('button',undefined,'timetable-focus-stop');button.type='button';
        button.classList.toggle('is-next',summary.index===index);
        const arrival=Number.isFinite(stop.arrival)?`${formatTimetableTime(stop.arrival)} · ${basisLabel(stop.arrivalBasis)}`
          : state.selected ? t('focus.noTime')
          : state.current.selectedId ? t('focus.endpoint')
          : t('focus.lineStop');
        button.append(timetableNode('strong',stop.name),timetableNode('span',arrival));
        if(vehicle)button.append(timetableNode('small',stopProgressLabel(
          {station:{name:stop.name,latitude:stop.latitude,longitude:stop.longitude}},index,
          stops.map(item=>({station:{name:item.name,latitude:item.latitude,longitude:item.longitude}})),vehicle)));
        button.addEventListener('click',()=>{
          if(Number.isFinite(stop.latitude)&&Number.isFinite(stop.longitude))map.setView([stop.latitude,stop.longitude],Math.max(map.getZoom(),11),{animate:false});
        });
        list.append(button);
        const following=stops[index+1];
        const segmentLabel=following ? focusSegmentLabel(stop,following) : '—';
        if(following && segmentLabel!=='—') {
          const segment=timetableNode('div',undefined,'timetable-focus-segment');
          const bar=timetableNode('i'),fill=timetableNode('b');
          const active=progress && progress.fromIndex===index && progress.status==='enroute';
          fill.style.width=`${active?Math.round(progress.fraction*100):progress && progress.fromIndex>index?100:0}%`;
          bar.append(fill);
          segment.append(bar,timetableNode('span',`${segmentLabel} · ${basisLabel(focusSegmentBasis(stop,following))}`));
          list.append(segment);
        }
      });
    }
    const trains=timetableElement('timetableFocusTrains');
    if(trains) {
      const rows=focusFollowedVehicles();
      trains.hidden=!selectedLine() || Boolean(state.selected) || !rows.length;
      trains.replaceChildren();
      if(!trains.hidden) {
        trains.append(timetableNode('p',t('focus.lineTrains'),'timetable-focus-basis'));
        for(const item of rows.slice(0,12)) {
          const button=timetableNode('button',`${currentName(item)} · ${currentRoute(item)}`,'timetable-focus-train');button.type='button';
          button.addEventListener('click',()=>selectCurrent(item.id));
          trains.append(button);
        }
      }
    }
    const refreshBusy=Boolean(state.poll) || state.current.busy || Date.now()<state.retryAfter;
    for(const id of ['timetableFocusRefresh','timetableFocusRefreshHud']) {
      const refresh=timetableElement(id);
      if(refresh)refresh.disabled=refreshBusy;
    }
  }
  function focusMotionEnabled() {
    return !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  }
  function focusBasisLabel(located,path,vehicle) {
    const sample=vehicle ? sampleFocusGpsMotion(state.focus.motion.get(vehicle.id),performance.now()) : null;
    return sample?.estimated ? t('focus.gpsMotion',{path:focusPathSourceLabel(path)}) : located.sourceLabel;
  }
  function stopFocusMotion() {
    if(state.focus.motionRaf!=null)cancelAnimationFrame(state.focus.motionRaf);
    state.focus.motionRaf=null;
    state.focus.motion.clear();
    state.focus.lastVehicles.clear();
  }
  function scheduleFocusMotion() {
    if(state.focus.motionRaf!=null || !state.focus.active || document.hidden)return;
    if(![...state.focus.motion.values()].some(segment=>sampleFocusGpsMotion(segment,performance.now())?.estimated))return;
    state.focus.motionRaf=requestAnimationFrame(()=>{
      state.focus.motionRaf=null;
      if(!state.focus.active)return;
      updateFocusMarkers();
    });
  }
  function hideFocusScheduleChords() {
    const chords=[];
    drawing.eachLayer(layer=>{if(layer.options?.dashArray)chords.push(layer);});
    for(const layer of chords)drawing.removeLayer(layer);
  }
  function markerPoint(marker) {
    const latlng=marker?.getLatLng?.();
    return latlng && Number.isFinite(latlng.lat) && Number.isFinite(latlng.lng) ? [latlng.lat,latlng.lng] : null;
  }
  function clearFocusLayers() {
    stopFocusMotion();
    focusLayer.clearLayers();
    state.focus.route=null;
    state.focus.routeKey='';
    state.focus.markers=[];
  }
  function updateFocusMarkers() {
    if(!state.focus.active)return;
    if(mapIsZooming()){state.focus.pendingDraw=true;return;}
    const path=state.focus.path || rebuildFocusPath();
    const stops=currentFocusStops(),progress=state.selected?estimateFocusProgress(stops,Date.now()):null;
    const vehicles=focusFollowedVehicles();
    const next=[];
    const seen=new Set();
    const now=performance.now();
    if(vehicles.length) {
      for(const vehicle of vehicles) {
        seen.add(vehicle.id);
        const located=locateFocusTrain({path,stops,progress:vehicle.id===state.current.selectedId?progress:null,vehicle});
        const previous=state.focus.lastVehicles.get(vehicle.id);
        const marker=state.focus.markers.find(item=>item.__focusId===vehicle.id);
        if(focusMotionEnabled() && previous && Number(vehicle.observed_at)>Number(previous.observed_at)) {
          const current=state.focus.motion.get(vehicle.id);
          if(!current || current.observedAt!==vehicle.observed_at) {
            const segment=makeFocusGpsMotion({previous,next:vehicle,path,fromPoint:markerPoint(marker)||located.point,monotonicNow:now});
            if(segment)state.focus.motion.set(vehicle.id,{...segment,observedAt:vehicle.observed_at});
            else state.focus.motion.delete(vehicle.id);
          }
        } else if(!focusMotionEnabled()) state.focus.motion.delete(vehicle.id);
        const sample=sampleFocusGpsMotion(state.focus.motion.get(vehicle.id),now);
        if(sample && !sample.estimated)state.focus.motion.delete(vehicle.id);
        const moving=Boolean(sample?.estimated);
        const point=moving ? sample.point : located.point;
        const sourceLabel=moving ? t('focus.gpsMotion',{path:focusPathSourceLabel(path)}) : located.sourceLabel;
        if(point)next.push({id:vehicle.id,point,estimated:moving,title:`${currentName(vehicle)} · ${sourceLabel}`,alt:t('focus.followedAlt'),tooltip:sourceLabel});
        state.focus.lastVehicles.set(vehicle.id,vehicle);
      }
    } else if(state.selected) {
      const located=locateFocusTrain({path,stops,progress,vehicle:null});
      if(located.point)next.push({id:'estimate',point:located.point,estimated:true,title:located.sourceLabel,alt:t('focus.estimatedAlt'),tooltip:located.sourceLabel});
    }
    for(const id of [...state.focus.motion.keys()])if(!seen.has(id))state.focus.motion.delete(id);
    for(const id of [...state.focus.lastVehicles.keys()])if(!seen.has(id))state.focus.lastVehicles.delete(id);
    const same=state.focus.markers.length===next.length && state.focus.markers.every((marker,index)=>marker.__focusId===next[index].id && Boolean(marker.__focusEstimated)===Boolean(next[index].estimated));
    if(!same) {
      for(const marker of state.focus.markers)focusLayer.removeLayer(marker);
      state.focus.markers=next.map(item=>{
        const marker=L.marker(item.point,{icon:selectedTrainIcon({estimated:item.estimated}),keyboard:true,zIndexOffset:950,title:item.title,alt:item.alt}).addTo(focusLayer);
        marker.__focusId=item.id;
        marker.__focusEstimated=item.estimated;
        marker.bindTooltip(item.tooltip);
        if(item.id!=='estimate') {
          const open=()=>{if(item.id!==state.current.selectedId)selectCurrent(item.id);};
          marker.on('click',open);
          marker.on('keydown',event=>{
            if(event.originalEvent?.key!=='Enter' && event.originalEvent?.key!==' ')return;
            L.DomEvent.stop(event);
            open();
          });
        }
        return marker;
      });
      scheduleFocusMotion();
      return;
    }
    state.focus.markers.forEach((marker,index)=>{
      marker.setLatLng(next[index].point);
      marker.setTooltipContent?.(next[index].tooltip);
    });
    const basis=timetableElement('timetableFocusBasis');
    if(basis) {
      const path=state.focus.path || rebuildFocusPath();
      const vehicle=selectedLiveVehicle();
      const located=locateFocusTrain({path,stops:currentFocusStops(),progress:state.selected?estimateFocusProgress(currentFocusStops(),Date.now()):null,vehicle});
      basis.textContent=`${focusBasisLabel(located,path,vehicle)} ${t('focus.track',{path:focusPathSourceLabel(path)})}`;
    }
    scheduleFocusMotion();
  }
  function drawFocusLayer({fit=false}={}) {
    if(!state.focus.active)return;
    if(mapIsZooming()){state.focus.pendingDraw=true;return;}
    hideFocusScheduleChords();
    trackLayer.clearLayers();
    const path=rebuildFocusPath();
    if(path.points.length>1) {
      if(!state.focus.route || state.focus.routeKey!==state.focus.pathKey) {
        if(state.focus.route)focusLayer.removeLayer(state.focus.route);
        state.focus.route=L.polyline(path.points,{pane:'timetable-route',renderer:routeRenderer,color:routeStroke(),weight:6,opacity:.95,
          className:selectedLineClass(),interactive:false,lineCap:'round',lineJoin:'round'}).addTo(focusLayer);
        state.focus.routeKey=state.focus.pathKey;
      } else {
        state.focus.route.setStyle({color:routeStroke(),className:selectedLineClass()});
      }
    } else if(state.focus.route) {
      focusLayer.removeLayer(state.focus.route);
      state.focus.route=null;state.focus.routeKey='';
    }
    updateFocusMarkers();
    if(fit) {
      const vehicles=focusFollowedVehicles();
      const focusPoints=vehicles.map(vehicle=>{const shown=displayPosition(vehicle);return shown?[shown.latitude,shown.longitude]:null;}).filter(point=>point&&point.every(Number.isFinite));
      const boundsPoints=path.points.length?path.points:focusPoints;
      scheduleTimetableMapRefresh(()=>{
        if(mapIsZooming())return;
        if(boundsPoints.length>1)map.fitBounds(L.latLngBounds(boundsPoints),{padding:[48,48],maxZoom:12,animate:false});
        else if(boundsPoints.length===1)map.setView(boundsPoints[0],11,{animate:false});
        else if(focusPoints.length===1)map.setView(focusPoints[0],11,{animate:false});
      });
    }
  }
  function refreshFocusView({fit=false}={}) {
    if(!state.focus.active)return;
    if(!focusAvailable()){exitFocusMode();return;}
    renderFocusPanel();
    drawFocusLayer({fit});
    renderCurrentMap();
  }
  function tickFocusView() {
    if(!state.focus.active || document.hidden)return;
    if(!focusAvailable()){exitFocusMode();return;}
    const stops=currentFocusStops(),now=Date.now(),vehicle=selectedLiveVehicle();
    const progress=state.selected?estimateFocusProgress(stops,now):null;
    const summary=focusNextStopSummary({stops,progress,vehicle,now});
    const next=timetableElement('timetableFocusNext');
    if(next)next.textContent=summary.label;
    const fills=timetableElement('timetableFocusStops')?.querySelectorAll('.timetable-focus-segment b') || [];
    fills.forEach((fill,index)=>{
      const active=progress && progress.fromIndex===index && progress.status==='enroute';
      fill.style.width=`${active?Math.round(progress.fraction*100):progress && progress.fromIndex>index?100:0}%`;
    });
    updateFocusMarkers();
  }
  function setFocusCollapsed(collapsed) {
    state.focus.collapsed=Boolean(collapsed);
    timetableLayout?.classList.toggle('is-focus-collapsed',state.focus.collapsed);
    const toggle=timetableElement('timetableFocusToggle');
    if(toggle) {
      toggle.setAttribute('aria-expanded',String(!state.focus.collapsed));
      toggle.textContent=state.focus.collapsed?t('focus.showStops'):t('focus.hideStops');
    }
  }
  function enterFocusMode() {
    if(!focusAvailable() || state.focus.active)return;
    state.focus.active=true;updateScrubberVisibility();
    state.focus.restore=document.activeElement;
    document.body.classList.add('is-timetable-focus');
    timetableLayout?.classList.add('is-focus');
    const overlay=timetableElement('timetableFocus');if(overlay)overlay.hidden=false;
    setFocusCollapsed(window.matchMedia?.('(max-width:650px)').matches);
    if(window.matchMedia?.('(max-width:650px)').matches)setTimetableTab('map');
    updateFocusButtons();
    syncFocusViewport();
    refreshFocusView({fit:true});
    clearInterval(state.focus.ticker);
    state.focus.ticker=setInterval(tickFocusView,1000);
    state.focus.alertAt={};
    refreshFocusAlertSources();
    timetableElement('timetableFocusExit')?.focus();
  }
  function exitFocusMode() {
    if(!state.focus.active)return;
    state.focus.active=false;updateScrubberVisibility();
    clearInterval(state.focus.ticker);state.focus.ticker=null;
    clearFocusAlertMarkers();state.focus.alertKey='';
    const alertBox=timetableElement('timetableFocusAlert');if(alertBox){alertBox.hidden=true;alertBox.replaceChildren();}
    clearFocusLayers();
    state.focus.path=null;state.focus.pathKey='';state.focus.pendingDraw=false;
    document.body.classList.remove('is-timetable-focus');
    timetableLayout?.classList.remove('is-focus','is-focus-collapsed');
    const overlay=timetableElement('timetableFocus');if(overlay)overlay.hidden=true;
    syncFocusViewport();
    updateFocusButtons();
    renderCurrentMap();
    scheduleTimetableMapRefresh(()=>{
      requestAnimationFrame(()=>{
        refreshTimetableMapSize();
        redrawSelectedRoute({fit:false});
      });
    });
    state.focus.restore?.focus?.({preventScroll:true});
    state.focus.restore=null;
  }
  timetableElement('timetableMapFocus')?.addEventListener('click',enterFocusMode);
  timetableElement('timetableFocusExit')?.addEventListener('click',exitFocusMode);
  timetableElement('timetableFocusToggle')?.addEventListener('click',()=>setFocusCollapsed(!state.focus.collapsed));
  function refreshFocusData() {
    state.focus.alertAt={};refreshFocusAlertSources();
    if(state.selected){refreshBoards();refreshCurrentFleet({force:true});}
    else {if(lineCanPoll())refreshLineBoard({force:true});refreshCurrentFleet({force:true});}
  }
  timetableElement('timetableFocusRefresh')?.addEventListener('click',refreshFocusData);
  timetableElement('timetableFocusRefreshHud')?.addEventListener('click',refreshFocusData);
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape' && state.focus.active){event.preventDefault();exitFocusMode();}
  });
  updateFocusButtons();
  timetableElement('timetableCurrentSearch').addEventListener('input',()=>{state.current.limit=8;renderCurrentList();renderCurrentMap();updateCurrentStatus();});
  timetableElement('timetableCurrentType').addEventListener('change',()=>{state.current.limit=8;renderCurrentList();renderCurrentMap();updateCurrentStatus();});
  timetableElement('timetableCurrentMap').addEventListener('change',renderCurrentMap);
  timetableElement('timetableCurrentMore').addEventListener('click',()=>{state.current.limit+=8;renderCurrentList();});
  timetableElement('timetableLineKind').addEventListener('change',()=>{
    state.line.kind=timetableElement('timetableLineKind').value;state.line.selectedId='';state.line.stationCode='';state.line.board=null;state.line.status='idle';state.line.checkedAt=null;state.line.limit=8;
    stopLinePolling();resetSelection();renderLinePanel();scheduleTimetableMapRefresh();
  });
  timetableElement('timetableLineSearch').addEventListener('input',()=>{
    state.line.query=timetableElement('timetableLineSearch').value;
    state.line.searched=true;state.line.limit=8;
    fillLineList();
  });
  timetableElement('timetableLineSearch').addEventListener('keydown',event=>{
    if(event.key!=='Enter' || !lineSearchTokens(state.line.query).length || !state.line.results.length)return;
    event.preventDefault();
    chooseLine(state.line.results[0].id);
  });
  timetableElement('timetableLineMore').addEventListener('click',()=>{state.line.limit+=12;fillLineList();});
  timetableElement('timetableLineStation').addEventListener('change',()=>chooseLineStation(timetableElement('timetableLineStation').value));
  timetableElement('timetableRange').addEventListener('input',()=>{state.limit=12;updateResults({preserveSelection:true});scheduleScrubIcon();});
  timetableElement('timetableScrub').addEventListener('input',()=>{
    timetableElement('timetableRange').value=timetableElement('timetableScrub').value;
    state.limit=12;updateResults({preserveSelection:true});scheduleScrubIcon();
  });
  timetableElement('timetableSearch').addEventListener('input',()=>{state.limit=12;updateResults();});
  for(const id of ['timetableAV','timetableCommuter'])timetableElement(id).addEventListener('change',()=>{state.limit=12;updateResults();});
  timetableElement('timetableMore').addEventListener('click',()=>{state.limit+=12;renderList();});
  timetableElement('timetableBoardRefresh').addEventListener('click',()=>{refreshBoards();refreshCurrentFleet({force:true});});
  timetableElement('timetableLineRefresh').addEventListener('click',()=>refreshLineBoard({force:true}));
  function advanceWindow() {
    const range=timetableElement('timetableRange'),wasNow=Number(range.value)===TIMETABLE_NOW_VALUE,previous=state.windowEnd-TIMETABLE_WINDOW_MS+Number(range.value)*60000;
    state.windowEnd=Date.now();
    range.value=String(wasNow?TIMETABLE_NOW_VALUE:Math.max(0,Math.min(TIMETABLE_RANGE_MAX,Math.round((previous-(state.windowEnd-TIMETABLE_WINDOW_MS))/60000))));
    updateResults({preserveSelection:true});scheduleScrubIcon();
  }
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){pauseAuto();stopCurrentPolling();stopLinePolling();}
    else if(state.active){advanceWindow();refreshCurrentFleet();if(state.selected)refreshBoards();showLineBoard();}
  });
  for(const button of document.querySelectorAll('[data-timetable-offset]'))button.addEventListener('click',()=>{
    state.windowEnd=Date.now();timetableElement('timetableRange').value=String(1440-Number(button.dataset.timetableOffset)*60);
    state.limit=12;updateResults({preserveSelection:true});scheduleScrubIcon();
  });
  setInterval(()=>{
    if(document.hidden || timetableElement('timetableView').hidden)return;
    advanceWindow();
  },60000);
  updateClock();
  // Timetable downloads can be slow or fail independently of Radar. Do not
  // block showing the live fleet while the scheduled dataset is loading.
  async function loadTimetable() {
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),45000);
    try {
      let payload=window.RAIL_TIMETABLE_SAMPLE;
      if(sharedRenfeRt.available()){state.index=await loadRenfeRtIndex();payload=state.index.metadata;}
      else{if(!payload){const response=await fetch(TIMETABLE_URL,{signal:controller.signal});if(!response.ok)throw new Error(`HTTP ${response.status}`);payload=await response.json();}
      state.index=indexTimetable(payload);}
      state.timetableStatus='ready';
      const [av,cer]=payload.sources;
      const captured=Date.parse(payload.generated_at);
      const date=Number.isFinite(captured)?formatTimetableTime(captured):t('dataset.unknownDate');
      state.statusBase=t('dataset.snapshot',{date,avFrom:timetableDateLabel(av.included_from),avUntil:timetableDateLabel(av.included_until),cerFrom:timetableDateLabel(cer.included_from),cerUntil:timetableDateLabel(cer.included_until)});
      state.datasetMeta={av,cer,captured};
      timetableElement('timetableRange').disabled=false;timetableElement('timetableSearch').disabled=false;updateClock();scheduleScrubIcon();
      state.line.groups=buildTimetableLines(state.index);
      updateResults({preserveSelection:true});
      renderLinePanel();
      if(state.current.payload)updateCurrentFromPayload();
    } catch(error) {
      state.timetableStatus='error';state.current.pendingMatch=false;
      const reason=controller.signal.aborted?t('dataset.timeout'):error.message;
      timetableElement('timetableDatasetStatus').textContent=t('dataset.loadError',{reason});
      timetableElement('timetableCount').textContent='—';
      timetableElement('timetableResults').replaceChildren(timetableNode('p',t('dataset.none'),'timetable-empty'));
      state.line.groups=[];renderLinePanel();
      if(state.current.payload) {
        renderCurrentList();renderCurrentMap();
        if(!state.selected && state.current.selectedId)drawUnmatchedCurrent(state.current.vehicles.find(v=>v.id===state.current.selectedId) || null);
      }
      console.error(error);
    } finally {clearTimeout(timeout);}
  }
  loadTimetable();
  loadSpainNetwork().then(payload=>{
    spainNetwork=payload;
    corridorPathCache.clear();
    corridorPathPending.clear();
    state.focus.path=null;state.focus.pathKey='';
    if(state.focus.active)refreshFocusView({fit:false});
    else if(state.selected || state.current.selectedId || state.line.selectedId)redrawSelectedRoute();
  }).catch(()=>{});
  window.addEventListener('vialab:themechange',()=>{
    if(state.focus.active) {
      if(state.focus.route){focusLayer.removeLayer(state.focus.route);state.focus.route=null;state.focus.routeKey='';}
      drawFocusLayer({fit:false});
    } else if(state.selected || state.current.selectedId || state.line.selectedId)redrawSelectedRoute();
  });
  window.addEventListener('vialab:langchange',()=>{
    if(state.datasetMeta){
      const {av,cer,captured}=state.datasetMeta;
      const date=Number.isFinite(captured)?formatTimetableTime(captured):t('dataset.unknownDate');
      state.statusBase=t('dataset.snapshot',{date,avFrom:timetableDateLabel(av.included_from),avUntil:timetableDateLabel(av.included_until),cerFrom:timetableDateLabel(cer.included_from),cerUntil:timetableDateLabel(cer.included_until)});
    }
    updateClock();
    if(state.index)updateResults({preserveSelection:true});
    else renderList();
    if(!state.selected && !state.current.selectedId)resetSelection();
    else if(state.selected){renderStops();updateBoardStatus();updateJourneyMapNotice();}
    else if(state.current.selectedId)drawUnmatchedCurrent(state.current.vehicles.find(v=>v.id===state.current.selectedId)||null);
    renderCurrentList();renderCurrentMap();updateCurrentStatus();
    renderLinePanel();
    setFocusCollapsed(state.focus.collapsed);
    if(state.focus.active)refreshFocusView({fit:false});
    if(state.selected || state.current.selectedId || state.line.selectedId)redrawSelectedRoute();
  });
  window.matchMedia?.('(prefers-reduced-motion: reduce)')?.addEventListener?.('change',()=>{
    if(state.selected || state.current.selectedId || state.line.selectedId)redrawSelectedRoute();
  });
  return {
    show(){
      state.active=true;
      scheduleTimetableMapRefresh();
      advanceWindow();
      if(!document.hidden)refreshCurrentFleet();
      if(state.selected && !document.hidden)refreshBoards();else updateBoardStatus();
      showLineBoard();
    },
    hide(){state.active=false;exitFocusMode();pauseAuto();stopCurrentPolling();stopLinePolling();},
    map,
  };
}
