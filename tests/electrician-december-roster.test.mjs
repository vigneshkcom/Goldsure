import test from 'node:test';
import assert from 'node:assert/strict';
import {availableDates, bookingLimit, bookingWindowLimits, shiftFor, fieldworkerIds, dataforcePendingWorkers} from '../electrician-availability/availability.js';
import {syncSchedule} from '../lib/electrician-schedule-sync.js';
import {insertionCandidates, checkInsertionTiming} from '../lib/electrician-route-fit.js';

test('Bradley has three four-job afternoons and date-specific full-day limits', () => {
  const days = availableDates.filter(day => day.date.startsWith('2026-12-') && day.electricians.includes('Bradley'));
  const limits = {
    '16': [0, 4], '17': [0, 4], '18': [0, 4],
    '21': [5, 5], '22': [5, 4], '23': [6, 5], '24': [4, 3]
  };
  assert.deepEqual(days.map(day => day.date), Object.keys(limits).map(day => '2026-12-' + day));
  for (const {date} of days) {
    const [AM, PM] = limits[date.slice(-2)];
    assert.equal(bookingLimit(date, 'Bradley'), AM + PM);
    assert.deepEqual(bookingWindowLimits(date, 'Bradley'), {AM, PM});
    if (AM === 0) assert.deepEqual(shiftFor(date, 'Bradley'), {limit:4, startHour:14, endHour:18, label:'2 pm - 6 pm'});
    else assert.deepEqual(shiftFor(date, 'Bradley'), {limit: AM + PM});
  }
  assert.equal(fieldworkerIds.Bradley, 1017);
  assert.ok(!dataforcePendingWorkers.includes('Bradley'));
});

test('Gurdip’s December shifts use the confirmed daily and AM/PM limits', () => {
  const limits = {
    '19': [3, 3], '21': [3, 3], '22': [3, 3],
    '24': [4, 3], '28': [3, 3], '30': [3, 2]
  };
  for (const [day, [AM, PM]] of Object.entries(limits)) {
    const date = '2026-12-' + day;
    assert.ok(availableDates.find(shift => shift.date === date).electricians.includes('Gurdip'));
    assert.equal(bookingLimit(date, 'Gurdip'), AM + PM);
    assert.deepEqual(bookingWindowLimits(date, 'Gurdip'), {AM, PM});
  }
});

test('Mason standard days stop at nine while his special Saturday stays at six', () => {
  assert.equal(bookingLimit('2026-12-16', 'Mason'), 9);
  assert.deepEqual(bookingWindowLimits('2026-12-16', 'Mason'), {AM:5, PM:4});
  assert.equal(bookingLimit('2026-12-12', 'Mason'), 6);
  assert.equal(shiftFor('2026-12-22', 'Mason').startHour, 7);
  assert.equal(bookingLimit('2026-12-22', 'Mason'), 8);
  assert.deepEqual(bookingWindowLimits('2026-12-22', 'Mason'), {AM:4, PM:4});
});

test('Bradley sync reads confirmed worker 1017 and retains other snapshots', async () => {
  const names = [...new Set(availableDates.flatMap(day => day.electricians))];
  let saved, authenticated = false;
  const result = await syncSchedule({
    env:{SUPABASE_URL:'https://fixture.test', SUPABASE_SERVICE_ROLE_KEY:'fixture'},
    fetchImpl:async (url, init) => url.includes('/rpc/')
      ? Response.json([{payload:{cursor:names.indexOf('Bradley'),workers:{John:{workerId:1016,appointments:[],updatedAt:'old'}}}}])
      : (saved = JSON.parse(init.body), new Response(null, {status:204})),
    client:{authenticate:async () => {authenticated = true;}, appointments:async id => {
      assert.equal(id,1017);
      return [{appointmentId:77,scheduledDate:'2026-12-16T14:00:00',duration:60}];
    }}
  });
  assert.equal(authenticated,true);
  assert.equal(result.synced,'Bradley');
  assert.equal(saved.payload.workers.Bradley.workerId,1017);
  assert.equal(saved.payload.workers.Bradley.appointments[0].date,'2026-12-16');
  assert.equal(saved.payload.workers.John.workerId,1016);
  assert.equal(saved.lease_token,null);
});

test('afternoon shift driving checks run from 2 pm to 6 pm and normal days retain normal hours', () => {
  const point = {lat:-27.4, lon:153};
  assert.deepEqual(insertionCandidates([], point, point, 'AM', 60, true, 14, 18), []);
  const [plan] = insertionCandidates([], point, point, 'PM', 60, true, 14, 18);
  assert.equal(plan.windowStart, 840);
  assert.equal(plan.windowEnd, 1080);
  assert.equal(checkInsertionTiming(plan, [0,0]).startMinute, 840);
  assert.equal(checkInsertionTiming({...plan, previousEnd:1020}, [0,0]), null);
  assert.equal(checkInsertionTiming({...plan, previousEnd:1015}, [0,0]).endMinute, 1080);
  const [normal] = insertionCandidates([], point, point, 'PM', 60, true);
  assert.equal(normal.windowStart, 720);
  assert.equal(normal.windowEnd, 960);
  const [early] = insertionCandidates([], point, point, 'AM', 60, true, 7);
  assert.equal(early.windowStart, 420);
});
