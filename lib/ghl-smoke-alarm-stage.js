import { hasReceivedBookingFee } from './smoke-booking-notice.js';
import { syncSmokeOpportunity } from './smoke-ghl-opportunity-sync.js';
import {attachSmokeQuoteNumber,smokeQuoteNumber} from './smoke-quote-number.js';

const GHL_BASE = 'https://services.leadconnectorhq.com';

const normalizeName = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
const normalizeEmail = value => String(value || '').trim().toLowerCase();
const normalizePhone = value => String(value || '').replace(/\D/g, '').slice(-9);

async function readJson(response) {
  return response.json().catch(() => ({}));
}

const ACCEPTED_QUOTE_TABLES = new Set(['quote_emails', 'hotwater_quotes', 'aircon_quotes', 'nsw_hws_quotes']);

async function loadQuote(quoteToken, quoteTable, outcome, fetchImpl, env) {
  const supabaseUrl = env.SUPABASE_URL;
  const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_ANON_KEY;
  if (!quoteToken) return { reason: 'missing-quote-token' };
  if (!ACCEPTED_QUOTE_TABLES.has(quoteTable)) return { reason: 'unsupported-quote-table' };
  if (!supabaseUrl || !supabaseKey) return { reason: 'supabase-not-configured' };

  const addressField = quoteTable === 'nsw_hws_quotes' ? 'property_address' : 'customer_address';
  const paymentFields = quoteTable === 'quote_emails' ? ',booking_fee_paid_at,booking_fee_amount,stripe_checkout_session_id' : '';
  const url = `${supabaseUrl}/rest/v1/${quoteTable}?quote_token=eq.${encodeURIComponent(quoteToken)}` +
    `&select=${quoteTable==='quote_emails'?'id,':''}customer_name,customer_email,customer_phone,${addressField},status,accepted,accepted_at${paymentFields}&limit=1`;
  const response = await fetchImpl(url, {
    headers: { apikey: supabaseKey, Authorization: `Bearer ${supabaseKey}` },
  });
  if (!response.ok) return { reason: `quote-lookup-failed-${response.status}` };

  const rows = await readJson(response);
  const quote = Array.isArray(rows) ? rows[0] : null;
  if (!quote) return { reason: 'quote-not-found' };
  if (!quote.customer_address && quote.property_address) quote.customer_address = quote.property_address;
  if (outcome === 'sent') {
    if (!['sent','accepted'].includes(normalizeName(quote.status))) return { reason: 'quote-not-sent' };
  } else if (outcome === 'rejected') {
    // Never trust the caller: only move a contact to Not Interested when the
    // quote row itself says it was rejected.
    if (normalizeName(quote.status) !== 'rejected') return { reason: 'quote-not-rejected' };
  } else if (!quote.accepted_at) {
    return { reason: 'quote-not-customer-accepted' };
  } else if (quote.accepted !== true && normalizeName(quote.status) !== 'accepted') {
    return { reason: 'quote-not-accepted' };
  }
  return { quote: quoteTable==='quote_emails' ? await attachSmokeQuoteNumber(quoteToken,{...quote,quote_token:quoteToken},{env,fetchImpl}) : quote };
}

// GHL rate-limits (429) and occasionally 5xxs. A single hiccup must not leave
// an accepted customer sitting in New Lead, so transient failures are retried.
const RETRY_DELAY_MS = 300;
async function ghlFetch(fetchImpl, url, options, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetchImpl(url, options);
      if (response.status !== 429 && response.status < 500) return response;
      if (attempt === attempts) return response;
    } catch (error) {
      lastError = error;
      if (attempt === attempts) throw lastError;
    }
    await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS * attempt));
  }
}

// The customer may type a phone in a different format from the one stored in
// GHL, so search every common spelling of the same number.
function phoneVariants(phone) {
  const nine = normalizePhone(phone);
  if (!nine) return [];
  return [...new Set([String(phone || '').trim(), `0${nine}`, `+61${nine}`, `61${nine}`, nine].filter(Boolean))];
}

async function findContact({ email, phone, locationId, headers, fetchImpl, strict = false }) {
  const wantedEmail = normalizeEmail(email);
  const wantedPhone = normalizePhone(phone);

  for (const query of [email, ...phoneVariants(phone)].filter(Boolean)) {
    const response = await ghlFetch(
      fetchImpl,
      `${GHL_BASE}/contacts/?locationId=${encodeURIComponent(locationId)}&query=${encodeURIComponent(query)}&limit=10`,
      { headers }
    );
    if (!response.ok) {
      if (strict) throw new Error('GHL lookup failed');
      continue;
    }
    const data = await readJson(response);
    const contact = (data.contacts || []).find(candidate => {
      const emailMatches = wantedEmail && normalizeEmail(candidate.email) === wantedEmail;
      const phoneMatches = wantedPhone && normalizePhone(candidate.phone) === wantedPhone;
      return emailMatches || phoneMatches;
    });
    if (contact?.id) return contact;
  }

  return null;
}

// A customer who accepted a quote must always end up in GHL. When the website
// never created a contact (or the search index has not caught up), create it,
// reusing the id GHL reports for a duplicate rather than failing.
async function createContact({ quote, locationId, headers, fetchImpl, deduplicate = false }) {
  const parts = String(quote.customer_name || '').trim().split(/\s+/).filter(Boolean);
  try {
    const response = await ghlFetch(fetchImpl, `${GHL_BASE}/contacts/${deduplicate ? 'upsert' : ''}`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        locationId,
        ...(parts[0] ? { firstName: parts[0] } : {}),
        ...(parts.length > 1 ? { lastName: parts.slice(1).join(' ') } : {}),
        ...(quote.customer_email ? { email: String(quote.customer_email).trim() } : {}),
        ...(quote.customer_phone ? { phone: String(quote.customer_phone).trim() } : {}),
        ...(quote.customer_address ? { address1: String(quote.customer_address).trim() } : {}),
        source: 'Website Calculator',
      }),
    }, deduplicate ? 1 : 3);
    const data = await readJson(response);
    const id = data?.contact?.id || data?.id || data?.meta?.contactId;
    return id ? { id } : null;
  } catch (_) {
    return null;
  }
}

const STAGE_MATCHERS = {
  accepted: name => name === 'quote accepted' || name.includes('quote accepted'),
  // GHL stage is named e.g. "Not Interested/Spam".
  rejected: name => name.includes('not interested'),
};

async function updateOpportunityJobId({ opportunityId, jobId, locationId, headers, fetchImpl }) {
  if (!jobId) return {};
  try {
    const fieldsResponse = await fetchImpl(
      `${GHL_BASE}/locations/${encodeURIComponent(locationId)}/customFields?model=opportunity`,
      { headers }
    );
    if (!fieldsResponse.ok) {
      return { jobIdFieldUpdated: false, jobIdFieldReason: `field-lookup-failed-${fieldsResponse.status}` };
    }
    const fieldsPayload = await readJson(fieldsResponse);
    const jobIdField = (fieldsPayload.customFields || []).find(field =>
      normalizeName(field.name) === 'job id' || String(field.fieldKey || '').toLowerCase().endsWith('.job_id')
    );
    if (!jobIdField?.id) return { jobIdFieldUpdated: false, jobIdFieldReason: 'job-id-field-not-found' };
    const updateResponse = await fetchImpl(
      `${GHL_BASE}/opportunities/${encodeURIComponent(opportunityId)}`,
      {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ customFields: [{ id: jobIdField.id, fieldValue: String(jobId) }] }),
      }
    );
    return updateResponse.ok
      ? { jobIdFieldUpdated: true, jobIdFieldReason: 'updated' }
      : { jobIdFieldUpdated: false, jobIdFieldReason: `field-update-failed-${updateResponse.status}` };
  } catch (_) {
    return { jobIdFieldUpdated: false, jobIdFieldReason: 'field-update-failed-network' };
  }
}

async function syncQuoteStage({
  outcome,
  quoteToken,
  quoteTable,
  pipelineNames,
  pipelineId = '',
  stageId = '',
  noteBuilder = null,
  opportunityJobId = '',
  createIfMissing = false,
  checkoutSessionId,
  fetchImpl = fetch,
  env = process.env,
}) {
  const verified = await loadQuote(quoteToken, quoteTable, outcome, fetchImpl, env);
  if (!verified.quote) return { moved: false, reason: verified.reason };

  const apiKey = env.GHL_API_KEY;
  const locationId = env.GHL_LOCATION_ID;
  if (!apiKey || !locationId) return { moved: false, reason: 'ghl-not-configured' };

  if (quoteTable === 'quote_emails') {
    return syncSmokeOpportunity({ quote: verified.quote, quoteToken, outcome, checkoutSessionId,
      pipelineId, stageId, noteBuilder, opportunityJobId, createIfMissing, fetchImpl, env,
      findContact, createContact, updateOpportunityJobId, ghlFetch });
  }

  const headers = {
    Authorization: `Bearer ${apiKey}`,
    Version: '2021-07-28',
    Accept: 'application/json',
  };
  let contact = await findContact({
    email: verified.quote.customer_email,
    phone: verified.quote.customer_phone,
    locationId,
    headers,
    fetchImpl,
  });
  if (!contact && createIfMissing) {
    contact = await createContact({ quote: verified.quote, locationId, headers, fetchImpl });
  }
  if (!contact) return { moved: false, reason: 'contact-not-found' };

  let noteResult = {};
  if (typeof noteBuilder === 'function') {
    const noteBody = String(noteBuilder(verified.quote) || '').trim();
    if (!noteBody) {
      noteResult = { noteAdded: false, noteReason: 'note-body-empty', contactId: contact.id };
    } else {
      try {
        const noteResponse = await ghlFetch(
          fetchImpl,
          `${GHL_BASE}/contacts/${encodeURIComponent(contact.id)}/notes`,
          {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ body: noteBody }),
          }
        );
        noteResult = noteResponse.ok
          ? { noteAdded: true, noteReason: 'added', contactId: contact.id }
          : { noteAdded: false, noteReason: `note-add-failed-${noteResponse.status}`, contactId: contact.id };
      } catch (_) {
        noteResult = { noteAdded: false, noteReason: 'note-add-failed-network', contactId: contact.id };
      }
    }
  }
  const withNote = result => ({ ...result, ...noteResult });

  const pipelineResponse = await ghlFetch(
    fetchImpl,
    `${GHL_BASE}/opportunities/pipelines?locationId=${encodeURIComponent(locationId)}`,
    { headers }
  );
  if (!pipelineResponse.ok) return withNote({ moved: false, reason: `pipeline-lookup-failed-${pipelineResponse.status}` });

  const pipelineData = await readJson(pipelineResponse);
  const configuredPipelineId = String(pipelineId || '').trim();
  const wantedPipelineNames = (pipelineNames || []).map(normalizeName).filter(Boolean);
  const targetPipeline = (pipelineData.pipelines || []).find(pipeline =>
    configuredPipelineId
      ? pipeline.id === configuredPipelineId
      : wantedPipelineNames.includes(normalizeName(pipeline.name))
  ) || (pipelineData.pipelines || []).find(pipeline =>
    !configuredPipelineId && wantedPipelineNames.some(name => normalizeName(pipeline.name).includes(name))
  );
  if (!targetPipeline) return withNote({ moved: false, reason: 'pipeline-not-found' });

  const configuredStageId = String(stageId || '').trim();
  const matchesStage = STAGE_MATCHERS[outcome];
  const acceptedStage = (targetPipeline.stages || []).find(stage =>
    configuredStageId
      ? stage.id === configuredStageId
      : matchesStage(normalizeName(stage.name))
  );
  if (!acceptedStage) {
    return withNote({ moved: false, reason: outcome === 'rejected' ? 'not-interested-stage-not-found' : 'quote-accepted-stage-not-found' });
  }

  const opportunityResponse = await ghlFetch(
    fetchImpl,
    `${GHL_BASE}/opportunities/search?location_id=${encodeURIComponent(locationId)}&contact_id=${encodeURIComponent(contact.id)}&limit=100`,
    { headers }
  );
  if (!opportunityResponse.ok) return withNote({ moved: false, reason: `opportunity-lookup-failed-${opportunityResponse.status}` });

  const opportunityData = await readJson(opportunityResponse);
  const matchingOpportunities = (opportunityData.opportunities || [])
    .filter(opportunity => opportunity.pipelineId === targetPipeline.id)
    .sort((a, b) => new Date(b.updatedAt || b.dateUpdated || 0) - new Date(a.updatedAt || a.dateUpdated || 0));
  let opportunity = matchingOpportunities.find(item => normalizeName(item.status) === 'open') || matchingOpportunities[0];
  // An accepted quote needs a live deal on the board. With no open one (none
  // at all, or only won/lost/abandoned deals), open a new deal directly in
  // Quote Accepted instead of giving up.
  if (createIfMissing && outcome === 'accepted' && (!opportunity?.id || normalizeName(opportunity.status) !== 'open')) {
    try {
      const createResponse = await ghlFetch(fetchImpl, `${GHL_BASE}/opportunities/`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pipelineId: targetPipeline.id,
          locationId,
          contactId: contact.id,
          name: `${verified.quote.customer_name || 'Customer'} - Smoke Alarms`,
          pipelineStageId: acceptedStage.id,
          status: 'open',
          source: 'Website Calculator',
        }),
      });
      const created = await readJson(createResponse);
      const createdId = created?.opportunity?.id || created?.id;
      if (createResponse.ok && createdId) {
        const jobIdResult = await updateOpportunityJobId({
          opportunityId: createdId, jobId: opportunityJobId, locationId, headers, fetchImpl,
        });
        return withNote({
          moved: true, reason: 'created-in-quote-accepted', opportunityId: createdId,
          pipelineId: targetPipeline.id, pipelineName: targetPipeline.name, stageId: acceptedStage.id, ...jobIdResult,
        });
      }
    } catch (_) { /* fall through to the existing opportunity, if any */ }
  }
  if (!opportunity?.id) return withNote({ moved: false, reason: 'opportunity-not-found' });
  // A rejected quote must not pull a job that is already won out of that state.
  if (outcome === 'rejected' && normalizeName(opportunity.status) === 'won') {
    return withNote({ moved: false, reason: 'opportunity-already-won', opportunityId: opportunity.id });
  }

  const alreadyInStage = opportunity.pipelineStageId === acceptedStage.id;
  if (!alreadyInStage) {
    const updateResponse = await ghlFetch(
      fetchImpl,
      `${GHL_BASE}/opportunities/${encodeURIComponent(opportunity.id)}`,
      {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pipelineStageId: acceptedStage.id }),
      }
    );
    if (!updateResponse.ok) return withNote({ moved: false, reason: `stage-update-failed-${updateResponse.status}` });
  }

  const jobIdResult = await updateOpportunityJobId({
    opportunityId: opportunity.id,
    jobId: opportunityJobId,
    locationId,
    headers,
    fetchImpl,
  });

  return withNote({
    moved: !alreadyInStage,
    reason: alreadyInStage
      ? (outcome === 'rejected' ? 'already-in-not-interested' : 'already-in-quote-accepted')
      : 'moved',
    opportunityId: opportunity.id,
    pipelineId: targetPipeline.id,
    pipelineName: targetPipeline.name,
    stageId: acceptedStage.id,
    ...jobIdResult,
  });
}

export function syncAcceptedQuoteStage(args) {
  return syncQuoteStage({ ...args, outcome: 'accepted' });
}

export function syncSentSmokeAlarmStage({ quoteToken, fetchImpl = fetch, env = process.env }) {
  return syncQuoteStage({ quoteToken, quoteTable: 'quote_emails', outcome: 'sent',
    pipelineNames: ['Smoke Alarms'], pipelineId: env.SMOKE_ALARMS_PIPELINE_ID,
    stageId: env.SMOKE_ALARMS_QUOTE_SENT_STAGE_ID, createIfMissing: true, fetchImpl, env });
}

export function syncPaidSmokeAlarmStage({ quoteToken, checkoutSessionId, fetchImpl = fetch, env = process.env }) {
  return syncQuoteStage({ quoteToken, checkoutSessionId, quoteTable: 'quote_emails', outcome: 'paid',
    pipelineNames: ['Smoke Alarms'], pipelineId: env.SMOKE_ALARMS_PIPELINE_ID,
    stageId: env.SMOKE_ALARMS_PAYMENT_RECEIVED_STAGE_ID, createIfMissing: true, fetchImpl, env });
}

export async function getQuoteCustomerSource({ quote, fetchImpl = fetch, env = process.env }) {
  if (!env.GHL_API_KEY || !env.GHL_LOCATION_ID) return 'GHL unavailable';
  try {
    const contact = await findContact({
      email: quote.customer_email, phone: quote.customer_phone,
      locationId: env.GHL_LOCATION_ID, fetchImpl, strict: true,
      headers: { Authorization: `Bearer ${env.GHL_API_KEY}`, Version: '2021-07-28', Accept: 'application/json' },
    });
    return String(contact?.source || '').trim() || 'Not recorded in GHL';
  } catch {
    return 'GHL unavailable';
  }
}

export async function verifyCustomerAcceptedQuote({ quoteToken, quoteTable, fetchImpl = fetch, env = process.env }) {
  const result = await loadQuote(quoteToken, quoteTable, 'accepted', fetchImpl, env);
  return result.quote
    ? { verified: true, quote: result.quote }
    : { verified: false, reason: result.reason };
}

// Customer (or staff) rejected the quote -> move their opportunity to the
// pipeline's "Not Interested" stage. Optional per-product override env vars:
// SMOKE_ALARMS_ / HWS_ / AIRCON_ / NSW_HWS_ + QUOTE_NOT_INTERESTED_STAGE_ID.
export function syncRejectedQuoteStage(args) {
  return syncQuoteStage({ ...args, outcome: 'rejected' });
}

const REJECT_PIPELINES = {
  quote_emails:    { names: ['Smoke Alarms'],    pipelineEnv: 'SMOKE_ALARMS_PIPELINE_ID', stageEnv: 'SMOKE_ALARMS_QUOTE_NOT_INTERESTED_STAGE_ID' },
  hotwater_quotes: { names: ['HWS Pipeline'],    pipelineEnv: 'HWS_PIPELINE_ID',          stageEnv: 'HWS_QUOTE_NOT_INTERESTED_STAGE_ID' },
  aircon_quotes:   { names: ['Aircons'], pipelineEnv: 'AIRCON_PIPELINE_ID', stageEnv: 'AIRCON_QUOTE_NOT_INTERESTED_STAGE_ID' },
  nsw_hws_quotes:  { names: ['NSW HWS Pipeline'], pipelineEnv: 'NSW_HWS_PIPELINE_ID',    stageEnv: 'NSW_HWS_QUOTE_NOT_INTERESTED_STAGE_ID' },
};

export function syncRejectedQuoteStageForTable({ quoteToken, quoteTable, fetchImpl = fetch, env = process.env }) {
  const cfg = REJECT_PIPELINES[quoteTable];
  if (!cfg) return Promise.resolve({ moved: false, reason: 'unsupported-quote-table' });
  return syncRejectedQuoteStage({
    quoteToken,
    quoteTable,
    pipelineNames: cfg.names,
    pipelineId: env[cfg.pipelineEnv],
    stageId: env[cfg.stageEnv],
    fetchImpl,
    env,
  });
}

export function syncAcceptedSmokeAlarmStage({ quoteToken, dataforceJobId = '', dataforceWaiting = true, fetchImpl = fetch, env = process.env }) {
  return syncAcceptedQuoteStage({
    quoteToken,
    quoteTable: 'quote_emails',
    pipelineNames: ['Smoke Alarms'],
    pipelineId: env.SMOKE_ALARMS_PIPELINE_ID,
    stageId: env.SMOKE_ALARMS_QUOTE_ACCEPTED_STAGE_ID,
    noteBuilder: quote => quote.customer_address ? [
      'Smoke alarm quote accepted',
      `Customer: ${quote.customer_name || 'Customer'}`,
      `Property address: ${String(quote.customer_address).trim().replace(/\s+/g, ' ')}`,
      dataforceJobId ? `Dataforce job: ${dataforceJobId}${dataforceWaiting ? ' (Waiting list)' : ''}` : '',
    ].filter(Boolean).join('\n') : '',
    opportunityJobId: dataforceJobId,
    createIfMissing: true,
    fetchImpl,
    env,
  });
}

// Called only by the signed Stripe webhook. Re-read the stored payment rather
// than accepting a browser's claim that the customer paid.
export async function syncSmokeBookingPaymentNote({ quoteToken, checkoutSessionId, fetchImpl = fetch, env = process.env }) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_ANON_KEY;
  if (!env.SUPABASE_URL || !key || !quoteToken || !checkoutSessionId) {
    return { synced: false, reason: 'payment-lookup-not-configured' };
  }
  if (!env.GHL_API_KEY || !env.GHL_LOCATION_ID) return { synced: false, reason: 'ghl-not-configured' };

  const lookup = await fetchImpl(`${env.SUPABASE_URL}/rest/v1/quote_emails?quote_token=eq.${encodeURIComponent(quoteToken)}&select=*&limit=1`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
  });
  if (!lookup.ok) return { synced: false, reason: `payment-lookup-failed-${lookup.status}` };
  const [storedQuote] = await readJson(lookup);
  if (!storedQuote?.accepted_at || !hasReceivedBookingFee(storedQuote) || storedQuote.stripe_checkout_session_id !== checkoutSessionId) {
    return { synced: false, reason: 'payment-not-verified' };
  }
  const quote = await attachSmokeQuoteNumber(quoteToken,storedQuote,{env,fetchImpl});

  const headers = { Authorization: `Bearer ${env.GHL_API_KEY}`, Version: '2021-07-28', Accept: 'application/json' };
  let contact = await findContact({
    email: quote.customer_email, phone: quote.customer_phone,
    locationId: env.GHL_LOCATION_ID, headers, fetchImpl, strict: true,
  });
  // The customer has paid, so the note must land somewhere even if the website
  // never created a GHL contact for them.
  if (!contact) contact = await createContact({ quote, locationId: env.GHL_LOCATION_ID, headers, fetchImpl });
  if (!contact) return { synced: false, reason: 'contact-not-found' };
  const notesUrl = `${GHL_BASE}/contacts/${encodeURIComponent(contact.id)}/notes`;
  const notesResponse = await fetchImpl(notesUrl, { headers });
  if (!notesResponse.ok) return { synced: false, reason: `notes-lookup-failed-${notesResponse.status}` };
  const notesPayload = await readJson(notesResponse);
  if (!Array.isArray(notesPayload.notes)) return { synced: false, reason: 'invalid-notes-response' };
  const notes = notesPayload.notes.map(note => String(note.bodyText || note.body || '').replace(/<[^>]*>/g, ''));
  const quoteMarker = `Quote reference: ${smokeQuoteNumber(quote)}`;
  const paymentMarker = `Stripe checkout: ${checkoutSessionId}`;
  if (notes.some(body => body.split('\n').includes(paymentMarker) && body.startsWith('$33 paid via Stripe'))) {
    return { synced: true, noteAdded: false, reason: 'already-noted', contactId: contact.id };
  }

  async function addNote(body) {
    const response = await fetchImpl(notesUrl, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ body }),
    });
    return response.ok;
  }

  // The normal acceptance request writes note one before Checkout opens. If
  // that request's GHL call failed, restore note one before adding note two.
  const address = String(quote.customer_address || '').trim().replace(/\s+/g, ' ');
  const acceptedNoteExists = notes.some(body => body.includes('Smoke alarm quote accepted') &&
    (body.includes(quoteMarker) || (address && body.includes(`Property address: ${address}`))));
  if (!acceptedNoteExists) {
    if (!await addNote([
      'Smoke alarm quote accepted', `Customer: ${quote.customer_name || 'Customer'}`,
      address ? `Property address: ${address}` : '', quoteMarker,
    ].filter(Boolean).join('\n'))) return { synced: false, reason: 'acceptance-note-add-failed', contactId: contact.id };
  }
  const added = await addNote([
    '$33 paid via Stripe', 'Booking fee received: $33.00 AUD',
    `Customer: ${quote.customer_name || 'Customer'}`,
    address ? `Property address: ${address}` : '', quoteMarker, paymentMarker,
    quote.stripe_payment_intent_id ? `Stripe payment: ${quote.stripe_payment_intent_id}` : '',
    'Dataforce payment sync is automatic. Check the job transactions before recording any payment manually. Do not collect the booking fee again.',
  ].filter(Boolean).join('\n'));
  return { synced: added, noteAdded: added, reason: added ? 'added' : 'payment-note-add-failed', contactId: contact.id };
}

export async function syncSmokeBookingRequestNote({quoteToken,fetchImpl=fetch,env=process.env}){
  const verified=await loadQuote(quoteToken,'quote_emails','accepted',fetchImpl,env);
  if(!verified.quote)return {synced:false,reason:verified.reason};
  const key=env.SUPABASE_SERVICE_ROLE_KEY||env.SUPABASE_ANON_KEY;
  const lookup=await fetchImpl(`${env.SUPABASE_URL}/rest/v1/smoke_calculator_bookings?quote_token=eq.${encodeURIComponent(quoteToken)}&select=*&limit=1`,{
    headers:{apikey:key,Authorization:`Bearer ${key}`},cache:'no-store',
  });
  if(!lookup.ok)return {synced:false,reason:'booking-request-lookup-failed'};
  const [booking]=await readJson(lookup);
  if(!booking)return {synced:false,reason:'booking-request-not-found'};
  if([booking.email_status,booking.sms_status].every(status=>!status||status==='pending'))return {synced:true,skipped:true,reason:'not-sent'};
  const legacyKey=[quoteToken,booking.email_status,booking.email_sent_at||'',booking.sms_status,booking.sms_sent_at||''].join('|');
  const requestKey='simple-v1|'+legacyKey;
  if(booking.ghl_request_note_key===requestKey)return {synced:true,requestKey,reason:'already-noted'};
  if(!env.GHL_API_KEY||!env.GHL_LOCATION_ID)return {synced:false,reason:'ghl-not-configured'};
  const quote=verified.quote,headers={Authorization:`Bearer ${env.GHL_API_KEY}`,Version:'2021-07-28',Accept:'application/json'};
  let contact=await findContact({email:quote.customer_email,phone:quote.customer_phone,locationId:env.GHL_LOCATION_ID,headers,fetchImpl,strict:true});
  if(!contact)contact=await createContact({quote,locationId:env.GHL_LOCATION_ID,headers,fetchImpl});
  if(!contact)return {synced:false,reason:'contact-not-found'};
  const url=`${GHL_BASE}/contacts/${encodeURIComponent(contact.id)}/notes`;
  const notesResponse=await ghlFetch(fetchImpl,url,{headers,cache:'no-store'});
  if(!notesResponse.ok)return {synced:false,reason:'request-notes-lookup-failed'};
  const notes=await readJson(notesResponse);
  if(!Array.isArray(notes.notes))return {synced:false,reason:'invalid-notes-response'};
  const plain=note=>String(note.bodyText||note.body||'').replace(/<[^>]*>/g,'').trim();
  const legacyNote=notes.notes.find(note=>plain(note).startsWith('$33 booking payment request')&&plain(note).split('\n').includes('Booking request delivery: '+legacyKey));
  const delivery=status=>status==='sent'?'sent':status==='failed'?'failed':status==='opted-out'?'not sent (opted out)':status==='pending'?'not sent':'unconfirmed';
  const body=[
    booking.email_status==='sent'&&booking.sms_status==='sent'?'$33 booking payment request sent by SMS and email.':`$33 booking payment request: email ${delivery(booking.email_status)}; SMS ${delivery(booking.sms_status)}.`,
    booking.dataforce_job_id?'Job: J'+booking.dataforce_job_id:'',
  ].filter(Boolean).join('\n');
  if(notes.notes.some(note=>plain(note)===body))return {synced:true,requestKey,reason:'already-noted'};
  const added=await fetchImpl(legacyNote?.id?url+'/'+encodeURIComponent(legacyNote.id):url,{method:legacyNote?.id?'PUT':'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({body}),signal:AbortSignal.timeout(10000)});
  return {synced:added.ok,requestKey:added.ok?requestKey:null,reason:added.ok?'added':'booking-request-note-add-failed'};
}




