import test from 'node:test';
import assert from 'node:assert/strict';
import {availableDates,bookingLimit,bookingWindowLimits} from '../electrician-availability/availability.js';
import {syncSchedule} from '../lib/electrician-schedule-sync.js';
test('Nigel’s December roster includes seven jobs on the 21st and 24th',()=>{
 const dates=availableDates.filter(day=>day.electricians.includes('Nigel')).map(day=>day.date);
 assert.deepEqual(dates,['2026-12-04','2026-12-11','2026-12-12','2026-12-17','2026-12-18','2026-12-19','2026-12-21','2026-12-22','2026-12-24']);
 for (const date of dates) {
  const pm = ['2026-12-21','2026-12-24'].includes(date) ? 3 : 4;
  assert.equal(bookingLimit(date,'Nigel'),4 + pm);
  assert.deepEqual(bookingWindowLimits(date,'Nigel'),{AM:4,PM:pm});
 }
});
test('Nigel sync resolves the unique Dataforce worker rather than assuming a licence is a worker ID',async()=>{
 const names=[...new Set(availableDates.flatMap(day=>day.electricians))];
 const writes=[];const payload={cursor:names.indexOf('Nigel')};
 const result=await syncSchedule({env:{SUPABASE_URL:'https://db.test',SUPABASE_SERVICE_ROLE_KEY:'test'},fetchImpl:async(url,init)=>url.includes('/rpc/')?new Response(JSON.stringify([{payload}])):(writes.push(JSON.parse(init.body)),new Response(null,{status:204})),client:{authenticate:async()=>{},detail:async path=>{assert.equal(path,'fieldworkers');return {records:[{fieldworkerId:1234,firstname:'Nigel',surname:'Green'}]};},appointments:async id=>{assert.equal(id,1234);return [];}}});
 assert.equal(result.synced,'Nigel');assert.equal(writes.at(-1).payload.workers.Nigel.workerId,1234);
});
