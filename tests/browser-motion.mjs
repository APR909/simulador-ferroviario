// Optional browser integration check; fixtures below are synthetic, not real trains.
// Start servidor.py first, install Playwright separately, then run:
//   node tests/browser-motion.mjs
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const baseUrl=process.env.VIALAB_URL || 'http://127.0.0.1:8000';
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
const errors=[];
const now=()=>Math.floor(Date.now()/1000);
const feed=(cars,t=now())=>({status:'fresh',header_timestamp:t,fetched_at:t,vehicles:cars,count:cars.length,excluded_stale:0,excluded_ambiguous:0,feed_time_fallback:0});
const vehicle=(id,lat,lon,t,service='Alta Velocidad')=>({id:`radar:${id}`,label:id,trip_id:id,latitude:lat,longitude:lon,
  observed_at:t,time_basis:'vehicle',service_name:service,source_provider:'radar',origin:'Origen <img src=x>',destination:'Destino'});
function response(scope,ld,cc=[],header=now()) {
  return {scope,generated_at:header,fresh_seconds:90,service_catalog:{status:'radar_product'},
          feeds:{cercanias:feed(cc,header),larga_distancia:{...feed(ld,header),source_provider:'radar',direct_status:'stale'}}};
}
async function page(options={}) {
  const p=await browser.newPage({viewport:{width:1440,height:900},...options});p.setDefaultTimeout(30000);
  p.on('pageerror',e=>errors.push(e.message));
  await p.addInitScript(()=>{let Lvalue;window.__testMaps={};Object.defineProperty(window,'L',{configurable:true,get(){return Lvalue},set(v){
    Lvalue=v;if(v?.map){const old=v.map;v.map=(id,...args)=>{const map=old(id,...args);window.__testMaps[id]=map;return map}}}})});
  return p;
}
async function nationalReady(p){await p.waitForFunction(()=>/^\d{1,3}(\.\d{3})+$/.test(document.querySelector('#nationalWayCount')?.textContent||''),null,{timeout:60000});}
const getLat=(p,map,id)=>p.evaluate(({map,id})=>{
  const m=Object.values(window.__testMaps[map]._layers).find(x=>x.options?.title?.includes(id));
  return m ? m.getLatLng().lat : null;
},{map,id});
const popup=(p,map,id)=>p.evaluate(({map,id})=>{
  Object.values(window.__testMaps[map]._layers).find(x=>x.options?.title?.includes(id)).openPopup();
},{map,id}); // Never return the Leaflet object: its map contains tens of thousands of layers.

try {
  // National view: source attribution, filter, interpolation, conflict and ageing.
  const p=await page();let calls=0,mode='motion';const initial=now();
  await p.route('**/api/trenes**',route=>{
    calls++;let ld;
    if(mode==='age')ld=[vehicle('AGE-AV',40.4,-3.7,now()-89)];
    else ld=[vehicle('SINTETICO-AV',calls===1?40.4:calls===2?40.41:40.42,-3.7,calls===1?initial-30:initial),
             vehicle('SINTETICO-MD',39.5,-2,initial,'Media Distancia')];
    const cc=[{id:'cc-fixture',label:'C-FIXTURE',latitude:41,longitude:-4,observed_at:initial,time_basis:'vehicle'}];
    return route.fulfill({json:response('espana',ld,cc)});
  });
  await p.goto(baseUrl+'/?lang=es',{waitUntil:'domcontentloaded'});await nationalReady(p);
  await p.waitForFunction(()=>document.querySelector('#nationalAVCount')?.textContent==='2');
  assert.equal(await p.locator('.national-marker').count(),2);
  assert.equal(await p.locator('.national-marker-dot').count(),2);
  assert.match(await p.locator('.national-train-route').first().innerText(),/Origen <img src=x> → Destino/);
  assert.equal(await p.locator('.national-marker img').count(),0);
  assert.doesNotMatch((await p.locator('.national-marker').allInnerTexts()).join(''),/SINTETICO/);
  assert.match(await p.locator('#nationalAVStatus').innerText(),/RadarDeTrenes/);
  assert.match(await p.locator('#nationalExpressCount').innerText(),/identificada: 1/);
  await p.locator('#nationalExpressOnly').check();assert.equal(await p.locator('.national-marker').count(),1);
  assert.equal(await p.locator('.national-marker-dot.express').count(),1);
  await p.locator('#nationalExpressOnly').uncheck();await p.locator('#nationalCommuter').check();assert.equal(await p.locator('.national-marker').count(),3);
  await p.locator('#nationalCommuter').uncheck();
  assert.equal(await getLat(p,'nationalMap','SINTETICO-AV'),40.4);
  await p.locator('#nationalLiveRefresh').click();await p.waitForFunction(()=>document.querySelector('.national-marker.is-interpolating'));
  await p.waitForTimeout(1100);const intermediate=await getLat(p,'nationalMap','SINTETICO-AV');assert.ok(intermediate>40.4&&intermediate<40.41);
  await popup(p,'nationalMap','SINTETICO-AV');const info=p.locator('.leaflet-popup').filter({hasText:'SINTETICO-AV'});
  assert.match(await info.innerText(),/RADARDETRENES/);assert.match(await info.innerText(),/trackPath o la vía OSM/);
  assert.match(await info.innerText(),/Último punto observado/);assert.equal(await info.locator('img').count(),0);
  await p.locator('#nationalAnimate').uncheck();assert.ok(Math.abs((await getLat(p,'nationalMap','SINTETICO-AV'))-40.41)<1e-9);
  await p.locator('#nationalLiveRefresh').click();await p.waitForFunction(()=>document.querySelector('#nationalMotionStatus')?.textContent.includes('contradictorias'));
  assert.equal(await getLat(p,'nationalMap','SINTETICO-AV'),null);
  mode='age';await p.locator('#nationalLiveRefresh').click();await p.waitForFunction(()=>document.querySelector('#nationalAVCount')?.textContent==='1');
  await p.waitForFunction(()=>document.querySelector('#nationalAVCount')?.textContent==='0',null,{timeout:12000});
  assert.equal(await p.locator('.national-marker').count(),0,'expired individual position must disappear');
  await p.close();console.log('España: animación, filtro, atribución, conflicto y caducidad OK');

  const reduced=await page({reducedMotion:'reduce'});await reduced.route('**/api/trenes**',route=>route.fulfill({json:response('espana',[])}));
  await reduced.goto(baseUrl+'/?lang=es',{waitUntil:'domcontentloaded'});await nationalReady(reduced);assert.equal(await reduced.locator('#nationalAnimate').isChecked(),false);
  await reduced.close();

  const mobile=await page({viewport:{width:390,height:844}});await mobile.route('**/api/trenes**',route=>route.fulfill({json:response('espana',[])}));
  await mobile.goto(baseUrl+'/?lang=es',{waitUntil:'domcontentloaded'});await nationalReady(mobile);
  const widths=await mobile.evaluate(()=>[document.documentElement.clientWidth,document.documentElement.scrollWidth]);assert.ok(widths[1]<=widths[0]+1);
  assert.equal(await mobile.locator('#showSevilla').count(),0);
  const headerClear=await mobile.evaluate(()=>{
    const sels=['#showNational','#showTimetable','#langSwitch [data-lang="es"]','#langSwitch [data-lang="en"]','#themeToggle','.feedback-link'];
    return sels.every(sel=>{
      const el=document.querySelector(sel);const r=el.getBoundingClientRect();
      const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
      return Boolean(hit&&(el===hit||el.contains(hit)));
    });
  });
  assert.equal(headerClear,true,'los controles de la cabecera móvil no deben taparse');
  await mobile.locator('#showTimetable').click();
  await mobile.locator('#timetableView').waitFor({state:'visible'});
  const mobileItineraries=await mobile.evaluate(()=>[document.documentElement.clientWidth,document.documentElement.scrollWidth]);assert.ok(mobileItineraries[1]<=mobileItineraries[0]+1);
  await mobile.close();
  console.log('Movimiento reducido y móvil OK');

  const standalone=await page({viewport:{width:1280,height:820}});await standalone.context().setOffline(true);
  await standalone.goto(pathToFileURL(resolve('simulador.html')).href+'?lang=es',{waitUntil:'domcontentloaded'});await nationalReady(standalone);
  await standalone.waitForFunction(()=>document.querySelector('#nationalLiveBadge')?.textContent==='SIN DATOS');
  assert.equal(await standalone.locator('.national-marker').count(),0);assert.match(await standalone.locator('#ltvBadge').textContent(),/DATO ANTIGUO|INSTANTÁNEA|FECHA DESCONOCIDA/);
  await standalone.locator('#showTimetable').click();
  await standalone.locator('#timetableView').waitFor({state:'visible'});
  await standalone.close();
  console.log('HTML autocontenido sin red OK');

  const isolated=await page({viewport:{width:1200,height:800}});
  await isolated.route('**/api/**',route=>route.abort());
  await isolated.setContent(`<iframe title="demo" sandbox="allow-scripts" src="${baseUrl}/simulador.html?lang=es" style="width:1100px;height:750px"></iframe>`);
  const frame=await (await isolated.$('iframe')).contentFrame();await nationalReady(frame);
  await frame.waitForFunction(()=>document.querySelector('#nationalLiveBadge')?.textContent==='SIN DATOS',null,{timeout:30000});
  assert.match(await frame.locator('#ltvBadge').textContent(),/DATO ANTIGUO|INSTANTÁNEA|FECHA DESCONOCIDA/);
  await frame.locator('#showTimetable').click();
  await frame.locator('#timetableView').waitFor({state:'visible'});
  await isolated.close();
  console.log('Visor aislado: datos estáticos e itinerarios OK');
  assert.deepEqual(errors,[],`Errores JavaScript: ${errors.join('; ')}`);
} finally {await browser.close();}
