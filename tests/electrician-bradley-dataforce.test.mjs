import test from 'node:test';
import assert from 'node:assert/strict';
import {suggestRoutes,lookupArea,buildAreaRoutePreview} from '../lib/electrician-route-suggestions.js';
import handler from '../api/smoke-alarms/google-key.js';

test('Bradley empty shifts start from Greenbank with confirmed ID and exact home address',()=>{
 for(const [date,windows] of [['2026-12-16',['PM']],['2026-12-21',['AM','PM']]]) {
  const row={date,name:'Bradley',appointments:[]};
  const result=suggestRoutes([row],lookupArea('Greenbank 4124'),new Map(),{});
  assert.deepEqual(result.matches.map(m=>m.window),windows);
  for(const match of result.matches) {
   const preview=buildAreaRoutePreview(row,lookupArea('Greenbank 4124'),new Map(),match.window);
   assert.equal(preview.workerId,1017);
   assert.equal(preview.homeAddress,'11 Jackson Place, Greenbank QLD 4124, Australia');
   assert.ok(match.routePlans.every(plan=>plan.windowStart >= (date==='2026-12-16'?840:480)));
  }
 }
});

test('new further Bradley stops are offered before closer booked jobs',()=>{
 const row={date:'2026-12-21',name:'Bradley',appointments:[{appointmentId:1,customerId:1,scheduledDate:'2026-12-21T10:00:00',duration:30}]};
 const places=new Map([[1,{suburb:'Greenbank',postcode:'4124'}]]);
 const matches=suggestRoutes([row],lookupArea('New Beith 4124'),places,{}, {durationMinutes:30}).matches;
 assert.ok(matches.length);
 assert.ok(matches.every(match=>match.routePlans.every(plan=>plan.insertPosition===0)));
});

test('new closer Bradley stops are offered after further booked jobs',()=>{
 const row={date:'2026-12-21',name:'Bradley',appointments:[{appointmentId:1,customerId:1,scheduledDate:'2026-12-21T09:00:00',duration:30}]};
 const places=new Map([[1,{suburb:'New Beith',postcode:'4124'}]]);
 const matches=suggestRoutes([row],lookupArea('Greenbank 4124'),places,{}, {durationMinutes:30}).matches;
 assert.ok(matches.length);
 assert.ok(matches.every(match=>match.routePlans.every(plan=>plan.insertPosition===1)));
 const preview=buildAreaRoutePreview(row,lookupArea('Greenbank 4124'),places,'AM');
 assert.equal(preview.homeAddress,'11 Jackson Place, Greenbank QLD 4124, Australia');
});

test('team route endpoint accepts Bradley and only reads Dataforce worker 1017',async()=>{
 const oldFetch=global.fetch,oldEnv={...process.env};
 process.env.DATAFORCE_CLIENT_ID='bradley-fixture';process.env.DATAFORCE_CLIENT_SECRET='fixture';
 global.fetch=async(url,init={})=>{
  if(String(url).endsWith('/authorization/token'))return Response.json({access_token:'fixture'});
  const filters=JSON.parse(init.body).filterGroups[0].filters;
  assert.equal(filters.find(f=>f.propertyName==='fieldworkerId').value,'1017');
  return Response.json({records:[],totalCount:0});
 };
 const res={status(code){this.code=code;return this;},json(body){this.body=body;}};
 try{
  await handler({method:'POST',headers:{},body:{action:'team-worker-schedule',date:'2026-12-16',workerId:1017}},res);
  assert.equal(res.code,200);assert.equal(res.body.fieldworker.name,'Bradley Hooke');assert.deepEqual(res.body.jobs,[]);
 }finally{global.fetch=oldFetch;process.env=oldEnv;}
});
