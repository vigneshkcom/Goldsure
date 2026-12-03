import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { duePhotoRequests, photoStageAllowsReminder, runPhotoReminders } from '../lib/photo-reminders.js';

const launch = Date.parse('2026-11-29T13:00:00Z');
const day = 86400000;
const now = new Date(launch + 4 * day);
const phone = '+61400000001';
const quote = { customer_phone: '0400 000 001', customer_name: 'Example Person', status: 'sent', sent_at: new Date(launch).toISOString() };
const folder = { id: 'folder-a', phone, status: 'partial', actualPhotoCount: 2, createdAt: launch };
const stage = { latestStage: 'Quote Sent', latestStatus: 'open', ambiguousContact: false, smsDnd: false };

test('only a uniquely matched and outstanding photo request for a recent sent quote becomes due after 72 hours', () => {
  assert.equal(duePhotoRequests([quote], [folder], new Date(launch + 3 * day - 1)).length, 0);
  assert.equal(duePhotoRequests([quote], [folder], new Date(launch + 3 * day)).length, 1);
  assert.equal(duePhotoRequests([{ ...quote, sent_at: new Date(launch - 1).toISOString() }], [folder], now).length, 0);
  assert.equal(duePhotoRequests([quote], [{ ...folder, createdAt: launch + 2 * day }], now).length, 0);
  assert.equal(duePhotoRequests([quote], [{ ...folder, status: 'received' }], now).length, 0);
  assert.equal(duePhotoRequests([quote], [{ ...folder, actualPhotoCount: null }], now).length, 0);
  assert.equal(duePhotoRequests([quote], [folder, { ...folder, id: 'another-property' }], now).length, 0);
  assert.equal(duePhotoRequests([quote, { ...quote, status: 'rejected', sent_at: new Date(launch + day).toISOString() }], [folder], now).length, 0);
});

test('only a confirmed open CRM opportunity without a stop stage or DND permits an SMS', () => {
  assert.equal(photoStageAllowsReminder(stage), true);
  for (const patch of [{ latestStage: 'Not-Interested' }, { latestStage: 'Photos Received' }, { smsDnd: true }, { ambiguousContact: true }, { latestStatus: 'lost' }, { latestStage: '' }]) {
    assert.equal(photoStageAllowsReminder({ ...stage, ...patch }), false);
  }
  assert.equal(photoStageAllowsReminder(undefined), false);
});

test('both state routes use their own upload links and the SMS permission and claim gates', async () => {
  const sent = [];
  const calls = [];
  let allowed = true;
  let claim = true;
  const fetchImpl = async (url, init) => {
    const target = new URL(url);
    calls.push(target.pathname);
    if (target.pathname.endsWith('_quotes')) return Response.json([quote]);
    if (target.searchParams.get('action') === 'list') return Response.json({ folders: [folder] });
    if (target.searchParams.get('action') === 'ghl-opps') return Response.json({ [phone]: stage });
    if (target.pathname.endsWith('/sms_messages')) return Response.json(allowed ? [] : [{ status: 'optout' }]);
    if (target.pathname.endsWith('/claim_photo_reminder')) return Response.json(claim);
    sent.push(JSON.parse(init.body));
    return Response.json({ success: true });
  };
  const run = () => runPhotoReminders({ supabaseUrl: 'https://database.invalid', serviceKey: 'test', origin: 'https://portal.invalid', now, fetchImpl });
  const results = await run();
  assert.equal(results['hws-vic'].queued, 1);
  assert.equal(results['hws-nsw'].queued, 1);
  assert.match(sent[0].message, /\/vic-hws-photos\?f=folder-a/);
  assert.match(sent[1].message, /\/nsw-hws-photos\?f=folder-a/);
  assert.equal(sent[0].phone, phone);
  claim = false;
  assert.equal((await run())['hws-vic'].claimedElsewhere, 1);
  allowed = false;
  calls.length = 0;
  assert.equal((await run())['hws-nsw'].skipped, 1);
  assert.ok(!calls.some(path => path.endsWith('/claim_photo_reminder')));
  assert.equal(sent.length, 2);
});

test('database claim suppresses repeat attempts for 72 hours and denies browser roles', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role bypassrls;');
    await db.exec(await readFile(new URL('../supabase/migrations/20261203062958_photo_reminder_claims.sql', import.meta.url), 'utf8'));
    await db.exec('set role service_role');
    const claim = async () => (await db.query("select public.claim_photo_reminder('fixture') as claimed")).rows[0].claimed;
    assert.deepEqual(await Promise.all([claim(), claim()]), [true, false]);
    await db.exec("update public.photo_reminder_claims set attempted_at = now() - interval '73 hours'");
    assert.equal(await claim(), true);
    await db.exec('reset role; set role anon');
    await assert.rejects(claim(), /permission denied/);
  } finally {
    await db.close();
  }
});
