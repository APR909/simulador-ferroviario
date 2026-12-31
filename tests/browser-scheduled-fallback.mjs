// Selected train that leaves the realtime snapshot: show the official scheduled
// timetable, labelled as scheduled, or keep the empty state when none matches.
// Run after servidor.py has started: node tests/browser-scheduled-fallback.mjs
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const base=process.env.VIALAB_URL || 'http://127.0.0.1:8000';
const now=Date.parse('2026-12-31T13:30:00+01:00');
const visits=[0,13*3600+27*60,13*3600+27*60,1,13*3600+40*60,13*3600+40*60,2,14*3600+6*60,14*3600+6*60];
const data={schema:1,timezone:'Europe/Madrid',start_date:'2026-12-30',days:2,generated_at:'2026-12-31T05:00:00Z',
  sources:[{id:'av',label:'AV',included_from:'2026-12-30',included_until:'2026-12-31'},
    {id:'cer',label:'Cercanías',included_from:'2026-12-30',included_until:'2026-12-31'}],
  stops:[['10001','Origen C2',40.4,-3.7],['10002','Intermedia C2',40.3,-3.8],['10003','Destino C2',40.2,-3.9]],
  // 22216 runs on 31/12 (bit 1); 22218 only ran on 30/12 (bit 0).
  trips:[[1,'22216','C2','2',visits],[1,'22218','C2','1',visits]]};
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
try {
  const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  let gone=false,timetableRequests=0,boardRequests=0;
  await page.clock.install({time:new Date(now)});
  await page.route('**/data/itinerarios-renfe.json',route=>{timetableRequests++;return route.fulfill({json:data});});
  await page.route('**/api/trenes**',async route=>{
    const seconds=(await page.evaluate(()=>Date.now()))/1000;
    const empty={status:'fresh',header_timestamp:seconds,count:0,vehicles:[]};
    return route.fulfill({json:{scope:'espana',generated_at:seconds,fresh_seconds:90,feeds:{cercanias:empty,larga_distancia:empty}}});
  });
  await page.route('https://radardetrenes.com/api/v1/fleet?type=all',async route=>{
    const time=new Date(await page.evaluate(()=>Date.now())).toISOString();
    // No origin/destination: the live train cannot be linked to its GTFS journey.
    let trains=[{id:'c-22216',trainCode:'22216',type:'commuter',latitude:40.35,longitude:-3.75,timestamp:time,productName:'Cercanías',line:'C2'},
      {id:'c-22218',trainCode:'22218',type:'commuter',latitude:40.36,longitude:-3.76,timestamp:time,productName:'Cercanías',line:'C2'},
      {id:'c-22300',trainCode:'22300',type:'commuter',latitude:40.37,longitude:-3.77,timestamp:time,productName:'Cercanías',line:'C2'}];
    const shown=gone?trains.slice(2):trains; return route.fulfill({json:{updatedAt:time,count:shown.length,trains:shown}});
  });
  await page.route('**/board-renfe**',route=>{boardRequests++;return route.fulfill({status:503,body:''});});
  await page.goto(base+'/?lang=es#itinerarios',{waitUntil:'domcontentloaded',timeout:45000});
  await page.locator('#timetableCurrentCount').filter({hasText:'3 / 3'}).waitFor({timeout:45000});
  const stops=page.locator('#timetableStops');

  await page.locator('.timetable-current-result').filter({hasText:'22216'}).click();
  assert.match(await stops.innerText(),/no hay una coincidencia única|Sin paradas/i,'sin enlace GTFS mientras está visible');
  gone=true;
  await page.clock.fastForward(31000);
  await page.locator('#timetableJourneyMeta').filter({hasText:'Horario programado'}).waitFor({timeout:15000});
  assert.match(await page.locator('#timetableJourneyHeading').innerText(),/22216/);
  assert.match(await page.locator('#timetableJourneyMeta').innerText(),/ya no aparece en la instantánea actual/);
  assert.match(await page.locator('#timetableBoardStatus').innerText(),/Horario programado.*no confirma que el tren haya circulado/);
  assert.equal(await stops.locator('tr').count(),3);
  const text=await stops.innerText();
  assert.match(text,/Intermedia C2/);assert.match(text,/13:40/);assert.match(text,/programada/);
  assert.doesNotMatch(text,/Sin datos confirmados/);
  assert.match(await page.locator('#timetableMapNotice').innerText(),/horario programado/);
  assert.equal(boardRequests,0,'el horario programado no consulta tablones');

  await page.locator('#timetableCurrentType').selectOption('all').catch(()=>{});
  // Train 22218 is not scheduled today: keep the current empty state.
  gone=false;await page.clock.fastForward(31000);
  await page.locator('#timetableCurrentCount').filter({hasText:'3 / 3'}).waitFor({timeout:15000});
  await page.locator('.timetable-current-result').filter({hasText:'22218'}).click();
  gone=true;await page.clock.fastForward(31000);
  await page.locator('#timetableJourneyMeta').filter({hasText:'ya no aparece'}).waitFor({timeout:15000});
  await page.waitForTimeout(200);
  assert.match(await stops.innerText(),/Sin datos confirmados no se pueden mostrar paradas ni horarios actuales/);
  assert.doesNotMatch(await page.locator('#timetableJourneyMeta').innerText(),/Horario programado/);
  assert.equal(timetableRequests,1,'no se descarga el horario otra vez');
  assert.deepEqual(errors,[]);
  console.log('OK · horario programado cuando el tren deja de aparecer');
} finally {await browser.close();}
