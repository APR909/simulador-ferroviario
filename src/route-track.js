/** OSM corridor next to a scheduled station chord. The chord is not the track. */

const SPAIN_BOXES=[
  {south:35.0,north:44.5,west:-10.0,east:5.0},
  {south:27.4,north:29.9,west:-18.6,east:-13.0},
];

export function inSpainExtract(lat,lon) {
  return SPAIN_BOXES.some(box=>lat>=box.south && lat<=box.north && lon>=box.west && lon<=box.east);
}

function toXY(lat,lon,lat0) {
  const kx=111320*Math.cos(lat0*Math.PI/180), ky=110540;
  return [lon*kx, lat*ky];
}

function pointToSegmentMeters(lat,lon,a,b) {
  const lat0=(lat+a[0]+b[0])/3;
  const p=toXY(lat,lon,lat0), p1=toXY(a[0],a[1],lat0), p2=toXY(b[0],b[1],lat0);
  const dx=p2[0]-p1[0], dy=p2[1]-p1[1], length=dx*dx+dy*dy;
  const t=length ? Math.max(0,Math.min(1,((p[0]-p1[0])*dx+(p[1]-p1[1])*dy)/length)) : 0;
  return Math.hypot(p[0]-(p1[0]+t*dx), p[1]-(p1[1]+t*dy));
}

function segmentDistanceMeters(a1,a2,b1,b2) {
  return Math.min(
    pointToSegmentMeters(a1[0],a1[1],b1,b2),
    pointToSegmentMeters(a2[0],a2[1],b1,b2),
    pointToSegmentMeters(b1[0],b1[1],a1,a2),
    pointToSegmentMeters(b2[0],b2[1],a1,a2),
  );
}

function chordBoxes(points,padDeg) {
  const boxes=[];
  for(let i=1;i<points.length;i++) {
    const a=points[i-1], b=points[i];
    if(!a || !b || !a.every(Number.isFinite) || !b.every(Number.isFinite))continue;
    boxes.push({
      south:Math.min(a[0],b[0])-padDeg, north:Math.max(a[0],b[0])+padDeg,
      west:Math.min(a[1],b[1])-padDeg, east:Math.max(a[1],b[1])+padDeg,
      a,b,
    });
  }
  return boxes;
}

function featureBounds(points) {
  let south=Infinity,north=-Infinity,west=Infinity,east=-Infinity;
  for(const point of points) {
    if(!Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1]))continue;
    south=Math.min(south,point[0]); north=Math.max(north,point[0]);
    west=Math.min(west,point[1]); east=Math.max(east,point[1]);
  }
  return Number.isFinite(south) ? {south,north,west,east} : null;
}

function boxesOverlap(a,b) {
  return a.south<=b.north && a.north>=b.south && a.west<=b.east && a.east>=b.west;
}

/** Ways whose geometry stays near the scheduled chords. Never invents a path. */
export function corridorFeatures(features,points,{maxMeters=15000,groups=['highspeed','rail']}={}) {
  if(!Array.isArray(features) || !Array.isArray(points) || points.length<2)return [];
  const padDeg=Math.max(0.04,maxMeters/110540*1.4);
  const chords=chordBoxes(points,padDeg);
  if(!chords.length)return [];
  const allowed=new Set(groups);
  const selected=[];
  for(const feature of features) {
    if(!allowed.has(feature?.[1]) || !Array.isArray(feature[6]) || feature[6].length<2)continue;
    const bounds=featureBounds(feature[6]);
    if(!bounds)continue;
    const nearby=chords.filter(chord=>boxesOverlap(bounds,chord));
    if(!nearby.length)continue;
    let matched=false;
    for(const chord of nearby) {
      for(let i=1;i<feature[6].length;i++) {
        if(segmentDistanceMeters(feature[6][i-1],feature[6][i],chord.a,chord.b)<=maxMeters) {matched=true;break;}
      }
      if(matched)break;
    }
    if(matched)selected.push(feature);
  }
  return selected;
}

export function corridorLatLngs(features) {
  return features.map(feature=>feature[6]).filter(points=>Array.isArray(points) && points.length>1);
}

export function preferCorridorGroups(points,kind='') {
  const spanish=points.filter(point=>Array.isArray(point) && inSpainExtract(point[0],point[1]));
  if(spanish.length<2 && points.length>=2)return [];
  if(kind==='commuter' || kind==='Cercanías')return ['rail','highspeed','narrow'];
  return ['highspeed','rail'];
}

let networkPromise=null;
function validSpainNetwork(payload) {
  return Boolean(payload && Array.isArray(payload.features) && payload.counts);
}
async function fetchSpainNetwork({refresh=false}={}) {
  if(!refresh) {
    if(window.RAIL_SPAIN_SAMPLE?.features)return window.RAIL_SPAIN_SAMPLE;
    if(window.RAIL_SPAIN_NETWORK?.features)return window.RAIL_SPAIN_NETWORK;
  }
  const url=refresh ? `./data/espana-osm.json?t=${Date.now()}` : './data/espana-osm.json';
  const response=await fetch(url, refresh ? {cache:'no-store'} : undefined);
  if(!response.ok)throw new Error(`HTTP ${response.status}`);
  const payload=await response.json();
  if(!validSpainNetwork(payload))throw new Error('Formato nacional no válido');
  window.RAIL_SPAIN_NETWORK=payload;
  return payload;
}
export function loadSpainNetwork({refresh=false}={}) {
  if(refresh) {
    return fetchSpainNetwork({refresh:true}).then(payload=>{
      networkPromise=Promise.resolve(payload);
      return payload;
    });
  }
  if(networkPromise)return networkPromise;
  networkPromise=fetchSpainNetwork().catch(error=>{networkPromise=null;throw error;});
  return networkPromise;
}

/** Lightweight merged geometry for the first paint. Null when the full network is at hand or it fails. */
export async function loadSpainOverview() {
  if(networkPromise || window.RAIL_SPAIN_SAMPLE?.features || window.RAIL_SPAIN_NETWORK?.features)return null;
  try {
    const response=await fetch('./data/espana-osm-resumen.json');
    if(!response.ok)return null;
    const payload=await response.json();
    if(!payload?.counts || !payload.lines || !(payload.scale>0))return null;
    const lines={};
    for(const [group,encoded] of Object.entries(payload.lines)) {
      lines[group]=encoded.map(deltas=>{
        const points=[];let lat=0,lon=0;
        for(let i=0;i+1<deltas.length;i+=2) {lat+=deltas[i];lon+=deltas[i+1];points.push([lat/payload.scale,lon/payload.scale]);}
        return points;
      });
    }
    return {...payload,lines};
  } catch (_) {return null;}
}

export function prefersReducedMotion() {
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

/** Blink once for this long, then keep the selected stroke fully lit. */
export const SELECTED_LINE_PULSE_MS=3000;

let pulseKey='';
let pulseUntil=0;
let pulseTimer=0;

function settleSelectedLinePulse() {
  if(typeof document==='undefined')return;
  for(const node of document.querySelectorAll('.vialab-line-pulse'))node.classList.remove('vialab-line-pulse');
}

/** Start a 3 s blink for a new line, journey or track. The same key keeps its state. */
export function armSelectedLinePulse(key) {
  const next=key ? String(key) : '';
  if(!next) {
    pulseKey='';
    pulseUntil=0;
    if(pulseTimer){clearTimeout(pulseTimer);pulseTimer=0;}
    settleSelectedLinePulse();
    return;
  }
  if(next===pulseKey)return;
  settleSelectedLinePulse();
  pulseKey=next;
  if(pulseTimer){clearTimeout(pulseTimer);pulseTimer=0;}
  if(prefersReducedMotion()) {
    pulseUntil=0;
    return;
  }
  pulseUntil=Date.now()+SELECTED_LINE_PULSE_MS;
  pulseTimer=setTimeout(()=>{
    pulseTimer=0;
    pulseUntil=0;
    settleSelectedLinePulse();
  },SELECTED_LINE_PULSE_MS);
}

export function selectedLineClass() {
  if(prefersReducedMotion() || !pulseUntil || Date.now()>=pulseUntil)return 'vialab-line-selected';
  return 'vialab-line-selected vialab-line-pulse';
}
