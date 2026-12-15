import test from 'node:test';
import assert from 'node:assert/strict';
import {availableDates, bookingLimit, bookingWindowLimits, fieldworkerIds, dataforcePendingWorkers} from '../electrician-availability/availability.js';
import {syncSchedule} from '../lib/electrician-schedule-sync.js';
import {lookupArea,suggestRoutes,buildAreaRoutePreview} from '../lib/electrician-route-suggestions.js';
import handler from '../api/smoke-alarms/google-key.js';

test('Matthew is rostered December 21–23 (seven jobs) and 28 (five jobs), but not 29',()=>{
  const days=availableDates.filter(day=>day.electricians.includes('Matthew'));
  assert.deepEqual(days.map(day=>day.date), ['21','22','23','28'].map(day=>'2026-12-'+day));
  assert.equal(fieldworkerIds.Matthew,1018);
  assert.ok(!dataforcePendingWorkers.includes('Matthew'));
  for(const {date} of days) {
    const total = date === '2026-12-28' ? 5 : 7;
    assert.equal(bookingLimit(date,'Matthew'),total);
    assert.deepEqual(bookingWindowLimits(date,'Matthew'),{AM:Math.ceil(total/2),PM:Math.floor(total/2)});
  }
});

test('Matthew can start routes around Cornubia, not distant suburbs, and previews use his confirmed home address',()=>{
  const row={date:'2026-12-21',name:'Matthew',appointments:[]};
  for(const area of ['Cornubia 4130','4130','Shailer Park 4128']) {
    const result=suggestRoutes([row],lookupArea(area),new Map(),{});
    assert.deepEqual(result.matches.map(m=>m.window),['AM','PM']);
    for(const match of result.matches) {
      const preview=buildAreaRoutePreview(row,lookupArea(area),new Map(),match.window);
      assert.equal(preview.workerId,1018);
      assert.equal(preview.homeAddress,'6 Barina Court, Cornubia QLD 4130, Australia');
      assert.equal(match.windowRemaining,match.window === 'AM' ? 4 : 3);
    }
  }
  assert.deepEqual(suggestRoutes([row],lookupArea('Elanora 4221'),new Map(),{}).matches,[]);
});

test('Matthew existing jobs stay in place; additional stops head towards Cornubia',()=>{
  const row={date:'2026-12-21',name:'Matthew',appointments:[{appointmentId:1,customerId:1,scheduledDate:'2026-12-21T10:00:00',duration:30}]};
  const near=new Map([[1,{suburb:'Cornubia',postcode:'4130'}]]);
  const farther=suggestRoutes([row],lookupArea('Shailer Park 4128'),near,{}, {durationMinutes:30}).matches;
  assert.ok(farther.length);
  assert.ok(farther.every(match=>match.routePlans.every(plan=>plan.insertPosition===0)));
  const far=new Map([[1,{suburb:'Shailer Park',postcode:'4128'}]]);
  const closer=suggestRoutes([row],lookupArea('Cornubia 4130'),far,{}, {durationMinutes:30}).matches;
  assert.ok(closer.length);
  assert.ok(closer.every(match=>match.routePlans.every(plan=>plan.insertPosition===1)));
  assert.equal(buildAreaRoutePreview(row,lookupArea('Cornubia 4130'),far,'AM').homeAddress,'6 Barina Court, Cornubia QLD 4130, Australia');
});

test('Matthew sync reads Dataforce worker 1018 and retains other workers',async()=>{
  const names=[...new Set(availableDates.flatMap(day=>day.electricians))];
  let saved;
  const result=await syncSchedule({
    env:{SUPABASE_URL:'https://fixture.test',SUPABASE_SERVICE_ROLE_KEY:'fixture'},
    fetchImpl:async(url,init)=>url.includes('/rpc/')
      ? Response.json([{payload:{cursor:names.indexOf('Matthew'),workers:{John:{workerId:1016,appointments:[],updatedAt:'old'}}}}])
      : (saved=JSON.parse(init.body),new Response(null,{status:204})),
    client:{authenticate:async()=>{},appointments:async id=>{
      assert.equal(id,1018);
      return [{appointmentId:101,scheduledDate:'2026-12-21T09:00:00',duration:60}];
    }}
  });
  assert.equal(result.synced,'Matthew');
  assert.equal(saved.payload.workers.Matthew.workerId,1018);
  assert.equal(saved.payload.workers.Matthew.appointments[0].date,'2026-12-21');
  assert.equal(saved.payload.workers.John.workerId,1016);
});

test('team route endpoint accepts Matthew and reads his Dataforce appointments',async()=>{
  const oldFetch=global.fetch,oldEnv={...process.env};
  process.env.DATAFORCE_CLIENT_ID='matthew-fixture';process.env.DATAFORCE_CLIENT_SECRET='fixture';
  global.fetch=async(url,init={})=>{
    if(String(url).endsWith('/authorization/token'))return Response.json({access_token:'fixture'});
    const filters=JSON.parse(init.body).filterGroups[0].filters;
    assert.equal(filters.find(f=>f.propertyName==='fieldworkerId').value,'1018');
    return Response.json({records:[],totalCount:0});
  };
  const res={status(code){this.code=code;return this;},json(body){this.body=body;}};
  try{
    await handler({method:'POST',headers:{},body:{action:'team-worker-schedule',date:'2026-12-21',workerId:1018}},res);
    assert.equal(res.code,200);
    assert.equal(res.body.fieldworker.name,'Matthew Spence');assert.deepEqual(res.body.jobs,[]);
  }finally{global.fetch=oldFetch;process.env=oldEnv;}
});
