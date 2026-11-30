import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/smoke-alarms/quotes.js';
import {withSmokeProductApi} from './helpers/smoke-product-api.mjs';
const token='a30debd7-9b35-4821-b335-328bd3a5aadb';
const response=()=>({statusCode:200,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}});
test('retry rejects invalid tokens before integrations',async()=>{
 const res=response(); await handler({method:'POST',body:{action:'retry-dataforce',token:'bad'}},res);
 assert.equal(res.statusCode,400);
});
test('retry rejects an internal acceptance without creating a job',async()=>{
 const saved={...process.env};const prior=globalThis.fetch;
 process.env.SUPABASE_URL='https://supabase.example';process.env.SUPABASE_ANON_KEY='anon';
 let calls=0;
 globalThis.fetch=async()=>{calls++;return new Response(JSON.stringify([{accepted:true,status:'accepted',accepted_at:null}]));};
 try{
  const res=response();await handler({method:'POST',body:{action:'retry-dataforce',token}},res);
  assert.equal(res.statusCode,409);assert.equal(calls,1);
 }finally{globalThis.fetch=prior;process.env=saved;}
});
test('retry reuses the tracked job and cannot change accepted quote details or send messages',async()=>{
 const saved={...process.env};const prior=globalThis.fetch;
 process.env.SUPABASE_URL='https://supabase.example';process.env.SUPABASE_ANON_KEY='anon';
 process.env.DATAFORCE_CLIENT_ID='client';process.env.DATAFORCE_CLIENT_SECRET='secret';
 delete process.env.GHL_PRIVATE_API_KEY; delete process.env.GHL_API_KEY;
 const calls=[];
 const quote={customer_name:'Test Customer',customer_email:'test@example.com',customer_address:'16 Moogerah Boulevard, Redbank Plains QLD 4301',accepted:true,status:'accepted',accepted_at:'2026-11-30T00:00:00Z',alarm_qty:6,ctrl_qty:1,alarm_unit_price:98,grand_total:531.05,service_type:'Installation Quote'};
 globalThis.fetch=withSmokeProductApi(async(url,init={})=>{
  const path=new URL(url).pathname;calls.push({path,init});
  if(path.endsWith('/quote_emails'))return new Response(JSON.stringify([quote]));
  if(path.endsWith('/authorization/token'))return new Response(JSON.stringify({access_token:'test'}));
  if(path.endsWith('/jobs/search'))return new Response(JSON.stringify({records:[{jobId:37552}]}));
  if(path.endsWith('/jobs/37552/appointments'))return new Response(JSON.stringify({records:[{appointmentId:700,workTypeId:62,completionStatusDescription:'Waiting',fieldworkerId:0,scheduledDate:null}]}));
  throw Error('Unexpected integration '+path);
 });
 try{
  const res=response();await handler({method:'POST',body:{action:'retry-dataforce',token,grand_total:1,customer_address:'Wrong address'}},res);
  assert.equal(res.statusCode,200);assert.equal(res.body.job_id,37552);
  assert.equal(calls.some(({init})=>init.method==='PATCH'),false);
  assert.equal(calls.some(({path})=>/customers$|jobs$|ledger|send|checkout/.test(path)),false);
 }finally{globalThis.fetch=prior;process.env=saved;}
});
