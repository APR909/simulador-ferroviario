// Match current, attributed fleet observations to scheduled Renfe journeys.
// A match enriches the live card with planned stops; it does not prove the
// actual path taken, nor turn a scheduled arrival into a real arrival.
import { gtfsServiceStart, madridCalendarDate } from './timetable.js?v=50';

const liveJourneyDayMs=86400000;
const liveJourneyAfterArrivalMs=6*60*60*1000;
const liveJourneyBeforeDepartureMs=2*60*60*1000;
const liveJourneyIndexCache=new WeakMap();
function liveJourneyCode(value) {
  if(typeof value!=='string' || !/^\d{1,12}$/.test(value.trim()))return '';
  return value.trim().replace(/^0+(?=\d)/,'');
}
function liveJourneyKey(feed,train,origin,destination) {
  const parts=[liveJourneyCode(train),liveJourneyCode(origin),liveJourneyCode(destination)];
  return [0,1].includes(feed) && parts.every(Boolean) ? `${feed}|${parts.join('|')}` : '';
}
function liveJourneyPatternIndex(index) {
  let groups=liveJourneyIndexCache.get(index);
  if(groups)return groups;
  groups=new Map();
  for(const pattern of index.patterns || []) {
    const visits=pattern.visits || [];
    if(visits.length<2)continue;
    const key=liveJourneyKey(pattern.feed,pattern.code,visits[0].station.code,visits.at(-1).station.code);
    if(!key)continue;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(pattern);
  }
  liveJourneyIndexCache.set(index,groups);return groups;
}

/** Results are keyed by the source identity; zero or multiple candidates are
 * deliberately left unmatched, even when the train number alone is equal. */
export function matchLiveJourneys(index,vehicles,now=Date.now()) {
  const result=new Map();
  if(!index || !Number.isFinite(index.first) || !Number.isInteger(index.days) || !Array.isArray(vehicles) || !Number.isFinite(now))return result;
  const date=madridCalendarDate(now),civil=date ? Date.parse(`${date}T00:00:00Z`) : NaN;
  if(!Number.isFinite(civil))return result;
  const today=Math.floor((civil-index.first)/liveJourneyDayMs),days=[];
  for(let dayIndex=Math.max(0,today-3);dayIndex<=Math.min(index.days-1,today+1);dayIndex++) {
    const serviceDate=new Date(index.first+dayIndex*liveJourneyDayMs).toISOString().slice(0,10);
    if(!index.serviceStarts.has(dayIndex))index.serviceStarts.set(dayIndex,gtfsServiceStart(serviceDate));
    const serviceStart=index.serviceStarts.get(dayIndex);
    if(Number.isFinite(serviceStart))days.push({dayIndex,serviceDate,serviceStart,bit:1n<<BigInt(dayIndex)});
  }
  const groups=liveJourneyPatternIndex(index);
  for(const vehicle of vehicles) {
    if(!vehicle || typeof vehicle.id!=='string' || !vehicle.id || vehicle.route_ambiguous)continue;
    const feed=vehicle.source==='cercanias' || vehicle.type==='commuter' ? 1 :
      vehicle.source==='larga_distancia' || vehicle.type==='long_distance' ? 0 : -1;
    const key=liveJourneyKey(feed,vehicle.label,vehicle.origin_code,vehicle.destination_code);
    if(!key)continue;
    const matches=[];
    for(const pattern of groups.get(key) || [])for(const day of days) {
      if(!(pattern.mask&day.bit))continue;
      const first=pattern.visits[0],last=pattern.visits.at(-1);
      const departure=day.serviceStart+first.departure*1000,arrival=day.serviceStart+last.arrival*1000;
      if(departure>now+liveJourneyBeforeDepartureMs || arrival<now-liveJourneyAfterArrivalMs)continue;
      matches.push({pattern,dayIndex:day.dayIndex,serviceStart:day.serviceStart,serviceDate:day.serviceDate,
        departure,arrival,key:`${pattern.id}:${day.dayIndex}`});
    }
    // Official Renfe fixes carry the run resolved from the trip update.
    const chosen=vehicle.journey_key ? matches.filter(match=>match.key===vehicle.journey_key) : matches;
    if(chosen.length===1)result.set(vehicle.id,chosen[0]);
  }
  return result;
}

/** The detected train for one scheduled journey, or null if none or several. */
export function liveIdForJourney(matches,journeyKey) {
  if(!matches || typeof journeyKey!=='string' || !journeyKey)return null;
  let found=null;
  for(const [id,match] of matches) {
    if(match?.key!==journeyKey)continue;
    if(found)return null;
    found=id;
  }
  return found;
}

const scheduledDayMs=86400000;
/** Official scheduled journey for a train that is no longer in the realtime
 * snapshot, looked up by feed, train number and service date. The service
 * calendar (already resolved into each pattern mask) decides which dates run.
 * Returns null when nothing matches or when more than one journey could be the
 * train, so no timetable is guessed. Scheduled times never prove the train ran. */
export function scheduledJourneyForTrain(index,vehicle,now=Date.now()) {
  if(!index || !Array.isArray(index.patterns) || !vehicle || typeof vehicle!=='object' || !Number.isFinite(now))return null;
  const feed=vehicle.source==='cercanias' || vehicle.type==='commuter' ? 1 :
    vehicle.source==='larga_distancia' || vehicle.type==='long_distance' ? 0 : -1;
  const train=liveJourneyCode(vehicle.label);
  if(feed<0 || !train)return null;
  const date=madridCalendarDate(now),civil=date ? Date.parse(date+'T00:00:00Z') : NaN;
  if(!Number.isFinite(civil))return null;
  const today=Math.floor((civil-index.first)/scheduledDayMs);
  const runsOn=dayIndex=>Number.isInteger(dayIndex) && dayIndex>=0 && dayIndex<index.days;
  const startOf=dayIndex=>{
    if(!index.serviceStarts.has(dayIndex))index.serviceStarts.set(dayIndex,gtfsServiceStart(new Date(index.first+dayIndex*scheduledDayMs).toISOString().slice(0,10)));
    return index.serviceStarts.get(dayIndex);
  };
  const build=(pattern,dayIndex)=>{
    const serviceStart=startOf(dayIndex);
    if(!Number.isFinite(serviceStart))return null;
    return {pattern,dayIndex,serviceStart,serviceDate:new Date(index.first+dayIndex*scheduledDayMs).toISOString().slice(0,10),
      departure:serviceStart+pattern.visits[0].departure*1000,arrival:serviceStart+pattern.visits.at(-1).arrival*1000,
      key:pattern.id+':'+dayIndex};
  };
  const patterns=index.patterns.filter(pattern=>pattern.feed===feed && liveJourneyCode(pattern.code)===train && pattern.visits?.length>=2);
  // The run resolved while the train was visible pins the exact journey and day.
  const pinned=/^(\d+):(\d+)$/.exec(typeof vehicle.journey_key==='string' ? vehicle.journey_key : '');
  if(pinned) {
    const pattern=patterns.find(item=>item.id===Number(pinned[1])),dayIndex=Number(pinned[2]);
    if(!pattern || !runsOn(dayIndex) || dayIndex>today || dayIndex<today-1 || !(pattern.mask&(1n<<BigInt(dayIndex))))return null;
    return build(pattern,dayIndex);
  }
  const candidates=[];
  for(const dayIndex of [today-1,today]) {
    if(!runsOn(dayIndex))continue;
    for(const pattern of patterns) {
      if(!(pattern.mask&(1n<<BigInt(dayIndex))))continue;
      const journey=build(pattern,dayIndex);
      if(!journey)continue;
      // Yesterday's service day only counts while that run can still be under way.
      if(dayIndex===today-1 && journey.arrival<now-liveJourneyAfterArrivalMs)continue;
      candidates.push(journey);
    }
  }
  if(vehicle.route_ambiguous)return null;
  const origin=liveJourneyCode(vehicle.origin_code),destination=liveJourneyCode(vehicle.destination_code);
  if(origin && destination) {
    const sameRoute=candidates.filter(journey=>
      liveJourneyCode(journey.pattern.visits[0].station.code)===origin && liveJourneyCode(journey.pattern.visits.at(-1).station.code)===destination);
    if(sameRoute.length)return sameRoute.length===1 ? sameRoute[0] : null;
    // Known endpoints that match no scheduled run: do not fall back to another route.
    return null;
  }
  return candidates.length===1 ? candidates[0] : null;
}
