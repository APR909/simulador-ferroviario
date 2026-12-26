import { TIMETABLE_URL, TIMETABLE_WINDOW_MS, TIMETABLE_BOARD_REFRESH_MS, TIMETABLE_BOARD_MAX_AGE_MS, indexTimetable, findTimetableJourneys, formatTimetableTime, timetableSearchText, madridCalendarDate, matchBoardEvent, createBoardSource, isTimetableBoardFresh, isTimetableBoardValueFresh } from './timetable.js?v=16';
import { LIVE_POLL_MS, summarizeLive, recentTimestamp } from './realtime.js?v=12';
import { fetchRadarPositions } from './live-source.js?v=17';
import { matchLiveJourneys, liveIdForJourney } from './live-journeys.js?v=16';
import { followedTrainName, timetablePatternLabel, stopProgressLabel, liveTimeDiffers } from './timetable-follow.js';
import { buildTimetableLines, lineById, vehicleOnTimetableLine, lineBoardPasses, timetableStationCode, mergeLineCirculations, pickDefaultTimetableLine } from './timetable-lines.js?v=26';
import { corridorFeatures, corridorLatLngs, loadSpainNetwork, preferCorridorGroups, armSelectedLinePulse, selectedLineClass } from './route-track.js?v=27';
import { bindPopupOverlayGuard } from './map-popup.js?v=28';
import { buildFocusTrackPath, estimateFocusProgress, focusCanEnter, focusJourneyStops, focusLineStops, focusNextStopSummary, focusPathSourceLabel, focusSegmentBasis, focusSegmentLabel, locateFocusTrain } from './timetable-focus.js?v=29';

const timetableElement = id => document.getElementById(id);
const timetableLiveClock = new Intl.DateTimeFormat('es-ES',{
  timeZone:'Europe/Madrid',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',
});
function timetableBoardCode(value) {
  return typeof value==='string' && /^\d{1,8}$/.test(value) ? value.replace(/^0+(?=\d)/,'') : '';
}
function timetableDelayLabel(minutes) {
  return minutes===0 ? 'sin demora publicada' : `${minutes>0?'+':''}${minutes} min`;
}
function timetableNode(tag,text,className='') {
  const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;
}
function timetableDateLabel(value) {
  if(typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))return 'fecha desconocida';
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
  const routeRenderer=L.svg({pane:'timetable-route',padding:.5});
  const drawing=L.layerGroup().addTo(map),trackLayer=L.layerGroup().addTo(map),currentLayer=L.layerGroup().addTo(map),focusLayer=L.layerGroup().addTo(map),boardSource=createBoardSource();
  let spainNetwork=window.RAIL_SPAIN_SAMPLE||null;
  const state={index:null,timetableStatus:'loading',windowEnd:Date.now(),results:[],limit:12,selected:null,boardValues:new Map(),stationStates:new Map(),
    selectionVersion:0,active:false,poll:null,pollTimer:null,expiryTimer:null,lastCycle:null,firstCycle:false,retryAfter:0,markers:new Map(),statusBase:'',
    current:{payload:null,vehicles:[],filtered:[],matches:new Map(),selectedId:null,selectedKey:null,selectedSignature:'',pendingMatch:false,limit:8,busy:false,sequence:0,timer:null,expiry:null,status:'loading'},
    line:{groups:[],selectedId:'',stationCode:'',kind:'commuter',query:'',board:null,status:'idle',sequence:0,timer:null,expiry:null,busy:false,checkedAt:null},
    focus:{active:false,collapsed:false,ticker:null,path:null,restore:null}};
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
  function refreshTimetableMapSize() {
    if(!timetableMapHasSize())return;
    map.invalidateSize({animate:false});
  }
  function scheduleTimetableMapRefresh(after) {
    requestAnimationFrame(()=>{
      refreshTimetableMapSize();
      if(typeof after==='function')after();
    });
  }
  const timetableMapWrap=document.querySelector('.timetable-map-wrap');
  if(timetableMapWrap && typeof ResizeObserver==='function') {
    new ResizeObserver(()=>refreshTimetableMapSize()).observe(timetableMapWrap);
  }
  function setTimetableTab(tab) {
    if (!['current','line','timeline','map'].includes(tab)) tab='current';
    timetableLayout?.setAttribute('data-tab', tab);
    for (const button of document.querySelectorAll('[data-timetable-tab]')) {
      const selected=button.dataset.timetableTab===tab;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex=selected ? 0 : -1;
    }
    if (tab==='line') renderLinePanel();
    scheduleTimetableMapRefresh();
  }
  for (const button of document.querySelectorAll('[data-timetable-tab]')) {
    button.addEventListener('click',()=>setTimetableTab(button.dataset.timetableTab));
  }
  setTimetableTab(window.matchMedia('(max-width:650px)').matches ? 'current' : 'current');

  function updateClock() {
    const range=timetableElement('timetableRange'),value=Math.max(0,Math.min(1440,Number(range.value)||0));
    const instant=state.windowEnd-TIMETABLE_WINDOW_MS+value*60000;
    timetableElement('timetableTime').textContent=formatTimetableTime(instant);
    range.setAttribute('aria-valuetext',`${formatTimetableTime(instant)} · hora de Madrid`);
    timetableElement('timetableStart').textContent=formatTimetableTime(state.windowEnd-TIMETABLE_WINDOW_MS);
    timetableElement('timetableEnd').textContent=`${formatTimetableTime(state.windowEnd)} · ahora`;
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
    head.append(timetableNode('strong',timetablePatternName(journey)),timetableNode('small','PROGRAMADO'));
    button.append(head,timetableNode('span',currentDescription(journey),'timetable-result-route'),
      timetableNode('span',`${formatTimetableTime(journey.departure)} → ${formatTimetableTime(journey.arrival)}`,'timetable-result-time'));
    button.addEventListener('click',()=>selectJourney(journey));
    return button;
  }
  function renderList() {
    const container=timetableElement('timetableResults');container.replaceChildren();
    if(!state.results.length)container.append(timetableNode('p','No hay servicios programados coincidentes en el calendario disponible.','timetable-empty'));
    else for(const journey of state.results.slice(0,state.limit))container.append(makeResult(journey));
    timetableElement('timetableMore').hidden=state.limit>=state.results.length;
    timetableElement('timetableMore').textContent=`Mostrar más (${Math.max(0,state.results.length-state.limit)} restantes)`;
  }
  function resetSelection() {
    state.selectionVersion++;stopAuto();state.selected=null;state.current.selectedId=null;state.current.selectedKey=null;state.current.selectedSignature='';state.current.pendingMatch=false;state.boardValues.clear();state.stationStates.clear();state.lastCycle=null;state.firstCycle=false;state.markers.clear();clearRouteDrawing();
    timetableElement('timetableJourneyHeading').textContent='Selecciona un viaje';
    timetableElement('timetableJourneyMeta').textContent='Se mostrarán las paradas y sus horas publicadas.';
    timetableElement('timetableMapNotice').textContent='Selecciona un viaje para ver sus estaciones.';
    timetableElement('timetableBoardStatus').textContent='Selecciona un viaje para activar la consulta automática.';
    timetableElement('timetableBoardRefresh').disabled=true;
    const cell=timetableNode('td','Selecciona un viaje en la lista.');cell.colSpan=3;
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
  function clearRouteDrawing() {
    drawing.clearLayers();
    trackLayer.clearLayers();
  }
  function routeStroke() {
    return document.documentElement.dataset.theme==='dark' ? '#7ddec0' : '#1f7a68';
  }
  function drawCorridor(points,kind='') {
    if(!spainNetwork?.features || points.length<2)return false;
    const groups=preferCorridorGroups(points,kind);
    if(!groups.length)return false;
    const maxMeters=kind==='commuter'?8000:10000;
    let features=corridorFeatures(spainNetwork.features,points,{groups:groups[0]==='highspeed'?['highspeed']:groups,maxMeters});
    if(features.length<4)features=corridorFeatures(spainNetwork.features,points,{groups,maxMeters});
    const latlngs=corridorLatLngs(features);
    if(!latlngs.length)return false;
    L.polyline(latlngs,{pane:'timetable-route',renderer:routeRenderer,color:routeStroke(),weight:4.5,opacity:.95,
      className:selectedLineClass(),interactive:false,lineCap:'round',lineJoin:'round'}).addTo(trackLayer);
    return true;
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
  function drawLineOverview({fit=true}={}) {
    const line=selectedLine();
    if(!line){armSelectedLinePulse('');return;}
    if(state.selected || state.current.selectedId)return;
    armSelectedLinePulse(`line:${line.id}`);
    clearRouteDrawing();
    const visits=line.spine?.visits || [];
    const points=visits.map(visit=>[visit.station.latitude,visit.station.longitude]).filter(point=>point.every(Number.isFinite));
    const tracked=drawCorridor(points,line.kind);
    if(points.length>1)drawScheduleLine(points,{color:'#1f7a68',weight:3,opacity:tracked ? .7 : .85});
    for(const visit of visits) {
      if(!Number.isFinite(visit.station.latitude) || !Number.isFinite(visit.station.longitude))continue;
      L.circleMarker([visit.station.latitude,visit.station.longitude],{radius:4,color:'#fff',weight:1,fillColor:'#1f7a68',fillOpacity:1})
        .bindTooltip(visit.station.name).addTo(drawing);
    }
    timetableElement('timetableMapNotice').textContent=tracked
      ? `${line.label}: recorrido publicado más largo. La línea discontinua une estaciones; el trazo continuo es la vía OSM. Algunos trenes hacen un recorrido más corto.`
      : `${line.label}: recorrido publicado más largo. La línea discontinua une estaciones y no es la vía. Algunos trenes hacen un recorrido más corto.`;
    if(fit)scheduleTimetableMapRefresh(()=>{
      if(points.length)map.fitBounds(L.latLngBounds(points),{padding:[35,35],maxZoom:11,animate:false});
    });
  }
  function fillLineSelect() {
    const select=timetableElement('timetableLineSelect'),query=timetableSearchText(state.line.query);
    const lines=state.line.groups.filter(line=>line.kind===state.line.kind && (!query || line.search.includes(query)));
    const previous=state.line.selectedId;
    select.replaceChildren();
    const placeholder=timetableNode('option',lines.length?'Elige una línea':'No hay líneas con ese filtro');
    placeholder.value='';select.append(placeholder);
    for(const line of lines) {
      const option=timetableNode('option',line.label);option.value=line.id;select.append(option);
    }
    select.disabled=!state.index;
    if(lines.some(line=>line.id===previous))select.value=previous;
    else if(previous){state.line.selectedId='';state.line.stationCode='';}
  }
  function fillLineStations(line) {
    const select=timetableElement('timetableLineStation');
    select.replaceChildren();
    if(!line) {
      const option=timetableNode('option','Elige una línea');option.value='';select.append(option);select.disabled=true;return;
    }
    for(const station of line.stations) {
      const option=timetableNode('option',station.name);option.value=timetableStationCode(station.code);select.append(option);
    }
    select.disabled=!line.stations.length;
    if(!line.codes.has(state.line.stationCode)) {
      const query=timetableSearchText(state.line.query);
      const searched=query ? line.stations.find(station=>timetableSearchText(station.name).includes(query)) : null;
      const anchor=line.stations.find(station=>station.name===line.anchor);
      state.line.stationCode=timetableStationCode((searched||anchor||line.stations[0])?.code);
    }
    select.value=state.line.stationCode;
  }
  function updateLineBoardStatus() {
    const status=timetableElement('timetableLineBoardStatus');
    if(!status)return;
    if(!selectedLine() || !state.line.stationCode){status.textContent='Elige una línea para consultar el tablón.';return;}
    if(state.line.busy){status.textContent='Consultando el tablón…';return;}
    if(state.line.status==='rate'){status.textContent='El proveedor limita las consultas. El botón se activará para reintentar.';return;}
    if(state.line.status==='error'){status.textContent='No se pudo consultar el tablón. Pulsa Actualizar tablón para reintentar.';return;}
    if(state.line.status==='stale' || (state.line.status==='ready' && state.line.board && !isTimetableBoardFresh(state.line.board,Date.now()))){
      status.textContent='El tablón consultado ya no está vigente. Pulsa Actualizar tablón.';return;
    }
    if(state.line.status==='ready' && Number.isFinite(state.line.checkedAt)){
      status.textContent=`Consultado a las ${timetableLiveClock.format(new Date(state.line.checkedAt))} (Madrid).`;return;
    }
    status.textContent='Pulsa Actualizar tablón para consultar las horas de esta estación.';
  }
  function renderLineBoard() {
    const box=timetableElement('timetableLineBoard'),count=timetableElement('timetableLineBoardCount'),line=selectedLine();
    updateLineRefreshButton();
    updateLineBoardStatus();
    box.replaceChildren();
    if(!line){count.textContent='—';box.append(timetableNode('p','Elige una línea para consultar el tablón.','timetable-empty'));return;}
    if(state.line.status==='loading'){count.textContent='—';box.append(timetableNode('p','Consultando el tablón de la estación…','timetable-empty'));return;}
    if(state.line.status==='stale'){count.textContent='—';box.append(timetableNode('p','El tablón está desactualizado; no se muestran horas como actuales.','timetable-empty'));return;}
    if(state.line.status==='rate'){count.textContent='—';box.append(timetableNode('p','El proveedor limita las consultas; se esperará antes de reintentar.','timetable-empty'));return;}
    if(state.line.status!=='ready'){count.textContent='—';box.append(timetableNode('p','Sin tablón reciente no se muestran horas estimadas.','timetable-empty'));return;}
    const result=lineBoardPasses(state.line.board,line,state.line.stationCode,Date.now());
    if(result.status!=='ok'){count.textContent='—';box.append(timetableNode('p','El tablón está desactualizado; no se muestran horas como actuales.','timetable-empty'));return;}
    count.textContent=String(result.rows.length);
    if(!result.rows.length){box.append(timetableNode('p','No hay pasos de esta línea en las próximas horas de este tablón.','timetable-empty'));return;}
    for(const row of result.rows) {
      const item=timetableNode('div',undefined,'timetable-line-pass');
      const delay=row.basis==='programada'?'sin estimación publicada':`${row.delayMinutes>0?'+':''}${row.delayMinutes} min`;
      item.append(timetableNode('strong',row.label),timetableNode('span',`${row.origin} → ${row.destination}`),
        timetableNode('span',`Programada ${row.planned}`),timetableNode('small',`${row.basis} ${row.when} · ${delay}`,row.basis));
      box.append(item);
    }
    updateLineRefreshButton();
  }
  function renderLineTrains() {
    const box=timetableElement('timetableLineTrains'),count=timetableElement('timetableLineTrainCount'),line=selectedLine();
    box.replaceChildren();
    if(!line){count.textContent='—';box.append(timetableNode('p','Elige una línea para ver sus trenes.','timetable-empty'));return;}
    const live=state.current.status==='ready'?state.current.vehicles.filter(vehicle=>vehicleOnTimetableLine(vehicle,line,state.current.matches.get(vehicle.id))):[];
    const scheduled=state.index?findTimetableJourneys(state.index,Date.now(),{av:line.feed===0,commuter:line.feed===1}).filter(journey=>line.patternIds.has(journey.pattern.id)):[];
    const rows=mergeLineCirculations(live,scheduled,state.current.matches);
    const detected=rows.filter(row=>row.status==='detected').length,planned=rows.filter(row=>row.status==='scheduled').length;
    count.textContent=`${detected} detectados · ${planned} según horario`;
    if(state.current.status!=='ready')box.append(timetableNode('p',state.current.status==='paused'?'La flota se consulta al abrir esta vista.':'Sin instantánea reciente no se listan trenes detectados.','timetable-empty'));
    for(const row of rows.slice(0,24)) {
      const button=timetableNode('button',undefined,'timetable-line-train');button.type='button';
      if(row.status==='detected') {
        button.append(timetableNode('strong',currentName(row.vehicle)),timetableNode('span',currentRoute(row.vehicle)));
        if(row.journey && Number.isFinite(row.journey.departure) && Number.isFinite(row.journey.arrival))button.append(timetableNode('span',`${formatTimetableTime(row.journey.departure)} → ${formatTimetableTime(row.journey.arrival)}`));
        button.append(timetableNode('small','DETECTADO'));
        button.addEventListener('click',()=>selectCurrent(row.vehicle.id));
      } else {
        button.append(timetableNode('strong',timetablePatternName(row.journey)),timetableNode('span',currentDescription(row.journey)),
          timetableNode('span',`${formatTimetableTime(row.journey.departure)} → ${formatTimetableTime(row.journey.arrival)}`),timetableNode('small','SEGÚN HORARIO'));
        button.addEventListener('click',()=>selectJourney(row.journey));
      }
      box.append(button);
    }
    if(!rows.length)box.append(timetableNode('p','Ahora no hay trenes detectados ni servicios programados de esta línea.','timetable-empty'));
  }
  function maybeChooseDefaultLine() {
    if(state.line.selectedId || !state.index || state.line.query)return false;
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
    fillLineSelect();
    const line=selectedLine();
    fillLineStations(line);
    timetableElement('timetableLineSearch').disabled=!state.index;
    if(!state.index)status.textContent=state.timetableStatus==='error'?'No hay horarios para separar las líneas.':'Cargando horarios para separar las líneas…';
    else if(!line)status.textContent='Elige una línea. Cercanías con el mismo código en otra ciudad aparecen por separado.';
    else status.textContent=`${line.label} · ${line.stations.length} estaciones publicadas. La hora estimada solo aparece si el tablón la marca como estimada o real. Pulsa Actualizar tablón para volver a consultarlo.`;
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
    state.line.stationCode='';
    state.line.board=null;state.line.status='idle';state.line.checkedAt=null;
    stopLinePolling();
    if(state.selected || state.current.selectedId)resetSelection();
    renderLinePanel();
    if(!state.selected && !state.current.selectedId)drawLineOverview();
    if(lineCanPoll())refreshLineBoard();
    scheduleTimetableMapRefresh(()=>{
      if(!state.selected && !state.current.selectedId)drawLineOverview();
    });
  }
  function updateResults({preserveSelection=false}={}) {
    const instant=updateClock();
    if(!state.index)return;
    const av=timetableElement('timetableAV').checked,commuter=timetableElement('timetableCommuter').checked;
    state.results=findTimetableJourneys(state.index,instant,{query:timetableElement('timetableSearch').value,av,commuter});
    const day=madridCalendarDate(instant), sources=state.index.metadata.sources;
    const enabled=sources.filter((_,i)=>i===0?av:commuter);
    const missing=enabled.filter(source=>!day || !source.included_from || !source.included_until || day<source.included_from || day>source.included_until ||
      (Array.isArray(source.included_dates) && !source.included_dates.includes(day)));
    const archived=enabled.filter(source=>Array.isArray(source.archived_dates) && source.archived_dates.some(entry=>entry?.date===day));
    const status=timetableElement('timetableDatasetStatus');
    status.classList.toggle('warning',missing.length>0 || archived.length>0);
    const notices=(missing.length ? `SIN COBERTURA para ${missing.map(s=>s.label).join(' y ')} en esta fecha. No implica que no circularan trenes. ` : '')+
      (archived.length ? `Horario anterior conservado de una instantánea previa para ${archived.map(s=>s.label).join(' y ')}; puede no incluir cambios posteriores. ` : '');
    status.textContent=notices+state.statusBase;
    timetableElement('timetableCount').textContent=missing.length===enabled.length && enabled.length && !state.results.length ? '—' : state.results.length.toLocaleString('es-ES')+(missing.length?'*':'');
    const selectedIsListed=state.selected && state.results.some(j=>j.key===state.selected.key);
    if(state.selected && !selectedIsListed && !preserveSelection)resetSelection();
    else if(state.selected) {
      const journey=state.selected;
      const current=selectedLiveVehicle();
      const observation=state.current.selectedId ? ` · ${current && state.current.status==='ready' ? 'detectado en la última instantánea' : currentSelectionUnavailable()}` : '';
      const pattern=timetablePatternLabel(journey), liveName=selectedTrainName(journey);
      const patternNote=state.current.selectedId && pattern && pattern!==liveName ? ` · horario publicado: ${pattern}` : '';
      timetableElement('timetableJourneyHeading').textContent=liveName;
      timetableElement('timetableJourneyMeta').textContent=`${currentDescription(journey)} · día de servicio ${timetableDateLabel(journey.serviceDate)} · según horario${patternNote}${observation}`+
        (selectedIsListed?'':' · viaje conservado para seguimiento, fuera del instante programado');
    }
    renderList();
  }
  function updateJourneyMapNotice() {
    const tracked=trackLayer.getLayers().length>0;
    timetableElement('timetableMapNotice').textContent=state.current.selectedId
      ? (tracked
        ? 'Línea discontinua entre paradas programadas · el trazo continuo es la vía OSM · el icono de tren ámbar es el tren detectado en su posición publicada. No es un recorrido GPS histórico.'
        : 'Línea entre paradas programadas · el icono de tren ámbar es el tren detectado; los demás puntos son la instantánea actual. No es un recorrido GPS histórico.')
      : 'Línea entre paradas programadas · puntos de la instantánea actual; no son un recorrido GPS histórico.';
  }
  function drawJourney(journey,{fit=true}={}) {
    armSelectedLinePulse(`journey:${journey.key}`);
    clearRouteDrawing();state.markers.clear();
    const coordinates=journey.pattern.visits.map(v=>[v.station.latitude,v.station.longitude]);
    const tracked=drawCorridor(coordinates,journey.pattern.feed===1?'commuter':'');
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
    planned.append(timetableNode('b',formatTimetableTime(timetableStopEvent(journey,index,kind))),timetableNode('small','programada','programada'));
    cell.append(planned);
    const value=state.boardValues.get(`${index}:${kind}`),actual=isTimetableBoardValueFresh(value) ? value : null;
    if(actual) {
      const plannedMs=timetableStopEvent(journey,index,kind);
      if(liveTimeDiffers(plannedMs, actual)) {
        const live=timetableNode('div',undefined,`timetable-time-live ${actual.kind}`);
        live.append(timetableNode('b',formatTimetableTime(actual.time)),timetableNode('small',`${actual.kind} · ${timetableDelayLabel(actual.delayMinutes)}`,actual.kind));
        live.title=`Hora ${actual.kind}: programada más ${actual.delayMinutes} min de demora publicada. Última actualización del tablón: ${formatTimetableTime(actual.updatedAt)}.`;
        cell.append(live);
      } else {
        const same=timetableNode('small',`${actual.kind} · coincide con la programada`,`${actual.kind} timetable-time-same`);
        same.title=`El tablón publica esta hora ${actual.kind} sin demora respecto al horario. Última actualización: ${formatTimetableTime(actual.updatedAt)}.`;
        cell.append(same);
      }
    } else {
      const code=timetableBoardCode(journey.pattern.visits[index].station.code),status=state.stationStates.get(code);
      let message=state.poll ? 'consultando…' : 'sin dato actual';
      if(!code)message='sin código de tablón';
      else if(status==='omitted')message='parada no consultada';
      else if(status==='error')message='tablón no disponible';
      else if(status==='rate')message='límite de consultas';
      else if(status==='stale')message='tablón desactualizado';
      else if(status==='ok')message='sin coincidencia actual';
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
      button.title='Centrar esta estación en el mapa';
      button.addEventListener('click',()=>{
        map.setView([visit.station.latitude,visit.station.longitude],Math.max(map.getZoom(),10),{animate:false});
        state.markers.get(index)?.openTooltip();
      });
      stationCell.append(button);
      if(state.current.selectedId) {
        const progress=stopProgressLabel(visit,index,journey.pattern.visits,selectedLiveVehicle());
        const note=timetableNode('small',progress,`timetable-stop-progress${progress==='Próxima publicada'||progress.startsWith('Cerca')?' is-observed':''}`);
        stationCell.append(note);
        row.classList.toggle('is-next-stop', progress==='Próxima publicada' || progress.startsWith('Cerca'));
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
    if(!state.selected){status.textContent='Selecciona un viaje para activar la consulta automática.';return;}
    if(!canPoll()){status.textContent='Actualización automática pausada mientras esta vista o pestaña está oculta.';return;}
    if(state.poll){status.replaceChildren(document.createTextNode('Consultando los tablones actuales…'));return;}
    if(now<state.retryAfter){status.replaceChildren(document.createTextNode('El proveedor limita las consultas; se esperará antes de reintentar.'));return;}
    if(!state.lastCycle){status.replaceChildren(document.createTextNode('Iniciando la consulta de tablones actuales…'));return;}
    const {fresh,stale,failed,omitted,at}=state.lastCycle;
    const matched=state.boardValues.size;
    let summary=`Tablones actualizados a las ${timetableLiveClock.format(new Date(at))} (Madrid). ${fresh} estaciones recientes y ${matched} horas coincidentes.`;
    if(stale)summary+=` ${stale} tablón(es) desactualizados.`;
    if(failed)summary+=` ${failed} tablón(es) no disponibles.`;
    const details=document.createElement('details');details.className='timetable-board-details';
    const extra=[`Consulta automática cada ~45 s`,`${fresh} tablón(es) recientes`,`${matched} hora(s) coincidentes`];
    if(stale)extra.push(`${stale} tablón(es) desactualizados`);
    if(failed)extra.push(`${failed} tablón(es) no disponibles`);
    if(omitted)extra.push(`límite de 12 · ${omitted} paradas sin consultar`);
    details.append(timetableNode('summary','Detalle técnico'),timetableNode('p',extra.join(' · ')+'.'));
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
    state.selectionVersion++;stopAuto();state.selected=journey;state.current.selectedId=liveId;state.current.selectedKey=liveId ? journey.key : null;state.current.selectedSignature=liveId ? currentIdentity(state.current.vehicles.find(v=>v.id===liveId)) : '';state.current.pendingMatch=false;state.boardValues.clear();state.stationStates.clear();state.lastCycle=null;state.firstCycle=true;
    renderLinePanel();
    timetableElement('timetableJourneyHeading').textContent=selectedTrainName(journey);
    const pattern=timetablePatternLabel(journey);
    const liveName=selectedTrainName(journey);
    const patternNote=liveId && pattern && pattern!==liveName ? ` · horario publicado: ${pattern}` : '';
    timetableElement('timetableJourneyMeta').textContent=`${currentDescription(journey)} · día de servicio ${timetableDateLabel(journey.serviceDate)} · según horario${patternNote}`;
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
    if(state.focus.active)refreshFocusView({fit:false});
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
    return `${vehicle.origin || 'Origen no publicado'} → ${vehicle.destination || 'Destino no publicado'}`;
  }
  function currentSelectionUnavailable() {
    switch(state.current.status) {
      case 'ready': return 'ya no aparece en la instantánea actual; esto no confirma que haya terminado';
      case 'paused': return 'consulta pausada; posición actual no confirmada';
      case 'loading': return 'consultando la posición actual';
      default: return 'sin datos recientes; no se puede confirmar la posición actual';
    }
  }
  // Keep a selected, unmatched train truthful across loss and recovery. The
  // schematic is restored on reappearance without moving the user's map.
  function drawUnmatchedCurrent(vehicle,{focus=false}={}) {
    armSelectedLinePulse(vehicle ? `current:${vehicle.id}` : '');
    clearRouteDrawing();
    if(!vehicle) {
      timetableElement('timetableJourneyMeta').textContent=currentSelectionUnavailable();
      timetableElement('timetableMapNotice').textContent='Sin posición actual confirmada; no se dibuja un recorrido observado.';
      timetableElement('timetableBoardStatus').textContent='Sin datos actuales del tren seleccionado; no se inventan horarios.';
      const cell=timetableNode('td','Sin datos confirmados no se pueden mostrar paradas ni horarios actuales.');cell.colSpan=3;
      const row=timetableNode('tr');row.append(cell);timetableElement('timetableStops').replaceChildren(row);
      return;
    }
    const pending=!state.index && state.timetableStatus==='loading',unavailable=!state.index && state.timetableStatus==='error';
    timetableElement('timetableJourneyMeta').textContent=`${currentRoute(vehicle)} · ${pending?'horarios cargando':unavailable?'horarios no disponibles':'sin itinerario GTFS inequívoco'}`;
    timetableElement('timetableBoardStatus').textContent=pending?'Cargando horarios; aún no se pueden confirmar las paradas.':
      unavailable?'Horarios no disponibles; no se inventan paradas ni horarios.':'Sin paradas asociadas con seguridad; no se inventan horarios.';
    const cell=timetableNode('td',pending?'Cargando los horarios programados.':unavailable?'No hay horarios disponibles para contrastar este tren.':
      'La fuente muestra este tren, pero no hay una coincidencia única de recorrido y horario.');cell.colSpan=3;
    const row=timetableNode('tr');row.append(cell);timetableElement('timetableStops').replaceChildren(row);
    const stops=state.index?.metadata?.stops || [],origin=timetableBoardCode(vehicle.origin_code),destination=timetableBoardCode(vehicle.destination_code);
    const start=!vehicle.route_ambiguous && origin ? stops.find(s=>timetableBoardCode(s[0])===origin) : null;
    const end=!vehicle.route_ambiguous && destination ? stops.find(s=>timetableBoardCode(s[0])===destination) : null;
    const points=[[vehicle.latitude,vehicle.longitude]];
    if(start && end && [start[2],start[3],end[2],end[3]].every(Number.isFinite)) {
      const endpoints=[[start[2],start[3]],[end[2],end[3]]];
      const tracked=drawCorridor(endpoints);
      drawScheduleLine(endpoints,{color:'#32a893',weight:3,opacity:tracked ? .55 : .8});
      for(const point of endpoints)L.circleMarker(point,{radius:5,color:'#fff',weight:2,fillColor:'#f4efe4',fillOpacity:1}).addTo(drawing);
      points.push(...endpoints);
    }
    timetableElement('timetableMapNotice').textContent=trackLayer.getLayers().length
      ? 'Punto de la instantánea actual · el trazo continuo es la vía OSM; la línea discontinua solo une origen y destino, no representa el trazado real.'
      : 'Punto de la instantánea actual; si hay línea, solo une origen y destino, no representa el trazado real.';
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
    count.textContent=live.status==='ready' ? `${live.filtered.length.toLocaleString('es-ES')} / ${live.vehicles.length.toLocaleString('es-ES')}` : '—';
    container.replaceChildren();
    if(live.status==='ready' && !live.filtered.length)container.append(timetableNode('p','No hay trenes detectados que coincidan con el filtro.','timetable-empty'));
    else if(live.status!=='ready')container.append(timetableNode('p',live.status==='paused'?'La consulta se reanuda al volver a esta vista.':'A la espera de una instantánea reciente.','timetable-empty'));
    for(const vehicle of live.filtered.slice(0,live.limit)) {
      const button=timetableNode('button',undefined,'timetable-result timetable-current-result');button.type='button';
      button.classList.toggle('selected',live.selectedId===vehicle.id);button.setAttribute('aria-pressed',String(live.selectedId===vehicle.id));
      const head=timetableNode('span',undefined,'timetable-result-head');
      head.append(timetableNode('strong',currentName(vehicle)),timetableNode('small','DETECTADO','timetable-current-badge'));
      button.append(head,timetableNode('span',currentRoute(vehicle),'timetable-result-route'));
      const detail=[vehicle.line,vehicle.next_station?`Próxima: ${vehicle.next_station}`:'',
        Number.isInteger(vehicle.delay_minutes)?`Demora publicada: ${timetableDelayLabel(vehicle.delay_minutes)}`:''].filter(Boolean).join(' · ');
      if(detail)button.append(timetableNode('span',detail,'timetable-result-time'));
      const matchLabel=live.matches.has(vehicle.id)?'Paradas programadas disponibles':!state.index && state.timetableStatus==='loading'?'Cargando horarios…':
        !state.index && state.timetableStatus==='error'?'Horarios no disponibles':'Sin itinerario inequívoco asociado';
      button.append(timetableNode('span',matchLabel,'timetable-current-match'));
      button.addEventListener('click',()=>selectCurrent(vehicle.id));container.append(button);
    }
    const more=timetableElement('timetableCurrentMore');more.hidden=live.status!=='ready' || live.limit>=live.filtered.length;
    more.textContent=`Mostrar más (${Math.max(0,live.filtered.length-live.limit)} restantes)`;
  }
  function renderCurrentMap() {
    const live=state.current;currentLayer.clearLayers();
    const enabled=timetableElement('timetableCurrentMap').checked;
    if(!enabled)return;
    const vehicles=live.filtered.slice(0,800);
    const selectedVehicle=live.vehicles.find(v=>v.id===live.selectedId);
    if(selectedVehicle && !vehicles.some(v=>v.id===selectedVehicle.id))vehicles.push(selectedVehicle);
    for(const vehicle of vehicles) {
      const selected=vehicle.id===live.selectedId,commuter=vehicle.time_basis==='feed';
      const following=Boolean(live.selectedId);
      if(selected && state.focus.active)continue;
      const marker=selected
        ? L.marker([vehicle.latitude,vehicle.longitude],{
            icon:selectedTrainIcon(),keyboard:true,zIndexOffset:900,
            title:`${currentName(vehicle)} · tren detectado seleccionado`,
            alt:'Tren detectado seleccionado',
          }).addTo(currentLayer)
        : L.circleMarker([vehicle.latitude,vehicle.longitude],{
            radius:following?3:4,weight:1,
            color:'#d7e4ea',
            fillColor:commuter?'#338d82':'#367eb7',
            fillOpacity:following?0.28:0.9,
            opacity:following?0.35:0.9,
          }).addTo(currentLayer);
      if(selected){marker.__vialabSelectedTrain=true;marker.setZIndexOffset?.(900);}
      const tooltip=timetableNode('div');
      tooltip.append(timetableNode('strong',currentName(vehicle)),timetableNode('span',` · ${currentRoute(vehicle)}`));
      tooltip.append(timetableNode('small',commuter?' · hora GPS individual no verificada':' · posición con hora individual publicada'));
      marker.bindTooltip(tooltip);marker.on('click',()=>selectCurrent(vehicle.id));
    }
  }
  function updateCurrentStatus(summary=null) {
    const live=state.current,status=timetableElement('timetableCurrentStatus');
    if(!summary && live.payload)summary=summarizeLive(live.payload,Date.now()/1000);
    if(live.status==='paused'){status.textContent='Consulta pausada mientras esta vista o pestaña está oculta.';return;}
    if(live.status==='loading'){status.textContent='Consultando la flota actual de RadarDeTrenes…';return;}
    if(live.status==='rate'){status.textContent='SIN DATOS RECIENTES · el proveedor limita las consultas; se respetará su tiempo de espera.';return;}
    if(live.status!=='ready'){status.textContent='SIN DATOS RECIENTES · la fuente no está disponible o la instantánea está desactualizada.';return;}
    const observed=summary?.cercanias?.feed_time_fallback ?? live.vehicles.filter(v=>v.time_basis==='feed').length;
    const times=[summary?.cercanias?.header_timestamp,summary?.larga?.header_timestamp].filter(Number.isFinite);
    const last=times.length ? timetableLiveClock.format(new Date(Math.min(...times)*1000)) : '—';
    status.textContent=`RadarDeTrenes · Renfe / ADIF · instantánea ${last} Madrid · cobertura parcial · ${observed} sin hora GPS individual verificada${live.filtered.length>800?' · mapa limitado a 800 puntos':''}.`;
  }
  function updateCurrentFromPayload() {
    const live=state.current,summary=live.payload ? summarizeLive(live.payload,Date.now()/1000) : null;
    live.status=summary?.usable?'ready':'stale';
    live.vehicles=summary?.usable ? summary.vehicles : [];
    live.matches=state.index ? matchLiveJourneys(state.index,live.vehicles,Date.now()) : new Map();
    const selectedVehicle=live.vehicles.find(v=>v.id===live.selectedId);
    let releasedSelection=false;
    // A train id can be reused for another run. Never attach that new point to
    // an old selected itinerary if its route or unique service date changes.
    if(selectedVehicle && (currentIdentity(selectedVehicle)!==live.selectedSignature ||
       (live.selectedKey && live.matches.get(live.selectedId)?.key!==live.selectedKey))) {
      live.selectedId=null;live.selectedKey=null;live.selectedSignature='';live.pendingMatch=false;releasedSelection=true;
      if(!state.selected){
        drawUnmatchedCurrent(null);
        timetableElement('timetableJourneyMeta').textContent='Ya no se puede verificar que sea la misma circulación.';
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
    live.selectedId=id;live.selectedKey=null;live.selectedSignature=currentIdentity(vehicle);live.pendingMatch=!state.index && state.timetableStatus==='loading';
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
    for(const id of ['timetableLineFocus','timetableMapFocus','timetableJourneyFocus']) {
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
  function rebuildFocusPath() {
    const points=currentFocusPoints();
    state.focus.path=buildFocusTrackPath(points,spainNetwork?.features || [],{kind:currentFocusKind()});
    return state.focus.path;
  }
  function focusFollowedVehicles() {
    const selected=selectedLiveVehicle();
    if(selected)return [selected];
    const line=selectedLine();
    if(!line || state.current.status!=='ready')return [];
    return state.current.vehicles.filter(vehicle=>vehicleOnTimetableLine(vehicle,line,state.current.matches.get(vehicle.id)));
  }
  function renderFocusPanel() {
    const stops=currentFocusStops(),now=Date.now(),vehicle=selectedLiveVehicle();
    const progress=state.selected?estimateFocusProgress(stops,now):null;
    const summary=focusNextStopSummary({stops,progress,vehicle,now});
    const next=timetableElement('timetableFocusNext');
    if(next)next.textContent=summary.label;
    const path=state.focus.path || rebuildFocusPath();
    const located=locateFocusTrain({path,stops,progress,vehicle});
    const basis=timetableElement('timetableFocusBasis');
    if(basis)basis.textContent=`${located.sourceLabel} Trazado: ${focusPathSourceLabel(path)}.`;
    const list=timetableElement('timetableFocusStops');
    if(list) {
      list.replaceChildren();
      if(!stops.length)list.append(timetableNode('p','No hay paradas publicadas para esta selección.','timetable-empty'));
      stops.forEach((stop,index)=>{
        const button=timetableNode('button',undefined,'timetable-focus-stop');button.type='button';
        button.classList.toggle('is-next',summary.index===index);
        const arrival=Number.isFinite(stop.arrival)?`${formatTimetableTime(stop.arrival)} · ${stop.arrivalBasis}`
          : state.selected ? 'sin hora asociada'
          : state.current.selectedId ? 'extremo publicado'
          : 'según recorrido de la línea';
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
          segment.append(bar,timetableNode('span',`${segmentLabel} · ${focusSegmentBasis(stop,following)}`));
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
        trains.append(timetableNode('p','Trenes detectados de esta línea. Pulsa uno para seguirlo.','timetable-focus-basis'));
        for(const item of rows.slice(0,12)) {
          const button=timetableNode('button',`${currentName(item)} · ${currentRoute(item)}`,'timetable-focus-train');button.type='button';
          button.addEventListener('click',()=>selectCurrent(item.id));
          trains.append(button);
        }
      }
    }
    const refresh=timetableElement('timetableFocusRefresh');
    if(refresh)refresh.disabled=Boolean(state.poll) || state.current.busy || Date.now()<state.retryAfter;
  }
  function drawFocusLayer({fit=false}={}) {
    focusLayer.clearLayers();
    if(!state.focus.active)return;
    const path=rebuildFocusPath();
    if(path.points.length>1) {
      L.polyline(path.points,{pane:'timetable-route',renderer:routeRenderer,color:routeStroke(),weight:6,opacity:.95,
        className:selectedLineClass(),interactive:false,lineCap:'round',lineJoin:'round'}).addTo(focusLayer);
    }
    const stops=currentFocusStops(),progress=state.selected?estimateFocusProgress(stops,Date.now()):null;
    const vehicles=focusFollowedVehicles();
    if(vehicles.length) {
      for(const vehicle of vehicles) {
        const located=locateFocusTrain({path,stops,progress:vehicle.id===state.current.selectedId?progress:null,vehicle});
        if(!located.point)continue;
        const marker=L.marker(located.point,{icon:selectedTrainIcon(),keyboard:true,zIndexOffset:950,
          title:`${currentName(vehicle)} · ${located.sourceLabel}`,alt:'Tren seguido en modo foco'}).addTo(focusLayer);
        marker.bindTooltip(located.sourceLabel);
      }
    } else if(state.selected) {
      const located=locateFocusTrain({path,stops,progress,vehicle:null});
      if(located.point) {
        const marker=L.marker(located.point,{icon:selectedTrainIcon({estimated:true}),keyboard:true,zIndexOffset:950,
          title:located.sourceLabel,alt:'Posición estimada del viaje seleccionado'}).addTo(focusLayer);
        marker.bindTooltip(located.sourceLabel);
      }
    }
    if(fit) {
      const focusPoints=vehicles.map(vehicle=>[vehicle.latitude,vehicle.longitude]).filter(point=>point.every(Number.isFinite));
      const boundsPoints=path.points.length?path.points:focusPoints;
      scheduleTimetableMapRefresh(()=>{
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
    drawFocusLayer({fit:false});
  }
  function setFocusCollapsed(collapsed) {
    state.focus.collapsed=Boolean(collapsed);
    timetableLayout?.classList.toggle('is-focus-collapsed',state.focus.collapsed);
    const toggle=timetableElement('timetableFocusToggle');
    if(toggle) {
      toggle.setAttribute('aria-expanded',String(!state.focus.collapsed));
      toggle.textContent=state.focus.collapsed?'Ver paradas':'Ocultar paradas';
    }
  }
  function enterFocusMode() {
    if(!focusAvailable() || state.focus.active)return;
    state.focus.active=true;
    state.focus.restore=document.activeElement;
    document.body.classList.add('is-timetable-focus');
    timetableLayout?.classList.add('is-focus');
    const overlay=timetableElement('timetableFocus');if(overlay)overlay.hidden=false;
    setFocusCollapsed(window.matchMedia?.('(max-width:650px)').matches);
    if(window.matchMedia?.('(max-width:650px)').matches)setTimetableTab('map');
    updateFocusButtons();
    refreshFocusView({fit:true});
    clearInterval(state.focus.ticker);
    state.focus.ticker=setInterval(tickFocusView,1000);
    timetableElement('timetableFocusExit')?.focus();
  }
  function exitFocusMode() {
    if(!state.focus.active)return;
    state.focus.active=false;
    clearInterval(state.focus.ticker);state.focus.ticker=null;
    focusLayer.clearLayers();
    document.body.classList.remove('is-timetable-focus');
    timetableLayout?.classList.remove('is-focus','is-focus-collapsed');
    const overlay=timetableElement('timetableFocus');if(overlay)overlay.hidden=true;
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
  for(const id of ['timetableLineFocus','timetableMapFocus','timetableJourneyFocus'])timetableElement(id)?.addEventListener('click',enterFocusMode);
  timetableElement('timetableFocusExit')?.addEventListener('click',exitFocusMode);
  timetableElement('timetableFocusToggle')?.addEventListener('click',()=>setFocusCollapsed(!state.focus.collapsed));
  timetableElement('timetableFocusRefresh')?.addEventListener('click',()=>{
    if(state.selected){refreshBoards();refreshCurrentFleet({force:true});}
    else {if(lineCanPoll())refreshLineBoard({force:true});refreshCurrentFleet({force:true});}
  });
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape' && state.focus.active){event.preventDefault();exitFocusMode();}
  });
  updateFocusButtons();
  timetableElement('timetableCurrentSearch').addEventListener('input',()=>{state.current.limit=8;renderCurrentList();renderCurrentMap();updateCurrentStatus();});
  timetableElement('timetableCurrentType').addEventListener('change',()=>{state.current.limit=8;renderCurrentList();renderCurrentMap();updateCurrentStatus();});
  timetableElement('timetableCurrentMap').addEventListener('change',renderCurrentMap);
  timetableElement('timetableCurrentMore').addEventListener('click',()=>{state.current.limit+=8;renderCurrentList();});
  timetableElement('timetableLineKind').addEventListener('change',()=>{state.line.kind=timetableElement('timetableLineKind').value;state.line.selectedId='';state.line.stationCode='';state.line.board=null;state.line.status='idle';state.line.checkedAt=null;stopLinePolling();if(state.selected||state.current.selectedId)resetSelection();renderLinePanel();scheduleTimetableMapRefresh();});
  timetableElement('timetableLineSearch').addEventListener('input',()=>{state.line.query=timetableElement('timetableLineSearch').value;renderLinePanel();});
  timetableElement('timetableLineSelect').addEventListener('change',()=>chooseLine(timetableElement('timetableLineSelect').value));
  timetableElement('timetableLineStation').addEventListener('change',()=>{state.line.stationCode=timetableElement('timetableLineStation').value;state.line.board=null;state.line.status='idle';state.line.checkedAt=null;stopLinePolling();renderLineBoard();if(lineCanPoll())refreshLineBoard();});
  timetableElement('timetableRange').addEventListener('input',()=>{state.limit=12;updateResults();});
  timetableElement('timetableSearch').addEventListener('input',()=>{state.limit=12;updateResults();});
  for(const id of ['timetableAV','timetableCommuter'])timetableElement(id).addEventListener('change',()=>{state.limit=12;updateResults();});
  timetableElement('timetableMore').addEventListener('click',()=>{state.limit+=12;renderList();});
  timetableElement('timetableBoardRefresh').addEventListener('click',()=>{refreshBoards();refreshCurrentFleet({force:true});});
  timetableElement('timetableLineRefresh').addEventListener('click',()=>refreshLineBoard({force:true}));
  function advanceWindow() {
    const range=timetableElement('timetableRange'),wasNow=Number(range.value)>=1439,previous=state.windowEnd-TIMETABLE_WINDOW_MS+Number(range.value)*60000;
    state.windowEnd=Date.now();
    range.value=String(wasNow?1440:Math.max(0,Math.min(1440,Math.round((previous-(state.windowEnd-TIMETABLE_WINDOW_MS))/60000))));
    updateResults({preserveSelection:true});
  }
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){pauseAuto();stopCurrentPolling();stopLinePolling();}
    else if(state.active){advanceWindow();refreshCurrentFleet();if(state.selected)refreshBoards();showLineBoard();}
  });
  for(const button of document.querySelectorAll('[data-timetable-offset]'))button.addEventListener('click',()=>{
    state.windowEnd=Date.now();timetableElement('timetableRange').value=String(1440-Number(button.dataset.timetableOffset)*60);
    state.limit=12;updateResults();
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
      if(!payload){const response=await fetch(TIMETABLE_URL,{signal:controller.signal});if(!response.ok)throw new Error(`HTTP ${response.status}`);payload=await response.json();}
      state.index=indexTimetable(payload);state.timetableStatus='ready';
      const [av,cer]=payload.sources;
      const captured=Date.parse(payload.generated_at);
      const date=Number.isFinite(captured)?formatTimetableTime(captured):'desconocida';
      state.statusBase=`Instantánea ${date} · Días de servicio incluidos: AV/LD/MD ${timetableDateLabel(av.included_from)}–${timetableDateLabel(av.included_until)}; Cercanías ${timetableDateLabel(cer.included_from)}–${timetableDateLabel(cer.included_until)}. Puede haber horarios incompletos o cambios.`;
      timetableElement('timetableRange').disabled=false;timetableElement('timetableSearch').disabled=false;
      state.line.groups=buildTimetableLines(state.index);
      updateResults({preserveSelection:true});
      renderLinePanel();
      if(state.current.payload)updateCurrentFromPayload();
    } catch(error) {
      state.timetableStatus='error';state.current.pendingMatch=false;
      const reason=controller.signal.aborted?'tiempo de espera agotado':error.message;
      timetableElement('timetableDatasetStatus').textContent=`No se pudieron cargar los horarios: ${reason}.`;
      timetableElement('timetableCount').textContent='—';
      timetableElement('timetableResults').replaceChildren(timetableNode('p','No hay una instantánea de horarios disponible.','timetable-empty'));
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
    if(state.selected || state.current.selectedId || state.line.selectedId)redrawSelectedRoute();
  }).catch(()=>{});
  window.addEventListener('vialab:themechange',()=>{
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
