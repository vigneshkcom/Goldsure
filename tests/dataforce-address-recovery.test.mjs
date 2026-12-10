import test from 'node:test';
import assert from 'node:assert/strict';
import {splitDataforceStreet,syncAcceptedSmokeQuoteToDataforce,matchesSmokeQuoteCustomer} from '../lib/dataforce-smoke-quote.js';
import {withSmokeProductApi} from './helpers/smoke-product-api.mjs';

const env={SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_ANON_KEY:'fixture',DATAFORCE_CLIENT_ID:'fixture',DATAFORCE_CLIENT_SECRET:'fixture'};
const json=(data,status=200)=>new Response(JSON.stringify(data),{status});

test('a staff-entered road direction matches the same customer property without creating another customer',()=>{
  const customer={email:'fvalencia65@example.com',streetNo:'14',streetName:'LAMBERTH',streetType:'ROAD',streetTypeSuffix:'E',suburb:'HERITAGE PARK',postCode:4118,state:'QLD'};
  const quote={customer_email:'fvalencia65@example.com',customer_address:'14 Lamberth Rd E, Heritage Park QLD 4118'};
  assert.equal(matchesSmokeQuoteCustomer(customer,quote),true);
  assert.equal(matchesSmokeQuoteCustomer({...customer,streetNo:'15'},quote),false);
  assert.equal(matchesSmokeQuoteCustomer({...customer,email:'another@example.com'},quote),false);
});

test('a verified staff job binding is reused instead of creating another job',async()=>{
  const quote={customer_name:'Test Customer',customer_email:'test@example.com',customer_address:'14 Lamberth Rd E, Heritage Park QLD 4118',accepted:true,status:'accepted',accepted_at:'2026-12-09T00:00:00Z',service_type:'Installation Quote',alarm_qty:6,ctrl_qty:0,alarm_unit_price:98,grand_total:621};
  const calls=[];
  const productApi=withSmokeProductApi(async(url,init={})=>{
    const path=new URL(url).pathname;calls.push({path,method:init.method});
    if(path.endsWith('/quote_emails'))return json([quote]);
    if(path.endsWith('/authorization/token'))return json({access_token:'fixture'});
    if(path.endsWith('/jobs/search'))return json({records:[]});
    if(path.endsWith('/smoke_booking_payments'))return json([{job_id:601}]);
    if(path.endsWith('/jobs/601'))return json({jobId:601,customerId:501,statusDescription:'Open'});
    if(path.endsWith('/customers/id/501'))return json({email:'test@example.com',streetNo:'14',streetName:'LAMBERTH',streetType:'ROAD',streetTypeSuffix:'E',suburb:'HERITAGE PARK',postCode:4118,state:'QLD'});
    if(path.endsWith('/jobs/601/appointments'))return json({records:[{appointmentId:701,workTypeId:62,fieldworkerId:1017,scheduledDate:'2026-12-16T14:00:00+11:00'}]});
    if(path.endsWith('/smoke_dataforce_job_references'))return json([]);
    throw new Error('Unexpected request '+path);
  });
  const fetchImpl=(url,init)=>String(url).endsWith('/jobs/601')?json({jobId:601,customerId:501,statusDescription:'Open'}):productApi(url,init);
  const result=await syncAcceptedSmokeQuoteToDataforce({quoteToken:'bound-example',env:{...env,SUPABASE_SERVICE_ROLE_KEY:'service'},fetchImpl});
  assert.equal(result.jobId,601);assert.equal(result.jobCreated,false);assert.equal(result.waiting,false);
  assert.equal(calls.some(c=>c.method==='POST' && /\/(customers|jobs|appointments)$/.test(c.path)),false);
});

test('Lamberth Rd E keeps the direction separate from the road type',()=>{
  assert.deepEqual(splitDataforceStreet('14 Lamberth Rd E'),{
    unitNo:'',streetNo:'14',streetName:'Lamberth',streetType:'ROAD',streetTypeSuffix:'E',
  });
  assert.equal(splitDataforceStreet('14 North Rd').streetName,'North');
  assert.equal(splitDataforceStreet('14 Example East').streetName,'Example East');
});

for(const example of [
  {street:'14 Lamberth Rd E',streetName:'Lamberth',streetType:'ROAD',suffix:'E'},
  {street:'40 The Promenade',streetName:'The Promenade'},
  {street:'13 The Concourse',streetName:'The Concourse'},
  {street:'16 Moogerah Blvd',streetName:'Moogerah',streetType:'BOULEVARD',catalogue:true},
])test('creates the correct property for '+example.street,async()=>{
  let created,catalogueCalls=0;
  const fetchImpl=withSmokeProductApi(async(url,init={})=>{
    const path=new URL(url).pathname;
    if(path.endsWith('/quote_emails'))return json([{customer_name:'Test Customer',customer_email:'test@example.com',customer_address:example.street+', Heritage Park QLD 4118',accepted:true,status:'accepted',accepted_at:'2026-12-09T00:00:00Z',service_type:'Installation Quote',alarm_qty:6,ctrl_qty:0,alarm_unit_price:98,grand_total:621}]);
    if(path.endsWith('/authorization/token')){
      assert.ok(new URLSearchParams(init.body).get('scope').split(' ').includes('datatable'));
      return json({access_token:'fixture'});
    }
    if(path.endsWith('/jobs/search')||path.endsWith('/customers/search'))return json({records:[]});
    if(path.includes('/customers/ref/'))return json({},404);
    if(path.endsWith('/address/street-types')){catalogueCalls++;return json({records:[{name:'BOULEVARD',abbreviation:'BVD'}]});}
    if(path.endsWith('/customers')){created=JSON.parse(init.body);return json({customerId:501});}
    if(path.endsWith('/jobs'))return json({jobId:601});
    if(path.endsWith('/jobs/601/appointments'))return json({records:[]});
    if(path.endsWith('/appointments'))return json({appointmentId:701});
    throw new Error('Unexpected request '+path);
  });
  assert.equal((await syncAcceptedSmokeQuoteToDataforce({quoteToken:'address-example',env,fetchImpl})).synced,true);
  assert.equal(created.streetName,example.streetName);assert.equal(created.streetType,example.streetType);
  assert.equal(created.streetTypeSuffix,example.suffix);assert.equal(catalogueCalls,example.catalogue?1:0);
});

for(const dictionary of [
  [{name:'ST LUCIA',state:'QLD',postCode:4067,enabled:true}],
  [{name:'ST LUCIA',state:'QLD',postCode:4000,enabled:true}],
])test('suburb aliases require a verified match in the same postcode '+dictionary[0].postCode,async()=>{
  const customers=[];
  const fetchImpl=withSmokeProductApi(async(url,init={})=>{
    const path=new URL(url).pathname;
    if(path.endsWith('/quote_emails'))return json([{customer_name:'Test',customer_email:'test@example.com',customer_address:'unit 15/26 Laurence St, Saint Lucia QLD 4067',accepted:true,status:'accepted',accepted_at:'2026-12-09T00:00:00Z',service_type:'Installation Quote',alarm_qty:4,ctrl_qty:0,alarm_unit_price:98,grand_total:425}]);
    if(path.endsWith('/authorization/token'))return json({access_token:'fixture'});
    if(path.endsWith('/jobs/search')||path.endsWith('/customers/search'))return json({records:[]});
    if(path.includes('/customers/ref/'))return json({},404);
    if(path.endsWith('/customers')){
      customers.push(JSON.parse(init.body));
      return customers.length===1?json({errors:[{type:'suburb',description:'Suburb/Postcode combination can not be found.'}]},400):json({customerId:501});
    }
    if(path.endsWith('/address/suburbs'))return json({records:dictionary});
    if(path.endsWith('/jobs'))return json({jobId:601});
    if(path.endsWith('/jobs/601/appointments'))return json({records:[]});
    if(path.endsWith('/appointments'))return json({appointmentId:701});
    throw new Error('Unexpected request '+path);
  });
  const run=()=>syncAcceptedSmokeQuoteToDataforce({quoteToken:'suburb-example',env,fetchImpl});
  if(dictionary[0].postCode===4067){
    assert.equal((await run()).synced,true);assert.equal(customers.length,2);
    assert.equal(customers[1].suburb,'ST LUCIA');assert.equal(customers[1].postCode,4067);
    assert.equal(customers[1].unitNo,'15');assert.equal(customers[1].streetName,'Laurence');
  }else{
    await assert.rejects(run(),/dataforce-request-failed-400/);assert.equal(customers.length,1);
  }
});
