// Optional live smoke test: no fixtures, counts naturally vary with time.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const base=process.env.VIALAB_STATIC_URL||'http://127.0.0.1:8001';
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
try {
 const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('response',async r=>{if(r.url().startsWith('https://radardetrenes.com/api/v1/fleet'))console.log('Radar:',r.status(),'CORS:',(await r.allHeaders())['access-control-allow-origin']);});
 await page.goto(base+'/?lang=es',{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>/^\d{1,3}(\.\d{3})+$/.test(document.querySelector('#nationalWayCount')?.textContent||''),null,{timeout:60000});
 await page.waitForFunction(()=>!document.querySelector('#nationalAVStatus')?.textContent.includes('Consultando'),null,{timeout:40000});
 const status=await page.locator('#nationalAVStatus').innerText(),cc=await page.locator('#nationalCCStatus').innerText();
 console.log('AV/LD/MD:',await page.locator('#nationalAVCount').innerText(),status);
 console.log('Cercanías:',await page.locator('#nationalCCCount').innerText(),cc);
 console.log('Alta velocidad:',await page.locator('#nationalExpressCount').innerText());
 console.log('Cancelaciones:',await page.locator('#cancelBadge').innerText(),'LTV:',await page.locator('#ltvBadge').innerText());
 assert.match(status,/RadarDeTrenes/);assert.match(status,/consulta directa desde el navegador/);
 assert.match(cc,/RadarDeTrenes/);assert.match(await page.locator('#cancelBadge').textContent(),/NO DISPONIBLE AQUÍ|SIN SERVIDOR/);
 assert.equal(await page.locator('.national-cancellations').evaluate(node=>node.classList.contains('is-static-unavailable')),true);
 assert.match(await page.locator('.cancel-static-note').innerText(),/servidor\.py/);
 assert.match(await page.locator('#ltvBadge').innerText(),/DATO ANTIGUO|INSTANTÁNEA|FECHA DESCONOCIDA/);assert.deepEqual(errors,[]);
} finally {await browser.close();}
