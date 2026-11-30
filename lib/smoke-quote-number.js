import {signBridge} from './smoke-booking-actions.js';
// Quote links keep their private tokens. Only these permanent numbers are displayed.
export function smokeQuoteNumber(quote = {}) {
  if (/^GS-SA-[PW]\d{6,}$/.test(String(quote.quote_number || ''))) return quote.quote_number;
  if (!String(quote.quote_token || '').startsWith('calc-') && /^\d+$/.test(String(quote.id || ''))) {
    return 'GS-SA-P' + String(quote.id).padStart(6, '0');
  }
  return 'Goldsure quote';
}

export async function attachSmokeQuoteNumber(quoteToken,quote,{env=process.env,fetchImpl=fetch}={}) {
  if (!String(quoteToken || '').startsWith('calc-')) return {...quote,quote_number:smokeQuoteNumber(quote)};
  if (/^GS-SA-W\d{6,}$/.test(String(quote.quote_number || ''))) return quote;
  if (!env.SMOKE_CALCULATOR_BRIDGE_SECRET) return quote;
  const body={action:'quote-reference',quote_token:String(quoteToken).slice(5)},timestamp=String(Date.now());
  const response=await fetchImpl('https://smokealarms.goldsure.com.au/api/smoke-alarm/booking-status',{
    method:'POST',headers:{'Content-Type':'application/json','x-goldsure-timestamp':timestamp,'x-goldsure-signature':signBridge(body,timestamp,env)},
    body:JSON.stringify(body),signal:AbortSignal.timeout(10000)
  });
  if(!response.ok)throw new Error('Website quote number could not be loaded.');
  const result=await response.json();
  if(!/^GS-SA-W\d{6,}$/.test(String(result.quote_number||'')))throw new Error('Website quote number is unavailable.');
  return {...quote,quote_number:result.quote_number};
}
