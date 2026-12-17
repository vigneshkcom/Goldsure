import test from 'node:test';
import assert from 'node:assert/strict';
import { adjustSmokeQuote } from '../lib/smoke-quote-adjustment.js';
import handler from '../api/smoke-alarms/quotes.js';
import { JANUARY_BOOKING_MONTH, requiredSmokeBookingNoticeMonth } from '../lib/smoke-booking-notice.js';
import { renderAcceptanceEmail } from '../lib/smoke-acceptance-notifications.js';
const quote={quote_token:'test-token',service_type:'Installation Quote',alarm_qty:8,alarm_total:784,alarm_unit_price:98,ctrl_qty:0,ctrl_total:0,fee_amount:33,fee_label:'Electrician Booking Fee',grand_total:797,grand_total_numeric:797,status:'sent',sent_at:'2026-12-15T01:00:00Z',accepted_at:null,customer_name:'Test Customer',customer_email:'test@example.com',customer_address:'12 Example Street, Brisbane QLD 4000'};
test('additional pricing preserves existing discount and controller charges',()=>{
 assert.equal(adjustSmokeQuote(quote,9).grand_total,895);
 assert.equal(adjustSmokeQuote({...quote,alarm_unit_price:109,alarm_total:872,grand_total:905,grand_total_numeric:905},9).grand_total,1014);
 assert.equal(adjustSmokeQuote({...quote,ctrl_qty:1,ctrl_total:49,grand_total:846,grand_total_numeric:846},9).grand_total,944);
});
test('rejects reductions, fractional, invalid, excessive and inspection additions',()=>{
 for(const qty of [7,8.5,NaN,Infinity,101])assert.throws(()=>adjustSmokeQuote(quote,qty));
 assert.throws(()=>adjustSmokeQuote({...quote,service_type:'Inspection Quote'},9));
});
const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json'}});
function res(){return {statusCode:200,status(c){this.statusCode=c;return this},json(v){this.body=v;return this}}}
async function runCase(row,body,{conflict=false}={}){
 const oldFetch=globalThis.fetch;const savedEnv={...process.env};process.env.SUPABASE_URL='https://supabase.example';process.env.SUPABASE_SERVICE_ROLE_KEY='test';delete process.env.DATAFORCE_CLIENT_ID;delete process.env.GHL_API_KEY;delete process.env.HOSTINGER_MAIL_API_TOKEN;
 const calls=[];let current={...row};
 globalThis.fetch=async(url,options={})=>{calls.push({url:String(url),options});if(String(url).includes('/rest/v1/quote_emails')){if(options.method==='PATCH'){const patch=JSON.parse(options.body);current={...current,...patch};return json(conflict?[]:[current])}return json([current])}if(String(url).includes('/rest/v1/smoke_acceptance_notifications'))return new Response(null,{status:204});throw new Error('Unexpected request '+url)};
 const response=res();try{await handler({method:'POST',body:{action:'accept-customer',token:'test-token',customer_address:quote.customer_address,...body}},response);return {response,calls,current}}finally{globalThis.fetch=oldFetch;for(const k of Object.keys(process.env))if(!(k in savedEnv))delete process.env[k];Object.assign(process.env,savedEnv)}
}
function setJanuaryNotice(t, enabled) {
 const key = 'SMOKE_JANUARY_BOOKING_NOTICE_ENABLED';
 const previous = process.env[key];
 if (enabled) process.env[key] = 'true';
 else delete process.env[key];
 t.after(() => {
  if (previous === undefined) delete process.env[key];
  else process.env[key] = previous;
 });
}

test('server atomically saves the notice month and prices, and queues a January notification',async t=>{
 setJanuaryNotice(t, true);
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-16T01:00:00Z')});
 const {response,calls}=await runCase(quote,{alarm_qty:9,grand_total:1,booking_notice_month:JANUARY_BOOKING_MONTH});assert.equal(response.statusCode,200);assert.equal(response.body.quote.grand_total,895);assert.ok(response.body.quote.accepted_at);
 const patch=calls.find(c=>c.options.method==='PATCH');assert.match(patch.url,/accepted_at=is.null/);assert.equal(JSON.parse(patch.options.body).alarm_total,882);
 const notice=JSON.parse(patch.options.body).booking_notice_month;assert.equal(notice,JANUARY_BOOKING_MONTH);
 const notification=calls.find(c=>c.url.includes('/rest/v1/smoke_acceptance_notifications'));assert.ok(notification);
 const {payload}=JSON.parse(notification.options.body);
 assert.match(payload.html,/Customer added 1 smoke alarm/);
 assert.match(payload.html,/Accepted quote: 9 alarms · \$895.00/);
 const mail=renderAcceptanceEmail(payload,response.body.quote);
 assert.match(mail.subject,/Early January 2027 scheduling/);
 assert.match(mail.html,/accepted their smoke alarm quote after being advised/);
 assert.match(mail.subject,/\$33 NOT RECEIVED/);
 assert.doesNotMatch(renderAcceptanceEmail(payload,{...response.body.quote,booking_notice_month:null}).subject,/January/);
});
test('already accepted, expired and rejected quotes cause no writes or notifications',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-16T01:00:00Z')});
 for(const row of [{...quote,accepted_at:new Date().toISOString()},{...quote,status:'expired'},{...quote,status:'rejected'},{...quote,sent_at:'2020-01-01'}]){const {response,calls}=await runCase(row,{alarm_qty:9});assert.ok([200,409].includes(response.statusCode));assert.equal(calls.length,1)}
});
test('concurrent save returns conflict and does not send notification',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-16T01:00:00Z')});
 const {response,calls}=await runCase(quote,{alarm_qty:9,booking_notice_month:JANUARY_BOOKING_MONTH},{conflict:true});assert.equal(response.statusCode,409);assert.equal(calls.length,2);
});

test('a page opened before the notice was published must show it before accepting',async t=>{
 setJanuaryNotice(t, true);
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-16T01:00:00Z')});
 const {response,calls}=await runCase(quote,{alarm_qty:9});
 assert.equal(response.statusCode,409);
 assert.equal(response.body.required_booking_notice_month,JANUARY_BOOKING_MONTH);
 assert.equal(calls.length,1);
});

test('the temporary notice expires at midnight Brisbane time on 1 January',async t=>{
 setJanuaryNotice(t, true);
 const end=Date.parse('2027-01-01T00:00:00+10:00');
 assert.equal(requiredSmokeBookingNoticeMonth(end-1),JANUARY_BOOKING_MONTH);
 assert.equal(requiredSmokeBookingNoticeMonth(end),null);
 t.mock.timers.enable({apis:['Date'],now:end});
 const {response,calls}=await runCase(quote,{alarm_qty:9});
 assert.equal(response.statusCode,200);
 assert.equal(JSON.parse(calls.find(c=>c.options.method==='PATCH').options.body).booking_notice_month,undefined);
});

test('paused scheduling accepts quotes and omits January from internal email for earlier acceptances', async t => {
 setJanuaryNotice(t, false);
 t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-17T01:00:00Z') });
 const policy = { ...res(), setHeader() {} };
 await handler({ method: 'POST', body: { action: 'booking-policy' } }, policy);
 assert.equal(policy.statusCode, 200);
 assert.equal(policy.body.required_booking_notice_month, null);

 const { response, calls } = await runCase(quote, { alarm_qty: 9 });
 assert.equal(response.statusCode, 200);
 assert.equal(JSON.parse(calls.find(c => c.options.method === 'PATCH').options.body).booking_notice_month, undefined);
 const { payload } = JSON.parse(calls.find(c => c.url.includes('/rest/v1/smoke_acceptance_notifications')).options.body);
 const email = renderAcceptanceEmail(payload, { ...response.body.quote, booking_notice_month: JANUARY_BOOKING_MONTH });
 assert.match(email.subject, /\$33 NOT RECEIVED/);
 assert.doesNotMatch(email.subject + email.html, /January/i);
});
