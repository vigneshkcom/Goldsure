import test from 'node:test';
import assert from 'node:assert/strict';
import {dateKey,availability,availableDates,unavailableDays,scheduleDates,bookingLimit,bookingWindowLimits,unavailableFor,syncWorkerNames,fieldworkerIds} from '../electrician-availability/availability.js';
import {savedSchedule} from '../lib/electrician-schedule-cache.js';
import {syncSchedule} from '../lib/electrician-schedule-sync.js';
import handler from '../api/electrician-availability.js';

test('January has bookable shifts only for the confirmed workers and dates', () => {
  assert.equal(dateKey(1,1),'2027-01-01');
  assert.equal(dateKey(12,31),'2026-12-31');
  const jan = scheduleDates.filter(day => day.date.startsWith('2027-01-'));
  assert.equal(jan.length,31);
  assert.equal(jan.at(-1).date,'2027-01-31');

  const roster = availableDates.filter(day => day.date.startsWith('2027-01-'));
  const datesFor = name => roster.filter(day => day.electricians.includes(name)).map(day => day.date);
  assert.deepEqual(datesFor('Mason'), [4,18,20,22].map(day => dateKey(1,day)));
  assert.deepEqual(datesFor('Gurdip'), [18,19,20,21,22,25,26,27,28,29].map(day => dateKey(1,day)));
  assert.deepEqual(datesFor('John'), [4,18,19,20,21,22,25,26,27,28,29].map(day => dateKey(1,day)));
  assert.equal(bookingLimit('2027-01-04','Mason'),9);
  for (const day of [18,20,22]) {
    const date = dateKey(1,day);
    assert.equal(bookingLimit(date,'Mason'),8);
    assert.deepEqual(bookingWindowLimits(date,'Mason'),{AM:4,PM:4});
  }
  assert.deepEqual(bookingWindowLimits('2027-01-18','Gurdip'),{AM:4,PM:3});
  assert.deepEqual(bookingWindowLimits('2027-01-29','John'),{AM:3,PM:3});
  for (const day of [11,12,13,14,15]) {
    assert.equal(unavailableFor(dateKey(1,day),'John'),'No rostered shift');
    assert.equal(bookingLimit(dateKey(1,day),'John'),undefined);
  }
  assert.ok(!availability['12-17'].includes('Peter'));
  assert.equal(unavailableDays['2026-12-17']?.Peter,undefined);
  assert.equal(unavailableFor('2026-12-17','Peter'),'Not available');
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
  t.mock.timers.enable({apis:['Date'],now:new Date('2027-01-01T00:00:00Z')});
  const originalFetch=global.fetch,originalEnv={...process.env};
  process.env.SUPABASE_URL='https://db.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY='fixture';
  const appointments=[{appointmentId:1,customerId:7,date:'2027-01-15',scheduledDate:'2027-01-15T09:00:00',duration:60}];
  const updatedAt=new Date().toISOString();
  global.fetch=async()=>Response.json([{payload:{workers:{John:{updatedAt,rangeEnd:'2027-02-01',appointments},Mason:{updatedAt,rangeEnd:'2027-02-01',appointments:[]}},locations:{7:{suburb:'Manly West',postcode:'4179'}}}}]);
  async function request(body) {
    const res={setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;}};
    await handler({method:'POST',headers:{'x-real-ip':'january-test'},body},res);
    assert.equal(res.code,200);return res.body;
  }
  try {
    const calendar=await request({});
    const row=calendar.matches.find(r=>r.date==='2027-01-15'&&r.name==='John');
    const mason=calendar.matches.find(r=>r.date==='2027-01-04'&&r.name==='Mason');
    assert.equal(mason.jobCount,0);
    assert.equal(mason.unavailableReason,null);
    assert.equal(row.jobCount,1);
    assert.equal(row.windowCounts.AM,1);
    assert.equal(row.unavailableReason,'No rostered shift');
    const area=await request({area:'Manly West 4179'});
    assert.ok(area.candidates.some(r=>r.name==='John'&&r.date==='2027-01-18'));
    assert.ok(area.candidates.some(r=>r.name==='John'&&r.date==='2027-01-29'));
    assert.ok(area.candidates.every(r=>r.name!=='John'||r.date==='2027-01-04'||r.date>='2027-01-18'));
    assert.ok(area.bookedRoutes.some(r=>r.date==='2027-01-15'&&r.unavailable));
  } finally {global.fetch=originalFetch;process.env=originalEnv;}
});
