import crypto from 'node:crypto';
import {dataforceToken, dataforceRequest, smokeJobTrackingCode, matchesSmokeQuoteCustomer} from './dataforce-smoke-quote.js';
import {syncAcceptedSmokeAlarmStage} from './ghl-smoke-alarm-stage.js';
import {jobReferenceDatabase, JOB_REFERENCE_TABLE as TABLE} from './smoke-job-reference-outbox.js';

export async function reconcileSmokeJobReferences({env = process.env, fetchImpl = fetch,
  now = new Date(), syncGhl = syncAcceptedSmokeAlarmStage} = {}) {
  const db = (path, init) => jobReferenceDatabase(path, init, {env, fetchImpl});
  const iso = now.toISOString();
  const due = `completed_at=is.null&next_attempt_at=lte.${iso}&or=(locked_until.is.null,locked_until.lt.${iso})`;
  const rows = await db(`${TABLE}?${due}&order=next_attempt_at.asc&limit=3`);
  const result = {synced: 0, retried: 0, superseded: 0};
  for (const row of rows) {
    const lock = crypto.randomUUID();
    const path = `${TABLE}?quote_token=eq.${encodeURIComponent(row.quote_token)}`;
    const [claimed] = await db(`${path}&${due}`, {method: 'PATCH', headers: {Prefer: 'return=representation'},
      body: JSON.stringify({lock_token: lock, locked_until: new Date(Date.now() + 90000).toISOString(), attempts: row.attempts + 1})});
    if (!claimed) continue;
    let error = null, superseded = false;
    try {
      // Quotes on the same CRM card can be revised. An old recovery must never
      // replace the job belonging to a newer accepted quote on that card.
      const [link] = await db(`smoke_ghl_quote_links?quote_token=eq.${encodeURIComponent(row.quote_token)}&select=*`);
      if (link) {
        const latest = await db(`rpc/latest_smoke_job_reference_quote`, {method: 'POST', body: JSON.stringify({p_quote_token: row.quote_token})});
        superseded = latest !== row.quote_token;
      }
      if (!superseded) {
        const deadline = AbortSignal.timeout(25000);
        const timedFetch = (url, init = {}) => fetchImpl(url, {...init,
          signal: init.signal ? AbortSignal.any([deadline, init.signal]) : deadline});
        const token = await dataforceToken(timedFetch, env, 'job customer');
        const job = await dataforceRequest(timedFetch, token, `/jobs/${encodeURIComponent(row.job_id)}`);
        let verified = job.trackingCode === smokeJobTrackingCode(row.quote_token);
        if (!verified && !job.trackingCode) {
          const [binding] = await db(`smoke_booking_payments?quote_token=eq.${encodeURIComponent(row.quote_token)}&select=job_id`);
          const [quote] = await db(`quote_emails?quote_token=eq.${encodeURIComponent(row.quote_token)}&select=customer_email,customer_phone,customer_address,accepted_at`);
          if (Number(binding?.job_id) === Number(row.job_id) && quote?.accepted_at && job.customerId) {
            const customer = await dataforceRequest(timedFetch, token, `/customers/id/${encodeURIComponent(job.customerId)}`);
            verified = matchesSmokeQuoteCustomer(customer, quote);
          }
        }
        if (Number(job.jobId) !== Number(row.job_id) || !verified ||
            ['cancelled', 'canceled'].includes(String(job.statusDescription).toLowerCase())) {
          throw new Error('Dataforce job reference needs review.');
        }
        const synced = await syncGhl({quoteToken: row.quote_token, dataforceJobId: row.job_id, dataforceWaiting: false, env, fetchImpl: timedFetch});
        if (!synced.synced || !synced.jobIdFieldUpdated) throw new Error(synced.jobIdFieldReason || synced.reason || 'GHL job reference update failed.');
      }
    } catch (failure) { error = failure.message; }
    await db(`${path}&lock_token=eq.${lock}`, {method: 'PATCH', body: JSON.stringify({
      completed_at: error ? null : new Date().toISOString(), last_error: error,
      next_attempt_at: new Date(Date.now() + Math.min(3600000, 60000 * 2 ** Math.min(claimed.attempts - 1, 6))).toISOString(),
      lock_token: null, locked_until: null,
    })});
    if (error) result.retried++; else if (superseded) result.superseded++; else result.synced++;
  }
  return result;
}
