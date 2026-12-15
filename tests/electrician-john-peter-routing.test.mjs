import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {availableDates,bookingLimit,bookingWindowLimits,fieldworkerIds} from '../electrician-availability/availability.js';
import {suggestRoutes,lookupArea,buildAreaRoutePreview} from '../lib/electrician-route-suggestions.js';
import {checkInsertionTiming} from '../lib/electrician-route-fit.js';
import {syncSchedule} from '../lib/electrician-schedule-sync.js';
import handler from '../api/electrician-availability.js';
import routeHandler from '../api/smoke-alarms/google-key.js';


test('a first-booking preview can draw one suggested stop from the base and back',async()=>{
 const html=readFileSync(new URL('../route-planner/index.html',import.meta.url),'utf8');
 for(const match of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g))new vm.Script(match[1]);
 const compute=html.slice(html.indexOf('      async function computeBrowserRoute()'),html.indexOf('      function applyRouteOrder('));
 const ready=html.slice(html.indexOf('      function canPlanRoute()'),html.indexOf('      function renderJobs()'));
 let request;
 const context={state:{jobs:[{appointmentId:'suggested-booking',address:'Wynnum West QLD 4178 Australia',isSuggested:true}]},
  elements:{startAddress:{value:'Manly West QLD 4179 Australia'},returnToStart:{checked:true},routeMode:{value:'scheduled'}},
  suggestedPreview:{homeAddress:'Manly West QLD 4179 Australia'},loadMaps:async()=>{},
  google:{maps:{importLibrary:async()=>({Route:{computeRoutes:async req=>(request=req,{routes:[{
   durationMillis:600000,distanceMeters:5000
  }]})}})}},googleMapsDirectionsUrl:addresses=>addresses.join('|')};
 vm.runInNewContext(ready+compute+'\nthis.ready=canPlanRoute;this.compute=computeBrowserRoute;',context);
 assert.equal(context.ready(),true);
 const route=await context.compute();
 assert.equal(request.origin,'Manly West QLD 4179 Australia');
 assert.equal(request.destination,request.origin);
 assert.equal(request.intermediates.length,1);assert.match(request.intermediates[0].location,/Wynnum West/);
 assert.equal(request.optimizeWaypointOrder,false);
 assert.equal(route.orderedStopIds[0],'suggested-booking');
 context.state.jobs=[];assert.equal(context.ready(),false);
});
const dates=['07','08','09','10','11','14','15','16','17','18','21','22','23'].map(day=>'2026-12-'+day);
test('John has thirteen December weekdays, six jobs daily and Dataforce ID 1016',()=>{
 assert.equal(fieldworkerIds.John,1016);
 assert.deepEqual(availableDates.filter(day=>day.date.startsWith('2026-12-')&&day.electricians.includes('John')).map(day=>day.date),dates);
 for(const date of dates){assert.equal(bookingLimit(date,'John'),6);assert.deepEqual(bookingWindowLimits(date,'John'),{AM:3,PM:3});}
});

test('John sync reads his confirmed worker, retaining other worker snapshots',async()=>{
 const names=[...new Set(availableDates.flatMap(day=>day.electricians))];
 const payload={cursor:names.indexOf('John'),workers:{Peter:{workerId:1015,appointments:[],updatedAt:'old'}}};
 let saved;
 const result=await syncSchedule({env:{SUPABASE_URL:'https://fixture.test',SUPABASE_SERVICE_ROLE_KEY:'test'},
 fetchImpl:async(url,init)=>url.includes('/rpc/')?Response.json([{payload}]):(saved=JSON.parse(init.body),new Response(null,{status:204})),
 client:{authenticate:async()=>{},appointments:async id=>{assert.equal(id,1016);return [];}}});
 assert.equal(result.synced,'John');assert.equal(saved.payload.workers.John.workerId,1016);
 assert.equal(saved.payload.workers.Peter.workerId,1015);
});

test('empty days start only in the home suburb or one adjoining suburb, with driving checks',()=>{
 for(const [name,date,home,near,far] of [
  ['John','2026-12-07','Manly West 4179','Wynnum West 4178','Ipswich 4305'],
  ['Peter','2026-12-08','East Brisbane 4169','Kangaroo Point 4169','Elanora 4221']
 ]){
  const row={name,date,appointments:[]};
  for(const area of [home,near]){
   const matches=suggestRoutes([row],lookupArea(area),new Map(),{}, {maxOptions:18}).matches;
   assert.deepEqual(matches.map(m=>m.window),['AM','PM']);
   assert.ok(matches.every(m=>m.startingRoute&&m.routePlans.length));
   assert.equal(matches[0].remaining,bookingLimit(date,name));
   const preview=buildAreaRoutePreview(row,lookupArea(area),new Map(),'AM');
   assert.equal(preview.workerId,fieldworkerIds[name]);
   assert.deepEqual(preview.appointmentIds,[]);assert.ok(preview.homeAddress);
  }
  assert.equal(suggestRoutes([row],lookupArea(far),new Map(),{}).matches.length,0);
  assert.equal(suggestRoutes([{...row,appointments:null}],lookupArea(home),new Map(),{}).matches.length,0);
 }
});

test('fresh empty John and Peter days reach the availability API; stale days do not',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-03T00:00:00Z')});
 const oldFetch=global.fetch,oldEnv={...process.env};
 process.env.SUPABASE_URL='https://cache.test';process.env.SUPABASE_SERVICE_ROLE_KEY='test';
 let stale=false;
 global.fetch=async()=>Response.json([{payload:{workers:Object.fromEntries(['John','Peter'].map(name=>[name,{
  workerId:fieldworkerIds[name],updatedAt:new Date(Date.now()-(stale?660000:1000)).toISOString(),appointments:[]
 }]))}}]);
 async function request(area){
  const res={setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;}};
  await handler({method:'POST',headers:{'x-forwarded-for':'john-peter-seed'},body:{area}},res);assert.equal(res.code,200);return res.body;
 }
 try{
  const john=(await request('Manly West 4179')).candidates.filter(m=>m.name==='John');
  assert.ok(john.some(m=>m.date==='2026-12-07'&&m.routePreview.workerId===1016));
  assert.ok(john.every(m=>dates.includes(m.date)&&m.remaining===6));
  assert.equal(new Set(john.map(m=>m.date)).size,13);
  const peter=(await request('East Brisbane 4169')).candidates.filter(m=>m.name==='Peter');
  assert.ok(peter.some(m=>m.date==='2026-12-08'&&m.remaining===4));
  assert.ok(peter.some(m=>m.date==='2026-12-21'&&m.remaining===8));
  assert.ok(!peter.some(m=>m.date==='2026-12-17'));
  stale=true;assert.equal((await request('Manly West 4179')).candidates.length,0);
 }finally{global.fetch=oldFetch;process.env=oldEnv;}
});

test('browser keeps both electricians and both windows on the same date, removing duplicates only',async()=>{
 const source=readFileSync(new URL('../electrician-availability/route-check.js',import.meta.url),'utf8')
 .replace(/^import .*;\n/,'').replace(/^export /gm,'')+'\nthis.check=verifyRouteCandidates;';
 const context={checkInsertionTiming,window:{google:{maps:{importLibrary:async()=>({Route:{computeRoutes:async()=>({
  routes:[{legs:[{durationMillis:300000},{durationMillis:300000}]}]
 })}})}}}};
 vm.runInNewContext(source,context);
 const plan={before:{lat:-27.4,lon:153},target:{lat:-27.41,lon:153.01},after:{lat:-27.4,lon:153},
 previousEnd:480,nextStart:960,windowStart:480,windowEnd:720,durationMinutes:60};
 const candidates=['John','Peter'].flatMap(name=>['AM','PM'].map(window=>({
  name,date:'2026-12-07',window,routePlans:[{...plan,windowStart:window==='AM'?480:720,windowEnd:window==='AM'?720:960}]
 })));
 const result=await context.check([...candidates,candidates[0]]);
 assert.equal(result.matches.length,4);assert.equal(result.incomplete,false);
});

test('John route endpoint accepts 1016 and requests his own Dataforce jobs',async()=>{
 const oldFetch=global.fetch,oldEnv={...process.env};
 process.env.DATAFORCE_CLIENT_ID='fixture';process.env.DATAFORCE_CLIENT_SECRET='fixture';
 global.fetch=async(url,init={})=>{
  if(String(url).endsWith('/authorization/token'))return Response.json({access_token:'fixture'});
  const filters=JSON.parse(init.body).filterGroups[0].filters;
  assert.equal(filters.find(f=>f.propertyName==='fieldworkerId').value,'1016');
  return Response.json({records:[],totalCount:0});
 };
 const res={status(code){this.code=code;return this;},json(body){this.body=body;}};
 try{await routeHandler({method:'POST',headers:{},body:{action:'team-worker-schedule',date:'2026-12-07',workerId:1016}},res);
 assert.equal(res.code,200);assert.equal(res.body.fieldworker.name,'John Willoughby');assert.deepEqual(res.body.jobs,[]);
 }finally{global.fetch=oldFetch;process.env=oldEnv;}
});
