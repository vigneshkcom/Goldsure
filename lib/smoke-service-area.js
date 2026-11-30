import suburbs from './smoke-service-suburbs.json' with {type:'json'};
// Confirmed by Goldsure's supplied service suburb list.
export const ONLINE_BOOKING_SUBURBS = suburbs;
export function servesOnlineBookingAddress(address) {
  const match = String(address || '').trim().match(/(?:^|,)\s*([^,]+?)\s+(QLD|Queensland)\s+(\d{4})(?:\s*,\s*Australia)?\s*$/i);
  if (!match) return false;
  const suburb = match[1].trim().replace(/\s+/g, ' ').toLowerCase();
  return ONLINE_BOOKING_SUBURBS.some(row => row.suburb.toLowerCase() === suburb && row.postcode === match[3]);
}
