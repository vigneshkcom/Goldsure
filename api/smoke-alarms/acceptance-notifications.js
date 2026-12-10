import {reconcileCalculatorBookings} from '../../lib/smoke-calculator-booking.js';
import { dispatchAcceptanceEmails } from '../../lib/smoke-acceptance-notifications.js';
import { reconcileSmokeBookingPayments } from '../../lib/smoke-dataforce-payment.js';
import { reconcileSmokePaymentFollowups } from '../../lib/smoke-payment-followups.js';
import {reconcileSmokeJobReferences} from '../../lib/smoke-job-reference-recovery.js';

// Version 2 dispatches five-minute notifications and verified late receipts.

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  if (!process.env.CRON_SECRET || req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  res.setHeader('Cache-Control', 'no-store');
  try {
    const paymentFollowups = await reconcileSmokePaymentFollowups().catch(error => {
      console.error('[Smoke payment follow-ups]', error.message);
      return {failed: 1};
    });
    const dataforcePayments = await reconcileSmokeBookingPayments().catch(error => {
      console.error('[Smoke payment recovery]', error.message);
      return {failed:1};
    });
    const calculatorBookings = await reconcileCalculatorBookings().catch(error => {
      console.error('[Calculator recovery]', error.message);
      return {failed: 1};
    });
    const jobReferences = await reconcileSmokeJobReferences().catch(error => {
      console.error('[Smoke job references]', error.message);
      return {failed: 1};
    });
    const result = await dispatchAcceptanceEmails();
    result.job_references = jobReferences;
    result.payment_followups = paymentFollowups;
    result.dataforce_payments = dataforcePayments;
    result.calculator_bookings = calculatorBookings;
    return res.status(result.failed ? 502 : 200).json(result);
  } catch (error) {
    console.error('[Smoke acceptance notifications]', error.message);
    return res.status(502).json({ error: 'Could not process acceptance notifications' });
  }
}

