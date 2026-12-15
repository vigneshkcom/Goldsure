import test from 'node:test';
import assert from 'node:assert/strict';
import {availableDates,bookingLimit,dataforcePendingWorkers,scheduleDates,unavailableFor} from '../electrician-availability/availability.js';
import {syncSchedule} from '../lib/electrician-schedule-sync.js';
import {buildAreaRoutePreview,lookupArea} from '../lib/electrician-route-suggestions.js';
import handler from '../api/smoke-alarms/google-key.js';

test('Peter booking sync uses confirmed Dataforce ID 1015 and keeps the requested roster limits',async()=>{
  assert.ok(!dataforcePendingWorkers.includes('Peter'));
  assert.deepEqual(availableDates.filter(day=>day.electricians.includes('Peter')).map(day=>[day.date,bookingLimit(day.date,'Peter')]),[
    ['2026-12-07',8],['2026-12-08',4],['2026-12-21',7]
  ]);
  assert.equal(unavailableFor('2026-12-17','Peter'),'Not available');
  assert.ok(scheduleDates.find(day=>day.date==='2026-12-17').electricians.includes('Peter'));
  const names=[...new Set(availableDates.flatMap(day=>day.electricians))];
  const payload={cursor:names.indexOf('Peter')},writes=[];
  const result=await syncSchedule({
    env:{SUPABASE_URL:'https://db.invalid',SUPABASE_SERVICE_ROLE_KEY:'test'},
    fetchImpl:async(url,init)=>url.includes('/rpc/')?Response.json([{payload}]):(writes.push(JSON.parse(init.body)),new Response(null,{status:204})),
    client:{authenticate:async()=>{},appointments:async(id,start,end)=>{
      assert.equal(id,1015);assert.ok(start<='2026-12-07');assert.ok(end>'2026-12-21');
      return [{appointmentId:1,scheduledDate:'2026-12-07T09:00:00',duration:60}];
    }}
  });
  assert.equal(result.synced,'Peter');
  assert.equal(writes.at(-1).payload.workers.Peter.workerId,1015);
  assert.equal(writes.at(-1).payload.workers.Peter.appointments[0].date,'2026-12-07');
});

test('Peter route preview resolves his East Brisbane base and confirmed worker ID',()=>{
  const result=buildAreaRoutePreview({name:'Peter',date:'2026-12-07',appointments:[
    {appointmentId:1,customerId:1,scheduledDate:'2026-12-07T09:00:00'}
  ]},lookupArea('East Brisbane 4169'),new Map([[1,{suburb:'East Brisbane',postcode:'4169'}]]),'AM');
  assert.ok(result);assert.equal(result.workerId,1015);assert.deepEqual(result.appointmentIds,['1']);
});

function response() {return {statusCode:200,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};}
async function withMock(fn){
  const beforeFetch=global.fetch,beforeEnv={...process.env};
  process.env.DATAFORCE_CLIENT_ID='test';process.env.DATAFORCE_CLIENT_SECRET='test';
  global.fetch=async(url,init={})=>{
    if(String(url).endsWith('/authorization/token'))return Response.json({access_token:'fixture'});
    if(String(url).includes('/appointments/search')){
      const filters=JSON.parse(init.body).filterGroups[0].filters;
      const id=Number(filters.find(f=>f.propertyName==='fieldworkerId').value);
      const start=filters.find(f=>f.propertyName==='scheduledDate'&&f.operator==='GTE').value;
      const end=filters.find(f=>f.propertyName==='scheduledDate'&&f.operator==='LT').value;
      const records=id===1015?[['2026-12-07',7],['2026-12-08',4],['2026-12-09',1],['2026-12-17',7],['2026-12-21',8]].flatMap(([date,count])=>Array.from({length:count},(_,i)=>({appointmentId:date+'-'+i,customerId:1,scheduledDate:date+'T09:00:00',completionStatusDescription:'Booked'}))).filter(a=>a.scheduledDate>=start&&a.scheduledDate<end):[];
      return Response.json({records,totalCount:records.length});
    }
    if(String(url).includes('/customers/id/'))return Response.json({streetNo:'12',streetName:'Park Avenue',suburb:'East Brisbane',postCode:'4169'});
    throw Error('Unexpected request '+url);
  };
  try {await fn();}finally{global.fetch=beforeFetch;process.env=beforeEnv;}
}

test('team route endpoint accepts Peter Bakker and reads his own Dataforce appointments',()=>withMock(async()=>{
  const res=response();
  await handler({method:'POST',headers:{},body:{action:'team-worker-schedule',date:'2026-12-07',workerId:1015}},res);
  assert.equal(res.statusCode,200);assert.equal(res.body.fieldworker.name,'Peter Bakker');assert.equal(res.body.jobs.length,7);
  assert.match(res.body.jobs[0].address,/East Brisbane/);
}));

test('Peter booking suggestions respect his roster dates and daily caps, including the four-job day',()=>withMock(async()=>{
  const res=response();
  await handler({method:'POST',headers:{'x-forwarded-for':'peter-test'},body:{action:'team-booking-suggestions',address:'4169',startDate:'2026-12-07',days:20}},res);
  assert.equal(res.statusCode,200);
  assert.deepEqual(res.body.candidates.filter(row=>row.electrician.id===1015).map(row=>row.date),['2026-12-07']);
}));
