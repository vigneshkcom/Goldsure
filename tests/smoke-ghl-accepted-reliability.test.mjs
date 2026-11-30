import test from 'node:test';
import assert from 'node:assert/strict';
import { syncAcceptedSmokeAlarmStage } from '../lib/ghl-smoke-alarm-stage.js';

const env = { SUPABASE_URL: 'https://fixture.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k', GHL_API_KEY: 'g', GHL_LOCATION_ID: 'loc' };
const quote = { customer_name: 'Joanne Dalby', customer_email: 'jodalby@icloud.com', customer_phone: '0423832651',
  customer_address: '34 Lawrence St, Mooloolaba QLD 4557', accepted: true, status: 'accepted', accepted_at: '2026-11-30T00:49:00Z' };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status });

function ghl({ contacts = [], opportunities = [], contactSearchOnly = null, failFirstPipeline = false } = {}) {
  const calls = [];
  let pipelineFails = failFirstPipeline ? 1 : 0;
  const fetchImpl = async (url, init = {}) => {
    const u = String(url); calls.push({ url: u, init });
    if (u.includes('/rest/v1/quote_emails')) return json([quote]);
    if (u.includes('/contacts/?')) {
      const q = new URL(u).searchParams.get('query');
      return json({ contacts: contactSearchOnly && q !== contactSearchOnly ? [] : contacts });
    }
    if (u.endsWith('/contacts/') && init.method === 'POST') return json({ contact: { id: 'new-contact' } });
    if (u.includes('/notes')) return json({});
    if (u.includes('/opportunities/pipelines')) {
      if (pipelineFails-- > 0) return json({}, 503);
      return json({ pipelines: [{ id: 'smoke', name: 'Smoke Alarms', stages: [{ id: 'new', name: 'New Lead' }, { id: 'qa', name: 'Quote Accepted' }] }] });
    }
    if (u.includes('/opportunities/search')) return json({ opportunities });
    if (u.endsWith('/opportunities/') && init.method === 'POST') return json({ opportunity: { id: 'new-opp' } });
    if (u.includes('/opportunities/opp-1') && init.method === 'PUT') return json({});
    if (u.includes('/customFields')) return json({ customFields: [] });
    throw new Error('Unexpected ' + u);
  };
  return { calls, fetchImpl };
}
const run = g => syncAcceptedSmokeAlarmStage({ quoteToken: 'calc-abc12345', dataforceJobId: 99, fetchImpl: g.fetchImpl, env });

test('existing New Lead opportunity is moved to Quote Accepted', async () => {
  const g = ghl({ contacts: [{ id: 'c1', email: 'jodalby@icloud.com' }], opportunities: [{ id: 'opp-1', pipelineId: 'smoke', pipelineStageId: 'new', status: 'open' }] });
  const r = await run(g);
  assert.equal(r.moved, true);
  const put = g.calls.find(c => c.url.includes('/opportunities/opp-1') && c.init.method === 'PUT');
  assert.deepEqual(JSON.parse(put.init.body), { pipelineStageId: 'qa' });
});

test('a contact the website never created is created, then given an accepted deal', async () => {
  const g = ghl({ contacts: [], opportunities: [] });
  const r = await run(g);
  assert.equal(r.moved, true);
  assert.equal(r.reason, 'created-in-quote-accepted');
  const create = g.calls.find(c => c.url.endsWith('/contacts/') && c.init.method === 'POST');
  assert.equal(JSON.parse(create.init.body).email, 'jodalby@icloud.com');
  const opp = g.calls.find(c => c.url.endsWith('/opportunities/') && c.init.method === 'POST');
  assert.equal(JSON.parse(opp.init.body).pipelineStageId, 'qa');
  assert.equal(JSON.parse(opp.init.body).contactId, 'new-contact');
});

test('a contact with no deal in the Smoke Alarms pipeline gets one in Quote Accepted', async () => {
  const g = ghl({ contacts: [{ id: 'c1', email: 'jodalby@icloud.com' }], opportunities: [{ id: 'other', pipelineId: 'hws', pipelineStageId: 'x', status: 'open' }] });
  const r = await run(g);
  assert.equal(r.moved, true);
  assert.ok(g.calls.some(c => c.url.endsWith('/opportunities/') && c.init.method === 'POST'));
});

test('a lost or won deal is not reused for a new accepted quote', async () => {
  const g = ghl({ contacts: [{ id: 'c1', email: 'jodalby@icloud.com' }], opportunities: [{ id: 'opp-1', pipelineId: 'smoke', pipelineStageId: 'new', status: 'lost' }] });
  assert.equal((await run(g)).reason, 'created-in-quote-accepted');
});

test('a differently formatted phone number still finds the contact', async () => {
  const g = ghl({ contacts: [{ id: 'c1', phone: '+61423832651' }], contactSearchOnly: '+61423832651',
    opportunities: [{ id: 'opp-1', pipelineId: 'smoke', pipelineStageId: 'new', status: 'open' }] });
  const r = await run(g);
  assert.equal(r.moved, true);
  assert.equal(g.calls.some(c => c.url.endsWith('/contacts/') && c.init.method === 'POST'), false, 'must not create a duplicate contact');
});

test('a transient GHL 503 is retried rather than leaving the lead in New Lead', async () => {
  const g = ghl({ contacts: [{ id: 'c1', email: 'jodalby@icloud.com' }], failFirstPipeline: true,
    opportunities: [{ id: 'opp-1', pipelineId: 'smoke', pipelineStageId: 'new', status: 'open' }] });
  assert.equal((await run(g)).moved, true);
});
