import { createHash } from 'node:crypto';

const ROLLOUT_START = '2026-11-29T13:00:00.000Z'; // Monday 30 November, midnight in VIC/NSW.
const INTERVAL = 72 * 60 * 60 * 1000;
const PRODUCTS = [
  { product: 'hws-vic', table: 'hotwater_quotes', uploadPath: '/vic-hws-photos' },
  { product: 'hws-nsw', table: 'nsw_hws_quotes', uploadPath: '/nsw-hws-photos' },
];

function mobile(value) {
  const digits = String(value || '').replace(/[^\d]/g, '');
  const match = /^(?:0061|61|0)?(4\d{8})$/.exec(digits);
  return match ? '+61' + match[1] : '';
}

export function duePhotoRequests(quotes, folders, now) {
  const foldersByPhone = Map.groupBy(folders.filter(folder => mobile(folder.phone)), folder => mobile(folder.phone));
  const latestByPhone = new Map();
  for (const quote of quotes) {
    const phone = mobile(quote.customer_phone);
    const issued = Date.parse(quote.sent_at);
    if (!phone || !Number.isFinite(issued)) continue;
    if (!latestByPhone.has(phone) || issued > Date.parse(latestByPhone.get(phone).sent_at)) latestByPhone.set(phone, quote);
  }

  const due = [];
  for (const [phone, quote] of latestByPhone) {
    const matchingFolders = foldersByPhone.get(phone) || [];
    // A phone shared by multiple requests does not identify the right upload link.
    if (matchingFolders.length !== 1 || quote.status !== 'sent' || quote.accepted) continue;
    const [folder] = matchingFolders;
    const created = Number(folder.createdAt);
    const issued = Date.parse(quote.sent_at);
    if (issued < Date.parse(ROLLOUT_START) || now - issued >= 7 * INTERVAL) continue;
    if (!folder.id || !Number.isFinite(created) || created <= 0 || now - Math.max(created, issued) < INTERVAL) continue;
    if (!['awaiting', 'viewed', 'partial'].includes(folder.status)
      || !Number.isInteger(folder.actualPhotoCount) || folder.actualPhotoCount < 0) continue;
    due.push({ phone, folder, quote });
  }
  return due;
}

export function photoStageAllowsReminder(info) {
  const stage = String(info?.latestStage || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return Boolean(stage && info.latestStatus === 'open' && info.ambiguousContact === false && info.smsDnd === false
    && !/\b(not interested|uninterested|spam|quote not accepted|unserviceable|out of area|lost|won|installed|completed|photos? received|photos? uploaded)\b/.test(stage));
}

export async function runPhotoReminders({ supabaseUrl, serviceKey, origin, now, fetchImpl = fetch }) {
  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
  const portal = `${origin}/api/battery/request-callback`;
  const json = async (url, init = {}, timeout = 12000) => {
    const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeout) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  };

  const results = {};
  // One state at a time keeps CRM traffic within its burst limit.
  for (const { product, table, uploadPath } of PRODUCTS) {
    const summary = results[product] = { due: 0, skipped: 0, claimedElsewhere: 0, queued: 0, failed: 0 };
    try {
      const from = new Date(Math.max(Date.parse(ROLLOUT_START), now - 7 * INTERVAL)).toISOString();
      const quotes = [];
      for (let offset = 0; ; offset += 1000) {
        const rows = await json(`${supabaseUrl}/rest/v1/${table}?select=id,customer_phone,customer_name,sent_at,status,accepted&sent_at=gte.${encodeURIComponent(from)}&order=sent_at.desc,id.asc&limit=1000&offset=${offset}`, { headers });
        quotes.push(...rows);
        if (rows.length < 1000) break;
      }
      if (!quotes.length) continue;
      const tracker = await json(`${origin}/api/zoho/create-photo-request?action=list&product=${product}`);
      const due = duePhotoRequests(quotes, tracker.folders, now);
      summary.due = due.length;
      for (let offset = 0; offset < due.length; offset += 5) {
        const batch = due.slice(offset, offset + 5);
        const phones = encodeURIComponent(batch.map(item => item.phone).join(','));
        let stages;
        try {
          stages = await json(`${portal}?action=ghl-opps&product=${product}&photoReminder=1&phones=${phones}`, {}, 25000);
        } catch {
          summary.failed += batch.length;
          continue;
        }
        await Promise.all(batch.map(async ({ phone, folder, quote }) => {
          try {
            if (!photoStageAllowsReminder(stages[phone])) { summary.skipped++; return; }
            const recent = await json(`${supabaseUrl}/rest/v1/sms_messages?phone_number=eq.${encodeURIComponent(phone)}&status=in.(optout,optin)&order=created_at.desc&limit=1&select=status`, { headers });
            if (!Array.isArray(recent)) throw new Error('SMS preference unavailable');
            if (recent[0]?.status === 'optout') { summary.skipped++; return; }

            const key = createHash('sha256').update(phone).digest('hex');
            const claimed = await json(`${supabaseUrl}/rest/v1/rpc/claim_photo_reminder`, {
              method: 'POST',
              headers: { ...headers, 'Content-Type': 'application/json' },
              body: JSON.stringify({ p_recipient_key: key }),
            });
            if (claimed !== true) { summary.claimedElsewhere++; return; }

            const firstName = String(quote.customer_name || '').trim().split(/\s+/)[0] || 'there';
            const link = new URL(uploadPath, origin);
            link.search = new URLSearchParams({ f: folder.id, n: firstName, p: phone });
            const message = `Hi ${firstName}, Goldsure here. Could you please upload any remaining photos for your hot water quote? Here's your upload link: ${link} Reply STOP to opt out.`;
            const response = await json(portal, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'send', phone, message }),
            }, 23000);
            if (response.success !== true) throw new Error('SMS not accepted');
            summary.queued++;
          } catch {
            // Keep the claim if the gateway response is uncertain.
            summary.failed++;
          }
        }));
      }
    } catch {
      summary.failed++;
    }
  }
  return results;
}
