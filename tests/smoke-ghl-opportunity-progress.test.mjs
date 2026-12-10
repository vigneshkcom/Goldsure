import test from 'node:test';
import assert from 'node:assert/strict';
import {syncAcceptedSmokeAlarmStage,syncPaidSmokeAlarmStage,syncSentSmokeAlarmStage} from '../lib/ghl-smoke-alarm-stage.js';
import {smokeGhlStoreFixture} from './helpers/smoke-ghl-store-fixture.mjs';

const env={SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture',GHL_API_KEY:'fixture',GHL_LOCATION_ID:'loc'};
const json=(v,status=200)=>new Response(JSON.stringify(v),{status});
export function fixture({paid=false,status='open',stage='new',opportunities=true,paidName='Payment Received',noContact=false}={}) {
  const store=smokeGhlStoreFixture(), calls=[], notes=[];
  const quote={customer_name:'Example Customer',customer_email:'example@example.com',customer_phone:'0412345678',customer_address:'12 Example St, Brisbane QLD 4000',status:'accepted',accepted:true,accepted_at:'2026-11-30T01:00:00Z'};
  if(paid)Object.assign(quote,{booking_fee_paid_at:'2026-11-30T01:01:00Z',booking_fee_amount:33,stripe_checkout_session_id:'cs_fixture'});
  const stages=[{id:'new',name:'New Lead'},{id:'accepted',name:'Quote Accepted'},{id:'paid',name:paidName},
    {id:'sent',name:'Quote Sent'},{id:'won',name:'Won/Installed'},{id:'booked',name:'Booked'},{id:'follow',name:'Follow-Up'}];
  const state={quote,stage,status,opportunities,noContact,searchFailures:0,putFailures:0,upsertError:false,deleteBound:false,contactFailures:false};
  const opportunity=()=>({id:'opp',pipelineId:'smoke',contactId:'contact',status:state.status,pipelineStageId:state.stage});
  const fetchImpl=async(url,init={})=>{
    const u=String(url);calls.push({url:u,init});
    if(store.handles(u))return store.fetch(u,init);
    if(u.includes('/rest/v1/quote_emails'))return json([quote]);
    if(u.includes('/contacts/?'))return state.contactFailures?json({},403):json({contacts:state.noContact?[]:[{id:'contact',email:quote.customer_email,phone:'+61412345678'}]});
    if(u.endsWith('/contacts/upsert')){state.noContact=false;return json({contact:{id:'contact'}});}
    if(u.endsWith('/contacts/contact/notes')){
      if(init.method==='POST'){notes.push(JSON.parse(init.body));return json({note:{id:'note'}});}
      return json({notes});
    }
    if(u.includes('/opportunities/pipelines?'))return json({pipelines:[{id:'smoke',name:'Smoke Alarms',stages}]});
    if(u.includes('/opportunities/search?'))return state.searchFailures-- > 0?json({},503):json({opportunities:state.opportunities?[opportunity()]:[]});
    if(u.endsWith('/opportunities/upsert')){
      state.opportunities=true;
      if(state.upsertError)throw new Error('lost response');
      return json({opportunity:opportunity()},201);
    }
    if(u.endsWith('/opportunities/opp')){
      if(init.method==='PUT'){
        if(state.putFailures-- > 0)return json({},503);
        const b=JSON.parse(init.body);if(b.pipelineStageId)state.stage=b.pipelineStageId;
        return json({opportunity:opportunity()});
      }
      return state.deleteBound?json({},404):json({opportunity:opportunity()});
    }
    if(u.includes('/customFields?'))return json({customFields:[]});
    throw new Error('Unexpected '+u);
  };
  const args={quoteToken:'calc-example',env,fetchImpl};
  return {state,calls,store,notes,stages,args,accept:()=>syncAcceptedSmokeAlarmStage(args),pay:()=>syncPaidSmokeAlarmStage({...args,checkoutSessionId:'cs_fixture'}),send:()=>syncSentSmokeAlarmStage(args)};
}
const mutations=g=>g.calls.filter(c=>c.init.method==='PUT'&&c.url.includes('/opportunities/'));
const creates=g=>g.calls.filter(c=>c.init.method==='POST'&&c.url.endsWith('/opportunities/upsert'));

test('send, accept, pay and repeated events use one pinned opportunity',async()=>{
  const g=fixture();
  assert.equal((await g.send()).synced,true);assert.equal(g.state.stage,'sent');
  assert.equal((await g.accept()).synced,true);assert.equal(g.state.stage,'accepted');
  Object.assign(g.state.quote,{booking_fee_paid_at:'2026-11-30T01:01:00Z',booking_fee_amount:33,stripe_checkout_session_id:'cs_fixture'});
  assert.equal((await g.pay()).synced,true);assert.equal(g.state.stage,'paid');
  assert.equal((await g.accept()).synced,true);assert.equal((await g.pay()).synced,true);
  assert.equal((await g.send()).reason,'later-stage-preserved');
  assert.equal(g.state.stage,'paid');assert.equal(mutations(g).length,3);assert.equal(creates(g).length,0);
  assert.equal(g.notes.length,1,'repeat acceptance must not repeat its note');
  assert.equal(g.store.states.values().next().value.opportunity_id,'opp');
});
for(const paidName of ['Payment Received','Quote Accepted & Payment Received','Quote Accepted and Payment Received']){
  test('supports paid stage name '+paidName,async()=>{
    const g=fixture({paid:true,paidName});assert.equal((await g.pay()).synced,true);assert.equal(g.state.stage,'paid');
    assert.equal((await g.accept()).synced,true);assert.equal(mutations(g).length,1);
  });
}
for(const config of [{stage:'won'},{stage:'booked'},{status:'won'},{status:'lost'},{status:'abandoned'}]){
  test('preserves advanced/closed opportunity '+JSON.stringify(config),async()=>{
    const g=fixture({paid:true,...config});const r=await g.pay();
    assert.equal(r.synced,true);assert.equal(r.reason,'later-stage-preserved');
    assert.equal((await g.accept()).synced,true);assert.equal(creates(g).length,0);assert.equal(mutations(g).length,0);
  });
}
test('failed contact lookup never permits contact/opportunity creation',async()=>{
  const g=fixture({noContact:true});g.state.contactFailures=true;
  assert.equal((await g.accept()).synced,false);
  assert.equal(g.calls.filter(c=>c.init.method==='POST'&&c.url.includes('leadconnectorhq')).length,0);
});
test('new customer uses contact and opportunity upsert once',async()=>{
  const g=fixture({opportunities:false,noContact:true});assert.equal((await g.accept()).synced,true);
  assert.equal(creates(g).length,1);const body=JSON.parse(creates(g)[0].init.body);
  assert.equal(body.contactId,'contact');assert.equal(body.pipelineId,'smoke');assert.equal(body.status,undefined);assert.equal(body.pipelineStageId,undefined);
  assert.equal((await g.accept()).synced,true);assert.equal(creates(g).length,1);
});
test('failed opportunity search never permits creation',async()=>{
  const g=fixture({opportunities:false});g.state.searchFailures=3;
  assert.match((await g.accept()).reason,/opportunity-lookup-failed/);assert.equal(creates(g).length,0);
});
test('lost create response recovers by search without posting a second create',async()=>{
  const g=fixture({opportunities:false});g.state.upsertError=true;
  assert.equal((await g.accept()).synced,false);assert.equal(creates(g).length,1);
  assert.equal((await g.accept()).synced,true);assert.equal(creates(g).length,1);
});
test('unconfirmed create with an empty search is held for review',async()=>{
  const g=fixture({opportunities:false});g.state.upsertError=true;
  await g.accept();g.state.opportunities=false;
  assert.equal((await g.accept()).reason,'opportunity-creation-needs-review');assert.equal(creates(g).length,1);
});
test('concurrent accept/payment requests cannot both mutate/create a card',async()=>{
  const g=fixture({paid:true,opportunities:false});
  const results=await Promise.all([g.accept(),g.pay(),g.send()]);
  assert.ok(results.some(r=>r.synced));assert.ok(results.some(r=>r.reason==='opportunity-sync-busy'));
  assert.equal(creates(g).length,1);assert.equal(g.state.stage,'paid');
  assert.equal((await g.pay()).synced,true);assert.equal(creates(g).length,1);
});
test('deleted pinned opportunity requires review, never creates a replacement',async()=>{
  const g=fixture();await g.accept();g.state.deleteBound=true;
  assert.equal((await g.accept()).reason,'bound-opportunity-lookup-failed-404');assert.equal(creates(g).length,0);
});
test('a revised customer email keeps the quote on its original contact/card',async()=>{
  const g=fixture();await g.accept();g.state.quote.customer_email='corrected@example.com';
  assert.equal((await g.accept()).opportunityId,'opp');assert.equal(creates(g).length,0);
});
test('a manual move after acceptance is not undone by repeat acceptance',async()=>{
  const g=fixture();await g.accept();g.state.stage='follow';
  assert.equal((await g.accept()).reason,'later-stage-preserved');assert.equal(g.state.stage,'follow');
});
test('a failed stage update is retried after rereading the card',async()=>{
  const g=fixture({paid:true});g.state.putFailures=1;
  assert.equal((await g.pay()).synced,false);assert.equal((await g.pay()).synced,true);assert.equal(g.state.stage,'paid');
});
for(const patch of [{booking_fee_amount:32},{booking_fee_paid_at:null},{stripe_checkout_session_id:'other'}]){
  test('stored payment proof is required '+JSON.stringify(patch),async()=>{
    const g=fixture({paid:true});Object.assign(g.state.quote,patch);
    assert.equal((await g.pay()).reason,'payment-not-verified');assert.equal(mutations(g).length,0);assert.equal(creates(g).length,0);
  });
}
test('missing paid stage fails without falling back to Quote Accepted',async()=>{
  const g=fixture({paid:true});g.stages.splice(2,1);
  assert.equal((await g.pay()).reason,'payment-received-stage-not-found');assert.equal(mutations(g).length,0);
});

test('a workflow winning a card during upsert is preserved by the fresh read',async()=>{
  const g=fixture({paid:true,opportunities:false}), base=g.args.fetchImpl;
  g.args.fetchImpl=async(url,init)=>{
    const response=await base(url,init);
    if(String(url).endsWith('/opportunities/upsert'))g.state.stage='won';
    return response;
  };
  assert.equal((await g.pay()).reason,'later-stage-preserved');
  assert.equal(g.state.stage,'won');assert.equal(mutations(g).length,0);
});
test('losing the database lease prevents the external stage mutation',async()=>{
  const g=fixture(),base=g.args.fetchImpl;
  g.args.fetchImpl=async(url,init)=>{
    if(String(url).endsWith('/rpc/save_smoke_ghl_sync')){
      const b=JSON.parse(init.body);
      if(!b.p_release&&Object.keys(b.p_patch).length===0)return json(false);
    }
    return base(url,init);
  };
  assert.equal((await g.accept()).reason,'opportunity-sync-lease-lost');
  assert.equal(mutations(g).length,0);
});

test('a legacy acceptance note gets the proper number without adding another note',async()=>{
  const g=fixture(),base=g.args.fetchImpl;
  g.state.quote.quote_number='GS-SA-W000282';
  g.notes.push({id:'legacy-note',body:'Smoke alarm quote accepted\nQuote reference: calc-example'});
  g.args.fetchImpl=async(url,init)=>{
    if(String(url).endsWith('/notes/legacy-note')&&init.method==='PUT'){
      g.notes[0].body=JSON.parse(init.body).body;return json({});
    }
    return base(url,init);
  };
  assert.equal((await g.accept()).noteReason,'reference-updated');
  assert.equal(g.notes.length,1);assert.match(g.notes[0].body,/Quote reference: GS-SA-W000282/);assert.doesNotMatch(g.notes[0].body,/calc-example/);
});

test('late Dataforce recovery updates the existing acceptance note and field, preserving paid stage',async()=>{
  const g=fixture({paid:true,stage:'paid'}),base=g.args.fetchImpl;
  g.state.quote.quote_number='GS-SA-W000282';
  g.notes.push({id:'accepted-note',body:'Smoke alarm quote accepted\nCustomer: Example Customer\nQuote reference: GS-SA-W000282\nStaff detail: keep this'});
  g.args.dataforceJobId=37785;
  g.args.fetchImpl=async(url,init={})=>{
    if(String(url).includes('/customFields?'))return json({customFields:[{id:'job-field',name:'Job ID'}]});
    if(String(url).endsWith('/notes/accepted-note')&&init.method==='PUT'){
      g.notes[0].body=JSON.parse(init.body).body;return json({});
    }
    return base(url,init);
  };
  const result=await g.accept();
  assert.equal(result.synced,true);assert.equal(result.jobIdFieldUpdated,true);
  assert.match(g.notes[0].body,/Dataforce job: 37785/);assert.match(g.notes[0].body,/Staff detail: keep this/);
  assert.equal(g.state.stage,'paid');assert.equal(g.state.status,'open');assert.equal(g.notes.length,1);
  assert.equal((await g.accept()).noteReason,'already-noted');
});

test('failed job field update is explicitly available to the reference recovery worker',async()=>{
  const g=fixture({paid:true,stage:'paid'});
  g.args.dataforceJobId=37785;
  const result=await g.accept();
  assert.equal(result.jobIdFieldUpdated,false);assert.equal(result.jobIdFieldReason,'job-id-field-not-found');
  assert.equal(g.state.stage,'paid');
});
