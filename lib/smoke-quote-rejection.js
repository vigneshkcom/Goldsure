// A link open must never count as customer intent. This runs only after an
// explicit confirmation POST, and only the winning conditional update notifies.
const TOKEN_RE = /^[A-Za-z0-9-]{8,80}$/;
const CRAWLER_RE = /bot\b|crawler|spider|meta-webindexer|facebookexternalhit|preview|prefetch|scanner/i;
const VALID_DAYS_MS = 21 * 86400000;
const result = (statusCode, body) => ({ statusCode, body });

export async function confirmSmokeQuoteRejection(req, {
  fetchImpl = fetch, env = process.env, now = Date.now(),
} = {}) {
  if (req.method !== 'POST') return result(405, { error: 'Method not allowed.' });
  const body = req.body || {};
  if (body.confirmed !== true) return result(400, { error: 'Please confirm that you want to decline this quote.' });
  if (typeof body.quote_token !== 'string' || !TOKEN_RE.test(body.quote_token)) {
    return result(400, { error: 'Invalid quote link.' });
  }
  const headersIn = req.headers || {};
  const allowedOrigins = new Set(['https://portal.goldsure.com.au', 'https://www.goldsure.com.au']);
  for (const value of [env.PUBLIC_SITE_URL, env.VERCEL_URL && 'https://' + env.VERCEL_URL]) {
    try { if (value) allowedOrigins.add(new URL(value).origin); } catch {}
  }
  if (!allowedOrigins.has(headersIn.origin) ||
      CRAWLER_RE.test(String(headersIn['user-agent'] || '')) ||
      /prefetch|preview/i.test(String(headersIn.purpose || '') + ' ' + String(headersIn['sec-purpose'] || ''))) {
    return result(403, { error: 'Please open your quote in a browser and confirm your choice.' });
  }
  const base = env.SUPABASE_URL;
  // Never fall back to a public key for a customer status change.
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) return result(503, { error: 'Quote service is unavailable. Please call Goldsure.' });
  const headers = { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' };
  const url = base + '/rest/v1/quote_emails?quote_token=eq.' + encodeURIComponent(body.quote_token);
  try {
    const lookup = await fetchImpl(url + '&select=*&limit=1', { headers });
    if (!lookup.ok) throw new Error('quote-lookup-failed');
    const rows = await lookup.json();
    if (!Array.isArray(rows)) throw new Error('invalid-quote-response');
    const quote = rows[0];
    if (!quote) return result(404, { error: 'Quote not found. Please contact Goldsure.' });
    const status = String(quote.status || '').toLowerCase();
    if (quote.accepted || quote.accepted_at || quote.booking_fee_paid_at || ['accepted', 'installed'].includes(status)) {
      return result(409, { state: 'accepted', error: 'This quote has already been accepted. Please contact Goldsure.' });
    }
    if (status === 'rejected') return result(200, { success: true, already_declined: true });
    const issuedAt = Date.parse(quote.sent_at);
    if (status === 'expired' || !Number.isFinite(issuedAt) || now >= issuedAt + VALID_DAYS_MS) {
      return result(409, { state: 'expired', error: 'This quote has expired. Please contact Goldsure.' });
    }
    if (status !== 'sent') return result(409, { error: 'This quote cannot be declined online. Please contact Goldsure.' });
    // Compare current status, acceptance, payment, issue date and revision again
    // inside the UPDATE so a simultaneous acceptance/edit cannot be overwritten.
    const filter = '&status=eq.sent&accepted_at=is.null&booking_fee_paid_at=is.null' +
      '&or=(accepted.is.null,accepted.eq.false)&sent_at=eq.' + encodeURIComponent(quote.sent_at) +
      (quote.quote_revision == null ? '&quote_revision=is.null' : '&quote_revision=eq.' + encodeURIComponent(quote.quote_revision));
    const update = await fetchImpl(url + filter + '&select=*', {
      method: 'PATCH', headers: { ...headers, Prefer: 'return=representation' },
      body: JSON.stringify({ status: 'rejected', accepted: false }),
    });
    if (!update.ok) throw new Error('quote-update-failed');
    const changed = await update.json();
    if (!Array.isArray(changed)) throw new Error('invalid-update-response');
    if (!changed.length) return result(409, { error: 'This quote has changed. Please refresh before trying again.' });
    return {
      statusCode: 200, body: { success: true }, quote: changed[0],
      rejectedAt: new Date(now).toISOString(),
    };
  } catch (error) {
    console.error('[SA reject] Could not confirm decline:', error.message);
    return result(502, { error: 'Could not update your quote. Please try again or call Goldsure.' });
  }
}
