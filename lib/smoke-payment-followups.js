import crypto from 'node:crypto';
import {hasReceivedBookingFee} from './smoke-booking-notice.js';
import {pushCalculatorStatus} from './smoke-calculator-booking.js';
import {syncSmokeBookingPayment} from './smoke-dataforce-payment.js';
import {queuePaymentCorrection} from './smoke-acceptance-notifications.js';
import {syncSmokeBookingPaymentNote, syncPaidSmokeAlarmStage} from './ghl-smoke-alarm-stage.js';

const TABLE = 'smoke_payment_followups';
function database(env, fetchImpl) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('Payment database is not configured.');
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  return async (path, init = {}) => {
    const response = await fetchImpl(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/${path}`, {
      ...init, headers: {apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...init.headers},
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`Payment database request failed (${response.status}).`);
    const text = await response.text();
    return text.trim() ? JSON.parse(text) : null;
  };
}

// Acknowledge Stripe only after both the payment stamp and its durable work
// item exist. If enqueueing fails, Stripe's replay preserves the original stamp.
export async function recordSmokeStripePayment({quoteToken, session, paidAt, env = process.env, fetchImpl = fetch}) {
  const db = database(env, fetchImpl);
  const path = `quote_emails?quote_token=eq.${encodeURIComponent(quoteToken)}`;
  const rows = await db(`${path}&booking_fee_paid_at=is.null`, {
    method: 'PATCH', headers: {Prefer: 'return=representation'}, body: JSON.stringify({
      booking_fee_paid_at: paidAt, booking_fee_amount: session.amount_total / 100,
      stripe_checkout_session_id: session.id, stripe_payment_intent_id: session.payment_intent || null,
    }),
  });
  const quote = rows?.[0] || (await db(`${path}&select=*&limit=1`))?.[0];
  if (!quote || !hasReceivedBookingFee(quote) || quote.stripe_checkout_session_id !== session.id) {
    throw new Error('Stored booking payment does not match the verified Stripe session.');
  }
  await db(`${TABLE}?on_conflict=quote_token`, {
    method: 'POST', headers: {Prefer: 'resolution=ignore-duplicates,return=minimal'},
    body: JSON.stringify({quote_token: quoteToken, checkout_session_id: session.id}),
  });
}

export async function reconcileSmokePaymentFollowups({env = process.env, fetchImpl = fetch, now = new Date(),
  services = {correction: queuePaymentCorrection, note: syncSmokeBookingPaymentNote,
    stage: syncPaidSmokeAlarmStage, dataforce: syncSmokeBookingPayment, calculator: pushCalculatorStatus}} = {}) {
  const db = database(env, fetchImpl);
  const iso = now.toISOString();
  const due = `completed_at=is.null&next_attempt_at=lte.${iso}&or=(locked_until.is.null,locked_until.lt.${iso})`;
  const rows = await db(`${TABLE}?${due}&order=next_attempt_at.asc&limit=2`);
  const result = {completed: 0, retried: 0, review: 0};
  for (const row of rows) {
    const lock = crypto.randomUUID();
    const path = `${TABLE}?quote_token=eq.${encodeURIComponent(row.quote_token)}`;
    const [claimed] = await db(`${path}&${due}`, {method: 'PATCH', headers: {Prefer: 'return=representation'},
      body: JSON.stringify({lock_token: lock, locked_until: new Date(now.getTime() + 120000).toISOString(),
        attempts: row.attempts + 1})});
    if (!claimed) continue;
    const locked = `${path}&lock_token=eq.${lock}`;
    const save = body => db(locked, {method: 'PATCH', headers: {Prefer: 'return=representation'}, body: JSON.stringify(body)})
      .then(rows => {if (!rows?.length) throw new Error('Payment follow-up lease was lost.'); Object.assign(claimed, body);});
    const deadline = AbortSignal.timeout(30000);
    const timedFetch = (url, init = {}) => fetchImpl(url, {...init,
      signal: init.signal ? AbortSignal.any([deadline, init.signal]) : deadline});
    const options = {quoteToken: claimed.quote_token, checkoutSessionId: claimed.checkout_session_id, env, fetchImpl: timedFetch};
    const errors = [];
    // Checkpoint each independent step. One failed integration must not block
    // the other steps or repeat already completed work on the next attempt.
    for (const [step, field] of [['correction', 'correction_queued'], ['note', 'note_synced'],
      ['stage', 'stage_synced'], ['dataforce', 'dataforce_handled'], ['calculator', 'calculator_synced']]) {
      if (claimed[field]) continue;
      try {
        if (step === 'calculator' && !claimed.quote_token.startsWith('calc-')) {await save({[field]: true}); continue;}
        const value = step === 'calculator'
          ? await services.calculator(claimed.quote_token, {env, fetchImpl: timedFetch})
          : await services[step](options);
        if (step !== 'correction' && !value?.synced && !value?.skipped && !(step === 'dataforce' && value?.status === 'review')) {
          throw new Error(`${step}: ${value?.reason || value?.status || 'sync incomplete'}`);
        }
        await save({[field]: true, ...(step === 'dataforce' ? {dataforce_status: value.status || 'synced'} : {})});
      } catch (error) {errors.push(`${step}: ${error.message}`);}
    }
    const complete = ['correction_queued', 'note_synced', 'stage_synced', 'dataforce_handled', 'calculator_synced'].every(k => claimed[k]);
    await save({completed_at: complete ? new Date().toISOString() : null, last_error: errors.join('; ') || null,
      next_attempt_at: new Date(Date.now() + Math.min(3600000, 60000 * 2 ** Math.min(claimed.attempts - 1, 6))).toISOString(),
      lock_token: null, locked_until: null});
    if (complete) result.completed++; else result.retried++;
    if (claimed.dataforce_status === 'review') result.review++;
  }
  return result;
}
