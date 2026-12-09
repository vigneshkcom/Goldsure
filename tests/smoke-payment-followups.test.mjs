import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import webhook from '../api/smoke-alarms/stripe-webhook.js';
import {recordSmokeStripePayment, reconcileSmokePaymentFollowups} from '../lib/smoke-payment-followups.js';
import {followupFixture} from './helpers/smoke-followup-fixture.mjs';

const token = '123e4567-e89b-12d3-a456-426614174000';
const env = {SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'fixture'};
function fixture() {
  const outbox = followupFixture();
  const s = {outbox, quote: {accepted_at: '2026-12-01T00:00:00Z'}, failStamp: false, calls: []};
  s.fetchImpl = async (url, init = {}) => {
    s.calls.push(String(url));
    if (outbox.handles(url)) return outbox.fetch(url, init);
    assert.ok(new URL(url).pathname.endsWith('/quote_emails'), 'No integration calls belong in webhook');
    if (init.method === 'PATCH') {
      if (s.failStamp) return new Response('{}', {status: 503});
      if (!s.quote || s.quote.booking_fee_paid_at) return Response.json([]);
      Object.assign(s.quote, JSON.parse(init.body));
    }
    return Response.json(s.quote ? [s.quote] : []);
  };
  s.record = () => recordSmokeStripePayment({quoteToken: token, session: {id: 'cs_fixture', amount_total: 3300},
    paidAt: '2026-12-03T02:17:01Z', env, fetchImpl: s.fetchImpl});
  s.worker = options => reconcileSmokePaymentFollowups({env, fetchImpl: s.fetchImpl, ...options});
  return s;
}

test('payment stamp and durable job survive retries and concurrent duplicate deliveries', async () => {
  const s = fixture();
  await Promise.all([s.record(), s.record()]);
  const first = s.quote.booking_fee_paid_at;
  await s.record();
  assert.equal(s.quote.booking_fee_paid_at, first);
  assert.equal(s.outbox.rows.size, 1);
});

test('database or enqueue failure never acknowledges work that could be lost', async () => {
  const s = fixture(); s.failStamp = true;
  await assert.rejects(s.record(), /503/);
  assert.equal(s.outbox.rows.size, 0);
  s.failStamp = false; s.outbox.failEnqueue = true;
  await assert.rejects(s.record(), /503/);
  assert.equal(s.outbox.rows.size, 0);
  assert.equal(s.quote.booking_fee_amount, 33);
  s.outbox.failEnqueue = false; await s.record();
  assert.equal(s.outbox.rows.size, 1);
});

test('unknown quotes and another stored Stripe session cannot be silently acknowledged', async () => {
  for (const quote of [null, {booking_fee_paid_at: '2026-12-01T00:00:00Z', booking_fee_amount: 33, stripe_checkout_session_id: 'cs_other'}]) {
    const s = fixture(); s.quote = quote;
    await assert.rejects(s.record(), /does not match/);
    assert.equal(s.outbox.rows.size, 0);
  }
});

test('signed webhook returns 200 after persistence without contacting external integrations', async t => {
  const s = fixture();
  const before = {...process.env}, originalFetch = global.fetch;
  t.after(() => {global.fetch = originalFetch; for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k]; Object.assign(process.env, before);});
  Object.assign(process.env, env, {STRIPE_WEBHOOK_SECRET: 'whsec_fixture'}); global.fetch = s.fetchImpl;
  async function invoke({valid = true, amount = 3300, paid = true} = {}) {
    const event = {created: 1796264221, type: 'checkout.session.completed', data: {object: {id: 'cs_fixture',
      amount_total: amount, currency: 'aud', payment_status: paid ? 'paid' : 'unpaid',
      metadata: {purpose: 'smoke-booking-fee', quote_token: token}}}};
    const raw = JSON.stringify(event), timestamp = Math.floor(Date.now() / 1000);
    const sig = crypto.createHmac('sha256', valid ? 'whsec_fixture' : 'wrong').update(`${timestamp}.${raw}`).digest('hex');
    const res = {status(code) {this.code = code; return this;}, json(body) {this.body = body; return this;}};
    await webhook({method: 'POST', body: raw, headers: {'stripe-signature': `t=${timestamp},v1=${sig}`}}, res);
    return res;
  }
  assert.equal((await invoke({valid: false})).code, 400);
  assert.equal((await invoke({paid: false})).body.ignored, true);
  assert.equal((await invoke({amount: 3200})).body.ignored, true);
  assert.equal(s.calls.length, 0);
  s.outbox.failEnqueue = true; assert.equal((await invoke()).code, 500);
  s.outbox.failEnqueue = false; const res = await invoke();
  assert.equal(res.code, 200); assert.equal(res.body.followups_queued, true);
});

test('independent steps checkpoint progress, back off, and retry only unfinished work', async () => {
  const s = fixture(); await s.record();
  const calls = {}, services = {};
  for (const name of ['correction', 'note', 'stage', 'dataforce', 'calculator']) {
    services[name] = async () => {calls[name] = (calls[name] || 0) + 1;
      if (name === 'note' && calls.note === 1) throw new Error('GHL timeout');
      return {synced: true};};
  }
  assert.equal((await s.worker({services})).retried, 1);
  const row = s.outbox.rows.get(token);
  assert.match(row.last_error, /GHL timeout/);
  assert.equal(row.dataforce_handled, true);
  assert.equal(row.stage_synced, true);
  assert.equal(row.note_synced, undefined);
  assert.equal((await s.worker({services})).retried, 0, 'Backoff prevents immediate reprocessing');
  row.next_attempt_at = new Date(0).toISOString();
  assert.equal((await s.worker({services})).completed, 1);
  assert.equal(calls.note, 2); assert.equal(calls.stage, 1); assert.equal(calls.dataforce, 1);
  assert.equal(calls.calculator, undefined, 'Portal quote skips calculator bridge');
});

test('Dataforce review stays visible while other updates finish, without another credit attempt', async () => {
  const s = fixture(); await s.record(); let credits = 0;
  const services = {correction: async () => {}, note: async () => ({synced: true}), stage: async () => ({synced: true}),
    dataforce: async () => {credits++; return {synced: false, status: 'review'};}};
  const result = await s.worker({services});
  assert.equal(result.completed, 1); assert.equal(result.review, 1);
  await s.record(); await s.worker({services});
  assert.equal(credits, 1); assert.equal(s.outbox.rows.get(token).dataforce_status, 'review');
});

test('overlapping worker invocations claim a work item only once', async () => {
  const s = fixture(); await s.record(); let runs = 0;
  const services = {correction: async () => {runs++;}, note: async () => ({synced: true}),
    stage: async () => ({synced: true}), dataforce: async () => ({synced: true})};
  await Promise.all([s.worker({services}), s.worker({services})]);
  assert.equal(runs, 1);
});

test('expired leases recover after a worker crash', async () => {
  const s = fixture(); await s.record();
  Object.assign(s.outbox.rows.get(token), {lock_token: crypto.randomUUID(), locked_until: new Date(Date.now() - 1000).toISOString()});
  const services = {correction: async () => {}, note: async () => ({synced: true}), stage: async () => ({synced: true}), dataforce: async () => ({synced: true})};
  assert.equal((await s.worker({services})).completed, 1);
});
