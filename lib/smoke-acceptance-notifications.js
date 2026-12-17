import crypto from 'node:crypto';
import { bookingFeeNotice, hasReceivedBookingFee, JANUARY_BOOKING_MONTH, smokeJanuaryBookingNoticeEnabled } from './smoke-booking-notice.js';
import { hasHostingerMailConfig, sendHostingerMail } from './hostinger-mail.js';
import {attachSmokeQuoteNumber,smokeQuoteNumber} from './smoke-quote-number.js';

const STAFF = ['david@goldsure.com.au', 'alda@goldsure.com.au', 'vignesh@goldsure.com.au', 'bharath@goldsure.com.au'];
export const ACCEPTANCE_EMAIL_DELAY_MS = 5 * 60 * 1000;
const QUEUE = 'smoke_acceptance_notifications';

function database(env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('Acceptance email database is not configured');
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  return {
    base: `${env.SUPABASE_URL}/rest/v1`,
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
  };
}

export async function queueAcceptanceEmail({ quoteToken, acceptedAt, html, customerName, total, payingOnline = false, fetchImpl = fetch, env = process.env }) {
  const { base, headers } = database(env);
  if (!quoteToken || !Number.isFinite(Date.parse(acceptedAt))) throw new Error('Missing verified quote acceptance');
  const response = await fetchImpl(`${base}/${QUEUE}?on_conflict=quote_token`, {
    method: 'POST', headers: { ...headers, Prefer: 'resolution=ignore-duplicates,return=minimal' },
    body: JSON.stringify({
      quote_token: quoteToken, due_at: new Date(Date.parse(acceptedAt) + ACCEPTANCE_EMAIL_DELAY_MS).toISOString(),
      payload: { html, customer_name: customerName, total, paying_online: payingOnline },
    }),
  });
  if (!response.ok) throw new Error(`Could not queue acceptance email (${response.status})`);
}

export function renderAcceptanceEmail(payload, quote, dataforcePayment = null) {
  const received = hasReceivedBookingFee(quote);
  const januaryNoticeShown = smokeJanuaryBookingNoticeEnabled()
    && quote.booking_notice_month === JANUARY_BOOKING_MONTH;
  const bookingAgreement = januaryNoticeShown
    ? '<p style="margin:0 0 16px;padding:12px;background:#fef3c7;color:#78350f;border-radius:6px"><strong>Early January 2027 scheduling.</strong> The customer accepted their smoke alarm quote after being advised that installations are being scheduled from early January 2027. Contact them to confirm an installation date.</p>'
    : '';
  // Older queued messages predate the explicit flag. Recover their choice
  // from the server-generated template rather than calling everyone a call request.
  const payingOnline = payload.paying_online ?? /Customer chose to PAY ONLINE/.test(payload.html);
  const dataforceStatus = dataforcePayment?.status === 'synced'
    ? `Automatically recorded $33 received in Dataforce job J${Number(dataforcePayment.job_id)}.`
    : ['posting','review'].includes(dataforcePayment?.status)
      ? 'Dataforce payment needs review. Check the job transactions before adding any payment.'
      : dataforcePayment
        ? 'Dataforce payment sync is pending and will retry automatically. Do not add a duplicate payment.'
        : 'Check the Dataforce job transactions before recording any payment manually.';
  const nextStep = received
    ? '$33.00 booking fee received via Stripe. Call the customer to arrange installation. '+dataforceStatus+' Do not collect the booking fee again.'
    : payingOnline
      ? 'Online payment was not yet confirmed at the time of this email. The customer may still complete payment after this message. Check the latest payment status in GoHighLevel or Stripe before contacting the customer or collecting any booking fee.'
      : 'No booking fee was confirmed at the time of this email. The customer requested a call. Check the latest payment status in GoHighLevel or Stripe before collecting the $33.00 booking fee.';
  const html = payload.html
    .replace(/<!-- BOOKING_PAYMENT_STATUS -->[\s\S]*?<!-- \/BOOKING_PAYMENT_STATUS -->/, bookingAgreement + bookingFeeNotice({ received, payingOnline }))
    .replace(/<!-- BOOKING_NEXT_STEP -->[\s\S]*?<!-- \/BOOKING_NEXT_STEP -->/, `<strong>${nextStep}</strong>`);
  return {
    from: 'Goldsure Quotes <info@goldsure.com.au>', to: STAFF,
    subject: `Quote Accepted | ${received ? '$33 RECEIVED' : payingOnline ? 'PAYMENT PENDING' : '$33 NOT RECEIVED'} |${januaryNoticeShown ? ' Early January 2027 scheduling |' : ''} ${smokeQuoteNumber(quote)} | ${payload.customer_name} | ${payload.total}`,
    html,
  };
}

// Queue every verified payment, even if the original message is being sent.
// The worker suppresses this receipt when the original already says received.
export async function queuePaymentCorrection({ quoteToken, fetchImpl = fetch, env = process.env }) {
  const { base, headers } = database(env);
  const original = await fetchImpl(`${base}/${QUEUE}?quote_token=eq.${encodeURIComponent(quoteToken)}&select=*&limit=1`, { headers });
  if (!original.ok) throw new Error('Could not load original acceptance notification');
  const [row] = await original.json();
  // Older accepted quotes may predate the acceptance queue. They still need
  // a staff receipt when the customer pays through a new reminder link.
  let payload = row?.payload;
  if (!row) {
    const payment = await fetchImpl(`${base}/quote_emails?quote_token=eq.${encodeURIComponent(quoteToken)}&select=*&limit=1`, { headers });
    if (!payment.ok) throw new Error('Could not verify booking fee payment');
    const [quote] = await payment.json();
    if (!quote?.accepted_at || !hasReceivedBookingFee(quote)) throw new Error('Payment receipt requires verified payment');
    const safeName = String(quote.customer_name || 'Customer').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    payload = {
      customer_name: quote.customer_name || 'Customer',
      total: quote.grand_total_numeric ?? quote.grand_total ?? '',
      html: `<h2>Booking fee payment received</h2><p>Customer: ${safeName}</p><!-- BOOKING_PAYMENT_STATUS --><!-- /BOOKING_PAYMENT_STATUS --><p><!-- BOOKING_NEXT_STEP --><!-- /BOOKING_NEXT_STEP --></p>`,
    };
  }
  const response = await fetchImpl(`${base}/${QUEUE}?on_conflict=quote_token`, {
    method: 'POST', headers: { ...headers, Prefer: 'resolution=ignore-duplicates,return=minimal' },
    body: JSON.stringify({ quote_token: `${quoteToken}:paid`, due_at: row?.due_at || new Date().toISOString(),
      payload: { ...payload, kind: row ? 'payment-correction' : 'payment-receipt', original_quote_token: quoteToken } }),
  });
  if (!response.ok) throw new Error('Could not queue payment correction');
}

export async function dispatchAcceptanceEmails({ fetchImpl = fetch, env = process.env, now = new Date(), mail = sendHostingerMail } = {}) {
  const { base, headers } = database(env);
  if (mail === sendHostingerMail && !hasHostingerMailConfig()) throw new Error('Acceptance email provider is not configured');
  const nowIso = now.toISOString();
  const dueFilter = `sent_at=is.null&due_at=lte.${nowIso}&or=(locked_until.is.null,locked_until.lt.${nowIso})`;
  const dueResponse = await fetchImpl(`${base}/${QUEUE}?select=*&${dueFilter}&order=due_at.asc&limit=20`, { headers });
  if (!dueResponse.ok) throw new Error(`Could not load due notifications (${dueResponse.status})`);
  const due = await dueResponse.json();
  const result = { sent: 0, skipped: 0, failed: 0 };
  for (const item of due) {
    const lockToken = crypto.randomUUID();
    const rowFilter = `quote_token=eq.${encodeURIComponent(item.quote_token)}`;
    const rowUrl = `${base}/${QUEUE}?${rowFilter}`;
    const claim = await fetchImpl(`${rowUrl}&${dueFilter}`, {
      method: 'PATCH', headers: { ...headers, Prefer: 'return=representation' },
      body: JSON.stringify({ lock_token: lockToken, locked_until: new Date(now.getTime() + 5 * 60000).toISOString() }),
    });
    if (!claim.ok) { result.failed++; continue; }
    const [claimed] = await claim.json();
    if (!claimed) { result.skipped++; continue; }
    const lockedUrl = `${rowUrl}&lock_token=eq.${lockToken}&sent_at=is.null`;
    try {
      let delivery = claimed.delivery;
      const standaloneReceipt = claimed.payload.kind === 'payment-receipt';
      const correction = claimed.payload.kind === 'payment-correction' || standaloneReceipt;
      const quoteToken = claimed.payload.original_quote_token || item.quote_token;
      if (correction && !standaloneReceipt && !delivery) {
        const originalResponse = await fetchImpl(`${base}/${QUEUE}?quote_token=eq.${encodeURIComponent(quoteToken)}&select=sent_at,delivery&limit=1`, { headers });
        if (!originalResponse.ok) throw new Error('Could not verify original notification');
        const [original] = await originalResponse.json();
        if (!original?.sent_at) throw new Error('Waiting for original notification delivery');
        if (original.delivery?.subject?.includes('| $33 RECEIVED |')) {
          const suppressed = await fetchImpl(lockedUrl, { method: 'PATCH', headers: { ...headers, Prefer: 'return=representation' },
            body: JSON.stringify({ sent_at: nowIso, locked_until: null, lock_token: null, last_error: null }) });
          if (!suppressed.ok || !(await suppressed.json()).length) throw new Error('Could not suppress redundant receipt');
          result.skipped++; continue;
        }
      }
      if (!delivery) {
        const quoteResponse = await fetchImpl(`${base}/quote_emails?quote_token=eq.${encodeURIComponent(quoteToken)}&select=*&limit=1`, { headers });
        if (!quoteResponse.ok) throw new Error(`Payment status lookup failed (${quoteResponse.status})`);
        const [storedQuote] = await quoteResponse.json();
        const quote=storedQuote?await attachSmokeQuoteNumber(quoteToken,storedQuote,{env,fetchImpl}):null;
        if (!quote?.accepted_at) throw new Error('Quote acceptance could not be verified');
        if (correction && !hasReceivedBookingFee(quote)) throw new Error('Payment correction requires verified payment');
        let dataforcePayment = null;
        if(hasReceivedBookingFee(quote)){
          const paymentSync = await fetchImpl(`${base}/smoke_booking_payments?quote_token=eq.${encodeURIComponent(quoteToken)}&select=status,job_id&limit=1`,{headers});
          if(!paymentSync.ok)throw new Error('Dataforce payment status lookup failed');
          [dataforcePayment] = await paymentSync.json();
        }
        delivery = renderAcceptanceEmail(claimed.payload, quote, dataforcePayment);
        if (correction) {
          delivery.subject = delivery.subject.replace('Quote Accepted |', standaloneReceipt ? 'Payment Received |' : 'Payment Update |');
          delivery.html = (standaloneReceipt
            ? '<p style="font-family:Arial,sans-serif;color:#14532d;font-weight:bold">The customer has paid their $33 booking fee via Stripe. Do not collect the booking fee again.</p>'
            : '<p style="font-family:Arial,sans-serif;color:#14532d;font-weight:bold">Payment confirmed after the earlier acceptance notification. This replaces the earlier unpaid status. Do not collect the booking fee again.</p>') + delivery.html;
        }
        // Freeze the exact message before sending, so retries use the same
        // payload even if payment arrives later.
        const frozen = await fetchImpl(lockedUrl, {
          method: 'PATCH', headers: { ...headers, Prefer: 'return=representation' }, body: JSON.stringify({ delivery }),
        });
        if (!frozen.ok || !(await frozen.json()).length) throw new Error('Could not store email delivery');
      }
      // Internal staff notification: sent through the Hostinger mailbox (info@goldsure.com.au).
      const recipients = delivery.to.filter(address => address.toLowerCase() !== 'shanira@goldsure.com.au');
      await mail({ to: recipients, displayName: 'Goldsure Quotes', subject: delivery.subject, html: delivery.html });
      const stamped = await fetchImpl(lockedUrl, {
        method: 'PATCH', headers: { ...headers, Prefer: 'return=representation' },
        body: JSON.stringify({ sent_at: nowIso, locked_until: null, lock_token: null, last_error: null }),
      });
      if (!stamped.ok || !(await stamped.json()).length) throw new Error('Could not record email delivery');
      result.sent++;
    } catch (error) {
      result.failed++;
      console.error('[Smoke acceptance email]', error.message);
      await fetchImpl(lockedUrl, {
        method: 'PATCH', headers,
        body: JSON.stringify({ locked_until: null, lock_token: null, last_error: error.message }),
      }).catch(() => {});
    }
  }
  return result;
}


