// Optional live smoke test: no fixtures, counts naturally vary with time.
// Point VIALAB_STATIC_URL at a published site or at the output of scripts/preparar_publicacion.py.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const base=process.env.VIALAB_STATIC_URL||'http://127.0.0.1:8001';
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
try {
 const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('response',async r=>{if(/radardetrenes\.com\/api\/v1\/fleet|\/api\/renfe-rt/.test(r.url()))console.log(r.url(),r.status(),'CORS:',(await r.allHeaders())['access-control-allow-origin']);});
 await page.goto(base+'/?lang=es&nofailover=1',{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>/^\d{1,3}(\.\d{3})+$/.test(document.querySelector('#nationalWayCount')?.textContent||''),null,{timeout:60000});
 await page.waitForFunction(()=>!document.querySelector('#nationalAVStatus')?.textContent.includes('Consultando'),null,{timeout:40000});
 const worker=await page.evaluate(()=>Boolean(window.VIALAB_LIVE_PROXY));
 if(worker)await page.waitForFunction(()=>/DATOS PARCIALES|RECIENTE|FEED ANTIGUO|SIN DATOS|SIN SERVIDOR/.test(document.querySelector('#cancelBadge')?.textContent||''),null,{timeout:40000});
 await page.waitForFunction(()=>/DATO ANTIGUO|INSTANTÁNEA|FECHA DESCONOCIDA|PUBLICACIÓN RECIENTE/.test(document.querySelector('#ltvBadge')?.textContent||''),null,{timeout:40000});
 const status=await page.locator('#nationalAVStatus').innerText(),cc=await page.locator('#nationalCCStatus').innerText();
 console.log('AV/LD/MD:',await page.locator('#nationalAVCount').innerText(),status);
 console.log('Cercanías:',await page.locator('#nationalCCCount').innerText(),cc);
 console.log('Alta velocidad:',await page.locator('#nationalExpressCount').innerText());
 console.log('Cancelaciones:',await page.locator('#cancelBadge').textContent(),'LTV:',await page.locator('#ltvBadge').textContent());
 assert.match(status,/Renfe GTFS-RT|RadarDeTrenes/);assert.match(cc,/Renfe GTFS-RT|RadarDeTrenes/);
 const badge=await page.locator('#cancelBadge').textContent();
 const unavailable=await page.locator('.national-cancellations').evaluate(node=>node.classList.contains('is-static-unavailable'));
 if(worker){
  // The Worker serves cancellations to the static site.
  assert.doesNotMatch(badge,/NO DISPONIBLE AQUÍ|SIN SERVIDOR/);assert.equal(unavailable,false);
 } else {
  assert.match(badge,/NO DISPONIBLE AQUÍ|SIN SERVIDOR/);assert.equal(unavailable,true);
  assert.match(await page.locator('.cancel-static-note').innerText(),/servidor\.py/);
 }
 assert.match(await page.locator('#ltvBadge').textContent(),/DATO ANTIGUO|INSTANTÁNEA|FECHA DESCONOCIDA|PUBLICACIÓN RECIENTE/);assert.deepEqual(errors,[]);
} finally {await browser.close();}
