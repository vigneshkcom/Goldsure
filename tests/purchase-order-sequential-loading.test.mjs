import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import handler from '../api/smoke-alarms/google-key.js';

const html = readFileSync(new URL('../smoke-alarms/purchase-orders.html', import.meta.url), 'utf8');

function responseRecorder() {
  return {
    statusCode: 0, body: null, headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

function page(fetchImpl) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', disabled: false, textContent: '', innerHTML: '', className: '', title: '', style: {},
      classList: { contains: () => false, remove() {}, add() {}, toggle() {} },
      addEventListener() {}, querySelectorAll: () => [],
    });
    return elements.get(id);
  };
  const context = vm.createContext({
    document: { getElementById: element }, Intl, Date, Map, console,
    fetch: fetchImpl, setTimeout: callback => { callback(); return 1; },
  });
  vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], context);
  return { context, element, run: code => vm.runInContext(code, context) };
}

test('purchase-order loading is sequential, visible, retryable and atomic', () => {
  assert.match(html, /startDate:date,endDate:date/);
  assert.match(html, /for\(let index=0;index<dates\.length;index\+=1\)/);
  assert.match(html, /DATAFORCE_DAY_DELAY_MS=750/);
  assert.match(html, /response\.status===429/);
  assert.match(html, /response\.headers\.get\('Retry-After'\)/);
  assert.match(html, /Retrying in \$\{seconds\}s/);
  assert.match(html, /Loaded day \$\{index\+1\} of \$\{dates\.length\}/);
  assert.match(html, /No partial results were shown and the previous results were left unchanged/);
  assert.ok(html.indexOf('state.rows=[...rowsByJob.values()]') > html.indexOf('for(let index=0;index<dates.length;index+=1)'), 'state is only replaced after every day succeeds');
});

test('the browser requests each day in order with no overlapping calls', async () => {
  const calls = [];
  let active = 0, maxActive = 0;
  const browser = page(async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push([body.startDate, body.endDate]);
    active += 1; maxActive = Math.max(maxActive, active);
    await Promise.resolve();
    active -= 1;
    return new Response(JSON.stringify({ rows: [], workers: [] }), { status: 200 });
  });
  browser.element('from').value = '2026-12-01';
  browser.element('to').value = '2026-12-03';
  await browser.run('loadJobs()');
  assert.deepEqual(calls, [
    ['2026-12-01', '2026-12-01'],
    ['2026-12-02', '2026-12-02'],
    ['2026-12-03', '2026-12-03'],
  ]);
  assert.equal(maxActive, 1);
  assert.match(browser.element('notice').textContent, /Loaded all 3 days successfully/);
});

test('a failed later day leaves the previous complete dataset unchanged', async () => {
  let calls = 0;
  const browser = page(async () => {
    calls += 1;
    return calls === 1
      ? new Response(JSON.stringify({ rows: [{ jobId: 'new' }], workers: [] }), { status: 200 })
      : new Response(JSON.stringify({ error: 'Dataforce request failed (503).' }), { status: 503 });
  });
  browser.element('from').value = '2026-12-01';
  browser.element('to').value = '2026-12-02';
  browser.run("state.rows=[{jobId:'existing'}]");
  await browser.run('loadJobs()');
  assert.equal(browser.run('state.rows[0].jobId'), 'existing');
  assert.match(browser.element('notice').textContent, /No partial results were shown/);
});

test('Dataforce 429 responses preserve status and Retry-After for the browser', async () => {
  const originalFetch = global.fetch;
  const previousEnv = {
    PURCHASE_ORDER_PIN: process.env.PURCHASE_ORDER_PIN,
    DATAFORCE_CLIENT_ID: process.env.DATAFORCE_CLIENT_ID,
    DATAFORCE_CLIENT_SECRET: process.env.DATAFORCE_CLIENT_SECRET,
  };
  Object.assign(process.env, { PURCHASE_ORDER_PIN: '4321', DATAFORCE_CLIENT_ID: 'client', DATAFORCE_CLIENT_SECRET: 'secret' });
  global.fetch = async url => String(url).endsWith('/authorization/token')
    ? new Response(JSON.stringify({ access_token: 'token' }), { status: 200 })
    : new Response('{}', { status: 429, headers: { 'Retry-After': '7' } });
  try {
    const response = responseRecorder();
    await handler({ method: 'POST', headers: { 'x-purchase-order-pin': '4321' }, body: { action: 'purchase-order-preview', startDate: '2026-12-01', endDate: '2026-12-01' } }, response);
    assert.equal(response.statusCode, 429);
    assert.equal(response.headers['Retry-After'], '7');
    assert.match(response.body.error, /Dataforce request failed \(429\)/);
  } finally {
    global.fetch = originalFetch;
    for (const [key, value] of Object.entries(previousEnv)) value === undefined ? delete process.env[key] : process.env[key] = value;
  }
});
