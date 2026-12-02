import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { QUOTE_REMINDER_DAYS, dueQuoteReminderDay, parseQuoteDate, quoteReminderCopy } from '../lib/quote-reminders.js';

const DAY = 86400000;
const issued = new Date('2026-11-01T00:00:00Z');
const at = day => new Date(issued.getTime() + day * DAY);

test('reminders fall on days 3, 7, 14 and 20 and stop at expiry', () => {
  assert.deepEqual(QUOTE_REMINDER_DAYS, [3, 7, 14, 20]);
  for (const [age, expected] of [[0,null],[2.99,null],[3,3],[6.99,3],[7,7],[14,14],[20,20],[20.99,20],[21,null],[50,null]]) {
    assert.equal(dueQuoteReminderDay({sent_at:issued.toISOString()},at(age)),expected);
  }
  assert.equal(dueQuoteReminderDay({sent_at:'bad'}, at(7)),null);
  assert.equal(parseQuoteDate('11/1/2026 10:00:00').toISOString(),issued.toISOString());
});

test('existing reminder history survives schedule changes without duplicate or delayed checkpoints', () => {
  assert.equal(dueQuoteReminderDay({sent_at:issued.toISOString(),reminder_count:1,last_reminder_sent_at:at(7).toISOString()},at(8)),null);
  assert.equal(dueQuoteReminderDay({sent_at:issued.toISOString(),reminder_count:2,last_reminder_sent_at:at(14).toISOString()},at(20)),20);
  assert.equal(dueQuoteReminderDay({sent_at:issued.toISOString(),last_reminder_sent_at:at(3.5).toISOString()},at(7)),7);
  assert.equal(dueQuoteReminderDay({sent_at:issued.toISOString(),last_reminder_sent_at:at(20).toISOString()},at(20.9)),null);
  assert.equal(dueQuoteReminderDay({sent_at:issued.toISOString(),reminder_count:0},at(15)),14);
});

async function loadHandler(path, fetchImpl) {
  const mails = [];
  const env = {SUPABASE_URL:'https://database.invalid',SUPABASE_ANON_KEY:'test',SUPABASE_SERVICE_ROLE_KEY:'test',CRON_SECRET:'test',SITE_URL:'https://portal.invalid'};
  const context = vm.createContext({console:{log(){},error(){},warn(){}},process:{env},Buffer,URL,URLSearchParams,AbortSignal,Response,Request,Date,Intl,encodeURIComponent,setTimeout,clearTimeout,fetch:fetchImpl || (async () => new Response('[]',{status:200}))});
  const source = await fs.readFile(new URL('../'+path,import.meta.url),'utf8');
  const module = new vm.SourceTextModule(source,{context,identifier:path});
  const imports = new Map([...source.matchAll(/import\s*{([^}]+)}\s*from\s*['"]([^'"]+)['"]/g)].map(m=>[m[2],m[1].split(',').map(x=>x.trim()).filter(Boolean)]));
  await module.link(async specifier => {
    if(specifier.endsWith('/quote-reminders.js')) return new vm.SourceTextModule(await fs.readFile(new URL('../lib/quote-reminders.js',import.meta.url),'utf8'),{context});
    const names = imports.get(specifier);
    assert.ok(names,'unexpected import '+specifier);
    return new vm.SyntheticModule(names,function(){
      for (const name of names) this.setExport(name, name==='sendHostingerMail' ? async mail => {mails.push(mail);} : name==='DIGEST_RECIPIENTS' ? [] : async () => null);
    },{context});
  });
  await module.evaluate();
  return {handler:module.namespace.default,mails,namespace:module.namespace};
}
const quote = {id:'quote1',quote_token:'fixture',customer_name:'Test Customer',customer_email:'customer@example.invalid',sent_at:issued.toISOString(),alarm_qty:4,alarm_total:392,fee_amount:33,grand_total_numeric:425,send_sms:false,is_reminder:true,reminder_count:1};
function response() {return {statusCode:200,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;},setHeader(){}};}

for(const [path,action,service] of [
  ['api/smoke-alarms/send-reminder.js',undefined,'smoke alarm'],
  ['api/hotwater-nsw/send.js',undefined,'NSW hot water'],
  ['api/battery/request-callback.js','hws-quote','VIC hot water'],
  ['api/battery/request-callback.js','aircon-quote','air conditioning'],
]) test(service+' emails use the correct urgency, expiry and quote links at every checkpoint',async()=>{
  const {handler,mails}=await loadHandler(path);
  for(const reminder_day of QUOTE_REMINDER_DAYS){
    const body={...quote,action,reminder_day,email_body:'ORIGINAL QUOTE INTRO'};
    const res=response();
    await handler({method:'POST',body,query:{},headers:{}},res);
    assert.equal(res.statusCode,200,JSON.stringify(res.body));
    const mail=mails.at(-1),copy=quoteReminderCopy(body,service);
    assert.equal(mail.subject,copy.subject);
    assert.ok(mail.html.includes(copy.heading));
    assert.ok(mail.html.includes(copy.intro));
    assert.ok(mail.html.includes(copy.detail));
    assert.ok(mail.html.includes('22 November 2026'));
    assert.ok(mail.html.includes('token=fixture'));
    assert.ok(!mail.html.includes('ORIGINAL QUOTE INTRO'));
    assert.ok(!mail.html.includes('tomorrow'));
    assert.ok(!copy.subject.includes('—'));
  }
});

test('automatic handler routes all four services with the checkpoint and keeps GHL exclusions',async()=>{
  const sends=[],claims=[];
  const now = Date.now();
  const make=(id,age,email)=>({...quote,id,status:'sent',customer_email:email,sent_at:new Date(now-age*DAY).toISOString(),reminder_count:0});
  const fetchImpl=async(url,init={})=>{
    const text=String(url);
    if(text.includes('status=eq.sent&order=')) return Response.json([make('due',3.5,'ok@example.invalid'),make('lost',7.5,'lost@example.invalid'),make('unknown',14.5,'unknown@example.invalid'),make('expired',21.5,'old@example.invalid')]);
    if(text.includes('/ghl')||JSON.parse(init.body||'{}').action==='quote-ghl-stages'){
      const map={'ok@example.invalid':{stage:'Quote Sent',status:'open'},'lost@example.invalid':{stage:'Not Interested',status:'lost'}};
      return Response.json(text.includes('/ghl')?map:{map});
    }
    if(init.method==='PATCH'){
      const body=JSON.parse(init.body);claims.push({url:text,body});
      return Response.json(body.status==='expired'?[]:[{id:'due'}]);
    }
    if(init.method==='POST'){sends.push({url:text,body:JSON.parse(init.body)});return Response.json({success:true});}
    throw Error('Unexpected request '+text);
  };
  const {handler}=await loadHandler('api/smoke-alarms/automatic-reminders.js',fetchImpl);
  const res=response();
  await handler({method:'GET',headers:{authorization:'Bearer test',host:'portal.invalid'}},res);
  assert.equal(res.statusCode,200,JSON.stringify(res.body));
  assert.equal(sends.length,4);
  for(const send of sends){assert.equal(send.body.reminder_day,3);assert.equal(send.body.send_sms,false);assert.equal(send.body.customer_email,'ok@example.invalid');}
  for(const result of [res.body.smoke,res.body.nsw,res.body.vicHotwater,res.body.vicAircon]){
    assert.equal(result.remindersSent,1);assert.equal(result.ghlExcluded,1);assert.equal(result.ghlUnverifiedSkipped,1);assert.equal(result.expired,1);
  }
});
