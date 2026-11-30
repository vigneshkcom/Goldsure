import test from 'node:test';
import assert from 'node:assert/strict';
import {smokeQuoteNumber,attachSmokeQuoteNumber} from '../lib/smoke-quote-number.js';
import {servesOnlineBookingAddress,ONLINE_BOOKING_SUBURBS} from '../lib/smoke-service-area.js';
import {verifyBridge} from '../lib/smoke-booking-actions.js';

test('portal numbers use the permanent numeric record ID, including after revision',()=>{
  const quote={id:14780,quote_token:'123e4567-e89b-12d3-a456-426614174000'};
  assert.equal(smokeQuoteNumber(quote),'GS-SA-P014780');
  assert.equal(smokeQuoteNumber({...quote,quote_revision:5,customer_email:'corrected@example.com'}),'GS-SA-P014780');
  assert.equal(smokeQuoteNumber({...quote,id:1000000}),'GS-SA-P1000000');
});
test('UUIDs and internal tokens are never printed as a quote number',()=>{
  assert.equal(smokeQuoteNumber({id:'2bf9ec20-3722-41d9-a3c4-6a06ff5cfec7',quote_token:'secret-token'}),'Goldsure quote');
  assert.equal(smokeQuoteNumber({id:14780,quote_token:'calc-secret-token'}),'Goldsure quote');
  assert.equal(smokeQuoteNumber({quote_number:'GS-SA-W000282',quote_token:'calc-secret-token'}),'GS-SA-W000282');
});
test('website number is read through the signed integration without a database write',async()=>{
  const env={SMOKE_CALCULATOR_BRIDGE_SECRET:'fixture'},calls=[];
  const quote=await attachSmokeQuoteNumber('calc-secret-token',{id:14780,quote_token:'calc-secret-token'},{env,fetchImpl:async(url,init)=>{
    calls.push({url,init});const body=JSON.parse(init.body);
    assert.deepEqual(body,{action:'quote-reference',quote_token:'secret-token'});
    assert.equal(verifyBridge(body,init.headers,env),true);
    return new Response(JSON.stringify({quote_number:'GS-SA-W000282'}));
  }});
  assert.equal(quote.quote_number,'GS-SA-W000282');assert.equal(calls.length,1);
});
test('a missing/malformed website number is held for retry instead of displaying a random token',async()=>{
  await assert.rejects(()=>attachSmokeQuoteNumber('calc-secret-token',{}, {env:{SMOKE_CALCULATOR_BRIDGE_SECRET:'fixture'},fetchImpl:async()=>new Response('{}')}),/unavailable/);
});
for(const address of ['3/17 Park Esplanade, Coomera QLD 4209','3/17 Park Esplanade, COOMERA QLD 4209, Australia','17 Park Esplanade, Coomera Queensland 4209','17 Park Esplanade, Upper Coomera QLD 4209','17 Park Esplanade, Pimpama QLD 4209']){
  test('confirmed service address: '+address,()=>assert.equal(servesOnlineBookingAddress(address),true));
}
for(const address of ['17 Park Esplanade, Toowoomba QLD 4350','17 Park Esplanade, Lowood QLD 4311','17 Park Esplanade, Coomera QLD 4210','17 Park Esplanade, Coomera NSW 4209','Coomera','']){
  test('requires service confirmation: '+address,()=>assert.equal(servesOnlineBookingAddress(address),false));
}
test('all 270 confirmed suburb/postcode pairs enable online booking',()=>{
  assert.equal(ONLINE_BOOKING_SUBURBS.length,270);
  for(const row of ONLINE_BOOKING_SUBURBS)assert.equal(servesOnlineBookingAddress('1 Example Street, '+row.suburb+' QLD '+row.postcode),true,row.suburb);
});
