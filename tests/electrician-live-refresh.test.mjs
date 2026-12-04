import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import handler from '../api/electrician-availability.js';
import {syncSchedule} from '../lib/electrician-schedule-sync.js';

test('manual sync replaces counts without waiting for route enrichment', async () => {
  const writes = [];
  const result = await syncSchedule({enrich:false,
    env:{SUPABASE_URL:'https://db.test',SUPABASE_SERVICE_ROLE_KEY:'fixture'},
    fetchImpl:async (url, init) => url.includes('/rpc/')
      ? new Response(JSON.stringify([{payload:{locations:{7:{suburb:'Test'}}},failures:0}]))
      : (writes.push(JSON.parse(init.body)),new Response(null,{status:204})),
    client:{authenticate:async()=>{},appointments:async()=>[
      {appointmentId:2,customerId:7,scheduledDate:'2026-12-05T08:00:00',duration:60}],
      detail:async()=>assert.fail('manual counts refresh must not wait for customer enrichment')}
  });
  assert.equal(result.synced,'Gurdip');
  assert.equal(result.enriched,0);
  assert.deepEqual(writes.at(-1).payload.workers.Gurdip.appointments.map(a=>a.appointmentId),[2]);
  assert.equal(writes.at(-1).payload.locations[7].suburb,'Test');
  assert.equal(writes.at(-1).lease_token,null);
  assert.equal(writes.at(-1).next_attempt_at,null);
});

test('live refresh is opt-in, returns fresh counts and preserves upstream cooldowns', async t => {
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-04T00:00:00Z')});
  const originalFetch=global.fetch, originalEnv={...process.env};
  let payload={},occupied=false,claims=0,authCalls=0;
  process.env.SUPABASE_URL='https://db.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY='fixture';
  process.env.DATAFORCE_CLIENT_ID='fixture';
  process.env.DATAFORCE_CLIENT_SECRET='fixture';
  global.fetch=async (url, init={}) => {
    if(url.includes('/rpc/')) {
      claims++;
      return new Response(JSON.stringify(occupied?[]:[{payload,failures:0}]));
    }
    if(url.startsWith('https://db.test/')) {
      if(init.method==='PATCH') {payload=JSON.parse(init.body).payload;return new Response(null,{status:204});}
      return new Response(JSON.stringify([{payload,next_attempt_at:occupied?'2026-12-04T00:02:00Z':null}]));
    }
    if(url.endsWith('/authorization/token')) {authCalls++;return new Response(JSON.stringify({access_token:'fixture'}));}
    if(url.endsWith('/appointments/search')) return new Response(JSON.stringify({records:[
      {appointmentId:2,customerId:7,scheduledDate:'2026-12-04T08:00:00',duration:60}]}));
    assert.fail('Unexpected network call: '+url);
  };
  const request=async body=>{
    const res={setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
    await handler({method:'POST',headers:{'x-real-ip':'live-refresh-test'},body},res);
    return res;
  };
  try {
    assert.equal((await request({})).code,200);
    assert.equal(claims,0,'ordinary polling never calls Dataforce');
    const live=await request({refresh:true});
    assert.equal(live.code,200);
    assert.equal(live.body.refresh.synced,'Gurdip');
    assert.equal(live.body.matches.find(r=>r.name==='Gurdip'&&r.date==='2026-12-04').jobCount,1);
    assert.ok(live.body.refresh.workers.includes('John'));
    assert.equal(authCalls,1);
    occupied=true;
    const waiting=await request({refresh:true});
    assert.equal(waiting.body.refresh.skipped,true);
    assert.equal(authCalls,1,'lease or cooldown prevents additional upstream calls');
    assert.equal(waiting.body.matches.find(r=>r.name==='Gurdip'&&r.date==='2026-12-04').jobCount,1);
    assert.ok(waiting.body.retryAt);
    assert.equal((await request({refresh:true,area:'4000'})).code,400);
  } finally {global.fetch=originalFetch;process.env=originalEnv;}
});

const page=readFileSync(new URL('../electrician-availability/index.html',import.meta.url),'utf8');
const refreshSource=page.slice(page.indexOf('async function refreshLiveCounts()'),page.indexOf("refreshButton.addEventListener('click'"));
function browserHarness(lookup) {
  let cleared=0,closed=0;
  const busy=new Set();
  const context={refreshInProgress:false,refreshButton:{disabled:false,textContent:'Refresh now'},
    checkButton:{disabled:false},countsStatus:{textContent:''},
    monthsRoot:{setAttribute:key=>busy.add(key),removeAttribute:key=>busy.delete(key)},
    clearResults:()=>cleared++,searchResults:{close:()=>closed++},lookup,
    scheduleStatus:()=> 'Last Dataforce sync verified.',Date,Set,Error};
  vm.runInNewContext(refreshSource,context);
  return {context,busy,cleared:()=>cleared,closed:()=>closed};
}
test('button refreshes each worker, updates progress and prevents overlapping refreshes',async()=>{
  let calls=0,unblock;
  const gate=new Promise(resolve=>unblock=resolve);
  const h=browserHarness(async(area,refresh)=>{
    assert.equal(area,'');assert.equal(refresh,true);
    const turn=++calls;
    if(turn===1)await gate;
    return {refresh:{synced:turn===1?'Gurdip':'John',workers:['Gurdip','John']}};
  });
  const pending=h.context.refreshLiveCounts();
  assert.equal(h.context.refreshButton.disabled,true);
  assert.equal(h.context.checkButton.disabled,true);
  await h.context.refreshLiveCounts();
  assert.equal(calls,1);
  unblock();await pending;
  assert.equal(calls,2);
  assert.match(h.context.countsStatus.textContent,/Live refresh complete/);
  assert.equal(h.context.refreshButton.disabled,false);
  assert.equal(h.context.checkButton.disabled,false);
  assert.equal(h.context.refreshButton.textContent,'Refresh now');
  assert.equal(h.busy.size,0);
  assert.equal(h.cleared(),1);assert.equal(h.closed(),1);
});
test('button reports partial failure or an occupied sync and always unlocks controls',async()=>{
  for(const refresh of [{failed:true,retryInSeconds:120},{skipped:true}]) {
    const h=browserHarness(async()=>({refresh:{...refresh,workers:['Gurdip','John']}}));
    await h.context.refreshLiveCounts();
    assert.doesNotMatch(h.context.countsStatus.textContent,/Live refresh complete/);
    assert.match(h.context.countsStatus.textContent,/paused|already running/);
    assert.equal(h.context.refreshButton.disabled,false);
    assert.equal(h.context.refreshInProgress,false);
    assert.equal(h.context.checkButton.disabled,false);
  }
});
