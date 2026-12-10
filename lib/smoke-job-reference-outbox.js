const TABLE = 'smoke_dataforce_job_references';

export async function jobReferenceDatabase(path, init = {}, {env = process.env, fetchImpl = fetch} = {}) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('Job reference database is not configured.');
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const response = await fetchImpl(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/${path}`, {
    ...init, headers: {apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...init.headers},
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Job reference database request failed (${response.status}).`);
  const text = await response.text();
  return text.trim() ? JSON.parse(text) : null;
}

// Keep CRM work independent of both product updates and the payment ledger.
export async function queueSmokeJobReference({quoteToken, jobId, env = process.env, fetchImpl = fetch}) {
  if (!Number.isSafeInteger(Number(jobId)) || Number(jobId) < 1) throw new Error('Invalid Dataforce job reference.');
  await jobReferenceDatabase(`${TABLE}?on_conflict=quote_token`, {
    method: 'POST', headers: {Prefer: 'resolution=ignore-duplicates,return=minimal'},
    body: JSON.stringify({quote_token: quoteToken, job_id: Number(jobId)}),
  }, {env, fetchImpl});
}

export {TABLE as JOB_REFERENCE_TABLE};
