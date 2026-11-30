import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import handler from '../api/smoke-alarms/send.js';
const json=(body,status=200)=>new Response(JSON.stringify(body),{status});
const token='123e4567-e89b-12d3-a456-426614174000';
const body=()=>({quote_token:token,customer_name:'Test Customer',customer_phone:'0412345678',to_email:'test@example.com',customer_type:'digital',agent_name:'Test',service_type:'Installation Quote',ceiling_type:'normal',alarm_qty:4,ctrl_qty:0,fee_label:'Booking Fee',fee_amount:'$33.00',send_sms:false});
const response=()=>({statusCode:200,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}});
async function run(fetchImpl,callback){
 const oldFetch=globalThis.fetch;const oldEnv=process.env;
 process.env={SUPABASE_URL:'https://database.example',SUPABASE_SERVICE_ROLE_KEY:'service',HOSTINGER_MAILBOX_RESOURCE_ID:'mailbox',HOSTINGER_MAIL_API_TOKEN:'mail-token'};
 globalThis.fetch=fetchImpl;
 try{await callback();}finally{globalThis.fetch=oldFetch;process.env=oldEnv;}
}
test('duplicate blocks email, SMS, attachments and GHL before any delivery',async()=>{
 const calls=[];
 await run(async(url,init)=>{calls.push({url,init});return json({ok:false,code:'CUSTOMER_ALREADY_HAS_QUOTE',duplicate:{quote_token:token}});},async()=>{
  const res=response();await handler({method:'POST',body:body()},res);
  assert.equal(res.statusCode,409);
  assert.equal(res.body.code,'CUSTOMER_ALREADY_HAS_QUOTE');
  assert.equal(res.body.tracker_url,'/smoke-alarms/quote-tracker.html?quote_token='+token);
  assert.equal(calls.length,1);
  assert.match(calls[0].url,/rpc\/reserve_smoke_staff_quote$/);
 });
});
test('database failure blocks sending instead of skipping the duplicate check',async()=>{
 const calls=[];
 await run(async(url)=>{calls.push(url);return json({},503);},async()=>{
  const res=response();await handler({method:'POST',body:body()},res);
  assert.equal(res.statusCode,503);assert.equal(calls.length,1);
 });
});
test('new quote is saved before its first customer email and never inserted after sending',async()=>{
 const calls=[];
 await run(async(url,init={})=>{
  calls.push({url,init});
  if(url.endsWith('/rpc/reserve_smoke_staff_quote')){
   const quote=JSON.parse(init.body).p_quote;
   assert.equal(quote.grand_total_numeric,425);
   return json({ok:true,quote:{...quote,id:1,quote_revision:1}});
  }
  if(url.endsWith('.pdf'))return json({},404);
  if(url.includes('api.mail.hostinger.com'))return json({});
  if(init.method==='PATCH')return new Response(null,{status:204});
  throw Error('Unexpected request '+url);
 },async()=>{
  const res=response();await handler({method:'POST',body:body()},res);
  assert.equal(res.statusCode,200);
  const firstEmail=calls.findIndex(c=>c.url.includes('api.mail.hostinger.com'));
  assert.ok(firstEmail>0);
  assert.match(calls[0].url,/reserve_smoke_staff_quote/);
  assert.equal(calls.some(c=>c.url.endsWith('/quote_emails')&&c.init.method==='POST'),false);
 });
});
test('an update uses the stored recipient and the same quote token',async()=>{
 const sent=[];let claim;
 const stored={...body(),customer_email:'stored@example.com',customer_name:'Stored Customer',customer_address:'12 Example Street, Brisbane QLD 4000',customer_phone:'0412345678',quote_revision:4};
 await run(async(url,init={})=>{
  if(url.includes('/quote_emails?')&&init.method!=='PATCH')return json([stored]);
  if(url.endsWith('/rpc/reserve_smoke_staff_quote')){
   claim=JSON.parse(init.body);
   return json({ok:true,quote:{...claim.p_quote,id:1,quote_revision:5}});
  }
  if(url.endsWith('.pdf'))return json({},404);
  if(url.includes('api.mail.hostinger.com')){sent.push(JSON.parse(init.body));return json({});}
  if(init.method==='PATCH')return new Response(null,{status:204});
  throw Error('Unexpected request '+url);
 },async()=>{
  const res=response();await handler({method:'POST',body:{...body(),update_quote_token:token,expected_revision:4,to_email:'wrong@example.com',alarm_qty:5}},res);
  assert.equal(res.statusCode,200);
  assert.equal(claim.p_update_token,token);assert.equal(claim.p_expected_revision,4);
  assert.equal(claim.p_quote.customer_email,'stored@example.com');
  assert.equal(claim.p_quote.quote_token,token);
  const customerMail=sent.find(m=>m.to?.includes('stored@example.com'));
  assert.ok(customerMail);assert.match(customerMail.subject,/Updated/);
  assert.equal(sent.some(m=>m.to?.includes('wrong@example.com')),false);
 });
});
for(const code of ['QUOTE_CHANGED','QUOTE_LOCKED']){
 test(code+' update sends no email',async()=>{
  const calls=[];
  await run(async(url,init={})=>{
   calls.push(url);
   if(url.includes('/quote_emails?'))return json([{...body(),customer_email:'test@example.com'}]);
   if(url.includes('/rpc/'))return json({ok:false,code});
   throw Error('Unexpected external delivery '+url);
  },async()=>{
   const res=response();await handler({method:'POST',body:{...body(),update_quote_token:token,expected_revision:1}},res);
   assert.equal(res.statusCode,409);assert.equal(calls.length,2);
  });
 });
}
test('builder and tracker scripts compile with duplicate blocking and revisions',async()=>{
 for(const file of ['smoke-alarms/smoke-alarm.html','smoke-alarms/quote-tracker.html']){
  const source=await readFile(new URL('../'+file,import.meta.url),'utf8');
  for(const script of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)){
   assert.doesNotThrow(()=>new Function(script[1]),file);
  }
 }
});
