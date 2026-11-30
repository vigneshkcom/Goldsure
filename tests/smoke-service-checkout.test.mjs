import test from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/smoke-alarms/quotes.js';

for(const scenario of [
 {address:'3/17 Park Esplanade, Coomera QLD 4209',status:'pending',expected:200},
 {address:'12 Example Street, Toowoomba QLD 4350',status:'pending',expected:409},
 {address:'12 Example Street, Toowoomba QLD 4350',status:'sent',expected:200},
])test('calculator checkout verifies confirmed coverage or a sent staff payment request: '+JSON.stringify(scenario),async t=>{
 const before={...process.env},original=global.fetch;let stripe=0;
 Object.assign(process.env,{SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture',STRIPE_SECRET_KEY:'sk_test_fixture'});
 t.after(()=>{global.fetch=original;for(const key of Object.keys(process.env))if(!(key in before))delete process.env[key];Object.assign(process.env,before);});
 global.fetch=async(url,init={})=>{
   if(String(url).includes('/rest/v1/quote_emails'))return new Response(JSON.stringify([{accepted_at:new Date().toISOString(),status:'accepted',customer_address:scenario.address}]));
   if(String(url).includes('/rest/v1/smoke_calculator_bookings'))return new Response(JSON.stringify([{email_status:scenario.status,sms_status:scenario.status}]));
   if(String(url)==='https://api.stripe.com/v1/checkout/sessions'){stripe++;return new Response(JSON.stringify({id:'cs_fixture',url:'https://checkout.stripe.com/c/pay/cs_fixture'}));}
   throw new Error('Unexpected '+url);
 };
 const res={status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
 await handler({method:'POST',body:{action:'create-checkout',token:'calc-1234567890abcdef'}},res);
 assert.equal(res.code,scenario.expected);assert.equal(stripe,scenario.expected===200?1:0);
});
