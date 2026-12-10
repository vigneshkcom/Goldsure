import test from 'node:test';
import assert from 'node:assert/strict';
import {syncSmokeBookingPayment,reconcileSmokeBookingPayments} from '../lib/smoke-dataforce-payment.js';
import {paymentFixture} from './helpers/smoke-payment-fixture.mjs';
const run=s=>syncSmokeBookingPayment({quoteToken:s.quote.quote_token,checkoutSessionId:'cs_fixture',env:s.env,fetchImpl:s.fetchImpl});

test('historic payments and an unconfigured cutover never create an automatic credit',async()=>{
 const old=paymentFixture();old.quote.booking_fee_paid_at='2026-11-29T00:00:00Z';
 assert.equal((await run(old)).reason,'payment-predates-automatic-sync');assert.equal(old.credits,0);assert.equal(old.row,null);
 const missing=paymentFixture();delete missing.env.SMOKE_DATAFORCE_PAYMENT_SYNC_FROM;
 assert.equal((await run(missing)).reason,'automatic-payment-sync-not-configured');assert.equal(missing.credits,0);
});

for(const prefix of ['', 'calc-'])test(prefix?'landing-page payment credits its existing job once':'portal payment credits its existing job once',async()=>{
 const s=paymentFixture(prefix+'123e4567-e89b-12d3-a456-426614174000');
 const result=await run(s);
 assert.equal(result.synced,true);assert.equal(result.jobId,37547);assert.equal(result.transactionId,701);
 assert.equal(s.credits,1);
 assert.deepEqual(s.lastPayment,{jobId:37547,transactionDate:s.quote.booking_fee_paid_at,transactionAmount:'33.00',creditType:'P',externalTransactionId:'pi_fixture',sendPaymentNotification:false});
 assert.equal((await run(s)).synced,true);assert.equal(s.credits,1);
});
for(const invalid of [{accepted_at:null},{booking_fee_paid_at:null},{booking_fee_amount:32},{stripe_checkout_session_id:'cs_other'}])test('does not credit an unverified payment: '+Object.keys(invalid)[0],async()=>{
 const s=paymentFixture();Object.assign(s.quote,invalid);
 assert.equal((await run(s)).reason,'payment-not-verified');assert.equal(s.credits,0);assert.equal(s.row,null);
});
test('overlapping webhook deliveries cannot post a second credit',async()=>{
 const s=paymentFixture();const results=await Promise.all([run(s),run(s)]);
 assert.ok(results.some(r=>r.synced));assert.equal(s.credits,1);
});
test('authentication failure is retried by the durable worker',async()=>{
 const s=paymentFixture();s.authFailures=1;
 assert.equal((await run(s)).status,'pending');assert.equal(s.credits,0);
 assert.equal((await reconcileSmokeBookingPayments({env:s.env,fetchImpl:s.fetchImpl})).synced,1);assert.equal(s.credits,1);
});
test('a definite validation rejection can retry after it is corrected',async()=>{
 const s=paymentFixture();s.postStatus=400;
 assert.equal((await run(s)).status,'pending');assert.equal(s.credits,0);
 s.postStatus=0;assert.equal((await run(s)).synced,true);assert.equal(s.credits,1);
});
test('lost POST responses require review and never repost the credit',async()=>{
 const s=paymentFixture();s.postTimeout=true;
 assert.equal((await run(s)).status,'review');assert.equal(s.credits,1);
 assert.equal((await run(s)).reason,'dataforce-payment-needs-review');assert.equal(s.credits,1);
});
test('verification outage resumes from the saved transaction ID without reposting',async()=>{
 const s=paymentFixture();s.verifyFailures=1;
 assert.equal((await run(s)).status,'verifying');assert.equal(s.row.transaction_id,701);
 assert.equal((await run(s)).synced,true);assert.equal(s.credits,1);
});
test('database failure after Dataforce accepted payment never permits another POST',async()=>{
 const s=paymentFixture();s.stampFailures=1;
 assert.equal((await run(s)).status,'review');assert.equal(s.credits,1);
 await run(s);assert.equal(s.credits,1);
});
test('a second Stripe session for the same quote cannot create another credit',async()=>{
 const s=paymentFixture();await run(s);s.quote.stripe_checkout_session_id='cs_second';
 const value=await syncSmokeBookingPayment({quoteToken:s.quote.quote_token,checkoutSessionId:'cs_second',env:s.env,fetchImpl:s.fetchImpl});
 assert.equal(value.status,'review');assert.equal(s.credits,1);
});
test('if job creation was delayed, recover the accepted job before posting',async()=>{
 const s=paymentFixture();s.missingJob=true;let recovered=0;
 const value=await syncSmokeBookingPayment({quoteToken:s.quote.quote_token,checkoutSessionId:'cs_fixture',env:s.env,fetchImpl:s.fetchImpl,syncJob:async()=>{recovered++;return {synced:true,jobId:37547};}});
 assert.equal(value.synced,true);assert.equal(recovered,1);assert.equal(s.credits,1);
 assert.deepEqual(s.jobReferences,[{quote_token:s.quote.quote_token,job_id:37547}]);
});

test('job reference is queued even when ledger verification needs review',async()=>{
 const s=paymentFixture(),base=s.fetchImpl;
 s.fetchImpl=async(url,init)=>{
   const response=await base(url,init);
   if(String(url).endsWith('/ledger/transaction/701'))return Response.json({...s.transactions.get(701),transactionType:'D'});
   return response;
 };
 assert.equal((await run(s)).status,'review');
 assert.deepEqual(s.jobReferences,[{quote_token:s.quote.quote_token,job_id:37547}]);
 assert.equal(s.credits,1);
});
