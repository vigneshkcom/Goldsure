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
test('an update saves edited contact details and sends to the edited recipient using the same quote token',async()=>{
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
  const res=response();await handler({method:'POST',body:{...body(),update_quote_token:token,expected_revision:4,to_email:'corrected@example.com',customer_name:'Corrected Customer',customer_phone:'0499887766',customer_address:'16 Moogerah Blvd, Redbank Plains QLD 4301',alarm_qty:5}},res);
  assert.equal(res.statusCode,200);
  assert.equal(claim.p_update_token,token);assert.equal(claim.p_expected_revision,4);
  assert.equal(claim.p_quote.customer_email,'corrected@example.com');
  assert.equal(claim.p_quote.customer_name,'Corrected Customer');
  assert.equal(claim.p_quote.customer_phone,'0499887766');
  assert.equal(claim.p_quote.customer_address,'16 Moogerah Blvd, Redbank Plains QLD 4301');
  assert.equal(claim.p_quote.quote_token,token);
  const customerMail=sent.find(m=>m.to?.includes('corrected@example.com'));
  assert.ok(customerMail);assert.match(customerMail.subject,/Updated/);
  assert.equal(sent.some(m=>m.to?.includes('stored@example.com')),false);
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

test('a changed contact colliding with another quote blocks every delivery',async()=>{
 const calls=[];
 await run(async(url,init={})=>{
  calls.push(url);
  if(url.includes('/quote_emails?'))return json([{...body(),customer_email:'test@example.com'}]);
  if(url.includes('/rpc/'))return json({ok:false,code:'CUSTOMER_ALREADY_HAS_QUOTE',duplicate:{quote_token:'other-quote'}});
  throw Error('Unexpected delivery '+url);
 },async()=>{
  const res=response();await handler({method:'POST',body:{...body(),update_quote_token:token,expected_revision:1,to_email:'existing@example.com',customer_phone:'0499887766'}},res);
  assert.equal(res.statusCode,409);assert.equal(res.body.code,'CUSTOMER_ALREADY_HAS_QUOTE');
  assert.match(res.body.tracker_url,/other-quote$/);assert.equal(calls.length,2);
 });
});
for(const address of ['16 Example Street, Sydney NSW 2000','Moogerah Blvd, Redbank Plains QLD 4301']){
 test('rejects changed incomplete or non-QLD address '+address,async()=>{
  let calls=0;
  await run(async()=>{calls++;return json([{...body(),customer_email:'test@example.com'}]);},async()=>{
   const res=response();await handler({method:'POST',body:{...body(),update_quote_token:token,expected_revision:1,customer_address:address}},res);
   assert.equal(res.statusCode,400);assert.equal(calls,1);
  });
 });
}
test('cached tracker clients can omit customer fields and retain stored details',async()=>{
 let claim;
 await run(async(url,init={})=>{
  if(url.includes('/quote_emails?'))return json([{...body(),customer_email:'stored@example.com'}]);
  if(url.includes('/rpc/')){claim=JSON.parse(init.body);return json({ok:false,code:'QUOTE_CHANGED'});}
  throw Error('Unexpected request '+url);
 },async()=>{
  const data=body();delete data.customer_name;delete data.customer_phone;delete data.to_email;
  await handler({method:'POST',body:{...data,update_quote_token:token,expected_revision:1}},response());
  assert.equal(claim.p_quote.customer_email,'stored@example.com');
  assert.equal(claim.p_quote.customer_name,'Test Customer');
  assert.equal(claim.p_quote.customer_phone,'0412345678');
 });
});

test('an updated quote SMS goes to the edited phone number',async()=>{
 let sms;
 await run(async(url,init={})=>{
  if(url.includes('/quote_emails?')&&init.method!=='PATCH')return json([{...body(),customer_email:'old@example.com'}]);
  if(url.includes('/rpc/')){const quote=JSON.parse(init.body).p_quote;return json({ok:true,quote:{...quote,quote_revision:2}});}
  if(url.endsWith('.pdf'))return json({},404);
  if(url.includes('api.mail.hostinger.com'))return json({});
  if(url.includes('sms_messages?'))return json([]);
  if(url.endsWith('/messages')){sms=JSON.parse(init.body);return json({id:'message-test'});}
  if(url.endsWith('/sms_messages'))return new Response(null,{status:201});
  if(init.method==='PATCH')return new Response(null,{status:204});
  throw Error('Unexpected request '+url);
 },async()=>{
  process.env.SMSGATE_USERNAME='user';process.env.SMSGATE_PASSWORD='password';
  const res=response();await handler({method:'POST',body:{...body(),update_quote_token:token,expected_revision:1,to_email:'edited@example.com',customer_phone:'0499887766',send_sms:true}},res);
  assert.equal(res.statusCode,200);assert.equal(res.body.sms_sent,true);
  assert.deepEqual(sms.phoneNumbers,['+61499887766']);
 });
});

test('another property uses the stored customer, a fresh token and the new address before any delivery',async()=>{
 let claim;const sent=[];
 const stored={...body(),customer_email:'stored@example.com',customer_name:'Original Customer',customer_address:'1 Example Street, Brisbane QLD 4000',accepted_at:'2026-11-01T00:00:00Z',booking_fee_paid_at:'2026-11-01T00:00:00Z',status:'accepted'};
 await run(async(url,init={})=>{
  if(url.includes('/quote_emails?')&&init.method!=='PATCH')return json([stored]);
  if(url.endsWith('/rpc/reserve_smoke_staff_quote')){
   claim=JSON.parse(init.body);
   return json({ok:true,quote:{...claim.p_quote,id:2,quote_revision:1}});
  }
  if(url.endsWith('.pdf'))return json({},404);
  if(url.includes('api.mail.hostinger.com')){sent.push(JSON.parse(init.body));return json({});}
  if(init.method==='PATCH')return new Response(null,{status:204});
  throw Error('Unexpected request '+url);
 },async()=>{
  const res=response();await handler({method:'POST',body:{...body(),source_quote_token:token,customer_address:'2 Example Street, Brisbane QLD 4000',to_email:'untrusted@example.com',customer_phone:'0499999999'}},res);
  assert.equal(res.statusCode,200);
  assert.notEqual(claim.p_quote.quote_token,token);
  assert.equal(claim.p_quote.source_quote_token,token);
  assert.equal(claim.p_quote.customer_email,'stored@example.com');
  assert.equal(claim.p_quote.customer_phone,'0412345678');
  assert.equal(claim.p_quote.customer_address,'2 Example Street, Brisbane QLD 4000');
  assert.equal(claim.p_update_token,null);
  assert.equal(res.body.updated,false);
  assert.equal(res.body.quote.source_quote_token,token);
  assert.ok(sent.some(mail=>mail.to?.includes('stored@example.com')));
  assert.ok(sent.every(mail=>!mail.to?.includes('untrusted@example.com')));
 });
});
test('another property duplicate is stopped before email or SMS',async()=>{
 const calls=[];
 await run(async(url,init={})=>{
  calls.push(url);
  if(url.includes('/quote_emails?'))return json([{...body(),customer_email:'test@example.com'}]);
  if(url.includes('/rpc/'))return json({ok:false,code:'CUSTOMER_ALREADY_HAS_QUOTE',duplicate:{quote_token:'second-property-existing'}});
  throw Error('Unexpected delivery '+url);
 },async()=>{
  const res=response();await handler({method:'POST',body:{...body(),source_quote_token:token,customer_address:'2 Example Street, Brisbane QLD 4000'}},res);
  assert.equal(res.statusCode,409);assert.equal(calls.length,2);assert.match(res.body.tracker_url,/second-property-existing$/);
 });
});
for(const address of ['', '16 Example Street, Sydney NSW 2000','Example Street, Brisbane QLD 4000']){
 test('another property rejects incomplete or non-QLD address '+address,async()=>{
  let calls=0;
  await run(async()=>{calls++;return json([{...body(),customer_email:'test@example.com'}]);},async()=>{
   const res=response();await handler({method:'POST',body:{...body(),source_quote_token:token,customer_address:address}},res);
   assert.equal(res.statusCode,400);assert.equal(calls,1);
  });
 });
}
