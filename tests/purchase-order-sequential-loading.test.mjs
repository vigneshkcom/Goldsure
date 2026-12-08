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
  const storage = new Map();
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
    sessionStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
  });
  vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], context);
  return { context, element, run: code => vm.runInContext(code, context) };
}

test('purchase-order loading is sequential, visible, resumable and atomic', () => {
  assert.match(html, /startDate:date,endDate:date/);
  assert.match(html, /for\(let index=0;index<dates\.length;index\+=1\)/);
  assert.match(html, /DATAFORCE_DAY_DELAY_MS=250/);
  assert.match(html, /response\.status===429/);
  assert.match(html, /response\.headers\.get\('Retry-After'\)/);
  assert.match(html, /Retrying in \$\{seconds\}s/);
  assert.match(html, /\$\{data\._resumed\?'Resumed':'Loaded'\} day \$\{index\+1\} of \$\{dates\.length\}/);
  assert.match(html, /Completed days were saved for Resume loading/);
  assert.match(html, /sourceComplete:state\.loadComplete/);
  assert.match(html, /load-progress/);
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
  assert.equal(browser.run('state.loadComplete'), true);
  assert.equal(browser.element('load').textContent, 'Reload completed jobs');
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
  assert.match(browser.element('notice').textContent, /no incomplete purchase order can be generated/i);
  assert.equal(browser.run('state.loadComplete'), false);
  assert.equal(browser.element('load').textContent, 'Resume loading');
});

test('resume reuses successful days and only requests the missing day', async () => {
  const calls = [];
  let failSecond = true;
  const browser = page(async (_url, init) => {
    const date = JSON.parse(init.body).startDate;
    calls.push(date);
    if (date === '2026-12-02' && failSecond) return new Response(JSON.stringify({ error: 'temporary failure' }), { status: 503 });
    return new Response(JSON.stringify({ rows: [{ jobId: date }], workers: [{ id: 1, name: 'Test' }] }), { status: 200 });
  });
  browser.element('from').value = '2026-12-01';
  browser.element('to').value = '2026-12-02';
  await browser.run('loadJobs()');
  failSecond = false;
  await browser.run('loadJobs()');
  assert.deepEqual(calls, ['2026-12-01', '2026-12-02', '2026-12-02']);
  assert.equal(browser.run('state.loadComplete'), true);
  assert.match(browser.element('notice').textContent, /Loaded all 2 days successfully/);
});

test('backend coordinates competing previews and reuses one Dataforce token', async () => {
  const originalFetch = global.fetch;
  const previousEnv = {
    DATAFORCE_CLIENT_ID: process.env.DATAFORCE_CLIENT_ID,
    DATAFORCE_CLIENT_SECRET: process.env.DATAFORCE_CLIENT_SECRET,
    DATAFORCE_MIN_INTERVAL_MS: process.env.DATAFORCE_MIN_INTERVAL_MS,
  };
  Object.assign(process.env, { DATAFORCE_CLIENT_ID: 'coordinator-client', DATAFORCE_CLIENT_SECRET: 'secret', DATAFORCE_MIN_INTERVAL_MS: '0' });
  let active = 0, maxActive = 0, tokenCalls = 0;
  global.fetch = async url => {
    active += 1; maxActive = Math.max(maxActive, active);
    await Promise.resolve();
    active -= 1;
    if (String(url).endsWith('/authorization/token')) {
      tokenCalls += 1;
      return new Response(JSON.stringify({ access_token: 'shared-token', expires_in: 3600 }), { status: 200 });
    }
    return new Response(JSON.stringify({ records: [], totalCount: 0 }), { status: 200 });
  };
  try {
    const first = responseRecorder(), second = responseRecorder();
    await Promise.all([
      handler({ method: 'POST', headers: {}, body: { action: 'purchase-order-preview', startDate: '2026-12-07', endDate: '2026-12-07' } }, first),
      handler({ method: 'POST', headers: {}, body: { action: 'purchase-order-preview', startDate: '2026-12-08', endDate: '2026-12-08' } }, second),
    ]);
    assert.equal(first.statusCode, 200);
    assert.equal(second.statusCode, 200);
    assert.equal(maxActive, 1);
    assert.equal(tokenCalls, 1);
  } finally {
    global.fetch = originalFetch;
    for (const [key, value] of Object.entries(previousEnv)) value === undefined ? delete process.env[key] : process.env[key] = value;
  }
});

test('Dataforce 429 responses preserve status and Retry-After for the browser', async () => {
  const originalFetch = global.fetch;
  const previousEnv = {
    PURCHASE_ORDER_PIN: process.env.PURCHASE_ORDER_PIN,
    DATAFORCE_CLIENT_ID: process.env.DATAFORCE_CLIENT_ID,
    DATAFORCE_CLIENT_SECRET: process.env.DATAFORCE_CLIENT_SECRET,
    DATAFORCE_MIN_INTERVAL_MS: process.env.DATAFORCE_MIN_INTERVAL_MS,
    DATAFORCE_RETRY_BASE_MS: process.env.DATAFORCE_RETRY_BASE_MS,
    DATAFORCE_MAX_ATTEMPTS: process.env.DATAFORCE_MAX_ATTEMPTS,
  };
  Object.assign(process.env, { PURCHASE_ORDER_PIN: '4321', DATAFORCE_CLIENT_ID: 'client', DATAFORCE_CLIENT_SECRET: 'secret', DATAFORCE_MIN_INTERVAL_MS: '0', DATAFORCE_RETRY_BASE_MS: '1', DATAFORCE_MAX_ATTEMPTS: '2' });
  global.fetch = async url => String(url).endsWith('/authorization/token')
    ? new Response(JSON.stringify({ access_token: 'token' }), { status: 200 })
    : new Response('{}', { status: 429, headers: { 'Retry-After': '0' } });
  try {
    const response = responseRecorder();
    await handler({ method: 'POST', headers: { 'x-purchase-order-pin': '4321' }, body: { action: 'purchase-order-preview', startDate: '2026-12-01', endDate: '2026-12-01' } }, response);
    assert.equal(response.statusCode, 429);
    assert.equal(response.headers['Retry-After'], '0');
    assert.match(response.body.error, /Dataforce request failed \(429\)/);
  } finally {
    global.fetch = originalFetch;
    for (const [key, value] of Object.entries(previousEnv)) value === undefined ? delete process.env[key] : process.env[key] = value;
  }
});
