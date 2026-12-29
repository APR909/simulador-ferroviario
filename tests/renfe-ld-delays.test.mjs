import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleRequest, resetWorkerState } from '../workers/live-proxy/src/index.js';
import { parseRtUpdates, RT_FEEDS } from '../workers/live-proxy/src/renfe-rt.js';
import { createRenfeRtSource, renfeRtSnapshot, renfeRtUpdates } from '../src/renfe-rt.js';
import { indexTimetable, matchBoardEvent } from '../src/timetable.js';

const fixture=JSON.parse(readFileSync(new URL('./fixtures/renfe-ld-2026-12-29.json',import.meta.url),'utf8'));
const NOW=Number(fixture.updates.header.timestamp);
const index=indexTimetable(fixture.timetable);

async function workerPayload(updates=fixture.updates) {
  resetWorkerState();
  const empty={header:{timestamp:String(NOW)},entity:[]};
  const upstream={[RT_FEEDS.larga_distancia.updates]:updates,[RT_FEEDS.larga_distancia.positions]:fixture.positions};
  const fetchImpl=async url=>new Response(JSON.stringify(upstream[url] || empty),{headers:{'last-modified':new Date(NOW*1000).toUTCString()}});
  return (await handleRequest(new Request('https://w.test/api/renfe-rt'),{},{fetchImpl,clock:()=>NOW})).json();
}
const shifted=seconds=>{
  const copy=structuredClone(fixture.updates);
  for(const e of copy.entity)e.tripUpdate.stopTimeUpdate[0].arrival.time=String(Number(e.tripUpdate.stopTimeUpdate[0].arrival.time)+seconds);
  return copy;
};
const delays=payload=>renfeRtSnapshot(payload,index,NOW).feeds.larga_distancia.vehicles;

test('sin campo delay, la demora AV/LD/MD se estima con el paso por la última parada',async()=>{
  const vehicles=delays(await workerPayload());
  assert.equal(vehicles.length,Object.keys(fixture.reference).length);
  for(const v of vehicles) {
    assert.ok(Math.abs(v.delay_minutes-fixture.reference[v.label])<=2 && v.delay_minutes!==null,v.label+': '+v.delay_minutes);
    assert.equal(v.delay_estimated,true);
  }
  // Same result if Renfe stops shifting those times by one hour.
  assert.deepEqual(delays(await workerPayload(shifted(3600))).map(v=>v.delay_minutes),vehicles.map(v=>v.delay_minutes));
});

test('el tablón propaga la demora estimada a las paradas siguientes',async()=>{
  const payload=await workerPayload(),feed=payload.feeds.larga_distancia;
  const source=createRenfeRtSource({url:()=>'https://w.test/api/renfe-rt',clock:()=>NOW,loadIndex:async()=>index,fetchImpl:async()=>Response.json(payload)});
  const run=[...renfeRtUpdates(index,0,feed.updates,feed.positions).byTrip.values()].find(r=>r.pattern.code==='17200');
  const last=run.pattern.visits.length-1;
  const board=await source.board(run.pattern.visits[last].station.code);
  const event=matchBoardEvent(board,{pattern:run.pattern,serviceStart:run.day.start},last,'arrivals',NOW*1000);
  assert.deepEqual([event.kind,event.delayMinutes],['estimada',run.delay]);
});

test('no se estima sin posiciones, con pocos trenes o con horas incoherentes',async()=>{
  const feed=(await workerPayload()).feeds.larga_distancia;
  const none=updates=>assert.ok([...updates.byTrip.values()].every(r=>r.delay===null));
  none(renfeRtUpdates(index,0,feed.updates));
  none(renfeRtUpdates(index,0,{...feed.updates,rows:feed.updates.rows.slice(0,5)},feed.positions));
  none(renfeRtUpdates(index,0,parseRtUpdates(shifted(-4*3600)),feed.positions));
});

test('el formato anterior de Renfe (delay explícito sin startDate) también da demora',()=>{
  // Real entity captured on 2026-12-11; the timetable around it is synthetic.
  const entity={id:'TUUPDATE_0029312026-12-11',tripUpdate:{trip:{tripId:'0029312026-12-11',scheduleRelationship:'SCHEDULED'},
    stopTimeUpdate:[{arrival:{delay:540,time:'1796969160'},stopId:'35400'}],delay:540}};
  const at=1796973240; // 08:14 in Madrid
  const section={...parseRtUpdates({header:{timestamp:String(at)},entity:[entity]}),status:'fresh'};
  const make=visits=>indexTimetable({schema:1,timezone:'Europe/Madrid',start_date:'2026-12-10',days:3,sources:[{id:'av'},{id:'cer'}],
    stops:[['17000','Madrid',40.47,-3.68],['35400','Talavera',39.96,-4.82]],trips:[[0,'00293','MD','7',visits]]});
  const day=make([0,25200,25200,1,30600,30600]);
  const run=renfeRtUpdates(day,0,section).byTrip.get('0029312026-12-11');
  assert.deepEqual([run.delay,run.day.dayIndex,Boolean(run.events[0].estimated)],[9,1,false]);
  // Two candidate service days are ambiguous.
  assert.equal(renfeRtUpdates(make([0,25200,25200,1,120000,120000]),0,section).byTrip.size,0);
});
