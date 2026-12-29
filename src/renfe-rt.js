// Official Renfe GTFS-RT through the Vía Lab Worker, joined in the browser
// with the static GTFS timetable the site already publishes.
import { LIVE_POLL_MS, recentTimestamp } from './realtime.js?v=12';
import { liveApiUrl, shouldUseLiveProxy } from './host.js?v=50';
import { TIMETABLE_URL, TIMETABLE_BOARD_MAX_AGE_MS, gtfsServiceStart, indexTimetable, madridCalendarDate } from './timetable.js?v=50';

const RENFE_RT_DAY_MS=86400000;
const RENFE_RT_FRESH_SECONDS=90;
const RENFE_RT_ATTRIBUTION='Origen de los datos: Renfe Operadora';
const RENFE_RT_FEEDS=[['larga_distancia',0,'long_distance','AV / Larga y Media Distancia'],['cercanias',1,'commuter','Cercanías']];
const renfeRtLookups=new WeakMap();
let renfeRtIndexPromise=null;

function renfeRtCode(value) {
  const raw=typeof value==='string' ? value.trim() : '';
  return /^\d{1,12}$/.test(raw) ? raw.replace(/^0+(?=d)/,'') : '';
}
function renfeRtInSpain(lat,lon) {
  return (lat>=35 && lat<=44.4 && lon>=-9.8 && lon<=4.6) || (lat>=27.4 && lat<=29.8 && lon>=-18.5 && lon<=-13);
}
/** Renfe encodes the train number in the trip id. */
export function renfeRtTrip(feed,tripId) {
  const m=typeof tripId==='string' && (feed===0 ? tripId.match(/^(\d{5})\d/) : tripId.match(/^\d{4}[A-Z](\d{5})(.+)$/));
  return m ? {code:m[1],line:m[2] || ''} : null;
}
function renfeRtSeconds(value) {
  const m=typeof value==='string' && value.match(/^(\d{1,2}):(\d{2}):(\d{2})$/);
  return m ? Number(m[1])*3600+Number(m[2])*60+Number(m[3]) : null;
}
function renfeRtLookup(index) {
  let lookup=renfeRtLookups.get(index);
  if(lookup)return lookup;
  lookup={trips:new Map(),stops:new Map(),byStop:new Map()};
  for(const pattern of index.patterns) {
    const key=`${pattern.feed}|${renfeRtCode(pattern.code)}`;
    if(!lookup.trips.has(key))lookup.trips.set(key,[]);
    lookup.trips.get(key).push(pattern);
    pattern.visits.forEach((visit,i)=>{
      const code=renfeRtCode(visit.station.code);
      if(!code)return;
      lookup.stops.set(code,visit.station.name);
      if(!lookup.byStop.has(code))lookup.byStop.set(code,[]);
      lookup.byStop.get(code).push([pattern,i]);
    });
  }
  renfeRtLookups.set(index,lookup);
  return lookup;
}
function renfeRtDay(index,dayIndex) {
  if(!Number.isInteger(dayIndex) || dayIndex<0 || dayIndex>=index.days)return null;
  if(!index.serviceStarts.has(dayIndex))index.serviceStarts.set(dayIndex,gtfsServiceStart(new Date(index.first+dayIndex*RENFE_RT_DAY_MS).toISOString().slice(0,10)));
  const start=index.serviceStarts.get(dayIndex);
  return Number.isFinite(start) ? {dayIndex,start,bit:1n<<BigInt(dayIndex)} : null;
}
function renfeRtDays(index,now) {
  const today=Math.floor((Date.parse(`${madridCalendarDate(now)}T00:00:00Z`)-index.first)/RENFE_RT_DAY_MS);
  return [today-2,today-1,today,today+1].map(d=>renfeRtDay(index,d)).filter(Boolean);
}
function renfeRtRun(pattern,day) {
  return {pattern,day,key:`${pattern.id}:${day.dayIndex}`,departure:day.start+pattern.visits[0].departure*1000,
    arrival:day.start+pattern.visits.at(-1).arrival*1000};
}
function renfeRtVisit(pattern,code) {
  const found=[];
  pattern.visits.forEach((visit,i)=>{if(renfeRtCode(visit.station.code)===code)found.push(i);});
  if(found.length===1)return found[0];
  // Circular lines start and end at the same station.
  return found.length===2 && found[0]===0 && found[1]===pattern.visits.length-1 ? found : -1;
}
function renfeRtStopIndex(run,code,time) {
  const found=renfeRtVisit(run.pattern,code);
  if(!Array.isArray(found))return found;
  if(!Number.isFinite(time))return -1;
  return Math.abs(time-run.departure)<=Math.abs(time-run.arrival) ? found[0] : found[1];
}
/** Renfe publishes several variants of one train; keep the most complete one. */
function renfeRtPick(runs) {
  return runs.slice().sort((a,b)=>b.pattern.visits.length-a.pattern.visits.length ||
    (b.arrival-b.departure)-(a.arrival-a.departure) || a.pattern.id-b.pattern.id)[0] || null;
}
function renfeRtDelayAt(run,stop,stopIndex) {
  if(Number.isFinite(stop[2]))return stop[2];
  if(!Number.isFinite(stop[1]))return null;
  const visit=run.pattern.visits[stopIndex];
  return stop[1]-(run.day.start/1000+visit.arrival);
}
function renfeRtResolve(index,feed,row) {
  const [tripId,date,time,canceled,tripDelay,stops]=row;
  const trip=renfeRtTrip(feed,tripId),m=typeof date==='string' && date.match(/^(\d{4})(\d{2})(\d{2})$/);
  if(!trip || !m)return null;
  const day=renfeRtDay(index,Math.round((Date.UTC(+m[1],m[2]-1,+m[3])-index.first)/RENFE_RT_DAY_MS));
  if(!day)return null;
  const start=renfeRtSeconds(time);
  const list=(Array.isArray(stops) ? stops : []).filter(s=>Array.isArray(s));
  const timed=list.filter(s=>!s[3] && (Number.isFinite(s[1]) || Number.isFinite(s[2])));
  let runs=(renfeRtLookup(index).trips.get(`${feed}|${renfeRtCode(trip.code)}`) || [])
    .filter(p=>(p.mask&day.bit) && (start===null || p.visits[0].departure===start)).map(p=>renfeRtRun(p,day));
  if(timed.length)runs=runs.filter(run=>renfeRtStopIndex(run,renfeRtCode(timed[0][0]),timed[0][1]*1000)>=0);
  const run=renfeRtPick(runs);
  if(!run)return null;
  const events=[];
  for(const stop of timed) {
    const code=renfeRtCode(stop[0]),at=stop[1]*1000,i=renfeRtStopIndex(run,code,at);
    if(i<0)continue;
    const delay=renfeRtDelayAt(run,stop,i);
    if(!Number.isFinite(delay))continue;
    // Variants that disagree on the planned time make the delay ambiguous.
    if(runs.some(other=>{const j=renfeRtStopIndex(other,code,at);return j>=0 && renfeRtDelayAt(other,stop,j)!==delay;}))continue;
    events.push({index:i,delay,explicit:Number.isFinite(stop[2])});
  }
  events.sort((a,b)=>a.index-b.index);
  return {...run,tripId,all:runs,canceled:Boolean(canceled),tripDelay:Number.isFinite(tripDelay) ? tripDelay : null,events,
    nextStop:timed.length ? renfeRtCode(timed[0][0]) : '',skipped:new Set(list.filter(s=>s[3]).map(s=>renfeRtCode(s[0])))};
}
function renfeRtMinutes(seconds) {
  const minutes=Math.round(seconds/60);
  return Number.isFinite(minutes) && Math.abs(minutes)<=720 ? minutes+0 : null;
}
/** Resolve one trip-updates section. Absolute times are trusted only when most
 * of the feed yields plausible delays (the AV/LD/MD feed currently does not). */
export function renfeRtUpdates(index,feed,section) {
  const result={byTrip:new Map(),byRun:new Map(),timestamp:section?.header_timestamp};
  if(!index || !Array.isArray(section?.rows))return result;
  const resolved=section.rows.filter(Array.isArray).map(row=>renfeRtResolve(index,feed,row)).filter(Boolean);
  const derived=resolved.flatMap(r=>r.events.filter(e=>!e.explicit));
  const plausible=derived.filter(e=>e.delay>=-600 && e.delay<=7200).length;
  const trusted=plausible*2>derived.length;
  for(const r of resolved) {
    r.events=r.events.filter(e=>(e.explicit || trusted) && renfeRtMinutes(e.delay)!==null);
    r.delay=r.events.length ? renfeRtMinutes(r.events[0].delay) : renfeRtMinutes(r.tripDelay ?? NaN);
    result.byTrip.set(r.tripId,r);
    for(const run of r.all) {
      const same=run.key===r.key;
      result.byRun.set(run.key,same ? r : {...r,...run,events:r.events.map(e=>({...e,index:renfeRtStopIndex(run,renfeRtCode(r.pattern.visits[e.index].station.code),r.day.start+r.pattern.visits[e.index].arrival*1000)})).filter(e=>e.index>=0)});
    }
  }
  return result;
}
function renfeRtUsable(section,now,maxAge=RENFE_RT_FRESH_SECONDS) {
  return Boolean(section && ['fresh','stale'].includes(section.status) && Array.isArray(section.rows) && recentTimestamp(section.header_timestamp,now,maxAge));
}
function renfeRtFindRun(index,feed,code,stop,now) {
  const days=renfeRtDays(index,now),runs=[];
  for(const pattern of renfeRtLookup(index).trips.get(`${feed}|${renfeRtCode(code)}`) || [])for(const day of days) {
    if(!(pattern.mask&day.bit))continue;
    const run=renfeRtRun(pattern,day);
    if(run.departure<=now+2*3600000 && run.arrival>=now-6*3600000)runs.push(run);
  }
  if(new Set(runs.map(r=>r.day.dayIndex)).size>1)return null;
  const withStop=runs.filter(r=>renfeRtVisit(r.pattern,stop)!==-1);
  return renfeRtPick(withStop.length ? withStop : runs);
}
function renfeRtNext(feed,run,update,status,stop) {
  if(feed===1 && update?.nextStop)return update.nextStop;
  if(!run || !stop)return feed===0 && status!=='STOPPED_AT' ? stop : '';
  const visits=run.pattern.visits;
  let i=renfeRtVisit(run.pattern,stop);
  if(Array.isArray(i))i=i[0];
  if(i<0)return '';
  // In the Cercanías feed stopId is the stop just served, whatever the status.
  if(feed===1 || status==='STOPPED_AT')i++;
  return visits[i] ? renfeRtCode(visits[i].station.code) : '';
}

/** Same snapshot shape as servidor.py /api/trenes. */
export function renfeRtSnapshot(payload,index,now) {
  const feeds={};
  for(const [key,feed,type,label] of RENFE_RT_FEEDS) {
    const source=payload?.feeds?.[key],section=source?.positions;
    const base={label,dataset:source?.dataset || 'https://data.renfe.com/',source_provider:'renfe',access_mode:'worker',
      fetched_at:section?.fetched_at ?? payload?.generated_at,header_timestamp:section?.header_timestamp,attribution:RENFE_RT_ATTRIBUTION};
    if(!section || section.status==='error' || !Array.isArray(section.rows)){feeds[key]={...base,status:'error',count:null,vehicles:[]};continue;}
    if(!renfeRtUsable(section,now)){feeds[key]={...base,status:'stale',count:null,vehicles:[]};continue;}
    const updates=renfeRtUsable(source.updates,now,TIMETABLE_BOARD_MAX_AGE_MS/1000) ? renfeRtUpdates(index,feed,source.updates) : null;
    const lookup=index ? renfeRtLookup(index) : null,vehicles=[];
    let stale=0,waiting=0;
    for(const row of section.rows) {
      if(!Array.isArray(row))continue;
      const [id,tripIds,latitude,longitude,observed,status,stopId,rawLabel]=row;
      if(!id || !Number.isFinite(latitude) || !Number.isFinite(longitude) || !renfeRtInSpain(latitude,longitude))continue;
      const observedAt=Number.isFinite(observed) ? observed : section.header_timestamp;
      if(!recentTimestamp(observedAt,now,RENFE_RT_FRESH_SECONDS)){stale++;continue;}
      const ids=Array.isArray(tripIds) ? tripIds : [],trip=renfeRtTrip(feed,ids[0]);
      const code=trip?.code || String(id),stop=renfeRtCode(stopId);
      const matches=updates ? ids.map(t=>updates.byTrip.get(t)).filter(Boolean) : [];
      const update=matches.find(u=>u.delay!==null) || matches[0] || null;
      const run=update || (index ? renfeRtFindRun(index,feed,code,stop,now*1000) : null);
      const visits=run?.pattern.visits;
      // Cercanías also reports trains parked at origin long before departure.
      if(feed===1 && run && run.departure>now*1000+15*60000 && renfeRtCode(visits[0].station.code)===stop){waiting++;continue;}
      const next=renfeRtNext(feed,run,update,status,stop);
      vehicles.push({id:`renfe:${type}:${id}`,label:code,trip_id:update?.tripId || ids[0] || '',trip_ids:ids,latitude,longitude,
        observed_at:observedAt,time_basis:'feed',fix_source:'feed',renfe_status:status || '',
        // Consecutive official fixes of a moving train may be interpolated visually.
        interpolable:status!=='STOPPED_AT',
        speed_mps:null,speed_kmh:null,bearing:null,snap_state:null,snapped_latitude:null,snapped_longitude:null,track_path:null,track_tail_m:null,
        service_name:feed===1 ? 'Cercanías' : run?.pattern.route || null,product_category:'',
        origin:visits ? visits[0].station.name : '',destination:visits ? visits.at(-1).station.name : '',
        origin_code:visits ? visits[0].station.code : '',destination_code:visits ? visits.at(-1).station.code : '',
        journey_key:run?.key || '',line:feed===1 ? run?.pattern.route || trip?.line || String(rawLabel || '').split('-')[0] : '',
        next_station:lookup?.stops.get(next) || '',delay_minutes:update?.delay ?? null,
        source_provider:'renfe',service_identification:'gtfs',type});
    }
    const ambiguous=Number(section.ambiguous) || 0;
    feeds[key]={...base,status:stale || ambiguous || section.stale ? 'partial' : 'fresh',stale:Boolean(section.stale),
      clock_correction:section.clock_correction || 0,count:vehicles.length,vehicles,excluded_stale:stale,
      excluded_ambiguous:ambiguous,excluded_waiting:waiting,feed_time_fallback:vehicles.length};
  }
  const classified=feeds.larga_distancia.vehicles.filter(v=>v.service_name).length;
  return {scope:'espana',generated_at:now,fresh_seconds:RENFE_RT_FRESH_SECONDS,cache_seconds:LIVE_POLL_MS/1000,source_provider:'renfe',
    service_catalog:{status:index ? 'available' : 'unavailable',matched:classified,fetched_at:payload?.generated_at,
      dataset:'https://data.renfe.com/dataset/horarios-de-alta-velocidad-larga-distancia-y-media-distancia'},
    feeds,coverage:'Posiciones GTFS-RT oficiales de Renfe; no es el total de trenes.'};
}

/** Station board in the shape matchBoardEvent and lineBoardPasses expect. */
export function renfeRtBoard(index,code,updatesByFeed,now) {
  const station=renfeRtCode(code),board={updatedAt:Math.min(...updatesByFeed.filter(Boolean).map(u=>u.timestamp))*1000,arrivals:[],departures:[],source:'renfe'};
  const days=renfeRtDays(index,now);
  for(const [pattern,i] of renfeRtLookup(index).byStop.get(station) || []) {
    const updates=updatesByFeed[pattern.feed],visits=pattern.visits,visit=visits[i];
    for(const day of days) {
      if(!(pattern.mask&day.bit))continue;
      const planned=day.start+visit.arrival*1000;
      if(planned<now-13*3600000 || planned>now+16*3600000)continue;
      const run=updates?.byRun.get(`${pattern.id}:${day.dayIndex}`);
      if(!run && (planned<now-3600000 || planned>now+4*3600000))continue;
      let delay=null;
      if(run) {
        // GTFS-RT propagates a delay to the following stops.
        const event=run.events.filter(e=>e.index<=i).at(-1);
        delay=event ? renfeRtMinutes(event.delay) : !run.events.length ? renfeRtMinutes(run.tripDelay ?? NaN) : null;
      }
      const time=planned+(delay || 0)*60000;
      if(delay===null && (time<now-3600000 || time>now+4*3600000))continue;
      const canceled=run && (run.canceled || run.skipped.has(station));
      const row={trainCode:pattern.code,stationCode:visit.station.code,originCode:visits[0].station.code,destinationCode:visits.at(-1).station.code,
        originName:visits[0].station.name,destinationName:visits.at(-1).station.name,trafficType:pattern.feed ? 'CERCANIAS' : 'AVLDMD',
        product:pattern.feed ? 'Cercanías' : pattern.route,line:pattern.feed ? pattern.route : '',
        delayMinutes:delay ?? 0,timeType:delay===null ? 'SCHEDULED' : 'ESTIMATED',circulationState:canceled ? 'CANCELED' : '',
        timestamp:updates ? updates.timestamp*1000 : board.updatedAt};
      if(i>0)board.arrivals.push({...row,plannedTime:planned});
      if(i<visits.length-1)board.departures.push({...row,plannedTime:day.start+visit.departure*1000});
    }
  }
  // Consumers read at most 500 rows: keep estimates first.
  for(const kind of ['arrivals','departures'])board[kind].sort((a,b)=>(a.timeType==='SCHEDULED')-(b.timeType==='SCHEDULED') || Math.abs(a.plannedTime-now)-Math.abs(b.plannedTime-now));
  return board;
}

/** One shared timetable download for the map and Itinerarios. */
export function loadRenfeRtIndex() {
  if(!renfeRtIndexPromise) {
    renfeRtIndexPromise=(async()=>{
      let data=globalThis.RAIL_TIMETABLE_SAMPLE;
      if(!data) {
        const response=await fetch(TIMETABLE_URL,{signal:AbortSignal.timeout(45000)});
        if(!response.ok)throw new Error(`HTTP ${response.status}`);
        data=await response.json();
      }
      return indexTimetable(data);
    })();
    renfeRtIndexPromise.catch(()=>{renfeRtIndexPromise=null;});
  }
  return renfeRtIndexPromise;
}

export function renfeRtUrl() {
  return shouldUseLiveProxy() ? liveApiUrl('api/renfe-rt') : '';
}

/** Shared 30 s cache of the Worker snapshot; failures are cached too. */
export function createRenfeRtSource({fetchImpl=(...args)=>globalThis.fetch(...args),clock=()=>Date.now()/1000,
  url=renfeRtUrl,loadIndex=loadRenfeRtIndex,indexWaitMs=6000}={}) {
  let cached=null,resolved=null;
  function available() {return Boolean(url());}
  function snapshot(force=false) {
    const now=clock(),age=cached ? now-cached.at : Infinity;
    if(cached && (cached.pending || (!force && age>=0 && age<LIVE_POLL_MS/1000)))return cached.promise;
    const entry={at:now,pending:true};
    entry.promise=(async()=>{
      const response=await fetchImpl(url(),{method:'GET',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw new Error(`Worker HTTP ${response.status}`);
      const payload=await response.json();
      if(!payload?.feeds?.cercanias || !payload.feeds.larga_distancia)throw new Error('Respuesta del Worker no válida.');
      return payload;
    })().finally(()=>{entry.pending=false;});
    cached=entry;
    return entry.promise;
  }
  async function fleet({force=false}={}) {
    // A slow timetable must not hold back positions for long.
    let timer;
    const index=Promise.race([loadIndex().catch(()=>null),new Promise(done=>{timer=setTimeout(()=>done(null),indexWaitMs);})]);
    try {
      const [payload,timetable]=await Promise.all([snapshot(force),index]);
      return renfeRtSnapshot(payload,timetable,clock());
    } finally {clearTimeout(timer);}
  }
  async function board(code,{force=false}={}) {
    const [payload,index]=await Promise.all([snapshot(force),loadIndex()]);
    const now=clock();
    if(resolved?.payload!==payload)resolved={payload,updates:RENFE_RT_FEEDS.map(([key,feed])=>[feed,renfeRtUsable(payload.feeds[key].updates,now,TIMETABLE_BOARD_MAX_AGE_MS/1000) ? renfeRtUpdates(index,feed,payload.feeds[key].updates) : null])};
    const byFeed=[];
    for(const [feed,updates] of resolved.updates)if(updates && recentTimestamp(updates.timestamp,now,TIMETABLE_BOARD_MAX_AGE_MS/1000))byFeed[feed]=updates;
    if(!byFeed.length)throw new Error('Retrasos de Renfe no disponibles.');
    return renfeRtBoard(index,code,byFeed,now*1000);
  }
  return {available,fleet,board};
}
export const sharedRenfeRt=createRenfeRtSource();
