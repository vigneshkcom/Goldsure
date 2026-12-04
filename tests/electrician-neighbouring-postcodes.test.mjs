import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {suggestRoutes,lookupArea} from '../lib/electrician-route-suggestions.js';
import {checkInsertionTiming} from '../lib/electrician-route-fit.js';
import handler from '../api/electrician-availability.js';

const bookings=[
  {
    "worker": "John",
    "time": "2026-12-07T11:00:00+11:00",
    "duration": 60,
    "suburb": "CRESTMEAD",
    "postcode": "4132"
  },
  {
    "worker": "John",
    "time": "2026-12-07T12:00:00+11:00",
    "duration": 60,
    "suburb": "DAISY HILL",
    "postcode": "4127"
  },
  {
    "worker": "John",
    "time": "2026-12-07T15:00:00+11:00",
    "duration": 60,
    "suburb": "ORMISTON",
    "postcode": "4160"
  },
  {
    "worker": "Peter",
    "time": "2026-12-07T07:45:00+11:00",
    "duration": 60,
    "suburb": "KANGAROO POINT",
    "postcode": "4169"
  },
  {
    "worker": "Peter",
    "time": "2026-12-07T08:45:00+11:00",
    "duration": 60,
    "suburb": "CARINA HEIGHTS",
    "postcode": "4152"
  },
  {
    "worker": "Peter",
    "time": "2026-12-07T09:45:00+11:00",
    "duration": 60,
    "suburb": "HOLLAND PARK",
    "postcode": "4121"
  },
  {
    "worker": "Peter",
    "time": "2026-12-07T10:45:00+11:00",
    "duration": 60,
    "suburb": "YERONGA",
    "postcode": "4104"
  },
  {
    "worker": "Peter",
    "time": "2026-12-07T11:45:00+11:00",
    "duration": 60,
    "suburb": "WEST END",
    "postcode": "4101"
  },
  {
    "worker": "Peter",
    "time": "2026-12-07T13:00:00+11:00",
    "duration": 60,
    "suburb": "TOOWONG",
    "postcode": "4066"
  },
  {
    "worker": "Peter",
    "time": "2026-12-07T14:00:00+11:00",
    "duration": 60,
    "suburb": "PADDINGTON",
    "postcode": "4064"
  }
];
const locations=new Map(bookings.map((booking,index)=>[index+1,{suburb:booking.suburb,postcode:booking.postcode}]));
const schedule=['John','Peter'].map(name=>({name,date:'2026-12-07',
 appointments:bookings.flatMap((booking,index)=>booking.worker===name?[{
  appointmentId:index+1,customerId:index+1,scheduledDate:booking.time,duration:booking.duration
 }]:[])
}));
function candidates(area,maxOptions=36) {
 return suggestRoutes(schedule,lookupArea(area),locations,{}, {maxOptions}).matches;
}
test('John 4133 checks both adjoining suburbs before dropping the Monday AM result',()=>{
 const matches=candidates('4133',1);
 assert.equal(matches.length,1);
 assert.equal(matches[0].name,'John');assert.equal(matches[0].window,'AM');
 const addresses=new Set(matches[0].routePlans.map(plan=>plan.targetAddress));
 assert.ok(addresses.has('Logan Reserve QLD 4133 Australia'));
 assert.ok(addresses.has('Waterford West QLD 4133 Australia'));
 assert.ok(!addresses.has('Chambers Flat QLD 4133 Australia'),'two suburbs away is not an adjoining route');
 assert.ok(candidates('4132').some(match=>match.name==='John'&&match.window==='AM'));
});
test('Peter is not a Logan option and his packed Monday has no extra 60-minute gap',()=>{
 assert.ok(candidates('4133').every(match=>match.name!=='Peter'));
 const peter=candidates('4169').filter(match=>match.name==='Peter');
 assert.ok(peter.length);
 assert.ok(peter.every(match=>match.window==='PM'),'overbooked AM remains blocked');
 assert.ok(peter.every(match=>match.routePlans.every(plan=>checkInsertionTiming(plan,[0,0])===null)),
  'even zero driving time cannot fit 60 minutes plus the booking buffer before 4 pm');
});
test('adjoining booked routes stay visible without declaring them verified availability',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-04T00:00:00Z')});
 const oldFetch=global.fetch,oldEnv={...process.env};
 process.env.SUPABASE_URL='https://cache.test';process.env.SUPABASE_SERVICE_ROLE_KEY='fixture';
 const workers=Object.fromEntries(schedule.map(row=>[row.name,{updatedAt:new Date().toISOString(),appointments:row.appointments.map(a=>({...a,date:row.date}))}]));
 global.fetch=async()=>Response.json([{payload:{workers,locations:Object.fromEntries(locations)}}]);
 const request=async area=>{
  const res={setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;}};
  await handler({method:'POST',headers:{'x-real-ip':'neighbor-regression'},body:{area}},res);
  assert.equal(res.code,200);return res.body;
 };
 try{
  const nearby=await request('4133');
  const john=nearby.bookedRoutes.find(row=>row.name==='John'&&row.date==='2026-12-07');
  assert.ok(john);assert.equal(john.nearby,true);assert.equal(john.window,'AM');
  assert.equal(john.unavailableReason,'No verified slot');
  assert.ok(!nearby.bookedRoutes.some(row=>row.name==='Peter'));
  assert.deepEqual(nearby.matches,[],'the browser must still verify actual driving');
  const exact=await request('4132');
  assert.equal(exact.bookedRoutes.find(row=>row.name==='John'&&row.date==='2026-12-07').nearby,false);
 }finally{global.fetch=oldFetch;process.env=oldEnv;}
});
const checkSource=readFileSync(new URL('../electrician-availability/route-check.js',import.meta.url),'utf8')
 .replace(/^import .*;\n/,'').replace(/^export /gm,'')+'\nthis.check=verifyRouteCandidates;';
function checker(computeRoutes){
 const context={checkInsertionTiming,console:{warn(){}},window:{google:{maps:{importLibrary:async()=>({Route:{computeRoutes}})}}}};
 vm.runInNewContext(checkSource,context);return context.check;
}
test('driving verification tries the next suburb and uses the successful route preview',async()=>{
 let calls=0;
 const match=candidates('4133')[0];
 const original=match.routePlans[0].targetAddress;
 const result=await checker(async request=>{
  calls++;
  const target=request.intermediates[0].location;
  const first=match.routePlans[0].target;
  const fails=target.lat===first.lat&&target.lng===first.lon;
  return {routes:[{legs:[{durationMillis:300000},{durationMillis:fails?10800000:300000}]}]};
 })([{...match,routePreview:{address:original}}]);
 assert.ok(calls>=2);assert.equal(result.matches.length,1);
 assert.notEqual(result.matches[0].routePreview.address,original);
 assert.match(result.matches[0].routePreview.address,/Waterford West|Logan Reserve/);
});
test('one failed driving request does not hide the remaining valid suburb plans',async()=>{
 let calls=0;
 const match=candidates('4133')[0];
 const result=await checker(async()=>{
  if(++calls===1)throw new Error('transient routing error');
  return {routes:[{legs:[{durationMillis:300000},{durationMillis:300000}]}]};
 })([match]);
 assert.equal(result.matches.length,1);
 assert.equal(result.incomplete,true);
});
