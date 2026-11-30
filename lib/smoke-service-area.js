// Add suburbs only when Goldsure confirms that online booking deposits are offered.
export const ONLINE_BOOKING_SUBURBS = [{ suburb: 'Coomera', state: 'QLD', postcode: '4209' }];
export function servesOnlineBookingAddress(address) {
  const match = String(address || '').trim().match(/(?:^|,)\s*([^,]+?)\s+(QLD|Queensland)\s+(\d{4})(?:\s*,\s*Australia)?\s*$/i);
  if (!match) return false;
  const suburb = match[1].trim().replace(/\s+/g, ' ').toLowerCase();
  return ONLINE_BOOKING_SUBURBS.some(row => row.suburb.toLowerCase() === suburb && row.postcode === match[3]);
}
