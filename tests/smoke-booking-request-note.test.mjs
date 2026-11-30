import test from 'node:test';
import assert from 'node:assert/strict';
import {syncSmokeBookingRequestNote} from '../lib/ghl-smoke-alarm-stage.js';
const token='calc-1234567890abcdef1234567890abcdef';
function fixture(){
 const env={SUPABASE_URL:'https://fixture.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture',GHL_API_KEY:'fixture',GHL_LOCATION_ID:'fixture'};
 const quote={accepted:true,status:'accepted',accepted_at:'2026-11-30T00:00:00Z',customer_name:'Example',customer_email:'customer@example.com',customer_phone:'0400000000'};
 const record={email_status:'sent',sms_status:'sent',email_sent_at:'2026-11-30T00:01:00Z',sms_sent_at:'2026-11-30T00:01:01Z',dataforce_job_id:37547};
 const state={env,quote,record,notes:[],posts:0,fail:false,contactLookups:0};
 const json=(body,status=200)=>new Response(JSON.stringify(body),{status});
 state.fetchImpl=async(url,init={})=>{
   if(url.includes('/quote_emails'))return json([quote]);
   if(url.includes('/smoke_calculator_bookings'))return json([record]);
   if(url.includes('/contacts/?')){state.contactLookups++;return json({contacts:[{id:'customer',email:quote.customer_email}]});}
   if(url.endsWith('/contacts/customer/notes/legacy')&&init.method==='PUT'){state.updates=(state.updates||0)+1;Object.assign(state.notes.find(note=>note.id==='legacy'),JSON.parse(init.body));return json({note:{id:'legacy'}});}
   if(url.endsWith('/contacts/customer/notes')){
     if(init.method==='POST'){state.posts++;if(state.fail)return json({},503);state.notes.push({id:'note-'+state.posts,...JSON.parse(init.body)});return json({note:{id:'note-'+state.posts}});}
     return json({notes:state.notes});
   }
   throw Error('Unexpected URL '+url);
 };
 state.run=()=>syncSmokeBookingRequestNote({quoteToken:token,env,fetchImpl:state.fetchImpl});
 return state;
}
test('successful request adds one short GHL comment with the job number',async()=>{
 const s=fixture();const result=await s.run();assert.equal(result.synced,true);
 assert.equal(s.notes[0].body,'$33 booking payment request sent by SMS and email.\nJob: J37547');
 await s.run();assert.equal(s.posts,1);
 s.record.ghl_request_note_key=result.requestKey;const count=s.contactLookups;await s.run();assert.equal(s.contactLookups,count);
});
test('partial failure is recorded truthfully, and retry adds the final delivery update',async()=>{
 const s=fixture();s.record.sms_status='failed';s.record.sms_sent_at=null;await s.run();
 assert.match(s.notes[0].body,/email sent/);assert.match(s.notes[0].body,/SMS failed/);
 assert.doesNotMatch(s.notes[0].body,/request sent by SMS and email/);
 s.record.sms_status='sent';s.record.sms_sent_at='2026-11-30T00:02:00Z';await s.run();assert.equal(s.posts,2);
 assert.match(s.notes[1].body,/request sent by SMS and email/);
});
test('pending, opted-out and unconfirmed messages never claim a successful send',async()=>{
 for(const status of ['pending','opted-out','unknown','sending']){
   const s=fixture();s.record.sms_status=status;await s.run();assert.doesNotMatch(s.notes[0].body,/SMS sent|sent by SMS and email/);
 }
 const s=fixture();s.record.email_status='pending';s.record.sms_status='pending';assert.equal((await s.run()).reason,'not-sent');assert.equal(s.posts,0);
});
test('the previous technical note is shortened in place without adding another note',async()=>{
 const s=fixture(),r=s.record;
 const legacyKey=[token,r.email_status,r.email_sent_at,r.sms_status,r.sms_sent_at].join('|');
 s.record.ghl_request_note_key=legacyKey;
 s.notes.push({id:'legacy',body:'$33 booking payment request sent by SMS and email\nCustomer: Example\nBooking request delivery: '+legacyKey});
 assert.equal((await s.run()).synced,true);assert.equal(s.updates,1);assert.equal(s.posts,0);
 assert.equal(s.notes[0].body,'$33 booking payment request sent by SMS and email.\nJob: J37547');
 await s.run();assert.equal(s.notes.length,1);assert.equal(s.updates,1);
});
test('a GHL failure can be retried without falsely claiming the comment was added',async()=>{
 const s=fixture();s.fail=true;assert.equal((await s.run()).synced,false);assert.equal(s.notes.length,0);
 s.fail=false;assert.equal((await s.run()).synced,true);assert.equal(s.notes.length,1);
});
