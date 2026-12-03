const BASE_AGENT_DETAILS = {
  David: { name: 'David', lines: ['2 Kaba Place, Field 40 New Subdivision', 'Lautoka, Fiji'], phone: '+679 507 5588', email: 'admin@optimumoutsourcing.org', abn: '', payName: '', bsb: '', acct: '', payPhone: '' },
  Shanira: { name: 'Shanira Gonzalez', lines: ['1/149 Carlton Rd', 'Dandenong North VIC 3175'], phone: '+61 473 196 332', email: '', abn: '94 293 140 554', payName: 'Shanira Gonzalez', bsb: '733186', acct: '584056', payPhone: '+61 473 196 332' },
  'Alda Amonaki': { name: 'Alda Amonaki', lines: ['Votualevu', 'Nadi, Fiji'], phone: '+679 730 3900', email: 'alda.omanaki7@gmail.com', abn: '', payName: 'Alda Amonaki', bsb: '', acct: '', payPhone: '+679 730 3900' },
  Bharath: { name: 'Bharath', lines: [], phone: '', email: '', abn: '', payName: 'Bharath', bsb: '', acct: '', payPhone: '' },
};

function parseObject(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function resolveTimeAgentDetails(env = process.env) {
  const agentDetails = Object.fromEntries(
    Object.entries(BASE_AGENT_DETAILS).map(([agent, details]) => [agent, { ...details, lines: [...details.lines] }]),
  );

  const overrides = parseObject(env.TIME_AGENT_DETAILS);
  if (overrides) {
    for (const [agent, details] of Object.entries(overrides)) {
      if (agentDetails[agent] && details && typeof details === 'object' && !Array.isArray(details)) {
        agentDetails[agent] = { ...agentDetails[agent], ...details };
      }
    }
  }

  // Bharath's payment details are deliberately isolated in their own server-only
  // variable so updating them cannot replace another contractor's private override.
  const bharathDetails = parseObject(env.TIME_BHARATH_DETAILS);
  if (bharathDetails) agentDetails.Bharath = { ...agentDetails.Bharath, ...bharathDetails };

  return agentDetails;
}
