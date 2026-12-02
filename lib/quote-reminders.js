export const QUOTE_REMINDER_DAYS = [3, 7, 14, 20];
const DAY_MS = 86400000;

export function parseQuoteDate(value) {
  if (!value) return null;
  const legacy = String(value).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})$/);
  if (legacy) {
    const [, month, day, year, hour, minute, second] = legacy.map(Number);
    return new Date(Date.UTC(year, month - 1, day, hour - 10, minute, second));
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

// Use the latest due checkpoint, rather than replaying missed reminders.
// Existing reminder timestamps also prevent repeats when the schedule changes.
export function dueQuoteReminderDay(quote, now = new Date()) {
  const issued = parseQuoteDate(quote.sent_at || quote.created_at);
  if (!issued) return null;
  const age = (now.getTime() - issued.getTime()) / DAY_MS;
  if (age >= 21) return null;
  const day = QUOTE_REMINDER_DAYS.filter(day => age >= day).at(-1);
  if (!day) return null;
  const last = parseQuoteDate(quote.last_reminder_sent_at);
  return last && last.getTime() >= issued.getTime() + day * DAY_MS ? null : day;
}

export function quoteReminderCopy(data, service, timeZone = 'Australia/Sydney', now = new Date()) {
  const issued = parseQuoteDate(data.sent_at || data.created_at);
  const age = issued ? (now.getTime() - issued.getTime()) / DAY_MS : 0;
  const day = QUOTE_REMINDER_DAYS.includes(Number(data.reminder_day))
    ? Number(data.reminder_day)
    : QUOTE_REMINDER_DAYS.filter(day => age >= day).at(-1) || 3;
  const expiry = issued ? new Date(issued.getTime() + 21 * DAY_MS).toLocaleDateString('en-AU', {
    timeZone, day: 'numeric', month: 'long', year: 'numeric',
  }) : '';
  const deadline = expiry ? 'expires on ' + expiry : 'expires 21 days after it was sent';
  const quote = 'your Goldsure ' + service + ' quote';
  if (day === 20) return {
    day, eyebrow: 'Final Quote Reminder', heading: 'Final reminder: your quote is about to expire',
    subject: 'Final reminder: Your Goldsure ' + service + ' quote is about to expire',
    intro: 'This is the final reminder that ' + quote + ' ' + deadline + '.',
    detail: 'Please review and accept your quote before it expires if you would like to proceed. If you need help or any changes, reply to this email or call our team.',
  };
  if (day === 14) return {
    day, eyebrow: 'Action Required', heading: 'Action required: your quote expires soon',
    subject: 'Action required: Your Goldsure ' + service + ' quote expires soon',
    intro: 'Your Goldsure ' + service + ' quote ' + deadline + '. Please review it soon so you have time to confirm any changes before it expires.',
    detail: 'If you would like to proceed, open your quote and click Accept. Have a question or need an update? Reply to this email or call our team.',
  };
  if (day === 7) return {
    day, eyebrow: 'Quote Reminder', heading: 'Reminder: your quote is awaiting acceptance',
    subject: 'Reminder: Your Goldsure ' + service + ' quote is awaiting acceptance',
    intro: 'We are following up on ' + quote + ', which is awaiting your acceptance and ' + deadline + '.',
    detail: 'Please review your quote and click Accept if you would like to proceed. If anything needs changing, reply to this email and our team will help.',
  };
  return {
    day, eyebrow: 'Quote Reminder', heading: 'Reminder: please review your quote',
    subject: 'Reminder: Please review your Goldsure ' + service + ' quote',
    intro: 'Just a reminder that ' + quote + ' is ready to review and ' + deadline + '.',
    detail: 'Open your quote to review the details and click Accept if you would like to proceed. If you have any questions, simply reply to this email or call our team.',
  };
}
