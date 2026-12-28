// Deterministic browser integration for the live itinerary.
// Run after starting servidor.py on port 8000: node tests/browser-timetable.mjs
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const url=process.env.VIALAB_URL || 'http://127.0.0.1:8000';
const now=Date.parse('2026-10-31T00:30:00+01:00');
const first=Date.parse('2026-10-30T23:50:00+01:00');
const last=Date.parse('2026-10-31T00:50:00+01:00');
const fixture={schema:1,timezone:'Europe/Madrid',start_date:'2026-10-30',days:4,generated_at:'2026-10-31T00:00:00Z',
  sources:[{id:'av',label:'AV',included_from:'2026-10-30',included_until:'2026-11-02'},
    {id:'cer',label:'Cercanías',included_from:'2026-10-30',included_until:'2026-11-02'}],
  stops:[['51003','Sevilla Santa Justa',37.3924,-5.9748],['51100','San Bernardo',37.3775,-5.9795],['51405','Cádiz',36.529,-6.288]],
  trips:[[0,'01307','Media Distancia','1',[0,23*3600+50*60,23*3600+50*60,1,24*3600+5*60,24*3600+7*60,2,24*3600+50*60,24*3600+50*60]]]};

const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
try {
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];let boardCalls=0,mode='normal';const byStation={};
  page.on('pageerror',error=>errors.push(error.message));
  await page.clock.install({time:new Date(now)});
  await page.route('**/data/itinerarios-renfe.json',route=>route.fulfill({json:fixture}));
  await page.route('https://radardetrenes.com/api/v1/stations/*/board-renfe',async route=>{
    boardCalls++;
    const code=route.request().url().split('/').at(-2),round=byStation[code]=(byStation[code]||0)+1;
    const current=await page.evaluate(()=>Date.now());
    const sourceTime=current-(mode==='stale'?180000:mode==='near-expiry'?119000:0);
    const base={trainCode:'01307',stationCode:code,originCode:'51003',destinationCode:'51405',trafficType:'AVLDMD',timestamp:sourceTime};
    const dep=code==='51003'?[{...base,plannedTime:first,timeType:'REAL',delayMinutes:round===1?5:6}]:[];
    const arr=code==='51405'?[{...base,plannedTime:last,timeType:'ESTIMATED',delayMinutes:round===1?10:12}]:[];
    return route.fulfill({json:{updatedAt:sourceTime,departures:dep,arrivals:arr}});
  });
  await page.goto(`${url}/?lang=es#itinerarios`,{waitUntil:'domcontentloaded',timeout:45000});
  await page.locator('#timetableRange:not([disabled])').waitFor({state:'attached',timeout:45000});
  await page.locator('#timetableTabTimeline').click();
  assert.equal(await page.locator('#timetableTime').innerText(),'31/10 · 00:30');
  assert.equal(await page.locator('#timetableCount').innerText(),'1');
  await page.locator('#timetableResults .timetable-result').first().click();
  const start=page.locator('#timetable-stop-0 td').nth(2),end=page.locator('#timetable-stop-2 td').nth(1);
  await start.locator('.timetable-time-live.real').waitFor({timeout:15000});
  assert.equal(boardCalls,3,'la primera consulta debe iniciarse sin pulsar el botón');
  assert.match(await page.locator('#timetableJourneyMeta').innerText(),/día de servicio 30\/10\/2026.*según horario/);
  assert.equal(await page.locator('#timetableStops tr').count(),3);
  assert.equal(await start.locator('.timetable-time-planned b').innerText(),'30/10 · 23:50');
  assert.equal(await start.locator('.timetable-time-live b').innerText(),'30/10 · 23:55');
  assert.match(await start.locator('.timetable-time-live small').innerText(),/real · \+5 min/);
  assert.equal(await end.locator('.timetable-time-planned b').innerText(),'31/10 · 00:50');
  assert.equal(await end.locator('.timetable-time-live b').innerText(),'31/10 · 01:00');
  assert.match(await end.locator('.timetable-time-live small').innerText(),/estimada · \+10 min/);
  assert.match(await page.locator('#timetableBoardStatus').innerText(),/3 estaciones recientes.*2 horas coincidentes/);
  assert.match(await page.locator('#timetable-stop-1 td').nth(1).innerText(),/sin coincidencia actual/);
  await page.clock.pauseAt(new Date(await page.evaluate(()=>Date.now())+1000));

  // A manual check within 30 seconds reuses the shared station cache.
  await page.locator('#timetableBoardRefresh').click();
  await page.locator('#timetableBoardStatus').filter({hasText:'2 horas coincidentes'}).waitFor();
  assert.equal(boardCalls,3);

  // Advance the clock: live values change automatically without another click.
  await page.clock.fastForward(46100);
  await start.locator('.timetable-time-live small').filter({hasText:'real · +6 min'}).waitFor({timeout:15000});
  assert.equal(boardCalls,6);
  assert.equal(await start.locator('.timetable-time-planned b').innerText(),'30/10 · 23:50');
  assert.equal(await start.locator('.timetable-time-live b').innerText(),'30/10 · 23:56');
  assert.match(await end.locator('.timetable-time-live small').innerText(),/estimada · \+12 min/);

  // Leaving the view pauses network traffic; returning immediately resumes it.
  await page.locator('#showNational').click();
  const pausedCalls=boardCalls;await page.clock.fastForward(90000);
  assert.equal(boardCalls,pausedCalls,'no debe consultar tablones fuera de la vista');
  await page.locator('#showTimetable').click();
  await page.locator('#timetableBoardStatus').filter({hasText:'2 horas coincidentes'}).waitFor({timeout:15000});
  assert.equal(boardCalls,pausedCalls+3);

  // An invisible browser tab also pauses; on visibility it resumes.
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
  const hiddenCalls=boardCalls;await page.clock.fastForward(90000);
  assert.equal(boardCalls,hiddenCalls,'no debe consultar tablones en una pestaña oculta');
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'));});
  await page.locator('#timetableBoardStatus').filter({hasText:'2 horas coincidentes'}).waitFor({timeout:15000});
  assert.equal(boardCalls,hiddenCalls+3);

  // Source timestamps near the TTL expire even if the next poll has not run.
  mode='near-expiry';await page.clock.fastForward(46100);
  await page.locator('#timetableBoardStatus').filter({hasText:'2 horas coincidentes'}).waitFor({timeout:15000});
  await page.clock.fastForward(1500);
  assert.equal(await page.locator('.timetable-time-live').count(),0,'no se deben presentar valores caducados como actuales');
  assert.equal(await start.locator('.timetable-time-planned b').innerText(),'30/10 · 23:50');
  assert.match(await page.locator('#timetableBoardStatus').innerText(),/0 horas coincidentes/);

  // A stale board is visible as unavailable, not as a real or punctual event.
  mode='stale';await page.clock.fastForward(46100);
  await page.locator('#timetableBoardStatus').filter({hasText:'3 tablón(es) desactualizados'}).waitFor({timeout:15000});
  assert.equal(await page.locator('.timetable-time-live').count(),0);
  assert.match(await start.innerText(),/tablón desactualizado/);

  // Keep an explicitly selected journey after its scheduled arrival, so that
  // late arrivals are not lost merely because the scheduled interval ended.
  mode='normal';await page.clock.fastForward(30*60*1000);
  assert.match(await page.locator('#timetableJourneyHeading').innerText(),/01307/);
  assert.match(await page.locator('#timetableJourneyMeta').innerText(),/viaje conservado para seguimiento/);
  assert.equal(await page.locator('#timetableCount').innerText(),'0');

  await page.locator('#timetableSearch').fill('cadiz');
  await page.locator('#timetableSearch').fill('inexistente');
  assert.equal(await page.locator('#timetableCount').innerText(),'0');
  await page.locator('#timetableSearch').fill('');
  await page.locator('[data-timetable-offset="24"]').click();
  await page.locator('[data-timetable-offset="0"]').click();
  assert.equal(await page.locator('#timetableView').isVisible(),true);
  assert.deepEqual(errors,[]);
  console.log('OK · consulta automática, horarios simultáneos, actualización, pausa, caducidad y viaje retrasado');
  await page.close();

  // Respect HTTP 429 and Retry-After, including for the manual refresh button.
  const throttle=await browser.newPage({viewport:{width:1300,height:800}});let limited=true,requests=0;
  await throttle.clock.install({time:new Date(now)});
  await throttle.route('**/data/itinerarios-renfe.json',route=>route.fulfill({json:fixture}));
  await throttle.route('https://radardetrenes.com/api/v1/stations/*/board-renfe',async route=>{
    requests++;
    if(limited)return route.fulfill({status:429,headers:{'Retry-After':'120','Access-Control-Allow-Origin':'*','Access-Control-Expose-Headers':'Retry-After'},body:'limit'});
    const current=await throttle.evaluate(()=>Date.now());
    return route.fulfill({json:{updatedAt:current,arrivals:[],departures:[]}});
  });
  await throttle.goto(`${url}/?lang=es#itinerarios`,{waitUntil:'domcontentloaded',timeout:45000});
  await throttle.locator('#timetableRange:not([disabled])').waitFor({state:'attached',timeout:45000});
  await throttle.locator('#timetableTabTimeline').click();
  await throttle.locator('#timetableResults .timetable-result').first().click();
  await throttle.locator('#timetableBoardStatus').filter({hasText:'limita las consultas'}).waitFor({timeout:15000});
  assert.equal(await throttle.locator('#timetableBoardRefresh').isDisabled(),true);
  await throttle.clock.pauseAt(new Date(await throttle.evaluate(()=>Date.now())+1000));
  const limitedCalls=requests;limited=false;await throttle.clock.fastForward(60000);
  assert.equal(requests,limitedCalls,'no debe reintentar antes de Retry-After');
  await throttle.clock.fastForward(61000);
  await throttle.locator('#timetableBoardStatus').filter({hasText:'3 estaciones recientes'}).waitFor({timeout:15000});
  assert.equal(requests,limitedCalls+3);
  console.log('OK · límite HTTP 429 y reintento controlado');
  await throttle.close();

  // Rapidly changing trains cancels in-flight requests and cannot attach an
  // old cached promise to the new selection, even for the same stations.
  const race=await browser.newPage({viewport:{width:1300,height:800}});let phase='slow',releaseOld,firstRequest;
  const entered=new Promise(resolve=>{firstRequest=resolve}),gate=new Promise(resolve=>{releaseOld=resolve});
  const second=[...fixture.trips[0]];second[1]='01308';
  await race.clock.setFixedTime(new Date(now));
  await race.route('**/data/itinerarios-renfe.json',route=>route.fulfill({json:{...fixture,trips:[fixture.trips[0],second]}}));
  await race.route('https://radardetrenes.com/api/v1/stations/*/board-renfe',async route=>{
    const slow=phase==='slow',code=route.request().url().split('/').at(-2);
    if(slow){firstRequest();await gate;}
    const base={trainCode:slow?'01307':'01308',stationCode:code,originCode:'51003',destinationCode:'51405',trafficType:'AVLDMD',timestamp:now};
    const dep=code==='51003'?[{...base,plannedTime:first,timeType:'REAL',delayMinutes:slow?5:9}]:[];
    try {await route.fulfill({json:{updatedAt:now,departures:dep,arrivals:[]}});} catch (_) { /* the old request was aborted */ }
  });
  await race.goto(`${url}/?lang=es#itinerarios`,{waitUntil:'domcontentloaded',timeout:45000});
  await race.locator('#timetableRange:not([disabled])').waitFor({state:'attached',timeout:45000});
  await race.locator('#timetableTabTimeline').click();
  await race.locator('#timetableResults .timetable-result').first().click();await entered;
  phase='new';await race.locator('#timetableResults .timetable-result').nth(1).click();
  await race.locator('#timetable-stop-0 .timetable-time-live small').filter({hasText:'real · +9 min'}).waitFor({timeout:15000});
  releaseOld();
  assert.match(await race.locator('#timetableJourneyHeading').innerText(),/01308/);
  assert.match(await race.locator('#timetable-stop-0 .timetable-time-live small').innerText(),/\+9 min/);
  console.log('OK · cancelación segura al cambiar de tren');
  await race.close();

  const mobile=await browser.newPage({viewport:{width:375,height:812},isMobile:true,hasTouch:true});
  await mobile.clock.setFixedTime(new Date(now));
  await mobile.route('**/data/itinerarios-renfe.json',route=>route.fulfill({json:fixture}));
  await mobile.route('https://radardetrenes.com/api/v1/stations/*/board-renfe',route=>route.fulfill({json:{updatedAt:now,arrivals:[],departures:[]}}));
  await mobile.goto(`${url}/?lang=es#itinerarios`,{waitUntil:'domcontentloaded',timeout:45000});
  await mobile.locator('#timetableTabTimeline').click();
  await mobile.locator('#timetableRange:not([disabled])').waitFor({state:'attached',timeout:45000});
  assert.equal(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'no debe haber desbordamiento horizontal');
  assert.equal(await mobile.locator('#showTimetable').isVisible(),true);
  await mobile.locator('#timetableResults .timetable-result').first().click();
  assert.match(await mobile.locator('#timetableJourneyHeading').innerText(),/01307/);
  await mobile.locator('#timetableBoardStatus').filter({hasText:'3 estaciones recientes'}).waitFor({timeout:15000});
  assert.equal(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'la tabla no debe desbordar la página móvil');
  console.log('OK · interfaz móvil sin desbordamiento');

  const offline=await browser.newContext({offline:true});
  const file=await offline.newPage();const fileErrors=[];file.on('pageerror',e=>fileErrors.push(e.message));
  await file.goto(pathToFileURL(`${process.cwd()}/simulador.html`).href+'?lang=es#itinerarios',{waitUntil:'domcontentloaded',timeout:45000});
  await file.locator('#timetableRange:not([disabled])').waitFor({state:'attached',timeout:45000});
  await file.locator('#timetableTabTimeline').click();
  assert.match(await file.locator('#timetableDatasetStatus').innerText(),/Instantánea/);
  assert.deepEqual(fileErrors,[]);
  await offline.close();
  console.log('OK · HTML autocontenido sin red');

  const linePage=await browser.newPage({viewport:{width:1280,height:800}});
  const lineErrors=[];
  linePage.on('pageerror',error=>lineErrors.push(error.message));
  await linePage.addInitScript(() => {
    const timer=setInterval(() => {
      if (!window.L || window.L.__vialabWrapped) return;
      window.L.__vialabWrapped=true;
      const original=window.L.map;
      window.L.map=function(...args){
        const map=original.apply(this,args);
        (window.__vialabMaps??=[]).push(map);
        return map;
      };
      clearInterval(timer);
    }, 5);
  });
  await linePage.clock.install({time:new Date(now)});
  const lineFixture={...fixture,stops:[...fixture.stops,['13200','Bilbao-Abando',43.26,-2.928],['13400','Santurtzi',43.329,-3.032]],
    trips:[...fixture.trips,
      [1,'23502','C1','1',[0,23*3600+40*60,23*3600+40*60,1,24*3600+50*60,24*3600+50*60]],
      [1,'23590','C1','1',[3,23*3600+40*60,23*3600+40*60,4,24*3600+50*60,24*3600+50*60]]]};
  await linePage.route('**/data/itinerarios-renfe.json',route=>route.fulfill({json:lineFixture}));
  await linePage.route('https://radardetrenes.com/api/v1/fleet?type=all',async route=>{
    const current=await linePage.evaluate(()=>Date.now()).catch(()=>now);
    const time=new Date(current).toISOString();
    const trains=[{id:'c-23502',trainCode:'23502',type:'commuter',latitude:37.385,longitude:-5.976,timestamp:time,
      originCode:'51003',destinationCode:'51100',originName:'Sevilla Santa Justa',destinationName:'San Bernardo',productName:'Cercanías',line:'C1'}];
    return route.fulfill({json:{updatedAt:time,count:trains.length,trains}});
  });
  await linePage.route('**/api/trenes**',route=>route.fulfill({status:404,body:'static'}));
  let lineBoardCalls=0,santaCalls=0;
  await linePage.route('https://radardetrenes.com/api/v1/stations/*/board-renfe',async route=>{
    lineBoardCalls++;
    const code=route.request().url().split('/').at(-2);
    const current=await linePage.evaluate(()=>Date.now());
    if(code==='51003')santaCalls++;
    const delay=santaCalls>1?8:6;
    const departures=code==='51003'?[{trainCode:'23502',stationCode:'51003',originCode:'51003',destinationCode:'51100',originName:'Sevilla Santa Justa',destinationName:'San Bernardo',trafficType:'CERCANIAS',line:'C1',plannedTime:now+10*60000,delayMinutes:delay,timeType:'ESTIMATED',timestamp:current}]:[];
    return route.fulfill({json:{updatedAt:current,arrivals:[],departures}});
  });
  await linePage.goto(`${url}/?lang=es#itinerarios`,{waitUntil:'domcontentloaded',timeout:45000});
  await linePage.locator('#timetableTabLine').click();
  await linePage.locator('#timetableLineList .timetable-line-option').first().waitFor({timeout:45000});
  const lineValues=await linePage.locator('#timetableLineList .timetable-line-option').evaluateAll(options=>options.map(option=>option.dataset.lineLabel));
  assert.equal(lineValues.filter(label=>label.startsWith('C1 · ')).length,2,'cada núcleo C1 debe aparecer por separado');
  const sevilla=lineValues.find(label=>label.includes('Sevilla')||label.includes('San Bernardo'));
  await linePage.locator(`#timetableLineList [data-line-label="${sevilla}"]`).click();
  await linePage.locator('#timetableMap .vialab-line-pulse').first().waitFor({timeout:15000});
  assert.ok(await linePage.locator('#timetableMap .vialab-line-selected').count()>0,'la línea elegida debe destacarse en el mapa');
  await linePage.clock.fastForward(3000);
  assert.equal(await linePage.locator('#timetableMap .vialab-line-pulse').count(),0,'tras 3 s la línea debe dejar de parpadear');
  assert.ok(await linePage.locator('#timetableMap .vialab-line-selected').count()>0,'tras el parpadeo la línea debe quedar iluminada');
  const other=lineValues.find(label=>label.startsWith('C1 · ') && label!==sevilla);
  await linePage.locator(`#timetableLineList [data-line-label="${other}"]`).click();
  await linePage.locator('#timetableMap .vialab-line-pulse').first().waitFor({timeout:15000});
  await linePage.locator(`#timetableLineList [data-line-label="${sevilla}"]`).click();
  await linePage.locator('#timetableMap .vialab-line-pulse').first().waitFor({timeout:15000});
  await linePage.locator('#timetableLineStation').selectOption('51003');
  assert.match(await linePage.locator('#timetableMap .timetable-board-station-label').innerText(),/Sevilla Santa Justa/);
  assert.equal(await linePage.locator('#timetableMap .timetable-line-dot').count(),1,'el tren de la línea se resalta en el mapa');
  await linePage.evaluate(()=>{
    const map=window.__vialabMaps.find(item=>item.getContainer()?.id==='timetableMap');
    map.eachLayer(layer=>layer.eachLayer?.(child=>{if(child.__vialabLineStop==='51100')child.fire('click');}));
  });
  assert.equal(await linePage.locator('#timetableLineStation').inputValue(),'51100','pulsar una parada elige la estación del tablón');
  assert.match(await linePage.locator('#timetableMap .timetable-board-station-label').innerText(),/San Bernardo/);
  await linePage.locator('#timetableLineStation').selectOption('51003');
  await linePage.locator('#timetableLineBoard .timetable-line-pass small.estimada').waitFor({timeout:15000});
  assert.match(await linePage.locator('#timetableLineBoard').innerText(),/23502/);
  assert.match(await linePage.locator('#timetableLineBoard .estimada').innerText(),/estimada/);
  assert.match(await linePage.locator('#timetableLineBoard').innerText(),/\+6 min/);
  assert.equal(await linePage.locator('#timetableLineRefresh').isDisabled(),false);
  assert.match(await linePage.locator('#timetableLineBoardStatus').innerText(),/Consultado a las/);
  const checkedBefore=await linePage.locator('#timetableLineBoardStatus').innerText();
  const callsAfterLoad=lineBoardCalls;
  await linePage.clock.fastForward(2000);
  await linePage.locator('#timetableLineRefresh').click();
  await linePage.locator('#timetableLineBoard').filter({hasText:'+8 min'}).waitFor({timeout:15000});
  assert.equal(lineBoardCalls,callsAfterLoad+1,'Actualizar tablón debe consultar de nuevo aunque la caché siga vigente');
  const checkedAfter=await linePage.locator('#timetableLineBoardStatus').innerText();
  assert.match(checkedAfter,/Consultado a las/);
  assert.notEqual(checkedAfter,checkedBefore,'la hora de consulta debe cambiar al pulsar el botón');
  await linePage.clock.pauseAt(new Date(await linePage.evaluate(()=>Date.now())+1000));
  const callsAfterRefresh=lineBoardCalls;
  await linePage.clock.fastForward(60000);
  assert.equal(lineBoardCalls,callsAfterRefresh,'el tablón de la línea no debe consultarse solo');
  assert.match(await linePage.locator('#timetableLineBoard').innerText(),/\+8 min/);
  assert.equal(await linePage.locator('#timetableLineBoardStatus').innerText(),checkedAfter);
  await linePage.clock.fastForward(70000);
  await linePage.locator('#timetableLineBoardStatus').filter({hasText:'ya no está vigente'}).waitFor({timeout:15000});
  assert.equal(lineBoardCalls,callsAfterRefresh,'la caducidad local no vuelve a consultar el tablón');
  assert.equal(await linePage.locator('#timetableLineBoard .estimada').count(),0);
  await linePage.locator('#timetableLineTrainCount').filter({hasText:'1 detectados · 0 según horario'}).waitFor({timeout:15000});
  assert.equal(await linePage.locator('.timetable-line-train').filter({hasText:'23502'}).count(),1,'el tren detectado no debe repetirse según horario');
  assert.match(await linePage.locator('.timetable-line-train').filter({hasText:'23502'}).innerText(),/DETECTADO/);
  const mapFits=async page=>page.evaluate(()=>{
    const wrap=document.querySelector('.timetable-map-wrap'),mapEl=document.getElementById('timetableMap');
    const leaflet=window.__vialabMaps?.find(item=>item.getContainer?.()===mapEl);
    const size=leaflet?.getSize?.();
    return {wrapW:wrap.clientWidth,wrapH:wrap.clientHeight,mapW:mapEl.clientWidth,mapH:mapEl.clientHeight,
      leafletW:size?.x ?? 0,leafletH:size?.y ?? 0};
  });
  const beforeDetail=await mapFits(linePage);
  assert.ok(Math.abs(beforeDetail.wrapH-beforeDetail.mapH)<=2 && Math.abs(beforeDetail.wrapW-beforeDetail.mapW)<=2,'el mapa debe ocupar su contenedor al elegir la línea');
  assert.ok(Math.abs(beforeDetail.mapH-beforeDetail.leafletH)<=2 && Math.abs(beforeDetail.mapW-beforeDetail.leafletW)<=2,'Leaflet debe conocer el tamaño real del mapa');
  await linePage.locator('.timetable-line-train').filter({hasText:'23502'}).click();
  await linePage.locator('#timetableJourneyHeading').filter({hasText:'23502'}).waitFor({timeout:15000});
  assert.equal(await linePage.locator('#timetableStops tr').count(),2);
  const bilbao=lineValues.find(label=>label.includes('Bilbao')||label.includes('Santurtzi'));
  await linePage.locator(`#timetableLineList [data-line-label="${bilbao}"]`).click();
  await linePage.waitForTimeout(250);
  const afterSwitch=await mapFits(linePage);
  assert.ok(Math.abs(afterSwitch.wrapH-afterSwitch.mapH)<=2 && Math.abs(afterSwitch.wrapW-afterSwitch.mapW)<=2,'al cambiar de línea el mapa debe rellenar el contenedor');
  assert.ok(Math.abs(afterSwitch.mapH-afterSwitch.leafletH)<=2 && Math.abs(afterSwitch.mapW-afterSwitch.leafletW)<=2,'tras cambiar de línea Leaflet debe recuperar el alto del contenedor');
  await linePage.locator(`#timetableLineList [data-line-label="${sevilla}"]`).click();
  await linePage.clock.fastForward(300);
  await linePage.locator('#timetableMap .timetable-line-dot').click();
  await linePage.locator('#timetableJourneyHeading').filter({hasText:'23502'}).waitFor({timeout:15000});
  await linePage.locator(`#timetableLineList [data-line-label="${sevilla}"]`).click();
  await linePage.locator('#timetableMapFocus').click();
  await linePage.locator('#timetableFocus:not([hidden])').waitFor({timeout:10000});
  await linePage.locator('#timetableFocusToggle').click();
  await linePage.locator('#timetableMap .timetable-selected-train-marker').click();
  await linePage.locator('#timetableJourneyHeading').filter({hasText:'23502'}).waitFor({state:'attached',timeout:15000});
  assert.equal(await linePage.locator('#timetableFocus:not([hidden])').count(),1,'pulsar un tren en el modo foco abre ese tren');
  await linePage.keyboard.press('Escape');
  await linePage.locator(`#timetableLineList [data-line-label="${bilbao}"]`).click();
  await linePage.locator('#timetableLineSearch').fill('Media Cadiz');
  assert.equal(await linePage.locator('#timetableLineKind').isVisible(),false);
  assert.equal(await linePage.locator('#timetableLineList .timetable-line-option').count(),1,'la búsqueda cruza todos los tipos');
  assert.match(await linePage.locator('#timetableLineList .timetable-line-option-ends').innerText(),/Cádiz/);
  assert.match(await linePage.locator('#timetableLineStatus').innerText(),new RegExp(bilbao),'buscar conserva la línea elegida');
  assert.ok(await linePage.locator('#timetableMap .vialab-line-selected').count()>0);
  await linePage.locator('#timetableLineSearch').fill('');
  assert.equal(await linePage.locator('#timetableLineList .selected').getAttribute('data-line-label'),bilbao,'borrar la búsqueda no cambia la línea');
  await linePage.locator('#timetableLineKind').selectOption('long_distance');
  assert.equal(await linePage.locator('#timetableLineList .selected').count(),0,'tras buscar no se vuelve a elegir una línea por defecto');
  assert.equal(await linePage.locator('#timetableMap .vialab-line-selected').count(),0,'sin línea elegida no queda recorrido en el mapa');
  await linePage.locator('#timetableLineSearch').fill('C-1 Sevilla');
  await linePage.locator('#timetableLineSearch').press('Enter');
  assert.equal(await linePage.locator('#timetableLineList .selected').getAttribute('data-line-label'),sevilla);
  assert.equal(await linePage.locator('#timetableLineStation').inputValue(),'51003');
  assert.deepEqual(lineErrors,[]);
  console.log('OK · línea de Cercanías separada por núcleo y hora estimada del tablón');
  await linePage.close();
} finally {await browser.close();}
