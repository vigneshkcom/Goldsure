import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { confirmSmokeQuoteRejection } from '../lib/smoke-quote-rejection.js';

const now = Date.parse('2026-12-06T08:00:00Z');
const env = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'server-key' };
const token = '12345678-1234-1234-1234-123456789abc';
const row = { id: 1422, quote_token: token, status: 'sent', accepted: false, accepted_at: null,
  booking_fee_paid_at: null, quote_revision: 2, sent_at: '2026-11-25T03:39:25Z',
  customer_name: 'Real Customer', customer_email: 'customer@example.com', grand_total_numeric: 474 };
const req = () => ({ method: 'POST', headers: { origin: 'https://portal.goldsure.com.au', 'user-agent': 'Mozilla/5.0' },
  body: { action: 'sa-reject', quote_token: token, confirmed: true } });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
function db(quote = row) {
  const calls = [];
  let current = { ...quote };
  return { calls, fetchImpl: async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (options.method === 'PATCH') {
      if (current.status !== 'sent') return json([]);
      current.status = 'rejected';
      return json([{ ...current }]);
    }
    return json(quote === null ? [] : [{ ...current }]);
  } };
}
const confirm = (request, database = db(), overrides = {}) =>
  confirmSmokeQuoteRejection(request, { fetchImpl: database.fetchImpl, env, now, ...overrides });

test('requires a confirmation POST before reading or changing a quote', async () => {
  for (const change of [r => r.method = 'GET', r => delete r.body.confirmed,
    r => r.body.confirmed = 'true', r => r.body.quote_token = 'bad',
    r => r.body.quote_token = { toString: () => token }]) {
    const r = req(); change(r); const database = db();
    assert.ok((await confirm(r, database)).statusCode >= 400);
    assert.equal(database.calls.length, 0);
  }
});
test('rejects cross-origin, missing-origin, known crawler and prefetch requests before database access', async () => {
  for (const headers of [{ origin: 'https://other.example' }, {},
    { origin: req().headers.origin, 'user-agent': 'Chrome (compatible; meta-webindexer/1.1 crawler)' },
    { origin: req().headers.origin, purpose: 'prefetch' },
    { origin: req().headers.origin, 'sec-purpose': 'prefetch;prerender' }]) {
    const r = req(); r.headers = headers; const database = db();
    assert.equal((await confirm(r, database)).statusCode, 403);
    assert.equal(database.calls.length, 0);
  }
});
test('fails closed when the server key is unavailable', async () => {
  const database = db();
  assert.equal((await confirm(req(), database, { env: { SUPABASE_URL: env.SUPABASE_URL, SUPABASE_ANON_KEY: 'public' } })).statusCode, 503);
  assert.equal(database.calls.length, 0);
});
test('updates using the server key and guards simultaneous acceptance, payment and revision changes', async () => {
  const database = db(); const outcome = await confirm(req(), database);
  assert.equal(outcome.quote.customer_name, 'Real Customer');
  assert.equal(outcome.rejectedAt, new Date(now).toISOString());
  const patch = database.calls.find(c => c.options.method === 'PATCH');
  const url = new URL(patch.url);
  assert.equal(patch.options.headers.apikey, 'server-key');
  assert.equal(url.searchParams.get('status'), 'eq.sent');
  assert.equal(url.searchParams.get('accepted_at'), 'is.null');
  assert.equal(url.searchParams.get('booking_fee_paid_at'), 'is.null');
  assert.equal(url.searchParams.get('quote_revision'), 'eq.2');
  assert.equal(url.searchParams.get('sent_at'), 'eq.' + row.sent_at);
  assert.equal(url.searchParams.get('or'), '(accepted.is.null,accepted.eq.false)');
  assert.equal(patch.options.headers.Prefer, 'return=representation');
  assert.deepEqual(JSON.parse(patch.options.body), { status: 'rejected', accepted: false });
});
test('blocks every accepted/paid/installed form and expired or malformed issue dates', async () => {
  for (const patch of [{ accepted: true }, { accepted_at: '2026-12-01' }, { booking_fee_paid_at: '2026-12-01' },
    { status: 'accepted' }, { status: 'installed' }, { status: 'expired' }, { status: 'cancelled' },
    { sent_at: 'invalid' }, { sent_at: new Date(now - 21 * 86400000).toISOString() }]) {
    const database = db({ ...row, ...patch });
    assert.equal((await confirm(req(), database)).statusCode, 409);
    assert.equal(database.calls.filter(c => c.options.method === 'PATCH').length, 0);
  }
});
test('handles missing quotes and duplicate declines without another update', async () => {
  assert.equal((await confirm(req(), db(null))).statusCode, 404);
  const database = db({ ...row, status: 'rejected' });
  assert.deepEqual((await confirm(req(), database)).body, { success: true, already_declined: true });
  assert.equal(database.calls.length, 1);
});
test('only one concurrent confirmation wins the conditional update', async () => {
  const database = db();
  const outcomes = await Promise.all([confirm(req(), database), confirm(req(), database)]);
  assert.equal(outcomes.filter(r => r.quote).length, 1);
  assert.equal(outcomes.filter(r => r.statusCode === 409 || r.body.already_declined).length, 1);
});
test('does not authorize notifications when an update fails or loses a race', async () => {
  for (const response of [() => json({ message: 'error' }, 403), () => json([])]) {
    const outcome = await confirm(req(), { fetchImpl: async (url, options = {}) =>
      options.method === 'PATCH' ? response() : json([row]) });
    assert.equal(outcome.quote, undefined);
    assert.ok(outcome.statusCode >= 400);
  }
});
test('page opens and synthetic clicks cannot send any requests', async () => {
  const html = await fs.readFile(new URL('../reject-quote.html', import.meta.url), 'utf8');
  const code = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const elements = new Map(); const calls = [];
  const get = id => {
    if (!elements.has(id)) elements.set(id, { style: {}, addEventListener(name, fn) { this[name] = fn; } });
    return elements.get(id);
  };
  vm.runInNewContext(code, { document: { getElementById: get },
    window: { location: { search: '?token=' + token } }, URLSearchParams,
    fetch: async (...args) => { calls.push(args); return json({ success: true }); } });
  assert.equal(get('stateConfirm').style.display, 'block');
  assert.equal(calls.length, 0);
  await get('confirmDecline').click({ isTrusted: false });
  assert.equal(calls.length, 0);
  await get('confirmDecline').click({ isTrusted: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/api/battery/request-callback');
  assert.deepEqual(JSON.parse(calls[0][1].body), { action: 'sa-reject', quote_token: token, confirmed: true });
  assert.equal(get('stateSuccess').style.display, 'block');
});
test('API notifies once with database customer details and never trusts caller-supplied email fields', async () => {
  const source = await fs.readFile(new URL('../api/battery/request-callback.js', import.meta.url), 'utf8');
  const calls = [], moved = [], database = db();
  const context = vm.createContext({ process: { env }, console, URL, Date, Set, Number, String,
    fetch: database.fetchImpl });
  const module = new vm.SourceTextModule(source, { context });
  await module.link(async (specifier) => {
    const declaration = source.split('\n').find(line => line.startsWith('import ') && line.includes("'" + specifier + "'"));
    const exports = declaration.match(/\{([^}]+)\}/)[1].split(',').map(x => x.trim());
    const values = {
      confirmSmokeQuoteRejection: request => confirm(request, database),
      sendHostingerMail: async message => { calls.push(message); },
      syncRejectedQuoteStageForTable: async input => { moved.push(input); return { moved: true }; },
    };
    return new vm.SyntheticModule(exports, function () {
      for (const name of exports) this.setExport(name, values[name] || (() => {}));
    }, { context });
  });
  await module.evaluate();
  const response = () => ({ status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } });
  const request = req(); request.body.customer_name = 'Forged'; request.body.customer_email = 'attacker@example.com';
  const first = response(); await module.namespace.default(request, first);
  const second = response(); await module.namespace.default(request, second);
  assert.equal(first.code, 200); assert.equal(second.body.already_declined, true);
  assert.equal(calls.length, 1); assert.equal(moved.length, 1);
  assert.match(calls[0].subject, /Real Customer/);
  assert.match(calls[0].html, /customer@example.com/);
  assert.doesNotMatch(calls[0].html, /attacker@example.com|Forged/);
});
