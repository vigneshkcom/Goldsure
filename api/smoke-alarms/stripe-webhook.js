import {recordSmokeStripePayment} from '../../lib/smoke-payment-followups.js';
import {BOOKING_FEE_CENTS, isValidQuoteToken, verifyStripeSignature} from '../../lib/smoke-stripe.js';

// Stripe needs the exact raw body to verify the signature.
export const config = { api: { bodyParser: false } };

async function readRawBody(req) {
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const secret = String(process.env.STRIPE_WEBHOOK_SECRET || '').trim();
  if (!secret) return res.status(503).json({ error: 'Stripe webhook is not configured.' });

  const raw = await readRawBody(req);
  if (!verifyStripeSignature(raw, req.headers['stripe-signature'], secret)) {
    return res.status(400).json({ error: 'Invalid signature.' });
  }

  let event;
  try { event = JSON.parse(raw); } catch { return res.status(400).json({ error: 'Invalid payload.' }); }

  // Only a completed, paid booking-fee checkout matters. Everything else is acknowledged.
  const session = event?.data?.object;
  const paidEvent = ['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event?.type);
  if (!paidEvent || session?.payment_status !== 'paid' || session?.metadata?.purpose !== 'smoke-booking-fee') {
    return res.status(200).json({ received: true, ignored: true });
  }
  const token = session.metadata?.quote_token || session.client_reference_id;
  if (!session.id || !isValidQuoteToken(token) || session.amount_total !== BOOKING_FEE_CENTS || String(session.currency).toLowerCase() !== 'aud') {
    console.error('[Smoke Stripe] Unexpected paid session', session?.id, session?.amount_total);
    return res.status(200).json({ received: true, ignored: true });
  }

  try {
    const createdAt = Number(event.created) * 1000;
    await recordSmokeStripePayment({quoteToken: token, session,
      paidAt: Number.isFinite(createdAt) && createdAt > 0 ? new Date(createdAt).toISOString() : new Date().toISOString()});
    return res.status(200).json({received: true, followups_queued: true});
  } catch (error) {
    console.error('[Smoke Stripe] Payment persistence failed', session.id, error.message);
    return res.status(500).json({error: 'Could not durably record payment; retry required.'});
  }
}



