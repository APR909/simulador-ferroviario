import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { armSelectedLinePulse, corridorFeatures, inSpainExtract, loadSpainOverview, selectedLineClass, SELECTED_LINE_PULSE_MS } from '../src/route-track.js';

function meters(lat,lon,a,b) {
  const lat0=(lat+a[0]+b[0])/3, kx=111320*Math.cos(lat0*Math.PI/180), ky=110540;
  const p=[lon*kx,lat*ky], p1=[a[1]*kx,a[0]*ky], p2=[b[1]*kx,b[0]*ky];
  const dx=p2[0]-p1[0], dy=p2[1]-p1[1], length=dx*dx+dy*dy;
  const t=length ? Math.max(0,Math.min(1,((p[0]-p1[0])*dx+(p[1]-p1[1])*dy)/length)) : 0;
  return Math.hypot(p[0]-(p1[0]+t*dx), p[1]-(p1[1]+t*dy));
}

test('el extracto OSM cubre la península y Canarias, no Francia', () => {
  assert.equal(inSpainExtract(40.42,-3.70),true);
  assert.equal(inSpainExtract(28.47,-16.25),true);
  assert.equal(inSpainExtract(43.30,5.38),false);
});

test('el corredor OSM recoge la vía curva y deja fuera un tramo lejano', () => {
  const chord=[[40.40,-3.70],[41.65,-0.91]];
  const curved=[
    [1,'highspeed','AVE','','','rail',[[40.40,-3.70],[40.93,-2.62],[41.65,-0.91]],{}],
    [2,'rail','lejos','','','rail',[[42.80,-1.60],[42.90,-1.50]],{}],
  ];
  const found=corridorFeatures(curved,chord,{maxMeters:15000,groups:['highspeed','rail']});
  assert.deepEqual(found.map(feature=>feature[0]),[1]);
  const gps=[40.93,-2.62];
  assert.ok(meters(gps[0],gps[1],chord[0],chord[1])>3000,'la cuerda Zaragoza–Madrid no pasa por Sigüenza');
  assert.ok(meters(gps[0],gps[1],curved[0][6][1],curved[0][6][2])<200);
});

test('la LAV Madrid–Barcelona OSM pasa junto a un GPS real de Sigüenza', async () => {
  const data=JSON.parse(await readFile(new URL('../data/espana-osm.json',import.meta.url),'utf8'));
  const chord=[[40.406442,-3.690886],[41.658658,-0.911269]];
  const gps=[40.94128,-2.616115];
  const found=corridorFeatures(data.features,chord,{maxMeters:10000,groups:['highspeed']});
  assert.ok(found.length>10,'debe recuperar el corredor de alta velocidad');
  let best=Infinity;
  for(const feature of found) {
    for(let i=1;i<feature[6].length;i++) best=Math.min(best,meters(gps[0],gps[1],feature[6][i-1],feature[6][i]));
  }
  assert.ok(best<250,`el GPS debe quedar sobre la vía OSM, no a ${best.toFixed(0)} m`);
  assert.ok(meters(gps[0],gps[1],chord[0],chord[1])>3000);
});

test('el trazo seleccionado parpadea 3 s, queda fijo y se rearma al cambiar de selección', t => {
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const node={classList:{names:new Set(['vialab-line-selected','vialab-line-pulse']),remove(name){this.names.delete(name);}}};
  globalThis.window={matchMedia:()=>({matches:false})};
  globalThis.document={querySelectorAll:()=>[node]};
  armSelectedLinePulse('');
  armSelectedLinePulse('line:a');
  assert.equal(selectedLineClass(),'vialab-line-selected vialab-line-pulse');
  armSelectedLinePulse('line:a');
  t.mock.timers.tick(SELECTED_LINE_PULSE_MS-1);
  assert.equal(selectedLineClass(),'vialab-line-selected vialab-line-pulse');
  t.mock.timers.tick(1);
  assert.equal(selectedLineClass(),'vialab-line-selected');
  assert.equal(node.classList.names.has('vialab-line-pulse'),false);
  armSelectedLinePulse('line:b');
  assert.equal(selectedLineClass(),'vialab-line-selected vialab-line-pulse');
  armSelectedLinePulse('');
});

test('con movimiento reducido el trazo queda iluminado sin parpadeo', () => {
  globalThis.window={matchMedia:()=>({matches:true})};
  globalThis.document={querySelectorAll:()=>[]};
  armSelectedLinePulse('');
  armSelectedLinePulse('track:9');
  assert.equal(selectedLineClass(),'vialab-line-selected');
  armSelectedLinePulse('');
});

test('la vista ligera decodifica deltas y cede ante el extracto completo', async t=>{
  globalThis.window={};
  t.after(()=>{delete globalThis.window;});
  const body={counts:{rail:1},total:1,scale:10000,lines:{rail:[[400000,-30000,100,-50]]}};
  const mocked=t.mock.method(globalThis,'fetch',async()=>Response.json(body));
  assert.deepEqual((await loadSpainOverview()).lines,{rail:[[[40,-3],[40.01,-3.005]]]});
  window.RAIL_SPAIN_SAMPLE={features:[]};
  assert.equal(await loadSpainOverview(),null);
  assert.equal(mocked.mock.callCount(),1);
  delete window.RAIL_SPAIN_SAMPLE;
  mocked.mock.mockImplementation(async()=>new Response('',{status:404}));
  assert.equal(await loadSpainOverview(),null);
});
