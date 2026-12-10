import { randomUUID } from 'node:crypto';
import { hasReceivedBookingFee } from './smoke-booking-notice.js';
import {smokeQuoteNumber} from './smoke-quote-number.js';

const BASE = 'https://services.leadconnectorhq.com';
const name = v => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
const paidNames = new Set(['payment received', 'quote accepted & payment received', 'quote accepted and payment received']);
export function smokeStageLevel(stageName) {
  const n = name(stageName);
  if (/won|installed|completed|scheduled|booked|in progress/.test(n)) return 4;
  if (paidNames.has(n)) return 3;
  if (n === 'quote accepted') return 2;
  if (['quote sent', 'quoted', 'quote'].includes(n)) return 1;
  return 0;
}
const json = r => r.json().catch(() => ({}));

// Only the service role can access the coordination tables/RPCs.
export function smokeGhlStore({ env, fetchImpl }) {
  async function request(path, body) {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('ghl-sync-store-not-configured');
    const response = await fetchImpl(`${env.SUPABASE_URL}/rest/v1/${path}`, {
      headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error(`ghl-sync-store-failed-${response.status}`);
    return response.json();
  }
  return {
    async link(token) {
      const rows = await request(`smoke_ghl_quote_links?quote_token=eq.${encodeURIComponent(token)}&select=*&limit=1`);
      if (!Array.isArray(rows)) throw new Error('ghl-sync-store-invalid');
      return rows[0];
    },
    claim: args => request('rpc/claim_smoke_ghl_sync', args),
    save: args => request('rpc/save_smoke_ghl_sync', args),
  };
}

// All smoke quote sends, acceptances and payments share the same contact/pipeline
// lease and persisted opportunity ID. Closed deals are reused, never recreated.
export async function syncSmokeOpportunity({ quote, quoteToken, outcome, checkoutSessionId,
  pipelineId, stageId, noteBuilder, opportunityJobId, createIfMissing, fetchImpl, env,
  findContact, createContact, updateOpportunityJobId, ghlFetch, store = smokeGhlStore({ env, fetchImpl }) }) {
  if (outcome === 'paid' && (!hasReceivedBookingFee(quote) || !checkoutSessionId || quote.stripe_checkout_session_id !== checkoutSessionId)) {
    return { synced: false, moved: false, reason: 'payment-not-verified' };
  }
  // A late acceptance retry for an already-paid quote must use the paid stage too.
  const target = outcome === 'accepted' && hasReceivedBookingFee(quote) ? 'paid' : outcome;
  const headers = { Authorization: `Bearer ${env.GHL_API_KEY}`, Version: '2021-07-28', Accept: 'application/json' };
  const get = (url) => ghlFetch(fetchImpl, url, { headers, signal: AbortSignal.timeout(12000) });
  let state, identity;
  try {
    const pipes = await get(`${BASE}/opportunities/pipelines?locationId=${encodeURIComponent(env.GHL_LOCATION_ID)}`);
    if (!pipes.ok) throw new Error(`pipeline-lookup-failed-${pipes.status}`);
    const pipeline = (await json(pipes)).pipelines?.find(p => pipelineId ? p.id === pipelineId : name(p.name) === 'smoke alarms');
    if (!pipeline) throw new Error('pipeline-not-found');
    const stages = pipeline.stages || [];
    const configuredStage = target === 'paid' ? env.SMOKE_ALARMS_PAYMENT_RECEIVED_STAGE_ID : stageId;
    const matches = s => target === 'paid' ? paidNames.has(name(s.name))
      : target === 'accepted' ? name(s.name) === 'quote accepted'
      : target === 'rejected' ? name(s.name).includes('not interested')
      : [name(env.SMOKE_ALARMS_QUOTE_SENT_STAGE_NAME || 'Quote Sent'), 'quote sent', 'quoted', 'quote'].includes(name(s.name));
    const stage = stages.find(s => configuredStage ? s.id === configuredStage : matches(s));
    if (!stage) throw new Error(`${target === 'paid' ? 'payment-received' : target === 'accepted' ? 'quote-accepted' : target === 'rejected' ? 'not-interested' : target}-stage-not-found`);

    const link = await store.link(quoteToken);
    if (link && (link.location_id !== env.GHL_LOCATION_ID || link.pipeline_id !== pipeline.id)) throw new Error('quote-binding-mismatch');
    let contact = link ? { id: link.contact_id } : await findContact({ email: quote.customer_email, phone: quote.customer_phone,
      locationId: env.GHL_LOCATION_ID, headers, fetchImpl, strict: true });
    if (!contact && createIfMissing) contact = await createContact({ quote, locationId: env.GHL_LOCATION_ID, headers, fetchImpl, deduplicate: true });
    if (!contact?.id) throw new Error('contact-not-found');
    const owner = randomUUID();
    const claim = await store.claim({ p_quote_token: quoteToken, p_location_id: env.GHL_LOCATION_ID,
      p_pipeline_id: pipeline.id, p_contact_id: contact.id, p_owner: owner });
    if (!claim.claimed) throw new Error('opportunity-sync-busy');
    if (!claim.state?.contact_id || claim.state.location_id !== env.GHL_LOCATION_ID || claim.state.pipeline_id !== pipeline.id) throw new Error('ghl-sync-store-invalid');
    state = claim.state;
    identity = { p_location_id: state.location_id, p_pipeline_id: state.pipeline_id, p_contact_id: state.contact_id, p_owner: owner };
    contact = { id: state.contact_id };
    const save = async patch => {
      if (await store.save({ ...identity, p_patch: patch }) !== true) throw new Error('opportunity-sync-lease-lost');
      Object.assign(state, patch);
    };
    let opportunity;
    if (!state.opportunity_id) {
      const candidates = [];
      for (let page = 1; page <= 10; page++) {
        const response = await get(`${BASE}/opportunities/search?location_id=${encodeURIComponent(env.GHL_LOCATION_ID)}&pipeline_id=${encodeURIComponent(pipeline.id)}&contact_id=${encodeURIComponent(contact.id)}&status=all&limit=100&page=${page}`);
        if (!response.ok) throw new Error(`opportunity-lookup-failed-${response.status}`);
        const batch = (await json(response)).opportunities;
        if (!Array.isArray(batch)) throw new Error('opportunity-lookup-invalid');
        candidates.push(...batch.filter(o => o.pipelineId === pipeline.id));
        if (batch.length < 100) break;
        if (page === 10) throw new Error('opportunity-search-incomplete');
      }
      const level = o => smokeStageLevel(stages.find(s => s.id === o.pipelineStageId)?.name);
      // Resolve legacy duplicates once, then pin the chosen ID for every retry.
      candidates.sort((a, b) => level(b) - level(a) || String(a.createdAt || a.id).localeCompare(String(b.createdAt || b.id)));
      opportunity = candidates[0];
      if (!opportunity?.id) {
        if (!createIfMissing) throw new Error('opportunity-not-found');
        if (state.creation_started_at) throw new Error('opportunity-creation-needs-review');
        await save({ creation_started_at: new Date().toISOString() });
        // Do not retry an ambiguous POST. Upsert also catches an opportunity
        // created by a workflow after our search; omit stage/status to preserve it.
        const response = await fetchImpl(`${BASE}/opportunities/upsert`, { method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15000),
          body: JSON.stringify({ locationId: env.GHL_LOCATION_ID, pipelineId: pipeline.id, contactId: contact.id,
            name: `${quote.customer_name || 'Customer'} - Smoke Alarms` }) });
        const body = await json(response);
        if (!response.ok) {
          if ([400,401,403,404,422,429].includes(response.status)) await save({ creation_started_at: null });
          throw new Error(`opportunity-upsert-failed-${response.status}`);
        }
        opportunity = body.opportunity || body;
        if (!opportunity?.id) throw new Error('opportunity-creation-needs-review');
      }
      await save({ opportunity_id: opportunity.id });
    }
    // Re-read the pinned card. A deleted card is a review case, never permission
    // to create another one, and a newly won/installed card must not move back.
    const detail = await get(`${BASE}/opportunities/${encodeURIComponent(state.opportunity_id)}`);
    if (!detail.ok) throw new Error(`bound-opportunity-lookup-failed-${detail.status}`);
    opportunity = (await json(detail)).opportunity;
    if (opportunity?.id !== state.opportunity_id || opportunity.pipelineId !== pipeline.id ||
      (opportunity.contactId || opportunity.contact?.id) !== contact.id) throw new Error('opportunity-binding-mismatch');
    const currentLevel = smokeStageLevel(stages.find(s => s.id === opportunity.pipelineStageId)?.name);
    const targetLevel = { sent: 1, accepted: 2, paid: 3, rejected: 0 }[target];
    const preserved = (opportunity.status && name(opportunity.status) !== 'open') || currentLevel === 4 ||
      (target === 'rejected' ? currentLevel >= 3 || state.highest_level >= 3
        : currentLevel > targetLevel || state.highest_level > targetLevel || (opportunity.pipelineStageId !== stage.id && state.highest_level >= targetLevel));
    const already = opportunity.pipelineStageId === stage.id;
    if (!preserved && !already) {
      // Renew/check ownership immediately before the external mutation.
      await save({});
      const response = await fetchImpl(`${BASE}/opportunities/${encodeURIComponent(opportunity.id)}`, { method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(12000),
        body: JSON.stringify({ pipelineStageId: stage.id }) });
      if (!response.ok) throw new Error(`stage-update-failed-${response.status}`);
    }
    await save({ highest_level: Math.max(currentLevel, preserved ? 0 : targetLevel) });
    const job = await updateOpportunityJobId({ opportunityId: opportunity.id, jobId: opportunityJobId,
      locationId: env.GHL_LOCATION_ID, headers, fetchImpl });
    let noteResult = {};
    if (typeof noteBuilder === 'function') {
      const text = String(noteBuilder(quote) || '').trim();
      if (text) {
        const marker = `Quote reference: ${smokeQuoteNumber(quote)}`;
        const legacyMarker = `Quote reference: ${quoteToken}`;
        const notesResponse = await get(`${BASE}/contacts/${encodeURIComponent(contact.id)}/notes`);
        if (!notesResponse.ok) throw new Error(`note-lookup-failed-${notesResponse.status}`);
        const notes = (await json(notesResponse)).notes;
        if (!Array.isArray(notes)) throw new Error('note-lookup-invalid');
        const acceptedNote=notes.find(n=>{
          const text=String(n.bodyText||n.body||'').replace(/<[^>]*>/g,'');
          return text.startsWith('Smoke alarm quote accepted')&&(text.includes(marker)||text.includes(legacyMarker));
        });
        const oldNote = String(acceptedNote?.bodyText || acceptedNote?.body || '');
        const referenceChanged = oldNote.includes(legacyMarker) && marker !== legacyMarker;
        const desiredJobLine = text.split('\n').find(line => line.startsWith('Dataforce job:'));
        const jobChanged = desiredJobLine && !oldNote.split('\n').includes(desiredJobLine);
        if(acceptedNote?.id && (referenceChanged || jobChanged)){
          let updatedNote = referenceChanged ? oldNote.replace(legacyMarker, marker) : oldNote;
          if (jobChanged) updatedNote = /^Dataforce job:.*$/m.test(updatedNote)
            ? updatedNote.replace(/^Dataforce job:.*$/m, desiredJobLine)
            : updatedNote.replace(marker, desiredJobLine + '\n' + marker);
          const response=await fetchImpl(`${BASE}/contacts/${encodeURIComponent(contact.id)}/notes/${encodeURIComponent(acceptedNote.id)}`,{
            method:'PUT',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({body:updatedNote}),signal:AbortSignal.timeout(12000)
          });
          if(!response.ok)throw new Error(`note-update-failed-${response.status}`);
          noteResult={noteAdded:false,noteReason:jobChanged?'job-reference-updated':'reference-updated'};
        } else if (!acceptedNote) {
          const response = await fetchImpl(`${BASE}/contacts/${encodeURIComponent(contact.id)}/notes`, { method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ body: text + '\n' + marker }), signal: AbortSignal.timeout(12000) });
          if (!response.ok) throw new Error(`note-add-failed-${response.status}`);
          noteResult = { noteAdded: true };
        } else noteResult = { noteAdded: false, noteReason: 'already-noted' };
      }
    }
    return { synced: true, moved: !preserved && !already,
      reason: preserved ? (target === 'rejected' && name(opportunity.status) === 'won' ? 'opportunity-already-won' : 'later-stage-preserved')
        : already ? `already-in-${target === 'accepted' ? 'quote-accepted' : target === 'paid' ? 'payment-received' : target === 'rejected' ? 'not-interested' : target}` : 'moved',
      opportunityId: opportunity.id, contactId: contact.id, pipelineId: pipeline.id, pipelineName: pipeline.name,
      stageId: preserved ? opportunity.pipelineStageId : stage.id, ...job, ...noteResult };
  } catch (error) {
    return { synced: false, moved: false, reason: error.message };
  } finally {
    if (identity) {
      try { await store.save({ ...identity, p_patch: {}, p_release: true }); }
      catch (error) { console.error('[Smoke GHL lease release]', error.message); }
    }
  }
}

