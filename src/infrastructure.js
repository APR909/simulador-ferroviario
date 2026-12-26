// Static OpenStreetMap infrastructure. These objects do not describe the
// present signal aspect, a movement authority, or a validated route.
import { t, formatLocaleNumber } from './i18n.js';

const INFRA_TYPES = ['signal','switch','crossing','milestone'];
const INFRA_LIMIT = 600;
const INFRA_ZOOM = 12;
const INFRA_LABEL_KEYS = {signal:'infra.signal',switch:'infra.switch',crossing:'infra.crossing',milestone:'infra.milestone'};
const INFRA_COLORS = {signal:'#ad8dff',switch:'#58b8ce',crossing:'#f1b567',milestone:'#93a9a1'};
const INFRA_TAG_FIELDS = [
  ['ref','tag.ref'], ['operator','tag.operator'], ['railway:position:exact','tag.pkExact'], ['railway:position','tag.pk'],
  ['railway:signal:main','tag.mainSignal'], ['railway:signal:main:function','tag.osmFunction'],
  ['railway:signal:main:form','tag.osmForm'], ['railway:signal:direction','tag.signalDir'],
  ['railway:signal:position','tag.signalPos'],
  ['railway:signal:main:states','tag.possibleAspects'],
  ['railway:signal:speed_limit:speed','tag.osmSpeed'],
  ['railway:signal:electricity','tag.electrificationSignal'],
  ['railway:switch','tag.switchType'], ['railway:turnout_side','tag.turnoutSide'],
  ['railway:switch:electric','tag.electricSwitch'], ['railway:local_operated','tag.localOperated'],
  ['crossing:barrier','tag.barrier'], ['crossing:light','tag.crossingLight'], ['crossing:bell','tag.bell'],
  ['crossing:supervision','tag.supervision'], ['supervised','tag.supervised'],
];
const INFRA_TRACK_FIELDS = [
  ['ref','tag.ref'], ['railway','tag.trackType'], ['maxspeed','tag.maxspeed'],
  ['maxspeed:forward','tag.maxspeedFwd'], ['maxspeed:backward','tag.maxspeedBack'],
  ['gauge','tag.gauge'], ['electrified','tag.electrified'], ['voltage','tag.voltage'], ['frequency','tag.frequency'],
  ['operator','tag.operator'], ['owner','tag.owner'], ['usage','tag.usage'], ['service','tag.serviceTrack'],
  ['railway:track_ref','tag.trackRef'], ['tracks','tag.tracks'],
  ['railway:traffic_mode','tag.traffic'], ['passenger_lines','tag.passenger'],
  ['highspeed','tag.highspeed'], ['railway:asfa','ASFA'], ['railway:asfa_200','ASFA 200'],
  ['railway:etcs','ETCS'], ['construction:railway:etcs','tag.etcsConstruction'],
  ['railway:lzb','LZB'], ['railway:pzb','PZB'], ['railway:ato','ATO'], ['railway:atc','ATC'], ['railway:atp','ATP'],
  ['railway:bidirectional','tag.bidirectional'], ['railway:preferred_direction','tag.preferredDir'],
  ['bridge','tag.bridge'], ['tunnel','tag.tunnel'], ['layer','tag.layer'], ['location','tag.location'], ['start_date','tag.startDate'],
];
function infraLabel(category) {
  return t(INFRA_LABEL_KEYS[category] || 'infra.element');
}
function fieldLabel(label) {
  return label.includes('.') ? t(label) : label;
}

export function infrastructureCategory(kind) {
  return kind==='level_crossing' || kind==='crossing' ? 'crossing' : INFRA_TYPES.includes(kind) ? kind : null;
}
export function infrastructureTrackFields(tags) {
  const source=tags && typeof tags==='object' ? tags : {};
  return INFRA_TRACK_FIELDS.filter(([key])=>source[key]!==undefined && source[key]!==null && String(source[key]).trim()!=='')
    .map(([key,label])=>({key,label:fieldLabel(label),value:String(source[key])}));
}
function infrastructureElement(tag,text,className='') {
  const el=document.createElement(tag); if (className) el.className=className; el.textContent=text; return el;
}
function infrastructureRow(container,label,value) {
  const row=document.createElement('p'); row.className='infra-popup-row';
  const title=infrastructureElement('b',label+': '); row.append(title,document.createTextNode(String(value))); container.append(row);
}
function infrastructureRawTags(container,tags) {
  const entries=Object.entries(tags || {}).filter(([,value])=>value!==null && value!==undefined).sort(([a],[b])=>a.localeCompare(b));
  if (!entries.length) return;
  const details=document.createElement('details'), summary=infrastructureElement('summary',t('infra.rawTags',{n:entries.length}));
  details.className='infra-raw-tags'; details.append(summary);
  for (const [key,value] of entries) infrastructureRow(details,key,value);
  container.append(details);
}
function infrastructureOsmLink(container,kind,id) {
  if (!/^\d+$/.test(String(id))) return;
  const link=infrastructureElement('a',t('infra.osmLink',{kind,id}));
  link.href=`https://www.openstreetmap.org/${kind}/${id}`;link.target='_blank';link.rel='noopener noreferrer';link.className='infra-osm-link';container.append(link);
}

/** Build a safe DOM popup for either the national feature or a local way. */
export function infrastructureTrackPopup({id,tags={},name='',groupLabel=t('infra.defaultGroup')}) {
  const popup=document.createElement('div'); popup.className='national-popup infra-popup';
  popup.append(infrastructureElement('small',groupLabel+' · '+t('infra.osmData')));
  popup.append(infrastructureElement('strong',name || tags.name || t('infra.unnamedTrack')));
  const fields=infrastructureTrackFields(tags);
  if (!fields.length) popup.append(infrastructureElement('p',t('infra.noAttrs')));
  for (const field of fields) infrastructureRow(popup,field.label,field.value);
  infrastructureRawTags(popup,tags);
  popup.append(infrastructureElement('p',t('infra.trackCaution',{id}), 'infra-caution'));
  infrastructureOsmLink(popup,'way',id);
  return popup;
}

export function infrastructureNodePopup(feature) {
  const [id,, ,kind,tags]=feature, category=infrastructureCategory(kind);
  const popup=document.createElement('div'); popup.className='national-popup infra-popup';
  popup.append(infrastructureElement('small',`${infraLabel(category)} · ${t('infra.osmData')}`));
  popup.append(infrastructureElement('strong',tags?.name || (tags?.ref ? `${infraLabel(category)} ${tags.ref}` : infraLabel(category))));
  for (const [key,label] of INFRA_TAG_FIELDS) if (tags?.[key]!==undefined && String(tags[key]).trim()) infrastructureRow(popup,fieldLabel(label),tags[key]);
  infrastructureRawTags(popup,tags);
  popup.append(infrastructureElement('p',category==='signal' ? t('infra.signalCaution') : t('infra.nodeCaution'),'infra-caution'));
  infrastructureOsmLink(popup,'node',id);
  return popup;
}

let infrastructureDataPromise=null;
function validInfrastructure(data) {
  return Boolean(data && Array.isArray(data.features) && data.counts);
}
async function fetchInfrastructureData({refresh=false}={}) {
  if (!refresh && window.RAIL_INFRASTRUCTURE && validInfrastructure(window.RAIL_INFRASTRUCTURE)) {
    return window.RAIL_INFRASTRUCTURE;
  }
  const url=refresh ? `./data/infraestructura-osm.json?t=${Date.now()}` : './data/infraestructura-osm.json';
  const response=await fetch(url, refresh ? {cache:'no-store'} : undefined);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data=await response.json();
  if (!validInfrastructure(data)) throw new Error(t('infra.invalid'));
  window.RAIL_INFRASTRUCTURE=data;
  return data;
}
export function loadInfrastructureData({refresh=false}={}) {
  if (refresh) {
    return fetchInfrastructureData({refresh:true}).then(data=>{
      infrastructureDataPromise=Promise.resolve(data);
      return data;
    });
  }
  if (!infrastructureDataPromise) {
    infrastructureDataPromise=fetchInfrastructureData().catch(error=>{infrastructureDataPromise=null;throw error;});
  }
  return infrastructureDataPromise;
}

/** A single canvas per map; only visible nodes are turned into markers. */
export async function initializeInfrastructure(map, prefix, {canOpen=()=>true}={}) {
  const status=document.getElementById(`${prefix}InfraStatus`);
  const visible=kind=>Boolean(document.getElementById(`${prefix}Infra-${kind}`)?.checked);
  const layer=L.layerGroup().addTo(map);
  map.createPane('infra-osm'); map.getPane('infra-osm').style.zIndex='445';
  map.createPane('infra-highlight'); map.getPane('infra-highlight').style.zIndex='446';
  // A full-size Canvas must not intercept clicks intended for underlying ways.
  // Hit-test only the visible OSM points from the map's click event instead.
  map.getPane('infra-osm').style.pointerEvents='none';
  map.getPane('infra-highlight').style.pointerEvents='none';
  const renderer=L.canvas({pane:'infra-osm',padding:.2});
  let data, renderedNodes=[], highlight=null;
  const groups=Object.fromEntries(INFRA_TYPES.map(type=>[type,[]]));
  function applyInfrastructure(next) {
    data=next;
    for (const type of INFRA_TYPES) groups[type]=[];
    for (const item of data.features) {
      if (!Array.isArray(item) || item.length<5 || !Number.isFinite(item[1]) || !Number.isFinite(item[2])) continue;
      const type=infrastructureCategory(item[3]); if (type) groups[type].push(item);
    }
    for (const type of INFRA_TYPES) {
      const total=document.getElementById(`${prefix}InfraCount-${type}`);
      if (total) total.textContent=formatLocaleNumber(groups[type].length);
    }
  }
  try { applyInfrastructure(await loadInfrastructureData()); }
  catch (_) { status.textContent=t('infra.loadError'); return {render:()=>{}, locateExample:()=>null, reload:async()=>{throw new Error(t('infra.loadError'));}}; }
  function render() {
    layer.clearLayers(); renderedNodes=[];
    if (map.getZoom()<INFRA_ZOOM) {status.textContent=t('infra.zoom',{zoom:INFRA_ZOOM});return;}
    const enabled=INFRA_TYPES.filter(visible);
    if (!enabled.length) {status.textContent=t('infra.hidden');return;}
    const bounds=map.getBounds(), counts=Object.fromEntries(INFRA_TYPES.map(type=>[type,0]));
    let count=0, limited=false;
    for (const type of enabled) {
      for (const item of groups[type]) {
        if (!bounds.contains([item[1],item[2]])) continue;
        if (count>=INFRA_LIMIT) {limited=true;break;}
        L.circleMarker([item[1],item[2]],{
          pane:'infra-osm',renderer,radius:type==='signal' ? 5 : 4,weight:1.6,
          color:'#ffffff',fillColor:INFRA_COLORS[type],fillOpacity:.96,interactive:false,
        }).addTo(layer);
        renderedNodes.push(item); count++;counts[type]++;
      }
      if (limited) break;
    }
    const names={signal:t('infra.signalName'),switch:t('infra.switchName'),crossing:t('infra.crossingName'),milestone:t('infra.milestoneName')};
    const parts=enabled.map(type=>`${counts[type]} ${names[type]}`);
    status.textContent=t('infra.counts',{parts:parts.join(' · '),limit:limited ? t('infra.limit',{n:INFRA_LIMIT}) : ''});
    if (!count) status.textContent+=t('infra.incomplete');
  }
  for (const type of INFRA_TYPES) document.getElementById(`${prefix}Infra-${type}`)?.addEventListener('change',render);
  map.on('moveend',render);
  const exampleButton=document.getElementById(`${prefix}InfraExample`);
  if (exampleButton) exampleButton.disabled=false;
  function locateExample() {
    const example=groups.signal.find(item=>item[4]?.['railway:signal:main:states']) || groups.signal[0];
    if (!example) return null;
    const checkbox=document.getElementById(`${prefix}Infra-signal`);
    if (checkbox) checkbox.checked=true;
    map.setView([example[1],example[2]],16,{animate:false});
    render();
    if (highlight) map.removeLayer(highlight);
    highlight=L.circleMarker([example[1],example[2]],{
      pane:'infra-highlight',radius:12,weight:3,color:'#ffe08a',fillColor:'#ad8dff',fillOpacity:.35,interactive:false,
    }).addTo(map);
    L.popup().setLatLng([example[1],example[2]]).setContent(infrastructureNodePopup(example)).openOn(map);
    return example;
  }
  async function reload() {
    applyInfrastructure(await loadInfrastructureData({refresh:true}));
    render();
    return data;
  }
  map.on('click',event=>{
    if (!canOpen() || !renderedNodes.length) return;
    const target=map.latLngToContainerPoint(event.latlng);
    let best=null, distance=9;
    for (const item of renderedNodes) {
      const candidate=map.latLngToContainerPoint([item[1],item[2]]).distanceTo(target);
      if (candidate<distance) {best=item;distance=candidate;}
    }
    if (best) {
      event.infrastructureHandled=true;
      L.popup().setLatLng([best[1],best[2]]).setContent(infrastructureNodePopup(best)).openOn(map);
    }
  });
  render();
  window.addEventListener?.('vialab:langchange',()=>{
    applyInfrastructure(data);
    render();
  });
  return {render, locateExample, reload, sourceDate:()=>data?.source_date || null};
}
