import test from 'node:test';
import assert from 'node:assert/strict';
import { syncAcceptedSmokeQuoteToDataforce } from '../lib/dataforce-smoke-quote.js';
import { withSmokeProductApi } from './helpers/smoke-product-api.mjs';

const json = (body,status=200) => new Response(JSON.stringify(body), {status});
const env={SUPABASE_URL:'https://supabase.example',SUPABASE_ANON_KEY:'anon',DATAFORCE_CLIENT_ID:'client',DATAFORCE_CLIENT_SECRET:'secret'};
for(const street of ['16 Moogerah Boulevard','16 Moogerah Blvd','3/16 Moogerah Blvd.']) {
 test('resolves Dataforce street type for '+street,async()=>{
  let created; let catalogueCalls=0;
  const fetchImpl=withSmokeProductApi(async(url,init={})=>{
   const path=new URL(url).pathname;
   if(path.endsWith('/quote_emails'))return json([{service_type:'Installation Quote',customer_type:'digital',customer_name:'Test Customer',customer_email:'test@example.com',customer_phone:'0412345678',customer_address:street+', Redbank Plains QLD 4301',accepted:true,status:'accepted',accepted_at:'2026-11-30T00:00:00Z',alarm_qty:6,ctrl_qty:1,alarm_unit_price:98,grand_total:531.05}]);
   if(path.endsWith('/authorization/token'))return json({access_token:'test'});
   if(path.endsWith('/jobs/search')||path.endsWith('/customers/search'))return json({records:[]});
   if(path.includes('/customers/ref/'))return json({},404);
   if(path.endsWith('/address/street-types')){catalogueCalls++;return json({records:[{streetTypeId:9,name:'BOULEVARD',abbreviation:'BVD'}]});}
   if(path.endsWith('/customers')){created=JSON.parse(init.body);return json({customerId:501});}
   if(path.endsWith('/jobs'))return json({jobId:601});
   if(path.endsWith('/jobs/601/appointments'))return json({records:[]});
   if(path.endsWith('/appointments')){assert.match(JSON.parse(init.body).jobInstruction,/\$531\.05/);return json({appointmentId:701});}
   throw Error('Unexpected request '+path);
  });
  const result=await syncAcceptedSmokeQuoteToDataforce({quoteToken:'test-quote',fetchImpl,env});
  assert.equal(result.synced,true);
  assert.equal(result.productsSynced,true);
  assert.equal(catalogueCalls,1);
  assert.equal(created.streetName,'Moogerah');
  assert.equal(created.streetNo,'16');
  assert.equal(created.streetType,'BOULEVARD');
  assert.equal(created.unitNo,street.startsWith('3/')?'3':undefined);
 });
}
test('unsupported street type stops before customer creation',async()=>{
 let created=false;
 const fetchImpl=async(url,init={})=>{
  const path=new URL(url).pathname;
  if(path.endsWith('/quote_emails'))return json([{customer_name:'Test',customer_email:'test@example.com',customer_address:'16 Example Unknown, Brisbane QLD 4000',accepted_at:'2026-11-30T00:00:00Z',accepted:true}]);
  if(path.endsWith('/authorization/token'))return json({access_token:'test'});
  if(path.endsWith('/jobs/search')||path.endsWith('/customers/search'))return json({records:[]});
  if(path.includes('/customers/ref/'))return json({},404);
  if(path.endsWith('/address/street-types'))return json({records:[]});
  if(path.endsWith('/customers'))created=true;
  throw Error('Unexpected request '+path);
 };
 await assert.rejects(syncAcceptedSmokeQuoteToDataforce({quoteToken:'test',fetchImpl,env}),/dataforce-property-street-incomplete/);
 assert.equal(created,false);
});
