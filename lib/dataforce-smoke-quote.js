import { syncSmokeJobProducts } from './dataforce-smoke-products.js';
import {queueSmokeJobReference} from './smoke-job-reference-outbox.js';
const DATAFORCE_BASE_URL = 'https://asap-api.dataforce.com.au';
const DATAFORCE_INSTANCE = 'GOLDSURE_ASAP';
const GOLDSURE_AGENT_ID = 1;
const GOLDSURE_CLIENT_ID = 1;
const SMOKE_INSTALL_WORK_TYPE_ID = 62;
const WAITING_APPOINTMENT_DURATION = 60;

const compact = value => String(value || '').trim().replace(/\s+/g, ' ');
const normalizeEmail = value => compact(value).toLowerCase();
const normalizePhone = value => {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.startsWith('61') && digits.length === 11) return `0${digits.slice(2)}`;
  return digits.slice(-10);
};
const normalizeAddress = value => compact(value).toLowerCase().replace(/[^a-z0-9]/g, '');

const STREET_TYPES = new Map([
  ['st', 'STREET'], ['street', 'STREET'], ['rd', 'ROAD'], ['road', 'ROAD'],
  ['ave', 'AVENUE'], ['avenue', 'AVENUE'], ['dr', 'DRIVE'], ['drive', 'DRIVE'],
  ['ct', 'COURT'], ['court', 'COURT'], ['cres', 'CRESCENT'], ['crescent', 'CRESCENT'],
  ['pl', 'PLACE'], ['place', 'PLACE'], ['pde', 'PARADE'], ['parade', 'PARADE'],
  ['cct', 'CIRCUIT'], ['circuit', 'CIRCUIT'], ['hwy', 'HIGHWAY'], ['highway', 'HIGHWAY'],
  ['tce', 'TERRACE'], ['terrace', 'TERRACE'], ['way', 'WAY'], ['cl', 'CLOSE'], ['close', 'CLOSE'],
]);
const STREET_DIRECTIONS = new Map([
  ['n', 'NORTH'], ['north', 'NORTH'], ['s', 'SOUTH'], ['south', 'SOUTH'],
  ['e', 'EAST'], ['east', 'EAST'], ['w', 'WEST'], ['west', 'WEST'],
  ['ne', 'NORTH EAST'], ['nw', 'NORTH WEST'], ['se', 'SOUTH EAST'], ['sw', 'SOUTH WEST'],
]);

export function parseAcceptedPropertyAddress(value) {
  const address = compact(value).replace(/,\s*Australia$/i, '');
  const match = address.match(/^(.+),\s*([^,]+?)\s+(QLD|Queensland)\s+(\d{4})$/i);
  if (!match) return null;
  return {
    street: compact(match[1]),
    suburb: compact(match[2]),
    state: 'QLD',
    postcode: match[4],
    formatted: `${compact(match[1])}, ${compact(match[2])} QLD ${match[4]}`,
  };
}

export function splitDataforceStreet(value, streetTypes = STREET_TYPES) {
  let street = compact(value);
  let unitNo = '';
  const unitMatch = street.match(/^(?:unit\s*)?([A-Za-z0-9-]+)\s*[/,]\s*(.+)$/i);
  if (unitMatch) {
    unitNo = unitMatch[1];
    street = unitMatch[2];
  }
  // Keep the full property range. Treating 14-24 as a missing street number
  // prevents accepted quotes and their booking payments from reaching Dataforce.
  const streetMatch = street.match(/^(\d+[A-Za-z]?(?:\s*[-\u2013\u2014]\s*\d+[A-Za-z]?)?)\s+(.+)$/);
  const streetNo = streetMatch ? streetMatch[1].replace(/\s*[-\u2013\u2014]\s*/g, '-') : '';
  let streetName = streetMatch ? streetMatch[2] : street;
  let streetType = '';
  const words = streetName.split(' ');
  let streetTypeSuffix = '';
  const direction = STREET_DIRECTIONS.get(words.at(-1).toLowerCase().replace(/\./g, ''));
  // In "Lamberth Rd E", E is a direction after the road type.
  // Keep ordinary street names ending in a direction intact.
  if (direction && words.length > 2 && streetTypes.has(words.at(-2).toLowerCase().replace(/\./g, ''))) {
    streetTypeSuffix = {NORTH:'N',SOUTH:'S',EAST:'E',WEST:'W','NORTH EAST':'NE','NORTH WEST':'NW','SOUTH EAST':'SE','SOUTH WEST':'SW'}[direction];
    words.pop();
  }
  const possibleType = words.at(-1).toLowerCase().replace(/\./g, '');
  // "The Promenade" and "The Concourse" are complete street names.
  const namedStreet = words.length === 2 && /^the$/i.test(words[0]);
  if (!namedStreet && streetTypes.has(possibleType)) {
    streetType = streetTypes.get(possibleType);
    streetName = words.slice(0, -1).join(' ');
  }
  return { unitNo, streetNo, streetName: compact(streetName), streetType,
    ...(streetTypeSuffix ? {streetTypeSuffix} : {}) };
}

function customerAddress(customer = {}) {
  const unit = customer.unitNo ? `${customer.unitType || 'Unit'} ${customer.unitNo}, ` : '';
  const street = compact([customer.streetNo, customer.streetName, customer.streetType, customer.streetTypeSuffix].filter(Boolean).join(' '));
  return `${unit}${street}, ${compact(customer.suburb)} ${compact(customer.state)} ${customer.postCode || ''}`;
}

export function matchesSmokeQuoteCustomer(customer, quote) {
  const address = parseAcceptedPropertyAddress(quote.customer_address);
  if (!address) return false;
  const street = splitDataforceStreet(address.street);
  const suburb = value => compact(value).toLowerCase().replace(/\./g, '').replace(/^saint\s+/, 'st ');
  const direction = value => STREET_DIRECTIONS.get(compact(value).toLowerCase()) || compact(value).toUpperCase();
  const sameAddress = normalizeAddress(customerAddress(customer)) === normalizeAddress(address.formatted) ||
    (compact(customer.unitNo).toLowerCase() === street.unitNo.toLowerCase() &&
     compact(customer.streetNo).toLowerCase() === street.streetNo.toLowerCase() &&
     compact(customer.streetName).toLowerCase() === street.streetName.toLowerCase() &&
     compact(customer.streetType).toUpperCase() === street.streetType &&
     direction(customer.streetTypeSuffix) === direction(street.streetTypeSuffix) &&
     suburb(customer.suburb) === suburb(address.suburb) && Number(customer.postCode) === Number(address.postcode) &&
     compact(customer.state).toUpperCase() === address.state);
  const sameContact = (normalizeEmail(quote.customer_email) && normalizeEmail(customer.email) === normalizeEmail(quote.customer_email)) ||
    (normalizePhone(quote.customer_phone) && normalizePhone(customer.mobilePhone) === normalizePhone(quote.customer_phone));
  return Boolean(sameContact && sameAddress);
}

function quoteReference(quoteToken) {
  return `GSQ-${String(quoteToken || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 16)}`;
}

function splitName(value) {
  const parts = compact(value).split(' ').filter(Boolean);
  return {
    firstname: parts[0] || 'Customer',
    surname: parts.slice(1).join(' ') || 'Customer',
  };
}

async function readJson(response) {
  return response.json().catch(() => ({}));
}

export async function dataforceToken(fetchImpl, env, scope = 'appointment customer fieldworker job datatable') {
  const clientId = compact(env.DATAFORCE_CLIENT_ID);
  const clientSecret = compact(env.DATAFORCE_CLIENT_SECRET);
  if (!clientId || !clientSecret) throw new Error('dataforce-not-configured');
  const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const response = await fetchImpl(`${DATAFORCE_BASE_URL}/authorization/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      scope,
    }),
  });
  const payload = await readJson(response);
  if (!response.ok || !payload.access_token) throw new Error(`dataforce-auth-failed-${response.status}`);
  return payload.access_token;
}

export async function dataforceRequest(fetchImpl, token, path, init = {}) {
  const response = await fetchImpl(`${DATAFORCE_BASE_URL}/${DATAFORCE_INSTANCE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  });
  const payload = await readJson(response);
  if (!response.ok) {
    const error = new Error(`dataforce-request-failed-${response.status}`);
    error.dataforceDetails = {
      path,
      status: response.status,
      message: compact(payload.message || payload.error),
      errors: Array.isArray(payload.errors) ? payload.errors : [],
    };
    throw error;
  }
  return payload;
}

export function smokeJobTrackingCode(quoteToken) {
  return `SMOKE-${quoteReference(quoteToken)}`;
}

async function loadAcceptedQuote(quoteToken, fetchImpl, env) {
  const supabaseUrl = compact(env.SUPABASE_URL);
  const supabaseKey = compact(env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_ANON_KEY);
  if (!quoteToken) return { reason: 'missing-quote-token' };
  if (!supabaseUrl || !supabaseKey) return { reason: 'supabase-not-configured' };
  const fields = [
    'customer_name', 'customer_email', 'customer_phone', 'customer_address', 'customer_type',
    'service_type', 'alarm_qty', 'alarm_unit_price', 'ctrl_qty', 'grand_total', 'status', 'accepted', 'accepted_at',
  ].join(',');
  const response = await fetchImpl(
    `${supabaseUrl}/rest/v1/quote_emails?quote_token=eq.${encodeURIComponent(quoteToken)}&select=${fields}&limit=1`,
    { headers: { apikey: supabaseKey, Authorization: `Bearer ${supabaseKey}` } }
  );
  if (!response.ok) return { reason: `quote-lookup-failed-${response.status}` };
  const rows = await readJson(response);
  const quote = Array.isArray(rows) ? rows[0] : null;
  if (!quote) return { reason: 'quote-not-found' };
  if (!quote.accepted_at) return { reason: 'quote-not-customer-accepted' };
  if (quote.accepted !== true && compact(quote.status).toLowerCase() !== 'accepted') {
    return { reason: 'quote-not-accepted' };
  }
  const address = parseAcceptedPropertyAddress(quote.customer_address);
  if (!address) return { reason: 'invalid-property-address' };
  return { quote, address };
}

async function search(fetchImpl, token, path, propertyName, value) {
  return dataforceRequest(fetchImpl, token, path, {
    method: 'POST',
    body: JSON.stringify({
      filterGroups: [{ filters: [{ propertyName, value: String(value), operator: 'EQ' }] }],
      limit: 20,
      after: 0,
    }),
  });
}

async function findOrCreateCustomer({ quote, address, quoteToken, fetchImpl, token }) {
  const email = normalizeEmail(quote.customer_email);
  const matches = email
    ? await search(fetchImpl, token, '/customers/search', 'email', email)
    : { records: [] };
  for (const candidate of matches.records || []) {
    const detail = candidate.customerId
      ? await dataforceRequest(fetchImpl, token, `/customers/id/${encodeURIComponent(candidate.customerId)}`)
      : candidate;
    if (matchesSmokeQuoteCustomer(detail, quote)) {
      return { customerId: detail.customerId, customerCreated: false };
    }
  }

  // Dataforce customerRef rejects punctuation. Keep legacy job tracking codes
  // unchanged so retries continue to find jobs already created for this quote.
  const ref = quoteReference(quoteToken).replace(/[^A-Za-z0-9]/g, '');
  try {
    const byReference = await dataforceRequest(fetchImpl, token, `/customers/ref/${encodeURIComponent(ref)}`);
    if (byReference?.customerId) return { customerId: byReference.customerId, customerCreated: false };
  } catch (error) {
    if (error.message !== 'dataforce-request-failed-404') throw error;
  }

  const name = splitName(quote.customer_name);
  let street = splitDataforceStreet(address.street);
  const namedStreet = /^the\s+\S+$/i.test(street.streetName);
  if (!street.streetType && !namedStreet) {
    // Resolve less common names and Google abbreviations against Dataforce's
    // own catalogue instead of posting an empty or invented street type.
    const catalogue = await dataforceRequest(fetchImpl, token, '/address/street-types');
    const streetTypes = new Map(STREET_TYPES);
    for (const type of catalogue.records || []) {
      const name = compact(type.name);
      if (!name) continue;
      for (const alias of [name, type.abbreviation]) {
        if (alias) streetTypes.set(compact(alias).toLowerCase().replace(/\./g, ''), name);
      }
    }
    // Google and Dataforce can use different abbreviations for the same type.
    for (const aliases of [
      ['boulevard', 'blvd', 'bvd'], ['lane', 'ln'], ['esplanade', 'esp'],
      ['parkway', 'pkwy', 'pky'], ['crescent', 'cres', 'cr'],
      ['avenue', 'ave', 'av'], ['circuit', 'cct', 'cir'],
    ]) {
      const name = aliases.map(alias => streetTypes.get(alias)).find(Boolean);
      if (name) aliases.forEach(alias => streetTypes.set(alias, name));
    }
    street = splitDataforceStreet(address.street, streetTypes);
  }
  if (!street.streetNo || !street.streetName || (!street.streetType && !namedStreet)) {
    throw new Error('dataforce-property-street-incomplete');
  }
  const payload = {
    customerAgentId: GOLDSURE_AGENT_ID,
    firstname: name.firstname,
    surname: name.surname,
    mobilePhone: normalizePhone(quote.customer_phone) || undefined,
    consentToSMS: 'IC',
    email: email || undefined,
    customerRef: ref,
    customerType: 'R',
    unitNo: street.unitNo || undefined,
    unitType: street.unitNo ? 'UNIT' : undefined,
    streetNo: street.streetNo || undefined,
    streetName: street.streetName,
    streetType: street.streetType || undefined,
    streetTypeSuffix: street.streetTypeSuffix || undefined,
    suburb: address.suburb,
    postCode: Number(address.postcode),
    state: 'QLD',
    allowDuplicateAddress: true,
  };
  Object.keys(payload).forEach(key => payload[key] === undefined && delete payload[key]);
  const createCustomer = () => dataforceRequest(fetchImpl, token, '/customers', {
    method: 'POST', body: JSON.stringify(payload),
  });
  let created;
  try { created = await createCustomer(); }
  catch (error) {
    if (error.dataforceDetails?.status !== 400 || !error.dataforceDetails.errors?.some(e => e.type === 'suburb')) throw error;
    // Google uses Saint Lucia while Dataforce lists St Lucia. Resolve only
    // equivalent spellings in the same postcode, never guess another locality.
    const normalizeSuburb = value => compact(value).toLowerCase().replace(/\./g, '').replace(/^saint\s+/, 'st ');
    const catalogue = await dataforceRequest(fetchImpl, token, '/address/suburbs');
    const candidates = (catalogue.records || []).filter(s => s.enabled !== false &&
      compact(s.state).toUpperCase() === address.state && Number(s.postCode) === Number(address.postcode) &&
      normalizeSuburb(s.name) === normalizeSuburb(address.suburb));
    if (candidates.length !== 1 || candidates[0].name === payload.suburb) throw error;
    payload.suburb = candidates[0].name;
    created = await createCustomer();
  }
  if (!created.customerId) throw new Error('dataforce-customer-id-missing');
  return { customerId: created.customerId, customerCreated: true };
}

function waitingInstruction(quote) {
  const alarms = Math.max(0, Number.parseInt(quote.alarm_qty, 10) || 0);
  const controllers = Math.max(0, Number.parseInt(quote.ctrl_qty, 10) || 0);
  const concrete = Number(quote.alarm_unit_price) > 98.005;
  const parts = [
    `${alarms} Smoke Alarm${alarms === 1 ? '' : 's'}`,
    concrete ? 'Concrete ceiling' : 'Normal ceiling',
    controllers ? `${controllers} Controller${controllers === 1 ? '' : 's'}` : '',
    quote.grand_total != null ? `Accepted quote $${Number(quote.grand_total).toFixed(2)}` : '',
  ].filter(Boolean);
  return parts.join(' | ');
}

export async function syncAcceptedSmokeQuoteToDataforce({
  quoteToken,
  fetchImpl = fetch,
  env = process.env,
} = {}) {
  const verified = await loadAcceptedQuote(quoteToken, fetchImpl, env);
  if (!verified.quote) return { synced: false, reason: verified.reason };

  return syncSmokeJob({ verified, quoteToken, fetchImpl, env, customerAccepted: true });
}

// Explicit staff action, separate from the acceptance-only entry point above.
export async function pushStaffSmokeQuoteToDataforce({ quoteToken, quote, fetchImpl = fetch, env = process.env } = {}) {
  const address = parseAcceptedPropertyAddress(quote?.customer_address);
  if (!quoteToken || !address || quote?.service_type !== 'Installation Quote' || !Number.isInteger(Number(quote.alarm_qty)) || Number(quote.alarm_qty)<1) {
    return { synced: false, reason: 'invalid-installation-details' };
  }
  return syncSmokeJob({ verified: { quote, address }, quoteToken, fetchImpl, env, customerAccepted: Boolean(quote.accepted_at) });
}

async function syncSmokeJob({ verified, quoteToken, fetchImpl, env, customerAccepted }) {
  const token = await dataforceToken(fetchImpl, env);
  const trackingCode = smokeJobTrackingCode(quoteToken);
  const existingJobs = await search(fetchImpl, token, '/jobs/search', 'trackingCode', trackingCode);
  let job = (existingJobs.records || [])[0] || null;
  let customerResult = null;
  let jobCreated = false;

  // A staff-confirmed job may predate recovery and have no API tracking code.
  // Reuse only the service-owned payment binding and verify the property and
  // contact again, so recovery cannot create a second job for that quote.
  if (!job?.jobId && env.SUPABASE_SERVICE_ROLE_KEY) {
    const response = await fetchImpl(`${env.SUPABASE_URL}/rest/v1/smoke_booking_payments?quote_token=eq.${encodeURIComponent(quoteToken)}&select=job_id&limit=1`, {
      headers: {apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`},
    });
    if (!response.ok) throw new Error('dataforce-job-binding-lookup-failed');
    const [binding] = await response.json();
    if (binding?.job_id) {
      const bound = await dataforceRequest(fetchImpl, token, `/jobs/${encodeURIComponent(binding.job_id)}`);
      const customer = await dataforceRequest(fetchImpl, token, `/customers/id/${encodeURIComponent(bound.customerId)}`);
      if (Number(bound.jobId) !== Number(binding.job_id) ||
          (bound.trackingCode && bound.trackingCode !== trackingCode) ||
          ['cancelled', 'canceled'].includes(compact(bound.statusDescription).toLowerCase()) ||
          !matchesSmokeQuoteCustomer(customer, verified.quote)) throw new Error('dataforce-bound-job-needs-review');
      job = bound;
    }
  }

  if (!job?.jobId) {
    customerResult = await findOrCreateCustomer({
      quote: verified.quote,
      address: verified.address,
      quoteToken,
      fetchImpl,
      token,
    });
    job = await dataforceRequest(fetchImpl, token, '/jobs', {
      method: 'POST',
      body: JSON.stringify({
        customerId: customerResult.customerId,
        quotationStatus: customerAccepted ? 'Accepted' : 'Pending',
        agentId: GOLDSURE_AGENT_ID,
        clientId: GOLDSURE_CLIENT_ID,
        trackingCode,
      }),
    });
    if (!job.jobId) throw new Error('dataforce-job-id-missing');
    jobCreated = true;
  }

  const appointments = await dataforceRequest(fetchImpl, token, `/jobs/${encodeURIComponent(job.jobId)}/appointments`);
  let appointment = (appointments.records || appointments || []).find(item =>
    Number(item.workTypeId) === SMOKE_INSTALL_WORK_TYPE_ID &&
    !['cancelled', 'canceled'].includes(compact(item.completionStatusDescription).toLowerCase())
  );
  let appointmentCreated = false;
  if (!appointment?.appointmentId) {
    appointment = await dataforceRequest(fetchImpl, token, '/appointments', {
      method: 'POST',
      body: JSON.stringify({
        jobId: Number(job.jobId),
        workTypeId: SMOKE_INSTALL_WORK_TYPE_ID,
        jobInstruction: waitingInstruction(verified.quote).replace('Accepted quote', customerAccepted ? 'Accepted quote' : 'Staff quote'),
        duration: WAITING_APPOINTMENT_DURATION,
      }),
    });
    if (!appointment.appointmentId) throw new Error('dataforce-appointment-id-missing');
    appointmentCreated = true;
  }

  // If staff created this waiting job before the customer added alarms, keep
  // our generated instructions in step with the final accepted quantity.
  const desiredInstruction = waitingInstruction(verified.quote).replace('Accepted quote', customerAccepted ? 'Accepted quote' : 'Staff quote');
  if (!appointmentCreated && customerAccepted && !appointment.fieldworkerId && !appointment.scheduledDate &&
      /^(\d+) Smoke Alarms? \|/.test(appointment.jobInstruction || '') &&
      appointment.jobInstruction !== desiredInstruction) {
    await dataforceRequest(fetchImpl, token, `/appointments/${encodeURIComponent(appointment.appointmentId)}/reschedule`, {
      method: 'PATCH', body: JSON.stringify({ jobInstruction: desiredInstruction, triggerEmailEvents: false }),
    });
  }

  if (customerAccepted && env.SUPABASE_SERVICE_ROLE_KEY) {
    await queueSmokeJobReference({quoteToken, jobId: job.jobId, env, fetchImpl});
  }

  let productResult;
  try {
    productResult=await syncSmokeJobProducts({jobId:job.jobId,customerId:job.customerId || customerResult?.customerId,quote:verified.quote,
      request:(path,init)=>dataforceRequest(fetchImpl,token,path,init)});
  } catch(error) {
    const detail = error.dataforceDetails;
    const reason = detail ? error.message + ': ' + JSON.stringify(detail) : error.message;
    productResult={synced:false,reason,products:[]};
    console.error('[Smoke Dataforce products]',job.jobId,reason);
  }

  return {
    synced: true,
    reason: jobCreated || appointmentCreated ? 'created' : 'already-exists',
    jobId: Number(job.jobId),
    productsSynced: productResult.synced,
    products: productResult.products,
    productError: productResult.synced ? null : productResult.reason,
    appointmentId: Number(appointment.appointmentId),
    waiting: compact(appointment.completionStatusDescription).toLowerCase() === 'waiting' ||
      (!appointment.fieldworkerId && !appointment.scheduledDate),
    customerCreated: customerResult?.customerCreated === true,
    jobCreated,
    appointmentCreated,
  };
}



