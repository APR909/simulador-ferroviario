import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest, resetWorkerState } from '../workers/live-proxy/src/index.js';
import { parseRtPositions, parseRtUpdates, rtClockCorrection, RT_FEEDS } from '../workers/live-proxy/src/renfe-rt.js';
import { createRenfeRtSource, renfeRtSnapshot, renfeRtUpdates, renfeRtBoard } from '../src/renfe-rt.js';
import { createLiveSource, RADAR_BROWSER_URL } from '../src/live-source.js';
import { createBoardSource, indexTimetable, matchBoardEvent } from '../src/timetable.js';
import { matchLiveJourneys } from '../src/live-journeys.js';
import { shouldUseLocalApi, shouldUseLiveProxy } from '../src/host.js';

const START=Date.parse('2026-12-29T00:00:00+01:00')/1000, NOW=START+12*3600+300;
const stops=[['51003','Sevilla',37.39,-5.97],['51100','San Bernardo',37.37,-5.97],['51405','Cádiz',36.52,-6.28]];
const visits=[0,43200,43200,1,44100,44160,2,46800,46800];
const index=indexTimetable({schema:1,timezone:'Europe/Madrid',start_date:'2026-12-29',days:2,sources:[{id:'av'},{id:'cer'}],stops,
  trips:[[0,'01307','AVE','3',visits],[0,'01307','AVE','1',[0,43200,43200,1,44100,44100]],[1,'23502','C1','3',visits]]});
const LD='0130712026-12-28', CC='3062M23502C1';
const vp=(id,trip,lat=37.38,stop='51100',status='IN_TRANSIT_TO')=>({id:'VP_'+trip,vehicle:{trip:{tripId:trip},position:{latitude:lat,longitude:-5.97},currentStatus:status,stopId:stop,vehicle:{id,label:id}}});
const tu=(trip,time,extra={})=>({tripUpdate:{trip:{tripId:trip,startDate:'20261229',startTime:'12:00:00',scheduleRelationship:'SCHEDULED',...extra},stopTimeUpdate:[{stopId:'51100',arrival:{time:String(time)}}]}});
const feed=(entity,ts=NOW)=>({header:{timestamp:String(ts)},entity});
const upstream={
  [RT_FEEDS.cercanias.positions]:feed([vp('23502',CC,37.39,'51003','STOPPED_AT')]),
  [RT_FEEDS.cercanias.updates]:feed([tu(CC,START+44100+420)]),
  [RT_FEEDS.larga_distancia.positions]:feed([vp('01307',LD),vp('01307','0130722026-12-28')],NOW-3600),
  [RT_FEEDS.larga_distancia.updates]:feed([tu(LD,START+44100-5400)]),
};
const fetchImpl=async url=>new Response(JSON.stringify(upstream[url]),{headers:{'last-modified':new Date(NOW*1000).toUTCString()}});
const call=(path,options={},origin='https://vialab.pages.dev')=>handleRequest(new Request('https://w.test'+path,{headers:{Origin:origin}}),{}, {fetchImpl,clock:()=>NOW,...options});

test('el Worker sirve posiciones y retrasos oficiales y corrige el reloj AV/LD/MD',async()=>{
  resetWorkerState();
  const response=await call('/api/renfe-rt'),body=await response.json();
  assert.equal(response.headers.get('Access-Control-Allow-Origin'),'https://vialab.pages.dev');
  assert.equal(body.attribution,'Origen de los datos: Renfe Operadora');
  const ld=body.feeds.larga_distancia.positions;
  assert.deepEqual([ld.status,ld.stale,ld.header_timestamp,ld.clock_correction,ld.rows.length],['fresh',false,NOW,3600,1]);
  assert.equal(ld.rows[0][1].length,2);
  assert.equal((await (await call('/api/renfe/posiciones')).json()).feeds.cercanias.updates,undefined);
  assert.equal((await (await call('/api/renfe/retrasos')).json()).feeds.cercanias.positions,undefined);
  const preview=await call('/health',{},'https://abc.vialab.pages.dev');
  assert.equal(preview.headers.get('Access-Control-Allow-Origin'),'https://abc.vialab.pages.dev');
  assert.equal((await call('/health',{},'https://evil.pages.dev')).headers.get('Access-Control-Allow-Origin'),null);
});

test('solo se corrige el reloj si Last-Modified confirma el desfase de Madrid',()=>{
  assert.equal(rtClockCorrection(NOW-3600,NOW),3600);
  assert.equal(rtClockCorrection(NOW,NOW),0);
  assert.equal(rtClockCorrection(NOW-1800,NOW),0);
  assert.equal(rtClockCorrection(NOW-3600,NaN),0);
  const summer=Date.parse('2026-07-01T10:00:00Z')/1000;
  assert.equal(rtClockCorrection(summer-7200,summer),7200);
});

test('si Renfe falla, el Worker devuelve el último dato marcado como stale',async()=>{
  resetWorkerState();
  let calls=0;
  await call('/api/renfe-rt',{fetchImpl:(...a)=>{calls++;return fetchImpl(...a);}});
  await call('/api/renfe-rt',{fetchImpl:(...a)=>{calls++;return fetchImpl(...a);},clock:()=>NOW+5});
  assert.equal(calls,4);
  const down=async()=>new Response('x',{status:503});
  const body=await (await call('/api/renfe-rt',{fetchImpl:down,clock:()=>NOW+20})).json();
  const section=body.feeds.cercanias.positions;
  assert.deepEqual([section.status,section.stale,section.rows.length],['stale',true,1]);
  assert.equal(renfeRtSnapshot(body,index,NOW+20).feeds.cercanias.status,'partial');
  assert.equal(renfeRtSnapshot(body,index,NOW+200).feeds.cercanias.status,'stale');
  const late=await (await call('/api/renfe-rt',{fetchImpl:down,clock:()=>NOW+1000})).json();
  assert.equal(late.feeds.cercanias.positions.status,'error');
});

test('las posiciones contradictorias se descartan',()=>{
  const parsed=parseRtPositions(feed([vp('1',LD,37),vp('1',LD,38)]));
  assert.deepEqual([parsed.rows.length,parsed.ambiguous],[0,1]);
  assert.throws(()=>parseRtUpdates({}));
});

test('la flota oficial se cruza con el horario estático',async()=>{
  resetWorkerState();
  const snap=renfeRtSnapshot(await (await call('/api/renfe-rt')).json(),index,NOW);
  const ld=snap.feeds.larga_distancia.vehicles[0],cc=snap.feeds.cercanias.vehicles[0];
  assert.deepEqual([ld.label,ld.service_name,ld.origin,ld.destination,ld.next_station,ld.delay_minutes],['01307','AVE','Sevilla','Cádiz','San Bernardo',null]);
  assert.deepEqual([cc.label,cc.line,cc.next_station,cc.delay_minutes,cc.type],['23502','C1','San Bernardo',7,'commuter']);
  assert.equal(snap.service_catalog.status,'available');
  assert.equal(matchLiveJourneys(index,[ld,cc],NOW*1000).size,2);
});

test('el tablón propaga el retraso y respeta cancelaciones',()=>{
  const section=rows=>({...parseRtUpdates(feed(rows)),status:'fresh'});
  const updates=[renfeRtUpdates(index,0,section([tu(LD,0,{scheduleRelationship:'CANCELED'})])),renfeRtUpdates(index,1,section([tu(CC,START+44100+420)]))];
  const board=renfeRtBoard(index,'51405',updates,NOW*1000);
  const journey={pattern:index.patterns[2],serviceStart:START*1000};
  assert.equal(matchBoardEvent(board,journey,2,'arrivals',NOW*1000).delayMinutes,7);
  assert.equal(board.arrivals.find(r=>r.trainCode==='01307').circulationState,'CANCELED');
});

test('RadarDeTrenes solo se consulta cuando la fuente oficial no responde',async()=>{
  resetWorkerState();
  const body=await (await call('/api/renfe-rt')).json();
  const make=payload=>createRenfeRtSource({url:()=>'https://w.test/api/renfe-rt',clock:()=>NOW,loadIndex:async()=>index,
    fetchImpl:async()=>payload ? Response.json(payload) : new Response('',{status:404})});
  let radar=0;
  const iso=new Date(NOW*1000).toISOString();
  const radarFetch=async url=>{radar++;return url===RADAR_BROWSER_URL
    ? Response.json({updatedAt:iso,count:1,trains:[{id:'x',trainCode:'1',type:'long_distance',latitude:40,longitude:-3,timestamp:iso}]})
    : Response.json({updatedAt:NOW*1000,arrivals:[],departures:[]});};
  const live=official=>createLiveSource({fetchImpl:radarFetch,clock:()=>NOW,official}).get('espana',{forceRadar:true});
  assert.equal((await live(make(body))).feeds.larga_distancia.source_provider,'renfe');
  assert.equal((await createBoardSource({fetchImpl:radarFetch,official:make(body)}).get('51100')).source,'renfe');
  assert.equal(radar,0);
  const half=structuredClone(body);half.feeds.larga_distancia.positions={status:'error',rows:[]};
  const mixed=await live(make(half));
  assert.deepEqual([mixed.feeds.larga_distancia.source_provider,mixed.feeds.cercanias.source_provider],['radar','renfe']);
  assert.equal((await live(make(null))).feeds.larga_distancia.source_provider,'radar');
  await createBoardSource({fetchImpl:radarFetch,official:make(null)}).get('51100');
  assert.equal(radar,3);
});

test('Cloudflare Pages se trata como alojamiento estático',()=>{
  const options={hostname:'vialab.pages.dev',protocol:'https:',staticHost:false,proxy:'https://w.test'};
  assert.equal(shouldUseLocalApi(options),false);
  assert.equal(shouldUseLiveProxy(options),true);
});
