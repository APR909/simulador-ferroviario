// Static host reading official Renfe GTFS-RT through the Worker. Synthetic fixtures.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {handleRequest} from '../workers/live-proxy/src/index.js';
import {RT_FEEDS} from '../workers/live-proxy/src/renfe-rt.js';
import {gtfsServiceStart,madridCalendarDate} from '../src/timetable.js';
const base=process.env.VIALAB_STATIC_URL||'http://127.0.0.1:8001';
// Use yesterday's service date so the fixture also works just after midnight.
const date=madridCalendarDate(Date.now()-86400000),start=gtfsServiceStart(date)/1000,now=Math.floor(Date.now()/1000);
const t0=Math.floor((now-start)/60)*60-600;
const clock=[t0/3600,t0%3600/60,0].map(n=>String(Math.floor(n)).padStart(2,'0')).join(':');
const visits=[0,t0,t0,1,t0+1200,t0+1260,2,t0+3600,t0+3600];
const data={schema:1,timezone:'Europe/Madrid',start_date:date,days:2,generated_at:new Date().toISOString(),
  sources:[{id:'av',label:'AV',included_from:date,included_until:date},{id:'cer',label:'Cercanías',included_from:date,included_until:date}],
  stops:[['51003','Sevilla Santa Justa',37.3924,-5.9748],['51100','San Bernardo',37.3775,-5.9795],['51405','Cádiz',36.529,-6.288]],
  trips:[[0,'01307','AVE','1',visits],[1,'23502','C1','1',visits]]};
const LD='013071'+date,CC='3062M23502C1';
const vp=(id,trip,stop)=>({vehicle:{trip:{tripId:trip},position:{latitude:37.39,longitude:-5.98},currentStatus:'IN_TRANSIT_TO',stopId:stop,vehicle:{id,label:id}}});
const tu=trip=>({tripUpdate:{trip:{tripId:trip,startDate:date.replaceAll('-',''),startTime:clock},stopTimeUpdate:[{stopId:'51100',arrival:{time:String(start+t0+1200+300)}}]}});
const upstream={[RT_FEEDS.cercanias.positions]:vp('23502',CC,'51003'),[RT_FEEDS.cercanias.updates]:tu(CC),
  [RT_FEEDS.larga_distancia.positions]:vp('01307',LD,'51100'),[RT_FEEDS.larga_distancia.updates]:tu(LD)};
const fetchImpl=async url=>Response.json({header:{timestamp:String(Math.floor(Date.now()/1000))},entity:[upstream[url]]});
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
try {
  const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];let radar=0;
  page.setDefaultTimeout(45000);page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{window.VIALAB_STATIC_HOST=true;window.VIALAB_LIVE_PROXY='https://worker.test';});
  await page.route('**/data/itinerarios-renfe.json',route=>route.fulfill({json:data}));
  await page.route('https://radardetrenes.com/**',route=>{radar++;return route.fulfill({status:503,body:''});});
  await page.route('https://worker.test/**',async route=>{
    const headers={'Access-Control-Allow-Origin':'*'};
    if(!route.request().url().endsWith('/api/renfe-rt'))return route.fulfill({status:503,headers,body:''});
    const response=await handleRequest(new Request(route.request().url()),{}, {fetchImpl});
    return route.fulfill({status:200,headers,contentType:'application/json',body:await response.text()});
  });
  await page.goto(base+'/?lang=es',{waitUntil:'domcontentloaded'});
  assert.equal(await page.locator('h1').count(),1);
  await page.waitForFunction(()=>document.querySelector('#nationalAVCount')?.textContent==='1');
  assert.match(await page.locator('#nationalAVStatus').innerText(),/Renfe GTFS-RT/);
  assert.equal(await page.locator('#nationalCCCount').innerText(),'1');
  assert.equal(await page.locator('#nationalExpressOnly').isDisabled(),false);
  await page.locator('#showTimetable').click();
  await page.locator('#timetableCurrentCount').filter({hasText:'2 / 2'}).waitFor();
  assert.match(await page.locator('#timetableCurrentStatus').innerText(),/Renfe GTFS-RT/);
  const card=page.locator('.timetable-current-result').filter({hasText:'23502'});
  assert.match(await card.innerText(),/Sevilla Santa Justa → Cádiz/);
  assert.match(await card.innerText(),/San Bernardo/);
  await card.click();
  await page.locator('#timetableStops').filter({hasText:/\+5/}).waitFor();
  assert.equal(radar,0,'con datos oficiales no se consulta RadarDeTrenes');
  assert.deepEqual(errors,[]);
  console.log('Renfe GTFS-RT oficial vía Worker: mapa, flota y tablón OK');
} finally {await browser.close();}
