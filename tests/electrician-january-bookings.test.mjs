import test from 'node:test';
import assert from 'node:assert/strict';
import {dateKey,months,availableDates,scheduleDates,bookingLimit,bookingWindowLimits,unavailableFor,syncWorkerNames,fieldworkerIds} from '../electrician-availability/availability.js';
import {savedSchedule} from '../lib/electrician-schedule-cache.js';
import {syncSchedule} from '../lib/electrician-schedule-sync.js';
import handler from '../api/electrician-availability.js';

test('January uses 2027 calendar dates and is bookings-only throughout', () => {
  assert.equal(dateKey(1,1),'2027-01-01');
  assert.equal(dateKey(12,31),'2026-12-31');
  assert.equal(new Date(dateKey(1,1)+'T00:00:00Z').getUTCDay(),5);
  assert.equal(months.find(m=>m.month===1).bookingsOnly,true);
  const jan=scheduleDates.filter(day=>day.date.startsWith('2027-01-'));
  assert.equal(jan.length,31);
  assert.equal(jan.at(-1).date,'2027-01-31');
  assert.ok(!availableDates.some(day=>day.date.startsWith('2027-01-')));
  for(const day of jan) for(const name of day.electricians) {
    assert.equal(unavailableFor(day.date,name),'Availability TBC');
    assert.equal(bookingLimit(day.date,name),undefined);
    assert.equal(bookingWindowLimits(day.date,name),null);
  }
  assert.equal(bookingLimit('2026-12-28','Matthew'),5);
  assert.deepEqual(bookingWindowLimits('2026-12-28','Matthew'),{AM:3,PM:2});
  assert.ok(!availableDates.find(day=>day.date==='2026-12-29').electricians.includes('Matthew'));
  assert.equal(unavailableFor('2026-12-29','Matthew'),'Not available');
  assert.ok(scheduleDates.find(day=>day.date==='2026-12-29').electricians.includes('Matthew'), 'keep existing bookings visible without offering slots');
});

test('sync reads booked jobs through January 31 and records the covered date range',async()=>{
  let saved;
  const result=await syncSchedule({enrich:false,
    env:{SUPABASE_URL:'https://db.test',SUPABASE_SERVICE_ROLE_KEY:'fixture'},
    fetchImpl:async(url,init)=>url.includes('/rpc/')
      ? Response.json([{payload:{cursor:syncWorkerNames.indexOf('Gurdip')}}])
      : (saved=JSON.parse(init.body),new Response(null,{status:204})),
    client:{authenticate:async()=>{},appointments:async(id,start,end)=>{
      assert.equal(id,fieldworkerIds.Gurdip);
      assert.equal(end,'2027-02-01');
      return [{appointmentId:1,scheduledDate:'2027-01-31T09:00:00',duration:60}];
    }}
  });
  assert.equal(result.synced,'Gurdip');
  const worker=saved.payload.workers.Gurdip;
  assert.equal(worker.rangeEnd,'2027-02-01');
  assert.equal(worker.appointments[0].date,'2027-01-31');
});

test('old December snapshots cannot report unqueried January dates as empty',()=>{
  const now=Date.now(), updatedAt=new Date(now).toISOString();
  const dates=[{date:'2026-12-28',electricians:['Gurdip']},{date:'2027-01-05',electricians:['Gurdip']}];
  const old={payload:{workers:{Gurdip:{updatedAt,appointments:[]}}}};
  const result=savedSchedule(old,dates,now);
  assert.equal(result.schedule[0].appointments.length,0);
  assert.equal(result.schedule[1].appointments,null);
  assert.equal(result.schedule[1].stale,true);
  old.payload.workers.Gurdip.rangeEnd='2027-02-01';
  assert.deepEqual(savedSchedule(old,dates,now).schedule[1].appointments,[]);
});

test('API shows January jobs but never suggests unconfirmed January slots',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-12-15T00:00:00Z')});
  const originalFetch=global.fetch,originalEnv={...process.env};
  process.env.SUPABASE_URL='https://db.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY='fixture';
  const appointments=[{appointmentId:1,customerId:7,date:'2027-01-05',scheduledDate:'2027-01-05T09:00:00',duration:60}];
  const updatedAt=new Date().toISOString();
  global.fetch=async()=>Response.json([{payload:{workers:{Gurdip:{updatedAt,rangeEnd:'2027-02-01',appointments}},locations:{7:{suburb:'Morningside',postcode:'4170'}}}}]);
  async function request(body) {
    const res={setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;}};
    await handler({method:'POST',headers:{'x-real-ip':'january-test'},body},res);
    assert.equal(res.code,200);return res.body;
  }
  try {
    const calendar=await request({});
    const row=calendar.matches.find(r=>r.date==='2027-01-05'&&r.name==='Gurdip');
    assert.equal(row.jobCount,1);
    assert.equal(row.windowCounts.AM,1);
    assert.equal(row.unavailableReason,'Availability TBC');
    const area=await request({area:'4170'});
    assert.ok(area.candidates.every(r=>!r.date.startsWith('2027-01-')));
    assert.ok(area.bookedRoutes.some(r=>r.date==='2027-01-05'&&r.unavailable));
  } finally {global.fetch=originalFetch;process.env=originalEnv;}
});
