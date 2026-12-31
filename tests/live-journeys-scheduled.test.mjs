import test from 'node:test';
import assert from 'node:assert/strict';
import { indexTimetable } from '../src/timetable.js';
import { scheduledJourneyForTrain } from '../src/live-journeys.js';

// 2026-12-30 miércoles, 2026-12-31 jueves. Máscara: bit 0 = 30/12, bit 1 = 31/12.
const stops=[['10001','Origen',40.4,-3.7],['10002','Intermedia',40.3,-3.8],['10003','Destino',40.2,-3.9],['10004','Otro destino',40.1,-4.0]];
const visits=[0,13*3600+27*60,13*3600+27*60,1,13*3600+40*60,13*3600+40*60,2,14*3600+6*60,14*3600+6*60];
const base={schema:1,timezone:'Europe/Madrid',start_date:'2026-12-30',days:2,generated_at:'2026-12-30T00:00:00Z',
  sources:[{id:'av'},{id:'cer'}],stops,trips:[[1,'22216','C2','2',visits]]};
const noon=Date.parse('2026-12-31T13:30:00+01:00');
const train={id:'renfe:commuter:22216',label:'22216',type:'commuter',source:'cercanias',origin_code:'',destination_code:''};

test('tren sin datos en tiempo real: devuelve el horario programado de hoy por número y fecha',()=>{
  const journey=scheduledJourneyForTrain(indexTimetable(base),[train][0],noon);
  assert.ok(journey);
  assert.equal(journey.serviceDate,'2026-12-31');
  assert.equal(journey.pattern.visits.length,3);
  assert.equal(journey.departure,Date.parse('2026-12-31T13:27:00+01:00'));
});
test('respeta el calendario: si el tren no circula ese día no se muestra horario',()=>{
  const notToday={...base,trips:[[1,'22216','C2','1',visits]]};
  assert.equal(scheduledJourneyForTrain(indexTimetable(notToday),train,noon),null);
  assert.equal(scheduledJourneyForTrain(indexTimetable(base),{...train,label:'99999'},noon),null);
  assert.equal(scheduledJourneyForTrain(indexTimetable(base),{...train,type:'long_distance',source:'larga_distancia'},noon),null);
});
test('no elige entre varios viajes posibles con el mismo número',()=>{
  const other=[1,'22216','C2','2',[0,18*3600,18*3600,1,18*3600+600,18*3600+600,3,18*3600+1200,18*3600+1200]];
  const index=indexTimetable({...base,trips:[...base.trips,other]});
  assert.equal(scheduledJourneyForTrain(index,train,noon),null);
  const byRoute=scheduledJourneyForTrain(index,{...train,origin_code:'10001',destination_code:'10003'},noon);
  assert.equal(byRoute?.pattern.visits.at(-1).station.code,'10003');
  assert.equal(scheduledJourneyForTrain(index,{...train,origin_code:'10001',destination_code:'55555'},noon),null);
  assert.equal(scheduledJourneyForTrain(index,{...train,route_ambiguous:true},noon),null);
});
test('el viaje resuelto mientras el tren era visible fija el día de servicio',()=>{
  const index=indexTimetable(base);
  const id=index.patterns[0].id;
  assert.equal(scheduledJourneyForTrain(index,{...train,journey_key:id+':1'},noon)?.serviceDate,'2026-12-31');
  assert.equal(scheduledJourneyForTrain(index,{...train,journey_key:id+':0'},noon),null,'ayer ya terminado no se usa');
});
test('un servicio de ayer que pasa de medianoche sigue disponible; datos incompletos no',()=>{
  const overnight=[1,'22216','C2','1',[0,23*3600+30*60,23*3600+30*60,1,24*3600+20*60,24*3600+20*60,2,25*3600,25*3600]];
  const index=indexTimetable({...base,trips:[overnight]});
  assert.equal(scheduledJourneyForTrain(index,train,Date.parse('2026-12-31T00:40:00+01:00'))?.serviceDate,'2026-12-30');
  assert.equal(scheduledJourneyForTrain(index,train,noon),null);
  assert.equal(scheduledJourneyForTrain(null,train,noon),null);
  assert.equal(scheduledJourneyForTrain(index,null,noon),null);
  assert.equal(scheduledJourneyForTrain(index,{...train,label:'C2-abc'},noon),null);
});
