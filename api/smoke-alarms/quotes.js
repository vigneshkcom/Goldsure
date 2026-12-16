import { findExistingSmokeQuote, duplicateQuoteMessage, quoteTrackerUrl } from '../../lib/smoke-quote-guard.js';
import acceptHandler from './accept.js';
import { syncAcceptedSmokeAlarmStage } from '../../lib/ghl-smoke-alarm-stage.js';
import { sendBookingFeeReminder } from '../../lib/smoke-booking-reminder.js';
import { adjustSmokeQuote } from '../../lib/smoke-quote-adjustment.js';
import { parseAcceptedPropertyAddress, pushStaffSmokeQuoteToDataforce, syncAcceptedSmokeQuoteToDataforce } from '../../lib/dataforce-smoke-quote.js';
import { createBookingFeeCheckout, isValidQuoteToken } from '../../lib/smoke-stripe.js';
import {attachSmokeQuoteNumber,smokeQuoteNumber} from '../../lib/smoke-quote-number.js';
import {servesOnlineBookingAddress} from '../../lib/smoke-service-area.js';
import { requiredSmokeBookingNoticeMonth } from '../../lib/smoke-booking-notice.js';

// Customer-facing quote support actions.
// POST { action: 'record-view', token } atomically records a genuine online open.

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });

  const { action, token } = req.body || {};
  if (action === 'check-customer-quote') {
    try {
      const existing = await findExistingSmokeQuote(req.body.email, req.body.phone);
      return res.status(200).json({ duplicate: Boolean(existing), quote_token: existing?.quote_token || null, error: existing ? duplicateQuoteMessage : null,
        tracker_url: existing ? quoteTrackerUrl(existing.quote_token) : null });
    } catch (error) { return res.status(503).json({ error: error.message }); }
  }
  if (action === 'retry-dataforce') return retryAcceptedDataforce(req, res);
  if (action === 'staff-push-dataforce') return pushStaffQuote(req, res);
  if (action === 'booking-policy') {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ required_booking_notice_month: requiredSmokeBookingNoticeMonth() });
  }
  if (action === 'accept-customer') return acceptCustomer(req, res);
  if (action === 'create-checkout') return createCheckout(req, res);
  if (action === 'send-booking-reminder') return sendBookingFeeReminder(req, res);
  if (action === 'quote-reference') {
    if(!isValidQuoteToken(token))return res.status(400).json({error:'Invalid quote link.'});
    const base=process.env.SUPABASE_URL,key=process.env.SUPABASE_SERVICE_ROLE_KEY||process.env.SUPABASE_ANON_KEY;
    if(!base||!key)return res.status(503).json({error:'Quote service is unavailable.'});
    try{
      const lookup=await fetch(`${base}/rest/v1/quote_emails?quote_token=eq.${encodeURIComponent(token)}&select=*&limit=1`,{headers:{apikey:key,Authorization:`Bearer ${key}`}});
      if(!lookup.ok)throw new Error('Quote lookup failed');
      const [quote]=await lookup.json();
      if(!quote)return res.status(404).json({error:'Quote not found.'});
      const numbered=await attachSmokeQuoteNumber(token,quote);
      return res.status(200).json({quote_number:smokeQuoteNumber(numbered)});
    }catch{return res.status(502).json({error:'Quote number could not be loaded.'});}
  }
  if (action !== 'record-view') return res.status(400).json({ error: 'Unknown action.' });
  if (!token) return res.status(400).json({ error: 'token is required.' });

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseKey) return res.status(503).json({ error: 'Supabase is not configured.' });

  try {
    const viewRes = await fetch(`${supabaseUrl}/rest/v1/rpc/record_smoke_quote_view`, {
      method: 'POST',
      headers: {
        apikey: supabaseKey,
        Authorization: `Bearer ${supabaseKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ p_token: token }),
    });

    if (!viewRes.ok) {
      const detail = await viewRes.text().catch(() => '');
      console.error('[Smoke quote view] update failed', viewRes.status, detail.slice(0, 300));
      return res.status(502).json({ error: 'Could not record quote view.' });
    }

    const rows = await viewRes.json().catch(() => []);
    return res.status(200).json({ success: true, ...(rows[0] || {}) });
  } catch (error) {
    console.error('[Smoke quote view] update error', error.message);
    return res.status(502).json({ error: 'Could not record quote view.' });
  }
}

// Persist quantities, price and customer acceptance together before integrations.
async function acceptCustomer(req, res) {
  const { token, alarm_qty, customer_address } = req.body || {};
  const bookingOption = req.body?.booking_option === 'pay-online' ? 'pay-online' : 'request-call';
  const address = parseAcceptedPropertyAddress(customer_address);
  if (!token || !address) return res.status(400).json({ error: 'Enter the full Queensland installation address.' });
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!base || !key) return res.status(503).json({ error: 'Quote service is unavailable.' });
  const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const url = `${base}/rest/v1/quote_emails?quote_token=eq.${encodeURIComponent(token)}`;
  try {
    const lookup = await fetch(`${url}&select=*&limit=1`, { headers });
    if (!lookup.ok) throw new Error('Quote lookup failed');
    const [original] = await lookup.json();
    if (!original) return res.status(404).json({ error: 'Quote not found.' });
    if (req.body.expected_revision != null && Number(req.body.expected_revision) !== Number(original.quote_revision || 1)) {
      return res.status(409).json({ error: 'This quote has been updated. Refresh to review the latest quote before accepting.' });
    }
    if (original.accepted_at) return res.status(200).json({ success: true, already_accepted: true, quote: original });
    const issued = Date.parse(original.sent_at || original.created_at);
    if (['expired', 'rejected'].includes(String(original.status).toLowerCase()) || !Number.isFinite(issued) || Date.now() >= issued + 21 * 86400000) {
      return res.status(409).json({ error: 'This quote is no longer available. Please contact Goldsure for an updated quote.' });
    }
    let prices;
    try { prices = adjustSmokeQuote(original, alarm_qty ?? original.alarm_qty); }
    catch (error) { return res.status(400).json({ error: error.message }); }
    const acceptedAt = new Date();
    const requiredBookingNoticeMonth = requiredSmokeBookingNoticeMonth(acceptedAt.getTime());
    if (requiredBookingNoticeMonth && req.body.booking_notice_month !== requiredBookingNoticeMonth) {
      return res.status(409).json({
        error: 'Please review the updated installation schedule before accepting your quote.',
        required_booking_notice_month: requiredBookingNoticeMonth,
      });
    }
    // Compare the fetched snapshot to prevent two tabs from changing accepted prices.
    const guard = `&quote_revision=eq.${original.quote_revision || 1}&accepted_at=is.null&alarm_qty=eq.${encodeURIComponent(original.alarm_qty)}&grand_total=eq.${encodeURIComponent(original.grand_total)}&status=eq.${encodeURIComponent(original.status)}`;
    const saved = await fetch(url + guard, {
      method: 'PATCH', headers: { ...headers, Prefer: 'return=representation' },
      body: JSON.stringify({
        ...prices, customer_address: address.formatted, accepted: true, status: 'accepted',
        accepted_at: acceptedAt.toISOString(),
        ...(requiredBookingNoticeMonth ? { booking_notice_month: requiredBookingNoticeMonth } : {}),
      }),
    });
    if (!saved.ok) throw new Error(`Acceptance save failed (${saved.status})`);
    const [quote] = await saved.json();
    if (!quote) return res.status(409).json({ error: 'This quote changed in another tab. Refresh to see the latest quote.' });
    let integration = {};
    // This is one server request; navigation no longer drops the follow-up call.
    try {
      const notifyRes = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { integration = body; return this; } };
      await acceptHandler({ method: 'POST', body: {
        ...quote, to_email: quote.customer_email,
        alarm_total: `$${Number(quote.alarm_total||0).toFixed(2)}`,
        ctrl_total: `$${Number(quote.ctrl_total||0).toFixed(2)}`,
        fee_amount: `$${Number(quote.fee_amount||0).toFixed(2)}`,
        grand_total: `$${Number(quote.grand_total_numeric??quote.grand_total).toFixed(2)}`,
        customer_address: address.formatted,
        booking_option: bookingOption,
        property_street: address.street, property_suburb: address.suburb,
        property_state: address.state, property_postcode: address.postcode,
        original_alarm_qty: original.alarm_qty,
        original_grand_total: original.grand_total_numeric ?? original.grand_total,
      } }, notifyRes);
      if (notifyRes.statusCode >= 400) console.error('[Smoke acceptance] Follow-up failed', notifyRes.statusCode);
    } catch (error) {
      console.error('[Smoke acceptance] Follow-up failed', error.message);
    }
    return res.status(200).json({ success: true, quote, dataforce_synced: integration.dataforce_synced === true });
  } catch (error) {
    console.error('[Smoke acceptance] Save failed', error.message);
    return res.status(502).json({ error: 'We could not confirm your quote. Please try again or contact Goldsure.' });
  }
}

// Starts Stripe Checkout for the $33 booking fee. Only an accepted, unpaid quote qualifies.
async function createCheckout(req, res) {
  const { token } = req.body || {};
  if (!isValidQuoteToken(token)) return res.status(400).json({ error: 'Invalid quote link.' });
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!base || !key) return res.status(503).json({ error: 'Quote service is unavailable.' });
  try {
    const lookup = await fetch(`${base}/rest/v1/quote_emails?quote_token=eq.${encodeURIComponent(token)}&select=*&limit=1`,
      { headers: { apikey: key, Authorization: `Bearer ${key}` } });
    if (!lookup.ok) throw new Error('Quote lookup failed');
    const [quote] = await lookup.json();
    if (!quote) return res.status(404).json({ error: 'Quote not found.' });
    if (!quote.accepted_at) return res.status(409).json({ error: 'Please accept your quote first.' });
    if (['rejected', 'expired', 'installed'].includes(String(quote.status || '').toLowerCase())) return res.status(409).json({ error: 'Online booking fee payment is unavailable for this quote. Please call (07) 2145 5155.' });
    if (quote.booking_fee_paid_at) return res.status(409).json({ error: 'The booking fee has already been paid.', already_paid: true });
    if(String(token).startsWith('calc-')&&!servesOnlineBookingAddress(quote.customer_address)){
      const request=await fetch(`${base}/rest/v1/smoke_calculator_bookings?quote_token=eq.${encodeURIComponent(token)}&select=email_status,sms_status&limit=1`,{headers:{apikey:key,Authorization:`Bearer ${key}`}});
      if(!request.ok)throw new Error('Booking request lookup failed');
      const [delivery]=await request.json();
      // A staff member may still send a payment request after checking an address.
      if(![delivery?.email_status,delivery?.sms_status].includes('sent'))return res.status(409).json({error:'Please contact Goldsure to confirm service availability before paying.'});
    }
    const checkout = await createBookingFeeCheckout({ quote, quoteToken: token });
    return res.status(200).json({ success: true, url: checkout.url });
  } catch (error) {
    console.error('[Smoke checkout] failed', error.message, error.stripeDetails || '');
    return res.status(502).json({ error: 'We could not start online payment. Our team will call you to take the booking fee.' });
  }
}

async function pushStaffQuote(req, res) {
  const body=req.body||{};
  const clean=value=>String(value||'').trim().replace(/\s+/g,' ');
  const address=parseAcceptedPropertyAddress(body.customer_address);
  const qty=Number(body.alarm_qty),controllers=Number(body.ctrl_qty||0);
  const name=clean(body.customer_name),phone=clean(body.customer_phone),email=clean(body.customer_email);
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(body.token||'') || !address ||
     !/^(.+\s)?\d+[A-Za-z]?(?:[-/]\d+[A-Za-z]?)?\s+.+/.test(address.street) || !/^4\d{3}$/.test(address.postcode) ||
     !name || phone.replace(/\D/g,'').length<8 || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) ||
     body.service_type!=='Installation Quote' || !['normal','concrete'].includes(body.ceiling_type) ||
     !['digital','letterbox'].includes(body.customer_type) || !Number.isInteger(qty)||qty<1||qty>100||!Number.isInteger(controllers)||controllers<0||controllers>100) {
    return res.status(400).json({error:'Enter customer details, a complete Queensland street address, and a valid installation quote.'});
  }
  const unit=body.ceiling_type==='concrete'?109:98;
  const subtotal=qty*unit+controllers*49+33;
  const discount=Number(body.offer_discount||0);
  if(!Number.isFinite(discount)||discount<0||discount>subtotal)return res.status(400).json({error:'Invalid quote discount.'});
  let quote={customer_name:name,customer_phone:phone,customer_email:email,customer_address:address.formatted,
    customer_type:body.customer_type,service_type:'Installation Quote',alarm_qty:qty,alarm_unit_price:unit,ctrl_qty:controllers,
    grand_total:Math.round((subtotal-discount)*100)/100};
  const base=process.env.SUPABASE_URL,key=process.env.SUPABASE_SERVICE_ROLE_KEY||process.env.SUPABASE_ANON_KEY;
  if(!base||!key)return res.status(503).json({error:'Quote service is unavailable.'});
  try {
    const lookup=await fetch(`${base}/rest/v1/quote_emails?quote_token=eq.${encodeURIComponent(body.token)}&select=*&limit=1`,{headers:{apikey:key,Authorization:`Bearer ${key}`}});
    if(!lookup.ok)throw new Error('Could not check the saved quote.');
    const [saved]=await lookup.json();
    if (!saved) {
      const existing = await findExistingSmokeQuote(email, phone);
      if (existing) return res.status(409).json({ error: duplicateQuoteMessage, code: 'CUSTOMER_ALREADY_HAS_QUOTE', tracker_url: quoteTrackerUrl(existing.quote_token) });
    }
    if(saved){
      if(clean(saved.customer_name)!==name || String(saved.customer_phone||'').replace(/\D/g,'')!==phone.replace(/\D/g,'') ||
        clean(saved.customer_address).replace(/,\s*Australia$/i,'').toLowerCase()!==address.formatted.toLowerCase() ||
        Number(saved.alarm_qty)!==qty || Number(saved.ctrl_qty||0)!==controllers || Number(saved.alarm_unit_price||98)!==unit ||
        Math.abs(Number(saved.grand_total)-quote.grand_total)>.005) {
        return res.status(409).json({error:'These details differ from the emailed quote. Reopen the quote window to prepare a new quote.'});
      }
      quote=saved;
    }
    const result=await pushStaffSmokeQuoteToDataforce({quoteToken:body.token,quote});
    if(!result.synced)return res.status(400).json({error:'A full installation address is required.'});
    if(!result.productsSynced)return res.status(502).json({error:`Dataforce job ${result.jobId} exists, but the product quantities were not confirmed. Please review or retry.`,job_id:result.jobId,products_synced:false});
    return res.status(200).json({success:true,job_id:result.jobId,appointment_id:result.appointmentId,products:result.products,products_synced:true,already_exists:result.reason==='already-exists'});
  } catch(error){
    console.error('[Staff smoke Dataforce push]',error.message,error.dataforceDetails?JSON.stringify(error.dataforceDetails):'');
    return res.status(502).json({error:'Could not push this quote to Dataforce. Please try again; an existing quote job will be reused.'});
  }
}

async function retryAcceptedDataforce(req, res) {
  const token = req.body?.token;
  if (!isValidQuoteToken(token)) return res.status(400).json({ error: 'Invalid quote link.' });
  try {
    // Re-read the accepted quote. Browser-supplied prices and customer details
    // are deliberately ignored; existing tracked jobs are reused on retry.
    const result = await syncAcceptedSmokeQuoteToDataforce({ quoteToken: token });
    if (!result.synced) return res.status(409).json({ error: 'A customer-accepted quote with a complete Queensland address is required.' });
    if (!result.productsSynced) return res.status(502).json({ error: 'The job exists, but its products need review. Please retry.', job_id: result.jobId });
    let ghl = {};
    try { ghl = await syncAcceptedSmokeAlarmStage({ quoteToken: token, dataforceJobId: result.jobId }); }
    catch (error) { console.error('[Smoke Dataforce retry] GHL failed', error.message); }
    return res.status(200).json({ success: true, job_id: result.jobId, products_synced: true, ghl_synced: ghl.synced === true });
  } catch (error) {
    console.error('[Smoke Dataforce retry]', error.message, error.dataforceDetails ? JSON.stringify(error.dataforceDetails) : '');
    return res.status(502).json({ error: 'Dataforce could not confirm the job. Please retry; an existing quote job will be reused.' });
  }
}

