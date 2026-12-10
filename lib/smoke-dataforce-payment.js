import crypto from 'node:crypto';
import {hasReceivedBookingFee} from './smoke-booking-notice.js';
import {dataforceToken,dataforceRequest,smokeJobTrackingCode,syncAcceptedSmokeQuoteToDataforce} from './dataforce-smoke-quote.js';
import {queueSmokeJobReference} from './smoke-job-reference-outbox.js';

const TABLE='smoke_booking_payments';
function database(env){
  if(!env.SUPABASE_URL||!env.SUPABASE_SERVICE_ROLE_KEY)throw new Error('Payment sync database is not configured.');
  const key=env.SUPABASE_SERVICE_ROLE_KEY;
  return {base:env.SUPABASE_URL.replace(/\/$/,'')+'/rest/v1',headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'}};
}
async function db(path,init,options){
  const {base,headers}=database(options.env);
  const response=await options.fetchImpl(base+'/'+path,{...init,headers:{...headers,...init?.headers},cache:'no-store'});
  if(!response.ok)throw new Error('Payment sync database request failed ('+response.status+').');
  const text=await response.text();
  return text.trim()?JSON.parse(text):null;
}
const rowPath=token=>TABLE+'?quote_token=eq.'+encodeURIComponent(token);
async function loadRow(token,options){return (await db(rowPath(token)+'&select=*&limit=1',{},options))[0];}
async function update(token,body,options,filter=''){
  return db(rowPath(token)+filter,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({...body,updated_at:new Date().toISOString()})},options);
}
const result=row=>({synced:row?.status==='synced',status:row?.status||'pending',jobId:row?.job_id,transactionId:row?.transaction_id,receiptNumber:row?.receipt_number});

// Only the signed webhook creates a payment-sync row. Recovery processes these
// rows, not historic paid quotes which may already have been entered manually.
export async function syncSmokeBookingPayment({quoteToken,checkoutSessionId,env=process.env,fetchImpl=fetch,syncJob=syncAcceptedSmokeQuoteToDataforce}={}){
  const options={env,fetchImpl};
  const [quote]=await db('quote_emails?quote_token=eq.'+encodeURIComponent(quoteToken)+'&select=*&limit=1',{},options);
  if(!quote?.accepted_at||!hasReceivedBookingFee(quote)||quote.stripe_checkout_session_id!==checkoutSessionId){
    return {synced:false,status:'unverified',reason:'payment-not-verified'};
  }
  const enabledAt=Date.parse(env.SMOKE_DATAFORCE_PAYMENT_SYNC_FROM||'');
  if(!Number.isFinite(enabledAt))return {synced:false,status:'pending',reason:'automatic-payment-sync-not-configured'};
  // Older payments may have been recorded manually. A replay of an old Stripe
  // webhook must not silently add another credit to those jobs.
  if(Date.parse(quote.booking_fee_paid_at)<enabledAt)return {synced:false,status:'review',reason:'payment-predates-automatic-sync'};
  await db(TABLE+'?on_conflict=quote_token',{method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=minimal'},body:JSON.stringify({
    quote_token:quoteToken,checkout_session_id:checkoutSessionId,payment_intent_id:quote.stripe_payment_intent_id||null,
    amount:33,paid_at:quote.booking_fee_paid_at,
  })},options);
  let row=await loadRow(quoteToken,options);
  if(row.checkout_session_id!==checkoutSessionId)return {synced:false,status:'review',reason:'different-payment-already-recorded'};
  if(row.status==='synced')return result(row);
  // A lost POST response cannot safely be replayed. Keep the Stripe reference
  // for staff to reconcile, rather than risk crediting the customer twice.
  if(['posting','review'].includes(row.status))return {...result(row),reason:'dataforce-payment-needs-review'};
  const now=new Date(),lock=crypto.randomUUID();
  const claimed=await update(quoteToken,{status:row.transaction_id?'verifying':'preparing',lock_token:lock,locked_until:new Date(now.getTime()+90000).toISOString()},options,
    '&status=in.(pending,preparing,verifying)&or=(locked_until.is.null,locked_until.lt.'+now.toISOString()+')');
  if(!claimed.length)return {synced:false,status:'processing',reason:'payment-sync-in-progress'};
  row=claimed[0];
  const lockFilter='&lock_token=eq.'+lock;
  let posting=false;
  try{
    const signal=AbortSignal.timeout(20000);
    const timedFetch=(url,init={})=>fetchImpl(url,{...init,signal});
    const token=await dataforceToken(timedFetch,env,'appointment customer job ledger');
    const request=(path,init)=>dataforceRequest(timedFetch,token,path,init);
    let jobId=row.job_id;
    if(!jobId){
      const trackingCode=smokeJobTrackingCode(quoteToken);
      const found=await request('/jobs/search',{method:'POST',body:JSON.stringify({filterGroups:[{filters:[{propertyName:'trackingCode',value:trackingCode,operator:'EQ'}]}],limit:20,after:0})});
      const matches=(found.records||[]).filter(job=>job.trackingCode===trackingCode);
      if(matches.length>1)throw new Error('Multiple Dataforce jobs match this quote; review required.');
      jobId=matches[0]?.jobId;
      if(!jobId){
        const recovered=await syncJob({quoteToken,env,fetchImpl:timedFetch});
        if(!recovered.synced||!recovered.jobId)throw new Error('Accepted Dataforce job is not ready.');
        jobId=recovered.jobId;
      }
      const job=await request('/jobs/'+encodeURIComponent(jobId));
      if(job.trackingCode!==trackingCode||Number(job.jobId)!==Number(jobId))throw new Error('Dataforce job does not match this quote.');
      await update(quoteToken,{job_id:Number(jobId)},options,lockFilter);
    }
    await queueSmokeJobReference({quoteToken,jobId,env,fetchImpl:timedFetch});
    const externalId=quote.stripe_payment_intent_id||checkoutSessionId;
    let transactionId=row.transaction_id;
    if(!transactionId){
      const marked=await update(quoteToken,{status:'posting'},options,lockFilter+'&status=eq.preparing');
      if(!marked.length)throw new Error('Payment sync lock was lost.');
      posting=true;
      const created=await request('/ledger/payment',{method:'POST',body:JSON.stringify({
        jobId:Number(jobId),transactionDate:quote.booking_fee_paid_at,transactionAmount:'33.00',creditType:'P',
        externalTransactionId:externalId,sendPaymentNotification:false,
      })});
      transactionId=Number(created.transactionId);
      if(!Number.isSafeInteger(transactionId)||transactionId<1)throw new Error('Dataforce payment response has no transaction ID.');
      const saved=await update(quoteToken,{status:'verifying',transaction_id:transactionId,receipt_number:created.receiptNumber||null},options,lockFilter);
      if(!saved.length)throw new Error('Dataforce transaction reference could not be saved.');
      posting=false;
    }
    const transaction=await request('/ledger/transaction/'+encodeURIComponent(transactionId));
    if(Number(transaction.transactionId)!==Number(transactionId)||Number(transaction.jobId)!==Number(jobId)||
       Number(transaction.transactionAmount)!==33||String(transaction.transactionType).toLowerCase()!=='c'||
       transaction.externalTransactionId!==externalId||transaction.isRefunded===true){
      await update(quoteToken,{status:'review',last_error:'Dataforce transaction details need review.'},options,lockFilter);
      return {synced:false,status:'review',reason:'dataforce-payment-verification-failed'};
    }
    const saved=await update(quoteToken,{status:'synced',synced_at:new Date().toISOString(),last_error:null,lock_token:null,locked_until:null},options,lockFilter);
    if(!saved.length)throw new Error('Dataforce payment confirmation could not be saved.');
    return result(saved[0]);
  }catch(error){
    // A definite 4xx rejection means no transaction was created. Network errors
    // and 5xx after POST are ambiguous and must never trigger another POST.
    const rejected=posting&&error.dataforceDetails?.status>=400&&error.dataforceDetails.status<500;
    const latest=await loadRow(quoteToken,options).catch(()=>row);
    const status=latest.transaction_id?'verifying':posting&&!rejected?'review':'pending';
    await update(quoteToken,{status,last_error:error.message,lock_token:null,locked_until:null},options,lockFilter).catch(()=>{});
    console.error('[Smoke Dataforce payment]',quoteToken,error.message);
    return {synced:false,status,reason:error.message};
  }finally{
    await update(quoteToken,{lock_token:null,locked_until:null},options,lockFilter).catch(()=>{});
  }
}

export async function reconcileSmokeBookingPayments({env=process.env,fetchImpl=fetch,...rest}={}){
  const rows=await db(TABLE+'?status=in.(pending,preparing,verifying)&order=updated_at.asc&limit=1',{}, {env,fetchImpl});
  let synced=0,failed=0;
  for(const row of rows){
    const value=await syncSmokeBookingPayment({quoteToken:row.quote_token,checkoutSessionId:row.checkout_session_id,env,fetchImpl,...rest});
    value.synced?synced++:failed++;
  }
  return {synced,failed};
}
