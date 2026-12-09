import { parseAcceptedPropertyAddress, splitDataforceStreet } from '../../lib/dataforce-smoke-quote.js';
import { reserveSmokeStaffQuote, quoteClaimError, markSmokeQuoteDelivery, loadSmokeQuoteForUpdate, quoteTrackerUrl } from '../../lib/smoke-quote-guard.js';
import { sendHostingerMail } from '../../lib/hostinger-mail.js';
import { sendResendMail } from '../../lib/resend-mail.js';
import { SMSGATE_API } from '../../lib/sms-gate.js';
import { findOrCreateGhlContact } from '../../lib/ghl-contact.js';
import { syncSentSmokeAlarmStage } from '../../lib/ghl-smoke-alarm-stage.js';
import {smokeQuoteNumber} from '../../lib/smoke-quote-number.js';
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  req.body = req.body || {};
  const updateToken = req.body.update_quote_token || null;
  const sourceToken = req.body.source_quote_token || null;
  if (sourceToken && updateToken) return res.status(400).json({ error: 'Choose either an existing quote update or another property.' });
  if (sourceToken) {
    try {
      const source = await loadSmokeQuoteForUpdate(sourceToken);
      if (!source) return res.status(404).json({ error: 'The original quote was not found. Refresh Quote Tracker.' });
      const address = parseAcceptedPropertyAddress(req.body.customer_address);
      if (!address || !/^4\d{3}$/.test(address.postcode) || !splitDataforceStreet(address.street).streetNo) {
        return res.status(400).json({ error: 'Choose the complete Queensland address for the other property from Google suggestions.' });
      }
      req.body = { ...req.body, quote_token: undefined,
        customer_name: source.customer_name, customer_phone: source.customer_phone,
        to_email: source.customer_email, customer_type: source.customer_type,
        service_type: source.service_type, customer_address: address.formatted };
    } catch (error) { return res.status(503).json({ error: error.message }); }
  }
  if (updateToken) {
    try {
      const saved = await loadSmokeQuoteForUpdate(updateToken);
      if (!saved) return res.status(404).json({ error: 'Quote not found.' });
      // Cached clients may omit these fields; explicit edits are validated and
      // atomically checked for collisions before saving or delivering anything.
      req.body = { ...req.body, quote_token: updateToken,
        customer_name: String(req.body.customer_name ?? saved.customer_name ?? '').trim(),
        customer_phone: String(req.body.customer_phone ?? saved.customer_phone ?? '').trim(),
        customer_address: String(req.body.customer_address ?? saved.customer_address ?? '').trim(),
        customer_type: saved.customer_type,
        to_email: String(req.body.to_email ?? saved.customer_email ?? '').trim().toLowerCase(),
        service_type: saved.service_type };
      const cleanAddress = value => String(value || '').trim().replace(/,\s*Australia$/i, '').replace(/\s+/g, ' ');
      if (req.body.customer_address && cleanAddress(req.body.customer_address) !== cleanAddress(saved.customer_address)) {
        const address = parseAcceptedPropertyAddress(req.body.customer_address);
        if (!address || !/^4\d{3}$/.test(address.postcode) || !/\d/.test(address.street)) {
          return res.status(400).json({ error: 'Choose a complete Queensland property address, including the street number, from Google suggestions.' });
        }
        req.body.customer_address = address.formatted;
      }
    } catch (error) { return res.status(503).json({ error: error.message }); }
  }

  const {
    quote_token,
    customer_name,
    customer_phone,
    customer_type,
    ghl_contact_id,
    to_email,
    customer_address,
    agent_name,
    service_type,
    ceiling_type,
    alarm_qty,
    alarm_total,
    ctrl_qty,
    ctrl_total,
    fee_label,
    fee_amount,
    grand_total,
    pre_discount_total,
    offer_code,
    offer_applied,
    offer_discount,
    send_sms = true,
    payment_note,
  } = req.body;

  if (!customer_name || !to_email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to_email) || String(customer_phone||'').replace(/\D/g,'').length < 8) {
    return res.status(400).json({ error: 'Missing or invalid required fields.' });
  }

  const parseMoney = (value) => Number(String(value ?? '0').replace(/[^0-9.-]/g, '')) || 0;
  const money = (value) => new Intl.NumberFormat('en-AU', {
    style: 'currency', currency: 'AUD', minimumFractionDigits: 2,
  }).format(Number(value) || 0);
  // The quote_emails table predates the "Direct Call" UI label and its
  // customer_type constraint stores that lead type as "letterbox". Normalize
  // both the current form value and older cached clients before inserting.
  const normalizedCustomerType = ['direct', 'direct_call', 'letterbox'].includes(
    String(customer_type || '').toLowerCase()
  ) ? 'letterbox' : 'digital';

  // Discount applied by the agent in the quote tool (Booking Fees / Controller /
  // Regular). Trust the amount the tool sends; it is capped below so it can never
  // exceed the pre-discount total. offer_code carries the label to show.
  const offerLabel = offer_code || 'Discount';
  const offerDiscountNumeric = Math.max(0, parseMoney(offer_discount));

  // ── Controller state ──
  // The Smoke Alarm Controller is an optional add-on. It should only appear
  // as a line item on the quote when the agent actually selected it.
  // When no controller is selected on an installation quote, we instead
  // upsell it as a low-cost add-on the customer can request on the day.
  const alarmQtyNumeric = Math.max(0, parseInt(alarm_qty, 10) || 0);
  const controllerQtyNumeric = Math.max(0, parseInt(ctrl_qty, 10) || 0);
  const hasController = controllerQtyNumeric > 0;
  if (!['Installation Quote', 'Inspection Quote'].includes(service_type)) {
    return res.status(400).json({ error: 'Select a valid smoke alarm service type.' });
  }
  const isInstall     = service_type === 'Installation Quote';
  const normalizedCeilingType = String(ceiling_type || '').trim().toLowerCase();
  if (isInstall && !['normal', 'concrete'].includes(normalizedCeilingType)) {
    return res.status(400).json({ error: 'Select whether the property has a normal or concrete ceiling.' });
  }
  if (isInstall && alarmQtyNumeric < 1) {
    return res.status(400).json({ error: 'Enter at least one smoke alarm before sending the quote.' });
  }
  const hasConcreteCeiling = isInstall && normalizedCeilingType === 'concrete';
  const alarmBaseNumeric = alarmQtyNumeric * 98;
  const ceilingTotalNumeric = hasConcreteCeiling ? alarmQtyNumeric * 11 : 0;
  const controllerTotalNumeric = controllerQtyNumeric * 49;
  const calculatedPreDiscount = isInstall
    ? alarmBaseNumeric + ceilingTotalNumeric + controllerTotalNumeric + 33
    : (service_type === 'Inspection Quote' ? 131 : parseMoney(pre_discount_total || grand_total));
  const preDiscountNumeric = calculatedPreDiscount;
  const offerApplied = offer_applied === true && offerDiscountNumeric > 0;
  const discountNumeric = offerApplied ? Math.min(offerDiscountNumeric, preDiscountNumeric) : 0;
  const finalTotalNumeric = Math.max(0, preDiscountNumeric - discountNumeric);
  const quotedGrandTotal = money(finalTotalNumeric);
  const quotedAlarmTotal = money(alarmBaseNumeric);
  const quotedCeilingTotal = money(ceilingTotalNumeric);
  const quotedControllerTotal = money(controllerTotalNumeric);
  const quotedPaymentNote = isInstall
    ? `$33.00 booking fee is payable today to secure your electrician. The remaining balance of ${money(Math.max(0, finalTotalNumeric - 33))} is payable on the day of installation.`
    : `The ${quotedGrandTotal} inspection fee is payable upfront to secure your booking. If alarms are non-compliant and you choose to upgrade with us, the inspection fee is fully waived — you only pay the $33 booking fee plus required alarms.`;

  // ── Build Accept Quote URL using token ──
  const baseUrl   = (process.env.SITE_URL || 'https://portal.goldsure.com.au').replace(/\/$/, '');
  const token     = quote_token || crypto.randomUUID();
  const acceptUrl = `${baseUrl}/accept-quote.html?token=${token}`;
  const quoteUrl  = `${baseUrl}/smoke-alarms/quote.html?token=${encodeURIComponent(token)}`;


  let savedQuote;
  try {
    const claimed = await reserveSmokeStaffQuote({
      quote_token: token, ...(sourceToken ? { source_quote_token: sourceToken } : {}), customer_name, customer_email: to_email, customer_phone,
      customer_address: customer_address || null, customer_type: normalizedCustomerType,
      agent_name: agent_name || null, service_type, alarm_qty: alarmQtyNumeric,
      alarm_total: isInstall ? alarmBaseNumeric + ceilingTotalNumeric : null,
      alarm_unit_price: hasConcreteCeiling ? 109 : 98, ctrl_qty: controllerQtyNumeric,
      ctrl_total: controllerTotalNumeric, fee_label, fee_amount: isInstall ? 33 : 131,
      grand_total: String(finalTotalNumeric), grand_total_numeric: finalTotalNumeric,
    }, { updateToken, expectedRevision: req.body.expected_revision ?? null });
    if (!claimed.ok) return res.status(409).json(quoteClaimError(claimed));
    savedQuote = claimed.quote;
    if (!savedQuote?.quote_token) throw new Error('The quote was not saved.');
  } catch (error) {
    console.error('[Smoke quote] Save/check failed', error.message);
    return res.status(503).json({ error: error.message });
  }

  // ── Phone display in email ──
  const quoteNumber = smokeQuoteNumber(savedQuote);
  const phoneDisplay = customer_phone
    ? `<br><span style="font-size:12px;color:#888888;font-family:Arial,Helvetica,sans-serif;">📞 ${customer_phone}</span>`
    : '';

  const html = `<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Goldsure Quote</title>
</head>
<body style="margin:0;padding:0;background-color:#ebebeb;">
<table width="100%" border="0" cellpadding="0" cellspacing="0" bgcolor="#ebebeb">
  <tr><td align="center" style="padding:20px 16px;">
    <table width="600" border="0" cellpadding="0" cellspacing="0" style="background:#ffffff;overflow:hidden;">
      <tr><td bgcolor="#000000" align="center" style="padding:20px 32px 5px;">
        <img src="https://portal.goldsure.com.au/assets/goldsure-inverted-logo.jpg" alt="Goldsure" width="180" style="display:block;width:180px;height:auto;margin:0 auto;" />
      </td></tr>
      <tr><td bgcolor="#000000" align="center" style="padding:0 32px 16px;">
        <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:9px;font-weight:bold;letter-spacing:4px;text-transform:uppercase;color:#b08d2e;">Smoke Alarm Quote</p>
      </td></tr>
      <tr><td bgcolor="#b08d2e" style="height:2px;font-size:1px;line-height:1px;">&nbsp;</td></tr>
      <tr><td style="padding:24px 30px;background:#ffffff;">
        <p style="margin:0 0 4px;font-family:Arial,Helvetica,sans-serif;font-size:24px;font-weight:700;color:#000000;">Hi ${customer_name},</p>
        <p style="margin:6px 0 12px;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:bold;color:#333333;">Quote number: ${quoteNumber}</p>
        ${(customer_phone || customer_address) ? `<p style="margin:0 0 16px;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#888888;line-height:1.6;">${customer_phone ? customer_phone : ''}${customer_phone && customer_address ? '<br>' : ''}${customer_address ? customer_address : ''}</p>` : ''}
        <p style="margin:0 0 20px;font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#444444;line-height:1.6;">Thank you for choosing Goldsure. As discussed, please find your personalised smoke alarm quote below. Our licensed electrician will confirm the exact alarm placement on the day of installation to ensure full compliance with Queensland legislation.</p>
        <table width="100%" border="0" cellpadding="0" cellspacing="0" style="margin-bottom:18px;border:1px solid #e0e0e0;">
          <tr bgcolor="#000000">
            <td style="padding:8px 12px;font-family:Arial,Helvetica,sans-serif;font-size:9px;font-weight:bold;text-transform:uppercase;letter-spacing:2px;color:#b08d2e;">Description</td>
            <td style="padding:8px 12px;font-family:Arial,Helvetica,sans-serif;font-size:9px;font-weight:bold;text-transform:uppercase;letter-spacing:2px;color:#b08d2e;text-align:center;">Qty</td>
            <td style="padding:8px 12px;font-family:Arial,Helvetica,sans-serif;font-size:9px;font-weight:bold;text-transform:uppercase;letter-spacing:2px;color:#b08d2e;text-align:right;">Unit</td>
            <td style="padding:8px 12px;font-family:Arial,Helvetica,sans-serif;font-size:9px;font-weight:bold;text-transform:uppercase;letter-spacing:2px;color:#b08d2e;text-align:right;">Total</td>
          </tr>
          <tr bgcolor="#ffffff">
            <td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#111111;border-top:1px solid #f0f0f0;"><span style="font-family:Arial,Helvetica,sans-serif;">Raptor Smoke Alarms</span><br><span style="font-size:11px;color:#888888;">Photoelectric &middot; Interconnected &middot; Hardwired replaced with hardwired</span></td>
            <td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#111111;text-align:center;border-top:1px solid #f0f0f0;">${alarmQtyNumeric}</td>
            <td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#111111;text-align:right;border-top:1px solid #f0f0f0;">$98.00</td>
            <td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;font-weight:700;color:#000000;text-align:right;border-top:1px solid #f0f0f0;">${quotedAlarmTotal}</td>
          </tr>
          ${hasConcreteCeiling ? `<tr bgcolor="#f9f9f9">
            <td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#111111;border-top:1px solid #f0f0f0;"><span style="font-family:Arial,Helvetica,sans-serif;">Concrete Ceiling Installation</span><br><span style="font-size:11px;color:#888888;">Additional installation work per smoke alarm</span></td>
            <td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#111111;text-align:center;border-top:1px solid #f0f0f0;">${alarmQtyNumeric}</td>
            <td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#111111;text-align:right;border-top:1px solid #f0f0f0;">$11.00</td>
            <td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;font-weight:700;color:#000000;text-align:right;border-top:1px solid #f0f0f0;">${quotedCeilingTotal}</td>
          </tr>` : ''}
          ${hasController ? `<tr bgcolor="#f9f9f9">
            <td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#111111;border-top:1px solid #f0f0f0;"><span style="font-family:Arial,Helvetica,sans-serif;">Smoke Alarm Controller</span><br><span style="font-size:11px;color:#888888;">Remote control &amp; status display</span></td>
            <td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#111111;text-align:center;border-top:1px solid #f0f0f0;">${controllerQtyNumeric}</td>
            <td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#111111;text-align:right;border-top:1px solid #f0f0f0;">$49.00</td>
            <td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;font-weight:700;color:#000000;text-align:right;border-top:1px solid #f0f0f0;">${quotedControllerTotal}</td>
          </tr>` : ''}
          ${isInstall ? `<tr bgcolor="#ffffff"><td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#111111;border-top:1px solid #f0f0f0;">Compliance Certificate<br><span style="font-size:11px;color:#888888;">Included at no additional cost</span></td><td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;text-align:center;border-top:1px solid #f0f0f0;">1</td><td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;text-align:right;border-top:1px solid #f0f0f0;">$0.00</td><td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;text-align:right;border-top:1px solid #f0f0f0;">$0.00</td></tr><tr bgcolor="#ffffff"><td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#111111;border-top:1px solid #f0f0f0;">10-Year Manufacturer’s Warranty<br><span style="font-size:11px;color:#888888;">Included with your new smoke alarms</span></td><td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;text-align:center;border-top:1px solid #f0f0f0;">1</td><td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;text-align:right;border-top:1px solid #f0f0f0;">$0.00</td><td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;text-align:right;border-top:1px solid #f0f0f0;">$0.00</td></tr>` : ''}
          <tr bgcolor="#ffffff">
            <td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#111111;border-top:1px solid #f0f0f0;"><span style="font-family:Arial,Helvetica,sans-serif;">${fee_label}</span><br><span style="font-size:11px;color:#888888;">${fee_amount} payable upfront to secure your booking</span></td>
            <td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#111111;text-align:center;border-top:1px solid #f0f0f0;">1</td>
            <td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#111111;text-align:right;border-top:1px solid #f0f0f0;">${fee_amount}</td>
            <td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;font-weight:700;color:#000000;text-align:right;border-top:1px solid #f0f0f0;">${fee_amount}</td>
          </tr>
          ${offerApplied ? `<tr bgcolor="#faf6ec">
            <td colspan="3" style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;font-weight:700;color:#7a6020;border-top:1px solid #e8d28a;">${offerLabel} <span style="font-size:11px;font-weight:400;">(Incl. GST)</span></td>
            <td style="padding:10px 12px;font-family:Arial,Helvetica,sans-serif;font-size:13px;font-weight:700;color:#1f7d52;text-align:right;border-top:1px solid #e8d28a;">&minus;${money(discountNumeric)}</td>
          </tr>` : ''}
          <tr bgcolor="#000000">
            <td colspan="3" style="padding:12px 12px;font-family:Arial,Helvetica,sans-serif;font-size:10px;color:#ffffff;text-transform:uppercase;letter-spacing:2px;">Grand Total (Incl. GST)</td>
            <td style="padding:12px 12px;font-family:Arial,Helvetica,sans-serif;font-size:20px;color:#b08d2e;text-align:right;">${quotedGrandTotal}</td>
          </tr>
        </table>
        ${(isInstall && !hasController) ? `<table width="100%" border="0" cellpadding="0" cellspacing="0" style="margin-bottom:18px;background:#faf6ec;border:1px dashed #b08d2e;">
          <tr><td style="padding:12px 14px;">
            <p style="margin:0 0 3px;font-family:Arial,Helvetica,sans-serif;font-size:9px;text-transform:uppercase;letter-spacing:2px;color:#b08d2e;">Optional Add-On &mdash; Smoke Alarm Controller</p>
            <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#333333;line-height:1.5;">Want to silence a nuisance alarm or check your alarms at the touch of a button? Ask our electrician about adding a Smoke Alarm Controller when he is on site &mdash; just <strong style="color:#000000;">$49</strong> extra, no need to arrange it in advance.</p>
          </td></tr>
        </table>` : ''}
        <table width="100%" border="0" cellpadding="0" cellspacing="0" style="margin-bottom:18px;background:#faf6ec;border-left:3px solid #b08d2e;">
          <tr><td style="padding:10px 14px;">
            <p style="margin:0 0 3px;font-family:Arial,Helvetica,sans-serif;font-size:9px;text-transform:uppercase;letter-spacing:2px;color:#b08d2e;">Payment Structure</p>
            <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#333333;line-height:1.5;">${quotedPaymentNote}</p>
          </td></tr>
        </table>
        <table width="100%" border="0" cellpadding="0" cellspacing="0" style="margin-bottom:24px;background:#111111;border-radius:10px;">
          <tr><td style="padding:20px 22px;text-align:center;">
            <p style="margin:0 0 6px;font-family:Arial,Helvetica,sans-serif;font-size:9px;font-weight:bold;letter-spacing:2px;text-transform:uppercase;color:#b08d2e;">This quote is valid for 21 days</p>
            <p style="margin:0 0 20px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#ffffff;line-height:1.5;">Ready to proceed? Click below and we'll be in touch to confirm your booking.</p>
            <a href="${acceptUrl}" style="display:inline-block;background:#b08d2e;color:#111111;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:700;text-decoration:none;padding:14px 24px;border-radius:8px;">Accept This Quote</a>
          </td></tr>
        </table>
        <table width="100%" border="0" cellpadding="0" cellspacing="0" style="margin-bottom:18px;">
          <tr><td bgcolor="#000000" style="padding:8px 14px;"><p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:9px;letter-spacing:2.5px;text-transform:uppercase;color:#b08d2e;">Queensland Legislation &mdash; Effective 01/01/2027</p></td></tr>
          <tr><td style="padding:10px 12px;border:1px solid #e0e0e0;border-top:none;">
            <table width="100%" border="0" cellpadding="0" cellspacing="0">
              <tr>
                <td width="50%" valign="top" style="padding:3px 8px 3px 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#333333;">&#10003;&nbsp; Photoelectric &amp; Interconnected</td>
                <td width="50%" valign="top" style="padding:3px 0 3px 8px;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#333333;">&#10003;&nbsp; In each bedroom &amp; connecting hallway</td>
              </tr>
              <tr>
                <td width="50%" valign="top" style="padding:3px 8px 3px 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#333333;">&#10003;&nbsp; Installed on each level</td>
                <td width="50%" valign="top" style="padding:3px 0 3px 8px;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#333333;">&#10003;&nbsp; 10-year sealed lithium backup battery</td>
              </tr>
              <tr>
                <td width="50%" valign="top" style="padding:3px 8px 3px 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#333333;">&#10003;&nbsp; Compliant AS 3786-2014 / AS 3786-2023</td>
                <td width="50%" valign="top" style="padding:3px 0 3px 8px;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#333333;">&#10003;&nbsp; Hard-wired replaced with hard-wired</td>
              </tr>
              <tr>
                <td width="50%" valign="top" style="padding:3px 8px 3px 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#333333;">&#10003;&nbsp; Less than 10 years old</td>
                <td width="50%" valign="top" style="padding:3px 0 3px 8px;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#333333;">&#10003;&nbsp; 10-Year Warranty included</td>
              </tr>
            </table>
          </td></tr>
        </table>
        <table width="100%" border="0" cellpadding="0" cellspacing="0" style="margin-bottom:18px;border-top:2px solid #b08d2e;">
          <tr><td style="padding-top:14px;">
            <p style="margin:0 0 2px;font-family:Arial,Helvetica,sans-serif;font-size:9px;letter-spacing:3px;text-transform:uppercase;color:#b08d2e;">Raptor Alarms</p>
            <p style="margin:0 0 5px;font-family:Arial,Helvetica,sans-serif;font-size:20px;color:#000000;line-height:1.2;">The Raptor Smoke Alarm</p>
            <p style="margin:0 0 15px;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#666666;line-height:1.5;">Purpose-built for Australian Standards and approved for Queensland's fire safety regulatory requirements.</p>
            <table width="100%" border="0" cellpadding="0" cellspacing="0" style="margin-bottom:15px;">
              <tr>
                <td width="48%" align="center"><img src="https://portal.goldsure.com.au/assets/Raptor%20Smoke%20Alarm%201.png" alt="Raptor Front View" width="160" style="display:block;width:160px;height:auto;margin:0 auto;" /><p style="font-family:Arial,Helvetica,sans-serif;font-size:10px;color:#999999;margin:4px 0 0;font-style:italic;text-align:center;">Front View</p></td>
                <td width="4%"></td>
                <td width="48%" align="center"><img src="https://portal.goldsure.com.au/assets/Raptor%20Alarm%202.png" alt="Raptor Installed View" width="160" style="display:block;width:160px;height:auto;margin:0 auto;" /><p style="font-family:Arial,Helvetica,sans-serif;font-size:10px;color:#999999;margin:4px 0 0;font-style:italic;text-align:center;">Installed View</p></td>
              </tr>
            </table>
            <table width="100%" border="0" cellpadding="0" cellspacing="0" style="border:1px solid #e0e0e0;">
              <tr><td colspan="2" bgcolor="#000000" style="padding:8px 12px;"><p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:9px;letter-spacing:2px;text-transform:uppercase;color:#b08d2e;">Key Features</p></td></tr>
              <tr>
                <td width="50%" valign="top" bgcolor="#ffffff" style="padding:10px 12px;border-right:1px solid #eeeeee;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 2px;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#b08d2e;">&#10003; Photoelectric Sensing</p><p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#666666;line-height:1.4;">Reduces nuisance alarms from cooking while ensuring reliable early detection.</p></td>
                <td width="50%" valign="top" bgcolor="#ffffff" style="padding:10px 12px;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 2px;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#b08d2e;">&#10003; RF Wireless Interconnect</p><p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#666666;line-height:1.4;">When one alarm sounds, all connected alarms sound. Up to 40 units per network.</p></td>
              </tr>
              <tr>
                <td width="50%" valign="top" bgcolor="#f9f9f9" style="padding:10px 12px;border-right:1px solid #eeeeee;"><p style="margin:0 0 2px;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#b08d2e;">&#10003; Alarm Memory</p><p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#666666;line-height:1.4;">Visual indication of prior activations and end-of-life warning for easy management.</p></td>
                <td width="50%" valign="top" bgcolor="#f9f9f9" style="padding:10px 12px;"><p style="margin:0 0 2px;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#b08d2e;">&#10003; 10-Year Warranty</p><p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#666666;line-height:1.4;">Backed by a full 10-year manufacturer warranty for complete peace of mind.</p></td>
              </tr>
              <tr><td colspan="2" bgcolor="#000000" align="center" style="padding:8px 12px;"><p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#ffffff;">Certified to <strong style="color:#b08d2e;">AS3786 2023</strong> &nbsp;|&nbsp; Approved for All Australian States</p></td></tr>
            </table>
            <p style="margin:10px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;text-align:center;"><a href="https://workdrive.zohopublic.com.au/external/77cc4e8b9e29aef78d17e9bde90d3e9718972cbe212a0bc0446effb7292cf0e6" style="color:#b08d2e;text-decoration:none;font-family:Arial,Helvetica,sans-serif;">View the Raptor Smoke Alarm Datasheet &rarr;</a></p>
          </td></tr>
        </table>
        <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:10px;color:#aaaaaa;font-style:italic;line-height:1.5;border-top:1px solid #eeeeee;padding-top:12px;">* This quote is an estimate based on property details provided. On-site assessment by a licensed electrician is required for final compliance certification.</p>
        <table width="100%" border="0" cellpadding="0" cellspacing="0" style="margin-top:24px;border-top:1px solid #e0e0e0;">
          <tr>
            <td valign="middle" style="padding:14px 16px 14px 0;width:130px;">
              <img src="https://portal.goldsure.com.au/assets/goldsure-logo.jpg" alt="Goldsure" width="110" style="display:block;width:110px;height:auto;">
            </td>
            <td valign="middle" style="padding:14px 0 14px 16px;border-left:2px solid #b08d2e;">
              <p style="margin:0 0 2px;font-family:Arial,Helvetica,sans-serif;font-size:16px;font-weight:700;color:#000000;">${agent_name}</p>
              <p style="margin:0 0 8px;font-family:Arial,Helvetica,sans-serif;font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#b08d2e;">Goldsure Pty Ltd</p>
              <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#555555;line-height:1.6;">p: 07 2145 5155<br>e: <a href="mailto:info@goldsure.com.au" style="color:#b08d2e;text-decoration:none;font-weight:bold;">info@goldsure.com.au</a><br>w: <a href="https://www.goldsure.com.au" style="color:#b08d2e;text-decoration:none;font-weight:bold;">www.goldsure.com.au</a></p>
            </td>
          </tr>
        </table>
      </td></tr>
      <tr><td bgcolor="#000000" align="center" style="padding:15px 20px;">
        <p style="margin:0 0 3px;font-family:Arial,Helvetica,sans-serif;font-size:10px;letter-spacing:2px;text-transform:uppercase;color:#b08d2e;">Goldsure Pty Ltd</p>
        <p style="margin:0 0 4px;font-family:Arial,Helvetica,sans-serif;font-size:10px;color:#888888;line-height:1.5;">ABN: 66 683 305 106</p>
        <p style="margin:0 0 8px;font-family:Arial,Helvetica,sans-serif;font-size:10px;color:#888888;line-height:1.5;">Queensland, Australia</p>
        <p style="margin:0;font-family:Arial,Helvetica,sans-serif;font-size:9px;color:#555555;line-height:1.4;">CONFIDENTIAL: This email and any attachments are intended solely for the named recipient. Unauthorised use is prohibited.</p>
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;

  // ════════════════════════════════════════════════════════════
  // SEND EMAIL — Hostinger Mail API (from info@goldsure.com.au), with the
  // Raptor datasheet attached. Falls back to Resend if Hostinger fails so a
  // provider hiccup can never lose a customer's quote.
  // ════════════════════════════════════════════════════════════
  const emailSubject = (updateToken ? 'Your Updated Smoke Alarm Quote ' : 'Your Smoke Alarm Quote ') + quoteNumber + ' | Goldsure';
  // BCC the sending agent (firstname@goldsure.com.au) and vignesh@. Deduped, and
  // the agent is skipped if the name is missing or notifications are disabled.
  const agentFirst = String(agent_name || '').trim().split(/\s+/)[0].toLowerCase().replace(/[^a-z0-9]/g, '');
  const bccList = [...new Set([
    ...(agentFirst && agentFirst !== 'shanira' ? [`${agentFirst}@goldsure.com.au`] : []),
    'vignesh@goldsure.com.au',
  ])];

  // Fetch the datasheet and base64-encode it for attachment. Best-effort — a
  // missing/slow datasheet must never block the customer's quote email.
  let attachments;
  try {
    const dsUrl = 'https://portal.goldsure.com.au/assets/smoke-alarms/raptor-smoke-alarm-datasheet.pdf';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    let dsRes;
    try { dsRes = await fetch(dsUrl, { signal: ctrl.signal }); }
    finally { clearTimeout(timer); }
    if (dsRes && dsRes.ok) {
      const b64 = Buffer.from(await dsRes.arrayBuffer()).toString('base64');
      attachments = [{ filename: 'Raptor Smoke Alarm Data Sheet.pdf', content: b64, contentType: 'application/pdf' }];
    } else {
      console.warn('[SmokeQuote] datasheet fetch failed:', dsRes && dsRes.status);
    }
  } catch (e) {
    console.warn('[SmokeQuote] datasheet fetch error:', e.message);
  }

  let emailSuccess = false;

  // 1) Primary: Hostinger Mail API
  try {
    await sendHostingerMail({
      to: [to_email],
      bcc: bccList,
      displayName: 'Goldsure Pty Ltd',
      subject: emailSubject,
      html,
      ...(attachments ? { attachments } : {}),
    });
    emailSuccess = true;
  } catch (hostErr) {
    console.error('[Hostinger] smoke quote send failed, falling back to Resend:', hostErr.message);
  }

  // 2) Fallback: Resend (base64 attachment content is the same shape it wants)
  if (!emailSuccess) {
    try {
      await sendResendMail({
        from: 'Goldsure Pty Ltd <info@goldsure.com.au>',
        to: [to_email],
        bcc: bccList,
        subject: emailSubject,
        html,
        ...(attachments ? { attachments } : {}),
      });
      emailSuccess = true;
    } catch (err) {
      console.error('[Resend] Send failed:', err.message);
      await markSmokeQuoteDelivery(token, savedQuote.quote_revision, 'failed').catch(() => {});
      return res.status(502).json({ error: 'The quote was saved but email delivery failed. Open Quote Tracker to retry the existing quote.', tracker_url: quoteTrackerUrl(token) });
    }
  }

  // ════════════════════════════════════════════════════════════
  // SEND CONFIRMATION SMS via SMS Gate — best-effort, non-fatal
  //
  // Once the quote email is out, text the customer so they know to look
  // for it (and can flag a wrong/mistyped email address before it's lost
  // to spam). Sent through the same SMS Gate gateway the SMS portal uses
  // and logged to sms_messages so it appears in the customer's chat thread
  // and picks up delivery tracking. Any failure here must NOT fail the
  // request — the email has already been sent successfully.
  // ════════════════════════════════════════════════════════════
  let smsSent = false;
  if (emailSuccess && send_sms !== false && customer_phone) {
    try {
      // Normalise AU mobile/landline formats to E.164 so any reply threads
      // with this send in the SMS portal (mirrors the SMS handler).
      const normalizeAuPhone = (raw) => {
        let s = String(raw || '').replace(/[\s\-().]/g, '');
        if (!s) return s;
        if (s[0] === '+') return s;                          // already E.164
        if (s.startsWith('0061')) s = s.slice(2);            // 0061… → 61…
        if (/^61\d{9}$/.test(s)) return '+' + s;             // 61451898761 → +61…
        if (/^0\d{9}$/.test(s)) return '+61' + s.slice(1);   // 0451898761 → +61…
        if (/^4\d{8}$/.test(s)) return '+61' + s;            // 451898761 → +61…
        return s;
      };
      const smsPhone = normalizeAuPhone(customer_phone);

      // Respect SPAM Act opt-out: if this number replied STOP, skip the SMS.
      let optedOut = false;
      try {
        const optRes = await fetch(
          `${process.env.SUPABASE_URL}/rest/v1/sms_messages?phone_number=eq.${encodeURIComponent(smsPhone)}&status=in.(optout,optin)&order=created_at.desc&limit=1&select=status`,
          { headers: { apikey: process.env.SUPABASE_ANON_KEY, Authorization: `Bearer ${process.env.SUPABASE_ANON_KEY}` } }
        );
        const optRows = await optRes.json();
        optedOut = Array.isArray(optRows) && optRows[0] && optRows[0].status === 'optout';
      } catch (_) { /* if the check fails, still send the transactional confirmation */ }

      const smsUser = process.env.SMSGATE_USERNAME;
      const smsPass = process.env.SMSGATE_PASSWORD;

      if (optedOut) {
        console.log('[QuoteSMS] skipped — number opted out:', smsPhone);
      } else if (!smsUser || !smsPass) {
        console.log('[QuoteSMS] skipped — SMSGATE credentials not configured');
      } else {
        const agentFirst = (agent_name || 'Goldsure').trim().split(/\s+/)[0] || 'Goldsure';
        const customerFirst = (customer_name || 'there').trim().split(/\s+/)[0] || 'there';
        // Mention the alarm count on installation quotes (an inspection quote
        // has no alarm line items, so quoting a count there would mislead).
        const alarmCount = alarmQtyNumeric;
        const quoteSummary = (isInstall && alarmCount > 0)
          ? `Your quote for ${alarmCount} interconnected smoke alarm${alarmCount === 1 ? '' : 's'} (${quotedGrandTotal} total)`
          : `Your smoke alarm quote (${quotedGrandTotal} total)`;
        const smsText =
          `Hi ${customerFirst}, this is ${agentFirst} from Goldsure Pty Ltd.\n\n` +
          `${quoteSummary} is ready.\n\n` +
          `View and accept your quote online: ${quoteUrl}\n\n` +
          `We have also emailed a copy to ${to_email}.\n\n` +
          `If you have any questions, reply here or call us on 07 2145 5155. Thanks!`;

        const smsCreds = Buffer.from(`${smsUser}:${smsPass}`).toString('base64');
        const smsRes = await fetch(`${SMSGATE_API}/messages`, {
          method: 'POST',
          headers: { Authorization: `Basic ${smsCreds}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phoneNumbers: [smsPhone],
            textMessage: { text: smsText },
            ...(process.env.SMSGATE_DEVICE_ID ? { deviceId: process.env.SMSGATE_DEVICE_ID } : {}),
          }),
        });

        if (smsRes.ok) {
          smsSent = true;
          const smsData = await smsRes.json().catch(() => ({}));
          // Log to sms_messages so it shows in the customer's chat thread
          // and gets delivery tracking (best-effort — never fail on this).
          try {
            await fetch(`${process.env.SUPABASE_URL}/rest/v1/sms_messages`, {
              method: 'POST',
              headers: {
                apikey:          process.env.SUPABASE_ANON_KEY,
                Authorization:   `Bearer ${process.env.SUPABASE_ANON_KEY}`,
                'Content-Type':  'application/json',
                Prefer:          'return=minimal',
              },
              body: JSON.stringify({
                phone_number: smsPhone,
                message:      smsText,
                direction:    'outbound',
                status:       'sent',
                sms_gate_id:  smsData.id || null,
              }),
            });
          } catch (logErr) {
            console.error('[QuoteSMS] Supabase log failed (non-fatal):', logErr.message);
          }
          console.log('[QuoteSMS] confirmation SMS sent to', smsPhone);
        } else {
          const detail = await smsRes.text().catch(() => '');
          console.error('[QuoteSMS] SMS Gate rejected send:', smsRes.status, detail);
        }
      }
    } catch (smsErr) {
      console.error('[QuoteSMS] confirmation SMS failed (non-fatal):', smsErr.message);
    }
  }

  // ════════════════════════════════════════════════════════════
  // LOG A NOTE ON THE GHL CONTACT/OPPORTUNITY — best-effort, non-fatal
  //
  // Finds the customer's GHL contact by email and adds a note recording
  // that the quote was sent (agent, line items, total). The note appears
  // on the contact and their opportunity timeline. Any failure here must
  // NOT fail the request — the email has already been sent.
  // ════════════════════════════════════════════════════════════
  let ghlNoteAdded = false;
  let ghlStageMoved = false;
  if (emailSuccess) {
    try {
      const ghlKey = process.env.GHL_API_KEY;
      const ghlLoc = process.env.GHL_LOCATION_ID;
      if (!ghlKey || !ghlLoc) {
        console.log('[QuoteNote] skipped — GHL credentials not configured');
      } else {
        const ghlHeaders = { Authorization: `Bearer ${ghlKey}`, Version: '2021-07-28', Accept: 'application/json' };
        const nameParts = String(customer_name || '').trim().split(/\s+/).filter(Boolean);
        const found = ghl_contact_id
          ? { contactId: ghl_contact_id, created: false }
          : await findOrCreateGhlContact({
              phone: customer_phone,
              email: to_email,
              firstName: nameParts[0] || '',
              lastName: nameParts.slice(1).join(' '),
              address: customer_address,
            });

        if (!found?.contactId) {
          console.log('[QuoteNote] no GHL contact found for', to_email, customer_phone);
        } else {
          const noteBody = [
            updateToken ? 'Updated smoke alarm quote sent' : 'Smoke alarm quote sent',
            `Quote number: ${quoteNumber}`,
            `Quote type: ${service_type || 'Smoke Alarm Quote'}`,
            `Property address: ${customer_address || 'Not provided'}`,
            ...(sourceToken ? ['Additional property quote. Original quote retained.'] : []),
            `Ceiling type: ${isInstall ? (hasConcreteCeiling ? 'Concrete (+$11 inc GST per alarm)' : 'Normal') : 'Not applicable'}`,
            `Quote total (incl. GST): ${quotedGrandTotal}`,
            `Sent by: ${agent_name || 'Goldsure'}`,
            `Discount: ${offerApplied ? `${offerLabel} (−${money(discountNumeric)} incl. GST)` : 'None'}`,
            `Confirmation SMS: ${send_sms === false ? 'Not requested' : (smsSent ? 'Sent' : 'Requested but not sent')}`,
            `View quote: ${quoteUrl}`,
          ].join('\n');

          const nRes = await fetch(
            `https://services.leadconnectorhq.com/contacts/${encodeURIComponent(found.contactId)}/notes`,
            {
              method: 'POST',
              headers: { ...ghlHeaders, 'Content-Type': 'application/json' },
              body: JSON.stringify({ body: noteBody }),
            }
          );

          if (nRes.ok) {
            ghlNoteAdded = true;
            console.log('[QuoteNote] GHL note added for contact', found.contactId);
          } else {
            const detail = await nRes.text().catch(() => '');
            console.error('[QuoteNote] GHL note failed:', nRes.status, detail.slice(0, 200));
          }

          // Quote sends share the same persisted opportunity as acceptance/payment.
          const synced = await syncSentSmokeAlarmStage({ quoteToken: token });
          if (synced.synced) {
            ghlStageMoved = true;
            console.log('[QuoteStage] Smoke Alarms opportunity synchronized:', synced.opportunityId);
          } else {
            console.log('[QuoteStage] Smoke Alarms opportunity could not be synchronized');
          }
        }
      }
    } catch (noteErr) {
      console.error('[QuoteNote] GHL note failed (non-fatal):', noteErr.message);
    }
  }

  if (emailSuccess) {
    await markSmokeQuoteDelivery(token, savedQuote.quote_revision, 'sent').catch(() => {});
    return res.status(200).json({
      success: true,
      quote: {...savedQuote, quote_delivery_status:'sent'},
      updated: Boolean(updateToken),
      sms_sent: smsSent,
      offer_applied: offerApplied,
      grand_total: quotedGrandTotal,
      ceiling_type: isInstall ? normalizedCeilingType : null,
      ceiling_total: ceilingTotalNumeric,
      ghl_note_added: ghlNoteAdded,
      ghl_stage_moved: ghlStageMoved,
    });
  }
}


