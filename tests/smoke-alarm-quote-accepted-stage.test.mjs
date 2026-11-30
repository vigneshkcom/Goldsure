import test from 'node:test';
import assert from 'node:assert/strict';
import {smokeGhlStoreFixture} from './helpers/smoke-ghl-store-fixture.mjs';

import { syncAcceptedQuoteStage, syncAcceptedSmokeAlarmStage } from '../lib/ghl-smoke-alarm-stage.js';

const env = {
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  GHL_API_KEY: 'ghl-key',
  GHL_LOCATION_ID: 'location-1',
};

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

test('moves the matching Smoke Alarms opportunity to the exact Quote Accepted stage', async () => {
  const calls = [];
  const store=smokeGhlStoreFixture();
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if(store.handles(url))return store.fetch(url,options);
    if (String(url).includes('/rest/v1/quote_emails')) {
      return jsonResponse([{ id:123,customer_name: 'Test Customer', customer_email: 'customer@example.com', customer_phone: '0412 345 678', customer_address: '12 Example Street, Brisbane QLD 4000', status: 'accepted', accepted: true, accepted_at: '2026-10-01T00:00:00.000Z' }]);
    }
    if (String(url).includes('/contacts/?')) {
      return jsonResponse({ contacts: [{ id: 'contact-1', email: 'customer@example.com', phone: '+61 412 345 678' }] });
    }
    if (String(url).includes('/contacts/contact-1/notes')) return jsonResponse(options.method==='POST'?{ note: { id: 'note-1' } }:{notes:[]});
    if (String(url).includes('/locations/location-1/customFields')) {
      return jsonResponse({ customFields: [{ id: 'job-id-field', name: 'Job ID', fieldKey: 'opportunity.job_id' }] });
    }
    if (String(url).includes('/opportunities/pipelines')) {
      return jsonResponse({ pipelines: [{
        id: 'smoke-pipeline',
        name: 'Smoke Alarms',
        stages: [
          { id: 'not-accepted-stage', name: 'Quote Not Accepted' },
          { id: 'accepted-stage', name: 'Quote Accepted' },
        ],
      }] });
    }
    if (String(url).includes('/opportunities/search')) {
      return jsonResponse({ opportunities: [{
        id: 'opportunity-1',
        pipelineId: 'smoke-pipeline',
        pipelineStageId: 'quote-sent-stage',
        status: 'open',
      }] });
    }
    if (String(url).endsWith('/opportunities/opportunity-1')) return jsonResponse({ opportunity:{id:'opportunity-1',pipelineId:'smoke-pipeline',contactId:'contact-1',pipelineStageId:'quote-sent-stage',status:'open'} });
    throw new Error(`Unexpected request: ${url}`);
  };

  const result = await syncAcceptedSmokeAlarmStage({ quoteToken: 'quote-token', dataforceJobId: 601, fetchImpl, env });

  assert.equal(result.moved, true);
  assert.equal(result.stageId, 'accepted-stage');
  const update = calls.find(call => call.options.method==='PUT' && call.url.endsWith('/opportunities/opportunity-1') && JSON.parse(call.options.body).pipelineStageId);
  assert.equal(update.options.method, 'PUT');
  assert.deepEqual(JSON.parse(update.options.body), { pipelineStageId: 'accepted-stage' });
  const note = calls.find(call => call.options.method==='POST' && call.url.endsWith('/contacts/contact-1/notes'));
  assert.equal(note.options.method, 'POST');
  assert.equal(
    JSON.parse(note.options.body).body,
    'Smoke alarm quote accepted\nCustomer: Test Customer\nProperty address: 12 Example Street, Brisbane QLD 4000\nDataforce job: 601 (Waiting list)\nQuote reference: GS-SA-P000123'
  );
  assert.equal(result.noteAdded, true);
  const jobFieldUpdate = calls.find(call =>
    call.options.method==='PUT' && call.url.endsWith('/opportunities/opportunity-1') && JSON.parse(call.options.body).customFields
  );
  assert.deepEqual(JSON.parse(jobFieldUpdate.options.body), {
    customFields: [{ id: 'job-id-field', fieldValue: '601' }],
  });
  assert.equal(result.jobIdFieldUpdated, true);
});

test('does not call GHL unless the quote token resolves to an accepted quote', async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return jsonResponse([{ customer_email: 'customer@example.com', status: 'sent', accepted: false }]);
  };

  const result = await syncAcceptedSmokeAlarmStage({ quoteToken: 'quote-token', fetchImpl, env });

  assert.deepEqual(result, { moved: false, reason: 'quote-not-customer-accepted' });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/rest\/v1\/quote_emails/);
});

test('treats an opportunity already in Quote Accepted as synchronized without updating it', async () => {
  const calls = [];
  const store=smokeGhlStoreFixture();
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if(store.handles(url))return store.fetch(url,options);
    if (String(url).includes('/rest/v1/quote_emails')) {
      return jsonResponse([{ customer_name: 'Test Customer', customer_email: 'customer@example.com', customer_phone: '', customer_address: '12 Example Street, Brisbane QLD 4000', status: 'accepted', accepted: true, accepted_at: '2026-10-01T00:00:00.000Z' }]);
    }
    if (String(url).includes('/contacts/?')) {
      return jsonResponse({ contacts: [{ id: 'contact-1', email: 'customer@example.com' }] });
    }
    if (String(url).includes('/contacts/contact-1/notes')) return jsonResponse(options.method==='POST'?{ note: { id: 'note-1' } }:{notes:[]});
    if (String(url).includes('/opportunities/pipelines')) {
      return jsonResponse({ pipelines: [{ id: 'smoke-pipeline', name: 'Smoke Alarms', stages: [{ id: 'accepted-stage', name: 'Quote Accepted' }] }] });
    }
    if (String(url).includes('/opportunities/search')) {
      return jsonResponse({ opportunities: [{ id: 'opportunity-1', pipelineId: 'smoke-pipeline', pipelineStageId: 'accepted-stage', status: 'open' }] });
    }
    if (String(url).endsWith('/opportunities/opportunity-1')) return jsonResponse({ opportunity:{id:'opportunity-1',pipelineId:'smoke-pipeline',contactId:'contact-1',pipelineStageId:'accepted-stage',status:'open'} });
    throw new Error(`Unexpected request: ${url}`);
  };

  const result = await syncAcceptedSmokeAlarmStage({ quoteToken: 'quote-token', fetchImpl, env });

  assert.equal(result.moved, false);
  assert.equal(result.reason, 'already-in-quote-accepted');
  assert.equal(calls.filter(call => call.options.method === 'PUT').length, 0);
});

for (const service of [
  { quoteTable: 'hotwater_quotes', pipelineName: 'HWS Pipeline' },
  { quoteTable: 'aircon_quotes', pipelineName: 'Aircons' },
  { quoteTable: 'nsw_hws_quotes', pipelineName: 'NSW HWS Pipeline' },
]) {
  test(`moves an accepted ${service.quoteTable} quote in ${service.pipelineName}`, async () => {
    const calls = [];
    const fetchImpl = async (url, options = {}) => {
      calls.push({ url: String(url), options });
      if (String(url).includes(`/rest/v1/${service.quoteTable}`)) {
        return jsonResponse([{ customer_email: 'customer@example.com', customer_phone: '0412 345 678', status: 'accepted', accepted: true, accepted_at: '2026-10-01T00:00:00.000Z' }]);
      }
      if (String(url).includes('/contacts/?')) {
        return jsonResponse({ contacts: [{ id: 'contact-1', email: 'customer@example.com', phone: '+61 412 345 678' }] });
      }
      if (String(url).includes('/opportunities/pipelines')) {
        return jsonResponse({ pipelines: [
          { id: 'vic-hws', name: 'HWS Pipeline', stages: [{ id: 'vic-accepted', name: 'Quote Accepted' }] },
          { id: 'nsw-hws', name: 'NSW HWS Pipeline', stages: [{ id: 'nsw-accepted', name: 'Quote Accepted' }] },
          { id: 'aircons', name: 'Aircons', stages: [{ id: 'aircon-accepted', name: 'Quote Accepted' }] },
        ] });
      }
      if (String(url).includes('/opportunities/search')) {
        const pipeline = {
          'HWS Pipeline': ['vic-hws', 'vic-accepted'],
          'NSW HWS Pipeline': ['nsw-hws', 'nsw-accepted'],
          Aircons: ['aircons', 'aircon-accepted'],
        }[service.pipelineName];
        return jsonResponse({ opportunities: [{ id: 'opportunity-1', pipelineId: pipeline[0], pipelineStageId: 'quote-sent', status: 'open' }] });
      }
      if (String(url).endsWith('/opportunities/opportunity-1')) return jsonResponse({ success: true });
      throw new Error(`Unexpected request: ${url}`);
    };

    const result = await syncAcceptedQuoteStage({
      quoteToken: 'quote-token',
      quoteTable: service.quoteTable,
      pipelineNames: [service.pipelineName],
      fetchImpl,
      env,
    });

    assert.equal(result.moved, true);
    assert.equal(result.pipelineName, service.pipelineName);
    assert.match(calls[0].url, new RegExp(`/rest/v1/${service.quoteTable}\\?`));
  });
}

