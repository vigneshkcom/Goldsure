import {smokeJobTrackingCode} from '../../lib/dataforce-smoke-quote.js';
export function paymentFixture(quoteToken='123e4567-e89b-12d3-a456-426614174000'){
 const env={SUPABASE_URL:'https://example.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture',DATAFORCE_CLIENT_ID:'fixture',DATAFORCE_CLIENT_SECRET:'fixture',SMOKE_DATAFORCE_PAYMENT_SYNC_FROM:'2026-11-30T00:00:00Z'};
 const quote={quote_token:quoteToken,accepted_at:'2026-11-30T00:00:00Z',accepted:true,status:'accepted',booking_fee_paid_at:'2026-11-30T00:01:00Z',booking_fee_amount:33,stripe_checkout_session_id:'cs_fixture',stripe_payment_intent_id:'pi_fixture'};
 const state={env,quote,row:null,credits:0,transactions:new Map(),authFailures:0,postStatus:0,postTimeout:false,verifyFailures:0,stampFailures:0,missingJob:false};
 const json=(body,status=200)=>new Response(JSON.stringify(body),{status});
 state.fetchImpl=async(url,init={})=>{
   const u=new URL(url),body=init.body?JSON.parse(String(init.body).startsWith('{')?init.body:'{}'):{};
   if(u.pathname.endsWith('/quote_emails'))return json([quote]);
   if(u.pathname.endsWith('/smoke_dataforce_job_references')){
     state.jobReferences ||= [];
     state.jobReferences.push(body);
     return new Response(null,{status:201});
   }
   if(u.pathname.endsWith('/smoke_booking_payments')){
     if(init.method==='POST'){state.row||={status:'pending',locked_until:null,...body};return new Response(null,{status:201});}
     if(!state.row)return json([]);
     if(init.method==='PATCH'){
       const p=u.searchParams,row=state.row;
       if(p.has('lock_token')&&p.get('lock_token')!=='eq.'+row.lock_token)return json([]);
       if(p.has('status')){const filter=p.get('status');if(filter.startsWith('in.')?!filter.slice(4,-1).split(',').includes(row.status):filter!=='eq.'+row.status)return json([]);}
       if(p.has('or')&&row.locked_until&&Date.parse(row.locked_until)>=Date.now())return json([]);
       if(body.transaction_id&&state.stampFailures-->0)return json({},503);
       Object.assign(row,body);return json([row]);
     }
     return json([state.row]);
   }
   if(u.pathname==='/authorization/token'){
     if(state.authFailures-->0)return json({},503);
     if(!String(init.body).includes('ledger'))throw Error('Missing ledger scope');
     return json({access_token:'fixture-access'});
   }
   const trackingCode=smokeJobTrackingCode(quoteToken);
   if(u.pathname.endsWith('/jobs/search'))return json({records:state.missingJob?[]:[{jobId:37547,trackingCode}]});
   if(u.pathname.endsWith('/jobs/37547'))return json({jobId:37547,trackingCode});
   if(u.pathname.endsWith('/ledger/payment')){
     if(state.postStatus)return json({message:'Rejected'},state.postStatus);
     state.credits++;state.lastPayment=body;
     state.transactions.set(701,{transactionId:701,jobId:body.jobId,transactionAmount:body.transactionAmount,transactionType:'c',externalTransactionId:body.externalTransactionId,isRefunded:false});
     if(state.postTimeout)throw Error('Connection lost after payment was recorded');
     return json({transactionId:701,receiptNumber:'R701'},201);
   }
   if(u.pathname.endsWith('/ledger/transaction/701')){
     if(state.verifyFailures-->0)return json({},503);
     return json(state.transactions.get(701));
   }
   throw Error('Unexpected fixture URL '+url);
 };
 return state;
}
