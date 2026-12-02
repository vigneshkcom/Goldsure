import {bundledDocuments,attachBundledDocuments,bundledDocumentBytes} from './battery-quote-documents.js';
import {BatteryQuoteError} from './battery-quote-model.js';
export const BATTERY_DOCUMENT_BUCKET='battery-quote-documents';
export class BatteryQuoteStore {
 constructor(env=process.env,fetchImpl=fetch){this.env=env;this.fetch=fetchImpl;}
 async call(path,options={}){const {SUPABASE_URL:base,SUPABASE_SERVICE_ROLE_KEY:key}=this.env;if(!base||!key)throw new BatteryQuoteError('Quote storage needs Supabase service-role configuration.',503);return this.fetch(base+path,{...options,headers:{apikey:key,Authorization:`Bearer ${key}`,'Content-Type':'application/json',...options.headers},signal:AbortSignal.timeout(20000)});}
 async rows(table,filter=''){const r=await this.call(`/rest/v1/${table}?select=*&${filter}`);if(!r.ok)throw new BatteryQuoteError('Battery quote storage is unavailable. Apply the battery-quotations.sql migration and check server configuration.',503);return r.json();}
 async listPackages(){return attachBundledDocuments(await this.rows('battery_quote_packages','order=id.asc'));}
 async listDocuments(){return [...await this.rows('battery_quote_documents','order=created_at.desc'),...bundledDocuments()];}
 async settings(){return (await this.rows('battery_quote_settings','id=eq.default'))[0];}
 async deleteQuotes(ids){
  const list=ids.join(','),quotes=await this.quoteRows(`id=in.(${list})`);
  const hasAcceptance=q=>Array.isArray(q.acceptance)?q.acceptance.length>0:Boolean(q.acceptance);
  const blocked=quotes.filter(hasAcceptance),removable=quotes.filter(q=>!hasAcceptance(q));
  if(!removable.length)return {deleted:[],blocked:blocked.map(q=>q.reference)};
  const rm=removable.map(q=>q.id).join(',');
  // A booking may point at the quote; release it first. Ignore failure if the booking tables are not installed.
  try{await this.call(`/rest/v1/battery_iha_bookings?battery_quote_id=in.(${rm})`,{method:'PATCH',headers:{Prefer:'return=minimal'},body:JSON.stringify({battery_quote_id:null})});}catch{}
  const events=await this.call(`/rest/v1/battery_quote_events?quote_id=in.(${rm})`,{method:'DELETE',headers:{Prefer:'return=minimal'}});
  if(!events.ok)throw new BatteryQuoteError('Could not remove the quote history. Nothing was deleted.',502);
  const del=await this.call(`/rest/v1/battery_quotes?id=in.(${rm})`,{method:'DELETE',headers:{Prefer:'return=representation'}});
  if(!del.ok)throw new BatteryQuoteError('Could not delete the quotes. Ask an administrator to check the database.',502);
  return {deleted:(await del.json()).map(q=>q.reference),blocked:blocked.map(q=>q.reference)};
 }
 async quotes(){const all=[];for(let offset=0;;offset+=1000){const page=await this.quoteRows(`order=created_at.desc,id.asc&limit=1000&offset=${offset}`);all.push(...page);if(page.length<1000)return all;}}
 async createAssessmentQuote(row){const r=await this.call('/rest/v1/rpc/create_battery_assessment_quote',{method:'POST',body:JSON.stringify({p_quote:row})});if(!r.ok)throw new BatteryQuoteError('Could not confirm the saved quote. Reopen the assessment to check before trying again.',502);return r.json();}
 async quoteRows(filter){const r=await this.call('/rest/v1/battery_quotes?select=*,acceptance:battery_quote_acceptances(signer_name,accepted_at,consent_version)&'+filter);if(!r.ok)throw new BatteryQuoteError('Battery quote enhancements need their reviewed database migration before use.',503);return r.json();}
 async accept(token,signer){const r=await this.call('/rest/v1/rpc/accept_battery_quotation',{method:'POST',body:JSON.stringify({p_token:token,p_signer_name:signer})});if(!r.ok){const error=await r.json().catch(()=>({}));const known={'QUOTE_EXPIRED':'This quotation has expired. Please request a new quote.','QUOTE_NOT_SENT':'This quotation is not available for acceptance.','QUOTE_NOT_FOUND':'Quote not found.'};throw new BatteryQuoteError(known[error.message]||'Could not accept the quotation. Refresh the quote and try again.',error.message==='QUOTE_NOT_FOUND'?404:409);}return r.json();}
 async quote(id){return (await this.quoteRows(`id=eq.${encodeURIComponent(id)}`))[0];}
 async token(token){return (await this.quoteRows(`public_token=eq.${encodeURIComponent(token)}`))[0];}
 async write(table,row,{upsert=false}={}){const r=await this.call(`/rest/v1/${table}${upsert?'?on_conflict=id':''}`,{method:'POST',headers:{Prefer:`return=representation${upsert?',resolution=merge-duplicates':''}`},body:JSON.stringify(row)});if(!r.ok)throw new BatteryQuoteError('Could not save this record. Refresh and retry.',r.status===409?409:502);return (await r.json())[0];}
 async update(id,patch,guard={}){const filters=Object.entries(guard).map(([k,v])=>v===null?`${k}=is.null`:`${k}=eq.${encodeURIComponent(v)}`).join('&');const r=await this.call(`/rest/v1/battery_quotes?id=eq.${encodeURIComponent(id)}${filters?'&'+filters:''}`,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify(patch)});if(!r.ok)throw new BatteryQuoteError('Could not update this quote. Refresh to check its status.',502);return (await r.json())[0]||null;}
 async savePackage(row,expectedVersion){if(expectedVersion===undefined)return this.write('battery_quote_packages',{...row,version:1});const r=await this.call(`/rest/v1/battery_quote_packages?id=eq.${encodeURIComponent(row.id)}&version=eq.${Number(expectedVersion)}`,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({...row,version:Number(expectedVersion)+1,updated_at:new Date().toISOString()})});if(!r.ok)throw new BatteryQuoteError('Could not save package.',502);const [saved]=await r.json();if(!saved)throw new BatteryQuoteError('This package changed in another window. Refresh before editing.',409);return saved;}
 async upload(document,bytes){const check=await this.call(`/storage/v1/bucket/${BATTERY_DOCUMENT_BUCKET}`);if(!check.ok||(await check.json()).public!==false)throw new BatteryQuoteError('The battery document bucket must exist and be private before uploading.',503);const r=await this.call(`/storage/v1/object/${BATTERY_DOCUMENT_BUCKET}/${document.object_path}`,{method:'POST',headers:{'Content-Type':'application/pdf','x-upsert':'false'},body:bytes});if(!r.ok)throw new BatteryQuoteError('Could not store the document. Check private storage setup.',502);return this.write('battery_quote_documents',document);}
 async documentBytes(document){if(document.object_path.startsWith('repo:'))return bundledDocumentBytes(document,this.env,this.fetch);const r=await this.call(`/storage/v1/object/authenticated/${BATTERY_DOCUMENT_BUCKET}/${document.object_path}`);if(!r.ok)throw new BatteryQuoteError(`Could not read attachment: ${document.name}`,502);return Buffer.from(await r.arrayBuffer());}
 async uploadFile(path,bytes){const check=await this.call(`/storage/v1/bucket/${BATTERY_DOCUMENT_BUCKET}`);if(!check.ok||(await check.json()).public!==false)throw new BatteryQuoteError('The battery document bucket must exist and be private before storing agreements.',503);const r=await this.call(`/storage/v1/object/${BATTERY_DOCUMENT_BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`,{method:'POST',headers:{'Content-Type':'application/pdf','x-upsert':'false'},body:bytes});if(!r.ok)throw new BatteryQuoteError('Could not store the signed agreement. Check private storage setup.',502);}
 async fileBytes(path){const r=await this.call(`/storage/v1/object/authenticated/${BATTERY_DOCUMENT_BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`);if(!r.ok)throw new BatteryQuoteError('Could not read the signed agreement.',502);return Buffer.from(await r.arrayBuffer());}
 async event(row){return this.write('battery_quote_events',row);}
 async events(id){return this.rows('battery_quote_events',`quote_id=eq.${encodeURIComponent(id)}&order=created_at.desc&limit=100`);}
 async recordView(id){const r=await this.call('/rest/v1/rpc/record_battery_quote_view',{method:'POST',body:JSON.stringify({p_quote_id:id})});if(!r.ok)throw new BatteryQuoteError('Could not record view.',502);}
}
