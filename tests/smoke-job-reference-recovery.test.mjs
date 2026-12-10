import test from 'node:test';
import assert from 'node:assert/strict';
import {queueSmokeJobReference} from '../lib/smoke-job-reference-outbox.js';
import {reconcileSmokeJobReferences} from '../lib/smoke-job-reference-recovery.js';
import {smokeJobTrackingCode} from '../lib/dataforce-smoke-quote.js';
import {followupFixture} from './helpers/smoke-followup-fixture.mjs';

const token='123e4567-e89b-12d3-a456-426614174000';
const env={SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture',DATAFORCE_CLIENT_ID:'fixture',DATAFORCE_CLIENT_SECRET:'fixture'};
function fixture() {
  const outbox=followupFixture(), state={outbox,calls:[],latest:token,link:true,job:{jobId:37785,trackingCode:smokeJobTrackingCode(token)},ghlCalls:[]};
  const fetchImpl=async(url,init={})=>{
    state.calls.push({url:String(url),method:init.method||'GET'});
    if(String(url).includes('/smoke_dataforce_job_references'))return outbox.fetch(String(url).replace('/smoke_dataforce_job_references','/smoke_payment_followups'),init);
    if(String(url).includes('/smoke_ghl_quote_links'))return Response.json(state.link?[{contact_id:'contact'}]:[]);
    if(String(url).endsWith('/rpc/latest_smoke_job_reference_quote'))return Response.json(state.latest);
    if(String(url).endsWith('/authorization/token'))return Response.json({access_token:'fixture'});
    if(String(url).endsWith('/jobs/37785'))return Response.json(state.job);
    if(String(url).includes('/smoke_booking_payments'))return Response.json([{job_id:state.manualJobId}]);
    if(String(url).includes('/quote_emails'))return Response.json([{customer_email:'test@example.com',customer_address:'14 Lamberth Rd E, Heritage Park QLD 4118',accepted_at:'2026-12-09T00:00:00Z'}]);
    if(String(url).endsWith('/customers/id/501'))return Response.json({email:'test@example.com',streetNo:'14',streetName:'LAMBERTH',streetType:'ROAD',streetTypeSuffix:'E',suburb:'HERITAGE PARK',postCode:4118,state:'QLD'});
    throw new Error('Unexpected API call '+url);
  };
  const syncGhl=async(options)=>{state.ghlCalls.push(options);return state.ghlResult||{synced:true,jobIdFieldUpdated:true};};
  state.queue=()=>queueSmokeJobReference({quoteToken:token,jobId:37785,env,fetchImpl});
  state.run=()=>reconcileSmokeJobReferences({env,fetchImpl,syncGhl});
  return state;
}

test('recovered job updates GHL once without creating jobs or posting payments',async()=>{
  const s=fixture();await s.queue();await s.queue();
  assert.equal(s.outbox.rows.size,1);
  assert.equal((await s.run()).synced,1);
  assert.equal(s.ghlCalls[0].dataforceJobId,37785);
  await s.run();assert.equal(s.ghlCalls.length,1);
  assert.equal(s.calls.some(c=>/\/ledger|\/jobs$/.test(c.url)),false);
});

for(const manualJobId of [37785,37786])test('untracked staff jobs require a verified server binding '+manualJobId,async()=>{
  const s=fixture();await s.queue();s.job={jobId:37785,customerId:501};s.manualJobId=manualJobId;
  const result=await s.run();
  assert.equal(result.synced,manualJobId===37785?1:0);
  assert.equal(s.ghlCalls.length,manualJobId===37785?1:0);
  if(s.ghlCalls.length)assert.equal(s.ghlCalls[0].dataforceWaiting,false);
});

test('missing GHL field retries independently and preserves the same job',async()=>{
  const s=fixture();await s.queue();s.ghlResult={synced:true,jobIdFieldUpdated:false,jobIdFieldReason:'field-update-failed-503'};
  assert.equal((await s.run()).retried,1);
  const row=s.outbox.rows.get(token);assert.match(row.last_error,/503/);assert.equal(row.completed_at,null);
  assert.equal((await s.run()).retried,0);
  row.next_attempt_at=new Date(0).toISOString();s.ghlResult=null;
  assert.equal((await s.run()).synced,1);assert.equal(s.ghlCalls.length,2);
});

test('a newer quote on the CRM card prevents an old job from overwriting it',async()=>{
  const s=fixture();await s.queue();s.latest='newer-accepted-quote';
  assert.equal((await s.run()).superseded,1);assert.equal(s.ghlCalls.length,0);
  assert.equal(s.calls.some(c=>c.url.endsWith('/jobs/37785')),false);
});

for(const job of [{jobId:37785,trackingCode:'another-quote'},{jobId:37785,trackingCode:smokeJobTrackingCode(token),statusDescription:'Cancelled'}]) {
  test('mismatched/cancelled job never reaches GHL '+JSON.stringify(job),async()=>{
    const s=fixture();await s.queue();s.job=job;
    assert.equal((await s.run()).retried,1);assert.equal(s.ghlCalls.length,0);
  });
}

test('concurrent workers and expired leases recover without repeated GHL updates',async()=>{
  const s=fixture();await s.queue();
  Object.assign(s.outbox.rows.get(token),{lock_token:'abandoned',locked_until:new Date(Date.now()-1000).toISOString()});
  const results=await Promise.all([s.run(),s.run()]);
  assert.equal(results.reduce((n,r)=>n+r.synced,0),1);assert.equal(s.ghlCalls.length,1);
});
