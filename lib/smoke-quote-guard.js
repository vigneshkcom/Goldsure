export const duplicateQuoteMessage = 'This customer already has a quote for this property. Open Quote Tracker to update it, or choose Quote another property for a different address.';
export function quoteTrackerUrl(token) {
  return '/smoke-alarms/quote-tracker.html' + (token ? '?quote_token=' + encodeURIComponent(token) : '');
}
async function rpc(name,body,{env=process.env,fetchImpl=fetch}={}) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('Quote checking is unavailable. Please try again.');
  const response=await fetchImpl(env.SUPABASE_URL+'/rest/v1/rpc/'+name,{
    method:'POST',headers:{apikey:env.SUPABASE_SERVICE_ROLE_KEY,Authorization:'Bearer '+env.SUPABASE_SERVICE_ROLE_KEY,'Content-Type':'application/json'},
    body:JSON.stringify(body)
  });
  if(!response.ok)throw new Error('Could not check and save the quote. Please try again.');
  return response.json();
}
export function findExistingSmokeQuote(email,phone,options) {
  return rpc('find_smoke_customer_quote',{p_email:String(email||'').trim(),p_phone:String(phone||'').trim()},options);
}
export function reserveSmokeStaffQuote(quote,{updateToken=null,expectedRevision=null,...options}={}) {
  return rpc('reserve_smoke_staff_quote',{p_quote:quote,p_update_token:updateToken,p_expected_revision:expectedRevision},options);
}
export function quoteClaimError(claim) {
  if(claim.code==='CUSTOMER_ALREADY_HAS_QUOTE')return {error:duplicateQuoteMessage,code:claim.code,tracker_url:quoteTrackerUrl(claim.duplicate?.quote_token)};
  const messages={
    QUOTE_LOCKED:'This quote has already been accepted, paid or installed. It cannot be overwritten.',
    QUOTE_CHANGED:'This quote changed in another tab. Refresh Quote Tracker before sending an update.',
    CUSTOMER_MISMATCH:'Open the existing quote in Quote Tracker to send an update to the same customer.',
    QUOTE_NOT_FOUND:'Quote not found. Refresh Quote Tracker.',
    SOURCE_QUOTE_NOT_FOUND:'The original quote was not found. Refresh Quote Tracker.',
    PROPERTY_ADDRESS_REQUIRED:'Enter the complete address of the other property before sending its quote.',
    INVALID_CUSTOMER:'Enter a valid customer email and phone number.'
  };
  return {error:messages[claim.code]||'Could not save this quote.',code:claim.code};
}
export async function markSmokeQuoteDelivery(token,revision,status,{env=process.env,fetchImpl=fetch}={}) {
  const key=env.SUPABASE_SERVICE_ROLE_KEY;
  const response=await fetchImpl(env.SUPABASE_URL+'/rest/v1/quote_emails?quote_token=eq.'+encodeURIComponent(token)+'&quote_revision=eq.'+revision,{
    method:'PATCH',headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({quote_delivery_status:status})
  });
  if(!response.ok)console.error('[Smoke quote] Delivery status could not be saved',response.status);
}

export async function loadSmokeQuoteForUpdate(token,{env=process.env,fetchImpl=fetch}={}) {
  const key=env.SUPABASE_SERVICE_ROLE_KEY;
  if(!env.SUPABASE_URL||!key)throw new Error('Quote checking is unavailable.');
  const response=await fetchImpl(env.SUPABASE_URL+'/rest/v1/quote_emails?quote_token=eq.'+encodeURIComponent(token)+'&select=*&limit=1',{
    headers:{apikey:key,Authorization:'Bearer '+key}
  });
  if(!response.ok)throw new Error('Could not load the existing quote.');
  return (await response.json())[0]||null;
}
