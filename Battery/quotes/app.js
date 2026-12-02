import {responseState,acceptanceOf,expiresAt,depositOf} from './lifecycle.js';
let addressLoading=false;

async function initAddressSuggestions(){

 if(addressLoading)return;addressLoading=true;

 const help=document.getElementById('address-help');

 const unavailable=()=>{help.textContent='Address suggestions unavailable. Enter the full address manually.';addressLoading=false;};

 const attach=()=>{try{

  const input=document.getElementById('customer-address'),service=new google.maps.places.AutocompleteService();

  const results=document.createElement('div');results.id='address-suggestions';results.className='address-suggestions';results.setAttribute('role','listbox');results.setAttribute('aria-label','Google address suggestions');results.hidden=true;input.parentElement.append(results);

  input.setAttribute('role','combobox');input.setAttribute('aria-autocomplete','list');input.setAttribute('aria-controls',results.id);input.setAttribute('aria-expanded','false');

  let timer,version=0,active=-1,predictions=[];

  const close=()=>{results.hidden=true;input.setAttribute('aria-expanded','false');input.removeAttribute('aria-activedescendant');active=-1;};

  const choose=index=>{const prediction=predictions[index];if(!prediction)return;++version;clearTimeout(timer);input.value=prediction.description;pendingQuote=null;close();help.textContent='Address selected from Google. Check any unit number.';renderPreview();};

  input.addEventListener('input',()=>{clearTimeout(timer);const current=++version,query=input.value.trim();close();if(query.length<3){help.textContent='Start typing to find an Australian address.';return;}help.textContent='Searching Google addresses…';timer=setTimeout(()=>service.getPlacePredictions({input:query,componentRestrictions:{country:'au'},types:['address']},(items,status)=>{

   if(current!==version)return;results.replaceChildren();predictions=items||[];

   if(status!=='OK'||!predictions.length){help.textContent=status==='ZERO_RESULTS'?'No matching address found. Continue typing or enter it manually.':'Google address lookup is unavailable. Enter the full address manually.';return;}

   predictions.forEach((prediction,index)=>{const button=document.createElement('button');button.type='button';button.id='address-option-'+index;button.setAttribute('role','option');button.setAttribute('aria-selected','false');button.textContent=prediction.description;button.addEventListener('mousedown',event=>event.preventDefault());button.onclick=event=>{event.preventDefault();choose(index);};results.append(button);});

   const credit=document.createElement('small');credit.textContent='Powered by Google';results.append(credit);results.hidden=false;input.setAttribute('aria-expanded','true');help.textContent='Choose the matching address below.';

  }),250);});

  input.addEventListener('keydown',event=>{if(results.hidden)return;if(event.key==='Escape'){close();return;}if(event.key==='Enter'&&active>=0){event.preventDefault();choose(active);return;}if(!['ArrowDown','ArrowUp'].includes(event.key))return;event.preventDefault();active=(active+(event.key==='ArrowDown'?1:-1)+predictions.length)%predictions.length;results.querySelectorAll('button').forEach((button,index)=>button.setAttribute('aria-selected',String(index===active)));input.setAttribute('aria-activedescendant','address-option-'+active);});

  input.addEventListener('blur',()=>setTimeout(()=>{++version;close();},150));

  help.textContent='Start typing and choose a Google address suggestion.';

 }catch{unavailable();}};

 try{if(window.google?.maps?.places){attach();return;}const response=await fetch('/api/smoke-alarms/google-key');if(!response.ok)throw Error();const {key}=await response.json();if(!key)throw Error();window.initBatteryAddressAutocomplete=attach;const script=document.createElement('script');script.src='https://maps.googleapis.com/maps/api/js?key='+encodeURIComponent(key)+'&libraries=places&loading=async&callback=initBatteryAddressAutocomplete';script.onerror=unavailable;document.head.append(script);}catch{unavailable();}

}

import {batteryPricing,priceAdjustment,batteryPackageName,batteryPackageSubtitle,batteryDocumentLabel,hasSpecificationDocuments,brighteFinance} from './pricing.js';

const $=id=>document.getElementById(id),endpoint='/api/battery/request-callback?module=quotes';
let adminSessionToken='';

const selected=new Set();let visibleIds=[];
const state={packages:[],documents:[],settings:{},quotes:[],session:null,selected:null,review:null,editing:null,preview:false};

const currency=n=>new Intl.NumberFormat('en-AU',{style:'currency',currency:'AUD',maximumFractionDigits:2}).format(Number(n)||0);

const dates=v=>new Date(v).toLocaleDateString('en-AU',{day:'2-digit',month:'short',year:'numeric',timeZone:'Australia/Sydney'});

const packageName=p=>batteryPackageName(p);

const tax={unspecified:'',inclusive:'GST included',exclusive:'GST excluded'};

function el(tag,text,className){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;}

function message(text,error=false){$('global-message').textContent=text;$('global-message').hidden=!text;$('global-message').classList.toggle('error',error);}

async function request(action,data=null){const options={headers:{'x-battery-session':adminSessionToken}};let url=endpoint+'&action='+encodeURIComponent(action);if(data!==null){options.method='POST';options.headers['Content-Type']='application/json';options.body=JSON.stringify(data);}const response=await fetch(url,options);const result=await response.json();if(!response.ok){throw new Error(result.error||'Could not complete this action.');}return result;}

async function getQuoteAction(action,id){const r=await fetch(`${endpoint}&action=${action}&id=${encodeURIComponent(id)}`,{headers:{'x-battery-session':adminSessionToken}});const value=await r.json();if(!r.ok)throw new Error(value.error);return value;}

async function load(){try{const data=await request('bootstrap');Object.assign(state,data);state.selected=state.packages.find(p=>p.id===state.selected?.id&&p.active)||state.packages.find(p=>p.active);$('app').hidden=false;$('agent-name').textContent=`${state.session.agent} · ${state.session.role}`;$('preview-banner').hidden=!state.preview;document.body.classList.toggle('is-preview',state.preview);document.querySelectorAll('.admin-only').forEach(n=>n.hidden=state.session.role!=='admin');renderPackages();resetPricing();renderPreview();initAddressSuggestions();await loadQuotes();return true;}catch(error){message(error.message,true);return false;}}

function tab(name){document.querySelectorAll('.tab').forEach(n=>n.hidden=n.id!=='tab-'+name);document.body.classList.toggle('view-builder',name==='builder');document.querySelectorAll('.tracker-nav [data-tab]').forEach(n=>n.classList.toggle('is-active',n.dataset.tab===name));history.replaceState(null,'','?view='+name);message('');if(name==='tracker')loadQuotes().catch(e=>message(e.message,true));}

document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>tab(b.dataset.tab));document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>$(b.dataset.close).close());

function renderPackages(){

 $('package-cards').replaceChildren();for(const p of state.packages.filter(p=>p.active)){const button=el('button',undefined,'package-card'+(state.selected?.id===p.id?' selected':''));button.type='button';button.setAttribute('aria-pressed',String(state.selected?.id===p.id));const copy=el('div',undefined,'card-copy');copy.append(el('strong',packageName(p)),el('small',batteryPackageSubtitle(p)));const price=el('div',currency(p.oop),'card-price');price.append(el('small',`${p.stcs} STCs`));button.append(el('span','','radio'),copy,price);button.onclick=()=>{state.selected=p;pendingQuote=null;resetPricing();renderPackages();renderPreview();};$('package-cards').append(button);}

 if(!state.packages.some(p=>p.active))$('package-cards').append(el('p','No active packages. Ask an administrator to add one.','empty'));



}

function renderPreview(){const p=state.selected;$('save-quote').disabled=!p;if(!p)return;$('preview-name').textContent=$('customer-name').value||'Your customer';$('preview-address').textContent=$('customer-address').value||'Installation address';$('preview-battery').textContent=packageName(p);$('preview-inverter').textContent=hasSpecificationDocuments(p)?batteryPackageSubtitle(p):`${p.inverter_kw}kW ${p.inverter_brand} Inverter`;$('preview-phase').textContent=p.phase;const pricing=batteryPricing(p),adj=priceAdjustment({gross_amount:pricing.gross,stc_deduction:pricing.deduction},currentPricing());$('price-error').hidden=!adj.error;$('price-error').textContent=adj.error||'';const gross=adj.gross_amount??pricing.gross,discount=adj.discount_amount||0,oop=adj.error?pricing.oop:(adj.oop??pricing.oop);$('preview-gross').textContent=currency(gross);$('preview-deduction').textContent='−'+currency(pricing.deduction);$('preview-stc-calculation').textContent=`${p.stcs} STCs × ${currency(pricing.rate)}`;$('preview-discount-row').hidden=!discount;$('preview-discount-label').textContent=adj.discount_label||'Goldsure discount';$('preview-discount').textContent='−'+currency(discount);$('preview-price').textContent=currency(oop);const finance=$('brighte-finance').checked?brighteFinance(oop):null;$('brighte-builder').hidden=!finance;$('preview-finance').hidden=!finance;$('preview-price-label').textContent=finance?'System purchase price':'Customer out-of-pocket';if(finance){const repayment=`${currency(finance.estimated_fortnightly_repayment)} per fortnight × ${finance.repayment_count} repayments`;$('brighte-builder-total').textContent=currency(finance.estimated_total_repayments);$('brighte-builder-repayment').textContent=repayment;$('preview-finance-total').textContent=currency(finance.estimated_total_repayments);$('preview-finance-repayment').textContent=repayment}$('save-quote').disabled=Boolean(adj.error);$('preview-stcs').textContent=`${p.stcs} certificates`;$('preview-tax').textContent=tax[state.settings.tax_treatment]||'';const docs=p.document_ids.map(id=>state.documents.find(d=>d.id===id)).filter(Boolean);const expected=hasSpecificationDocuments(p)?['battery','inverter','general']:['battery','inverter'];const missing=expected.filter(kind=>!docs.some(d=>d.kind===kind));$('preview-documents').textContent=missing.length?`Product documents pending (${missing.join(', ')}).`:`Product documentation ready. The customer email includes individual PDF download links.`;$('preview-documents').classList.toggle('ready',!missing.length);$('preview-notes').textContent=$('customer-notes').value;$('preview-notes').hidden=!$('customer-notes').value;}

['customer-name','customer-address','customer-notes'].forEach(id=>$(id).addEventListener('input',renderPreview));

let pendingQuote=null;
const currentPricing=()=>({oop:$('price-final').value});
function resetPricing(){const p=state.selected;$('price-final').value=p?String(batteryPricing(p).oop):'';}
['price-final','brighte-finance'].forEach(id=>$(id).addEventListener('input',renderPreview));
$('price-reset').onclick=()=>{pendingQuote=null;resetPricing();renderPreview();};


const sendSummary=result=>result.preview?'Preview send recorded. No customer email, SMS or live GHL lead was created.':`Quote emailed. ${result.sms?.status==='sent'?'SMS sent.':result.sms?.status==='skipped'?'SMS skipped: '+result.sms.reason:result.sms?'SMS needs attention: '+(result.sms.reason||result.sms.status):''} ${result.ghl_synced?'Battery lead synced to GHL.':'GHL needs attention; use Retry GHL sync in the tracker.'}`;

$('quote-form').addEventListener('input',()=>{pendingQuote=null;const filled=[...document.querySelectorAll('[name^=energy_]')].some(input=>input.value!=='');$('preview-energy').hidden=!filled;$('preview-energy').textContent='Savings estimate not available — additional usage details required.';});

$('quote-form').onsubmit=async e=>{e.preventDefault();const button=$('save-quote');button.disabled=true;button.textContent='Sending…';try{if(!(Number($('price-final').value)>0)){$('price-error').hidden=false;$('price-error').textContent='Enter the final price payable by the customer before sending.';$('price-final').focus();return;}const values=Object.fromEntries(new FormData(e.target));if(!pendingQuote){const data=await request('create-quote',{package_id:state.selected.id,customer:{name:values.name,email:values.email,phone:values.phone,address:values.address},pricing:currentPricing(),deposit:$('price-deposit').value||0,finance:$('brighte-finance').checked?{type:'brighte_green_loan'}:null,customer_notes:values.customer_notes,internal_notes:values.internal_notes,energy:Object.fromEntries(Object.entries(values).filter(([key])=>key.startsWith('energy_')).map(([key,value])=>[key.slice(7),value]))});pendingQuote=data.quote.id;}const result=await request('send',{id:pendingQuote,send_sms:$('send-sms').checked});pendingQuote=null;message(sendSummary(result));await loadQuotes();tab('tracker');message(sendSummary(result));}catch(error){message(error.message+' Check this quote in the tracker before trying again.',true);try{await loadQuotes();}catch{}}finally{button.disabled=false;button.textContent='Send quote';}};



const statusLabel=s=>({draft:'Draft',sending:'Sending',sent:'Sent',send_failed:'Send failed',delivery_uncertain:'Delivery uncertain',not_sent:'Not sent',pending:'Sync pending',failed:'Needs attention',synced:'Synced'}[s]||s);

async function loadQuotes(){state.quotes=(await request('quotes')).quotes;renderQuotes();}

function renderQuotes(){const search=$('quote-search').value.toLowerCase(),status=$('quote-status').value,response=$('quote-response').value;const rows=state.quotes.filter(q=>q.status!=='draft'&&(!status||q.status===status)&&(!response||responseState(q)===response)&&`${q.reference} ${q.customer.name} ${q.customer.email} ${q.customer.phone} ${q.customer.address} ${q.assessment_snapshot?.booking_reference||''} ${q.assessment_snapshot?.assessor||''}`.toLowerCase().includes(search));$('quote-rows').replaceChildren();const responseLabel={accepted:'Accepted',expired:'Expired',awaiting:'Awaiting'};for(const q of rows){const tr=el('tr'),pick=el('td'),box=el('input');box.type='checkbox';box.checked=selected.has(q.id);box.setAttribute('aria-label','Select '+q.reference);box.onchange=()=>{box.checked?selected.add(q.id):selected.delete(q.id);updateSelection();};pick.append(box);const ref=el('td');ref.append(el('div',q.reference,'td-name'));if(q.assessment_booking_id){const job=el('a',`${q.assessment_snapshot?.booking_reference||'Assessment'} · ${q.assessment_snapshot?.assessor||''}`,'td-sub');job.href='/Battery/iha/?job='+encodeURIComponent(q.assessment_booking_id);ref.append(job);}const customer=el('td');customer.append(el('div',q.customer.name,'td-name'),el('div',q.customer.email,'td-sub'));const pkg=el('td');pkg.append(el('div',packageName(q.package_snapshot),'td-name'),el('div',`${q.package_snapshot.inverter_kw}kW ${q.package_snapshot.inverter_brand}`,'td-sub'));const delivery=el('td');delivery.append(el('span',statusLabel(q.status),'status-text '+q.status));if(q.sent_at)delivery.append(el('div',`${q.send_count} send${q.send_count===1?'':'s'}`,'td-sub'));const resp=el('td');if(q.sent_at){const r=responseState(q);resp.append(el('span',responseLabel[r]||r,'badge badge-'+r),el('div','Valid until '+dates(q.expires_at||expiresAt(q.first_sent_at||q.sent_at)),'td-sub'));}else resp.append(el('span','—','td-date'));const ghl=el('td');ghl.append(el('span',statusLabel(q.ghl_status),'status-text '+q.ghl_status));const actions=el('td');const button=el('button','Open','view-btn');button.type='button';button.onclick=()=>review(q.id).catch(e=>message(e.message,true));actions.append(button);tr.append(pick,ref,customer,pkg,el('td',currency(q.package_snapshot.oop),'td-oop'),el('td',dates(q.created_at),'td-date'),delivery,resp,el('td',String(q.view_count||0),'td-date'),ghl,actions);$('quote-rows').append(tr);}if(!rows.length){const tr=el('tr'),td=el('td','No matching quotes yet. Save your first quote to get started.','empty-state');td.colSpan=11;tr.append(td);$('quote-rows').append(tr);}visibleIds=rows.map(q=>q.id);for(const id of [...selected])if(!state.quotes.some(q=>q.id===id))selected.delete(id);updateSelection();$('results-count').textContent=String(rows.length);$('tracker-stats').replaceChildren();const sent=state.quotes.filter(q=>q.sent_at),accepted=state.quotes.filter(q=>responseState(q)==='accepted'),pipeline=state.quotes.filter(q=>q.sent_at&&responseState(q)==='awaiting').reduce((n,q)=>n+(Number(q.package_snapshot.oop)||0),0);for(const [label,value,sub] of [['Open Proposals',currency(pipeline),'Sent quotes awaiting acceptance'],['Quotes Created',state.quotes.length,'All time'],['Quotes Sent',sent.length,'Emailed to customers'],['Accepted',accepted.length,sent.length?Math.round(accepted.length/sent.length*100)+'% conversion rate':'Conversion rate'],['Awaiting Acceptance',state.quotes.filter(q=>q.sent_at&&responseState(q)==='awaiting').length,'Within the 21 day validity'],['Needs Attention',state.quotes.filter(q=>['send_failed','delivery_uncertain','sending'].includes(q.status)||q.ghl_status==='failed'||['failed','uncertain'].includes(q.acceptance_email_status)).length,'Delivery or GHL issues']]){const card=el('div',undefined,'kpi-card');card.append(el('div',label,'kpi-label'),el('div',String(value),'kpi-val'),el('div',sub,'kpi-sub'));$('tracker-stats').append(card);}}

$('quote-search').oninput=renderQuotes;$('quote-status').onchange=renderQuotes;$('quote-response').onchange=renderQuotes;$('refresh-quotes').onclick=$('header-refresh').onclick=()=>loadQuotes().catch(e=>message(e.message,true));

async function review(id){const [{quote},email,history]=await Promise.all([getQuoteAction('quote',id),getQuoteAction('email-preview',id),getQuoteAction('events',id)]);state.review=quote;let alternative=$('review-alternative');if(!alternative){alternative=el('button','Create another quote','secondary');alternative.id='review-alternative';alternative.type='button';($('review-dialog').querySelector('.review-controls')||$('review-dialog')).prepend(alternative);}alternative.onclick=()=>{if(quote.assessment_booking_id){location.href='/Battery/iha/?job='+encodeURIComponent(quote.assessment_booking_id);return;}state.selected=state.packages.find(p=>p.id===quote.package_snapshot.id&&p.active)||state.packages.find(p=>p.active);pendingQuote=null;state.review=null;$('review-dialog').close();tab('builder');$('customer-name').value=quote.customer.name;$('customer-email').value=quote.customer.email;$('customer-phone').value=quote.customer.phone;$('customer-address').value=quote.customer.address;$('customer-notes').value=quote.customer_notes||'';renderPackages();resetPricing();renderPreview();};$('review-title').textContent=quote.reference;const accepted=acceptanceOf(quote);$('retry-acceptance').hidden=!accepted||quote.acceptance_email_status==='sent'&&quote.ghl_status==='synced';$('acceptance-effects-status').textContent=accepted?'Acceptance notification: '+(quote.acceptance_email_status||'not_sent')+(quote.acceptance_email_error?' · '+quote.acceptance_email_error:''):'';$('review-response').textContent=accepted?'Accepted by '+accepted.signer_name+' · '+new Date(accepted.accepted_at).toLocaleString('en-AU',{timeZone:'Australia/Sydney'}):quote.sent_at?(responseState(quote)==='expired'?'Expired · ':'Awaiting acceptance · ')+'Valid until '+dates(quote.expires_at||expiresAt(quote.first_sent_at||quote.sent_at)):'Not sent yet · Validity begins with the first successful send.';$('download-receipt').hidden=!(depositOf(quote)>0);$('download-agreement').hidden=!accepted;$('review-customer-link').hidden=!quote.sent_at;$('review-customer-link').href='/Battery/quote.html?token='+quote.public_token;$('review-status').textContent=`${statusLabel(quote.status)} · ${dates(quote.created_at)} · Prepared by ${quote.created_by}`;$('review-recipient').textContent=`${quote.customer.name}\n${quote.customer.email}`;$('review-recipient').style.whiteSpace='pre-line';$('email-preview').srcdoc=email.html;$('review-files').replaceChildren(el('li','Customer email includes individual documentation download links.'));for(const d of quote.package_snapshot.documents){$('review-files').append(el('li',quote.package_snapshot.id==='BAT-006'?batteryDocumentLabel(d):d.name));}const required=quote.package_snapshot.id==='BAT-006'?['battery','inverter','general']:['battery','inverter'];const missing=required.filter(kind=>!quote.package_snapshot.documents.some(d=>d.kind===kind));const warning=$('review-warning');warning.textContent=missing.length?`The matching ${missing.join(' and ')} documents are pending. They will be bundled automatically after they are supplied; staff won’t need to upload them here.`:state.preview?'Preview only. This simulates delivery; no customer emails or GHL changes will occur.':quote.ghl_error?`Email is ${statusLabel(quote.status).toLowerCase()}. GHL needs attention: ${quote.ghl_error}`:'The email contains the quotation link and individual PDF download links.';warning.classList.toggle('ready',!missing.length&&!quote.ghl_error);$('confirm-resend').checked=false;$('resend-label').hidden=quote.status!=='sent';const send=$('send-quote');send.textContent=state.preview?(quote.status==='sent'?'Simulate resend':'Simulate send'):(quote.status==='sent'?'Resend quote email':'Send quote email');send.dataset.blocked=String(Boolean(missing.length||responseState(quote)==='expired'||!state.email_configured||['sending','delivery_uncertain'].includes(quote.status)));send.disabled=send.dataset.blocked==='true'||quote.status==='sent';$('retry-ghl').hidden=!quote.sent_at||quote.ghl_status==='synced';$('resolve-delivery').hidden=state.session.role!=='admin'||!['sending','delivery_uncertain'].includes(quote.status);$('review-internal').hidden=!quote.internal_notes;$('review-internal').textContent='Internal notes · staff only\n'+quote.internal_notes;$('review-history').replaceChildren();for(const item of history.events){$('review-history').append(el('div',`${item.event_type.replaceAll('_',' ')} · ${dates(item.created_at)}`,'history-item'));}if(!history.events.length)$('review-history').append(el('p','No history yet.','muted small'));$('review-message').textContent=quote.last_error||'';if(!$('review-dialog').open)$('review-dialog').showModal();}

$('confirm-resend').onchange=()=>$('send-quote').disabled=$('send-quote').dataset.blocked==='true'||!$('confirm-resend').checked;

$('send-quote').onclick=async()=>{const button=$('send-quote');button.disabled=true;$('review-message').textContent='Sending…';try{const result=await request('send',{id:state.review.id,confirm_resend:$('confirm-resend').checked});await review(state.review.id);$('review-message').textContent=sendSummary(result);await loadQuotes();}catch(error){try{await review(state.review.id);await loadQuotes();}catch{}$('review-message').textContent=error.message;}finally{button.disabled=button.dataset.blocked==='true'||state.review.status==='sent';}};

$('download-agreement').onclick=async()=>{try{const q=state.review;const r=await fetch(`${endpoint}&action=agreement&id=${q.id}`,{headers:{'x-battery-session':adminSessionToken}});if(!r.ok){const data=await r.json();throw new Error(data.error);}const url=URL.createObjectURL(await r.blob());window.open(url,'_blank');setTimeout(()=>URL.revokeObjectURL(url),60000);}catch(error){$('review-message').textContent=error.message;}};
$('download-pdf').onclick=async()=>{try{const q=state.review;const r=await fetch(`${endpoint}&action=pdf&id=${q.id}`,{headers:{'x-battery-session':adminSessionToken}});if(!r.ok){const data=await r.json();throw new Error(data.error);}const url=URL.createObjectURL(await r.blob()),link=el('a');link.href=url;link.download=q.reference+'.pdf';link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);}catch(error){$('review-message').textContent=error.message;}};

const DEPOSIT_METHODS=['Bank transfer','Credit or debit card','Cash','Cheque'];
$('record-deposit').onclick=async()=>{const q=state.review;const current=depositOf(q);const amount=prompt('Deposit received (AUD). Enter 0 to remove the deposit:',current||'');if(amount===null||amount==='')return;let received='',method='';if(Number(amount)>0){received=prompt('Date the deposit was received (YYYY-MM-DD):',q.deposit_received_on||new Date().toISOString().slice(0,10));if(!received)return;method=prompt('How was it paid? '+DEPOSIT_METHODS.join(', '),q.deposit_method||'Bank transfer');if(!method)return;}try{await request('set-deposit',{id:q.id,amount,received:received.trim(),method:method.trim()});await review(q.id);await loadQuotes();$('review-message').textContent=Number(amount)>0?'Deposit recorded.':'Deposit removed.';}catch(error){$('review-message').textContent=error.message;}};
$('download-receipt').onclick=async()=>{const q=state.review;try{const r=await fetch(`${endpoint}&action=deposit-receipt&id=${q.id}`,{headers:{'x-battery-session':adminSessionToken}});if(!r.ok){const data=await r.json();throw new Error(data.error);}const url=URL.createObjectURL(await r.blob()),link=el('a');link.href=url;link.download=q.reference+'-deposit-receipt.pdf';link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);}catch(error){$('review-message').textContent=error.message;}};

$('retry-ghl').onclick=async()=>{const button=$('retry-ghl');button.disabled=true;try{await request('retry-ghl',{id:state.review.id});await review(state.review.id);await loadQuotes();}catch(error){$('review-message').textContent=error.message;}finally{button.disabled=false;}};

$('resolve-delivery').onclick=async()=>{const resolution=prompt('After checking the email provider, enter SENT or NOT SENT.');if(!['SENT','NOT SENT'].includes(resolution))return;const evidence=prompt('Record the provider message ID or delivery-check evidence:');if(!evidence)return;const confirmed_sent_at=resolution==='SENT'?prompt('Original provider-confirmed send timestamp (ISO 8601 with timezone):',state.review.first_sent_at||state.review.sent_at||''):undefined;if(resolution==='SENT'&&!confirmed_sent_at)return;try{await request('resolve-delivery',{id:state.review.id,resolution:resolution==='SENT'?'confirmed_sent':'confirmed_not_sent',evidence,confirmed_sent_at});await review(state.review.id);await loadQuotes();}catch(error){$('review-message').textContent=error.message;}};

const DELETE_DIALOG_HTML='<dialog id="delete-dialog"><div class="dialog-heading"><div><p class="eyebrow">DELETE QUOTES</p><h2>Delete the selected quotes?</h2></div><button class="secondary" type="button" data-close="delete-dialog">Close</button></div><div class="dialog-body"><p class="muted">These quotes and their history will be removed for good. Accepted quotes cannot be deleted.</p><ul id="delete-list" class="delete-list"></ul><label>Portal PIN<input id="delete-pin" type="password" inputmode="numeric" autocomplete="off" placeholder="Enter PIN"></label><p id="delete-error" class="price-error" role="alert" hidden></p><div class="dialog-actions"><button class="secondary" type="button" data-close="delete-dialog">Cancel</button><button id="delete-confirm" class="primary danger" type="button">Delete quotes</button></div></div></dialog>';
// Fill in any delete controls the page HTML does not have (for example a cached older copy of this page), so the tracker never breaks.
function ensureDeleteUi(){
 const head=document.querySelector('#tab-tracker thead tr');
 if(head&&!$('sel-all')){const th=el('th',undefined,'sel-col'),box=el('input');box.type='checkbox';box.id='sel-all';box.setAttribute('aria-label','Select all shown quotes');th.append(box);head.prepend(th);}
 if(!$('delete-selected')){const bar=document.querySelector('#tab-tracker .table-header-bar'),button=el('button','Delete selected','secondary danger-btn');button.id='delete-selected';button.type='button';button.hidden=true;const anchor=bar?.querySelector('.table-new');anchor?anchor.before(button):bar?.append(button);}
 if(!$('delete-dialog')){document.body.insertAdjacentHTML('beforeend',DELETE_DIALOG_HTML);$('delete-dialog').querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>$('delete-dialog').close());}
}
ensureDeleteUi();
function updateSelection(){const n=selected.size,b=$('delete-selected');b.hidden=!n;b.textContent=`Delete selected (${n})`;const all=$('sel-all');all.checked=visibleIds.length>0&&visibleIds.every(id=>selected.has(id));all.indeterminate=!all.checked&&visibleIds.some(id=>selected.has(id));}
$('sel-all').onchange=e=>{for(const id of visibleIds)e.target.checked?selected.add(id):selected.delete(id);renderQuotes();};
$('delete-selected').onclick=()=>{const list=$('delete-list');list.replaceChildren();for(const q of state.quotes.filter(q=>selected.has(q.id)))list.append(el('li',`${q.reference} · ${q.customer.name} · ${currency(q.package_snapshot.oop)} · ${statusLabel(q.status)}`));$('delete-pin').value='';$('delete-error').hidden=true;$('delete-confirm').disabled=false;$('delete-dialog').showModal();$('delete-pin').focus();};
$('delete-pin').addEventListener('keydown',e=>{if(e.key==='Enter')$('delete-confirm').click();});
$('delete-confirm').onclick=async()=>{const button=$('delete-confirm'),error=$('delete-error');error.hidden=true;if(!$('delete-pin').value){error.textContent='Enter the portal PIN.';error.hidden=false;return;}button.disabled=true;button.textContent='Deleting…';
 try{const result=await request('delete-quotes',{ids:[...selected],pin:$('delete-pin').value});selected.clear();$('delete-dialog').close();await loadQuotes();message(`${result.deleted.length} quote${result.deleted.length===1?'':'s'} deleted.`+(result.blocked.length?` Not deleted because they were accepted: ${result.blocked.join(', ')}.`:''));}
 catch(e){error.textContent=e.message;error.hidden=false;}finally{button.disabled=false;button.textContent='Delete quotes';}};
const requestedQuote=new URLSearchParams(location.search).get('quote');await load();const initial=new URLSearchParams(location.search).get('view');if(['builder','tracker'].includes(initial))tab(initial);const openId=requestedQuote;if(openId)await review(openId).catch(e=>message(e.message,true));
/* Prefill from an IHA booking: ?view=builder&name=&email=&phone=&address=&booking= */
{const q=new URLSearchParams(location.search);if(q.get('booking')||q.get('name')){const set=(id,v)=>{if(v&&$(id))$(id).value=v};set('customer-name',q.get('name'));set('customer-email',q.get('email'));set('customer-phone',q.get('phone'));set('customer-address',q.get('address'));const n=document.querySelector('[name=internal_notes]');if(n&&q.get('booking')&&!n.value)n.value='From assessment booking '+q.get('booking');renderPreview();}}



let ghlSearchTimer,ghlSearchVersion=0;

$('ghl-search').addEventListener('input',()=>{

 clearTimeout(ghlSearchTimer);const version=++ghlSearchVersion,q=$('ghl-search').value.trim();$('ghl-search-results').replaceChildren();$('ghl-search-results').hidden=true;

 if(q.length<2){$('ghl-search-status').textContent='Enter at least two characters to search GHL.';return;}

 $('ghl-search-status').textContent='Searching GHL…';

 ghlSearchTimer=setTimeout(async()=>{try{

  const response=await fetch(endpoint+'&action=ghl-search&q='+encodeURIComponent(q),{headers:{'x-battery-session':''}});const data=await response.json();if(version!==ghlSearchVersion)return;if(!response.ok)throw new Error(data.error||'GHL search is unavailable. You can enter details manually.');

  const results=$('ghl-search-results');for(const contact of data.contacts||[]){const button=el('button',undefined,'ghl-result');button.type='button';button.setAttribute('role','listitem');button.append(el('strong',contact.name||contact.email||contact.phone),el('small',[contact.phone,contact.email,contact.address].filter(Boolean).join(' · ')));button.onclick=()=>{pendingQuote=null;++ghlSearchVersion;$('customer-name').value=contact.name||'';$('customer-email').value=contact.email||'';$('customer-phone').value=contact.phone||'';$('customer-address').value=contact.address||'';$('ghl-search').value=contact.name||contact.phone||contact.email;results.hidden=true;results.replaceChildren();$('ghl-search-status').textContent='Customer details filled from GHL. Review the installation address before saving.';renderPreview();};results.append(button);}

  results.hidden=!(data.contacts||[]).length;$('ghl-search-status').textContent=(data.contacts||[]).length?'Choose the matching customer below.':'No matching customer found. Enter the customer details below.';

 }catch(error){if(version===ghlSearchVersion)$('ghl-search-status').textContent=error.message;}},300);

});

$('retry-acceptance').onclick=async()=>{const button=$('retry-acceptance');button.disabled=true;try{await request('retry-acceptance',{id:state.review.id});await review(state.review.id);await loadQuotes();}catch(error){$('review-message').textContent=error.message;}finally{button.disabled=false;}};
