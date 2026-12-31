// 24 h mode: map scrubber moves the selected train icon by scheduled time, and
// only journeys finished or finishing within the next hour are listed.
// Run after servidor.py has started: node tests/browser-scrubber.mjs
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const base=process.env.VIALAB_URL || 'http://127.0.0.1:8000';
const now=Date.parse('2026-12-31T12:00:00+01:00');
const h=3600;
const trip=(code,dep,arr)=>[0,code,'Media Distancia','3',[0,dep,dep,1,Math.round((dep+arr)/2),Math.round((dep+arr)/2),2,arr,arr]];
const data={schema:1,timezone:'Europe/Madrid',start_date:'2026-12-30',days:3,generated_at:'2026-12-31T05:00:00Z',
  sources:[{id:'av',label:'AV',included_from:'2026-12-30',included_until:'2027-01-01'},
    {id:'cer',label:'Cercanías',included_from:'2026-12-30',included_until:'2027-01-01'}],
  stops:[['51003','Sevilla Santa Justa',37.3924,-5.9748],['51100','San Bernardo',37.3775,-5.9795],['51405','Cádiz',36.529,-6.288]],
  trips:[
    trip('01001',8*h,10*h),
    trip('01002',8*h+30*60,12*h+30*60),
    trip('01003',8*h+15*60,14*h),
  ]};

async function open(browser,viewport) {
  const page=await browser.newPage({viewport,isMobile:viewport.width<500,hasTouch:viewport.width<500});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.clock.install({time:new Date(now)});
  await page.route('**/data/itinerarios-renfe.json',route=>route.fulfill({json:data}));
  await page.route('**/api/trenes**',async route=>{
    const seconds=(await page.evaluate(()=>Date.now()))/1000;
    const empty={status:'fresh',header_timestamp:seconds,count:0,vehicles:[]};
    return route.fulfill({json:{scope:'espana',generated_at:seconds,fresh_seconds:90,feeds:{cercanias:empty,larga_distancia:empty}}});
  });
  await page.route('https://radardetrenes.com/**',async route=>{
    const time=new Date(await page.evaluate(()=>Date.now())).toISOString();
    return route.fulfill({json:{updatedAt:time,count:0,trains:[]}});
  });
  await page.goto(base+'/?lang=es#itinerarios',{waitUntil:'domcontentloaded',timeout:45000});
  await page.locator('#timetableRange:not([disabled])').waitFor({state:'attached',timeout:45000});
  return {page,errors};
}
const iconState=page=>page.evaluate(()=>{
  const el=document.querySelector('.leaflet-marker-icon[data-scrub-lat]');
  if(!el)return null;
  const r=el.getBoundingClientRect();
  return {x:r.left+r.width/2,y:r.top+r.height/2,lat:el.dataset.scrubLat,lng:el.dataset.scrubLng,time:el.dataset.scrubTime,title:el.title};
});
async function setRange(page,id,value) {
  await page.locator(id).evaluate((el,v)=>{el.value=String(v);el.dispatchEvent(new Event('input',{bubbles:true}));},value);
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
}

const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
try {
  for (const viewport of [{width:1440,height:900},{width:390,height:844}]) {
    const mobile=viewport.width<500,{page,errors}=await open(browser,viewport);
    assert.equal(await page.locator('#timetableScrubber').isVisible(),false,'la barra solo aparece en modo 24 horas');
    await page.locator('#timetableTabTimeline').click();

    await setRange(page,'#timetableRange',1440-180);
    const listed=await page.locator('#timetableResults .timetable-result').allInnerTexts();
    assert.ok(listed.some(x=>x.includes('01001')),'viaje terminado listado');
    assert.ok(listed.some(x=>x.includes('01002')),'viaje que termina en la próxima hora listado');
    assert.ok(!listed.some(x=>x.includes('01003')),'viaje que termina después de ahora+1h excluido');
    await setRange(page,'#timetableRange',1440-180);

    await page.locator('#timetableResults .timetable-result').filter({hasText:'01001'}).click();
    if(mobile)await page.locator('#timetableTabMap').click();
    const scrubber=page.locator('#timetableScrubber');
    await scrubber.waitFor({state:'visible',timeout:10000});
    const mapBox=await page.locator('.timetable-map-wrap').boundingBox(),scrubBox=await scrubber.boundingBox();
    assert.ok(scrubBox.y>=mapBox.y+mapBox.height-1,'la barra está justo debajo del mapa');
    assert.equal(await page.locator('#timetableScrub').getAttribute('type'),'range');
    assert.equal(await page.locator('#timetableScrub').getAttribute('max'),'1500');

    await setRange(page,'#timetableScrub',1440-210);
    await page.waitForSelector('.leaflet-marker-icon[data-scrub-lat]',{timeout:10000});
    const a=await iconState(page);
    assert.ok(a,'icono del tren visible');
    assert.equal(await page.locator('#timetableRange').inputValue(),String(1440-210),'la barra lateral sigue a la del mapa');
    const labelA=await page.locator('#timetableScrubTime').innerText();
    assert.match(labelA,/08:30/);assert.match(labelA,/según horario/);
    await setRange(page,'#timetableScrub',1440-150);
    const b=await iconState(page);
    assert.match(await page.locator('#timetableScrubTime').innerText(),/09:30/);
    assert.notEqual(a.lat+','+a.lng,b.lat+','+b.lng,'el icono se mueve al mover la barra');
    assert.ok(Math.hypot(a.x-b.x,a.y-b.y)>20,'el icono cambia de posición en pantalla');
    assert.ok((await page.locator('#timetableJourneyHeading').innerText()).includes('01001'),'la selección se conserva');
    await setRange(page,'#timetableRange',1440-180);
    assert.equal(await page.locator('#timetableScrub').inputValue(),String(1440-180));
    await setRange(page,'#timetableScrub',1500);
    assert.match(await page.locator('#timetableScrubTime').innerText(),/previsto según horario/);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'sin desbordamiento horizontal');
    await page.locator('#timetableScrub').focus();
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.locator('#timetableScrub').inputValue(),'1499');
    assert.equal(await page.locator('#timetableRange').inputValue(),'1499');
    assert.deepEqual(errors,[]);
    console.log('OK · barra temporal bajo el mapa ('+(mobile?'móvil 390':'escritorio')+'): icono se mueve, filtro terminado/+1 h, sincronizada');
    await page.close();
  }
} finally {await browser.close();}
