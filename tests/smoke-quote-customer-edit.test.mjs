import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
const source=await readFile(new URL('../smoke-alarms/quote-tracker.html',import.meta.url),'utf8');
const script=source.slice(source.indexOf('let updatingQuoteId=null;'),source.indexOf('</script>',source.indexOf('let updatingQuoteId=null;')));
const part=(type,long_name,short_name=long_name)=>({types:[type],long_name,short_name});
function setup(){
 const elements=new Map(); const get=id=>{
  if(!elements.has(id))elements.set(id,{value:'',textContent:'',checked:false,disabled:false,style:{},classList:{add(){},remove(){}}});
  return elements.get(id);
 };
 const quote={id:1,quote_token:'same-quote-token',quote_revision:3,customer_name:'Old Name',customer_email:'old@example.com',customer_phone:'0412345678',customer_address:'12 Example Street, Brisbane QLD 4000',service_type:'Installation Quote',alarm_qty:4,alarm_unit_price:98,ctrl_qty:0,grand_total_numeric:425,status:'sent'};
 let place,callback;const sent=[];
 const google={maps:{places:{Autocomplete:class{addListener(event,fn){callback=fn;}getPlace(){return place;}}}}};
 const ctx=vm.createContext({
  document:{getElementById:get},allQuotes:[quote],google,window:{google},
  showToast(){},renderKPIs(){},applyFilters(){},
  fetch:async(url,init)=>{sent.push({url,body:JSON.parse(init.body)});return {ok:true,json:async()=>({quote:{...quote,customer_name:'New Name',customer_email:'new@example.com',customer_phone:'0499887766',customer_address:'3/16 Moogerah Blvd, Redbank Plains QLD 4301'}})};}
 });
 vm.runInContext(script,ctx);ctx.openQuoteUpdate('1');
 return {ctx,get,quote,sent,select(components){place={address_components:components};callback();}};
}
const complete=[part('subpremise','3'),part('street_number','16'),part('route','Moogerah Boulevard','Moogerah Blvd'),part('locality','Redbank Plains'),part('postal_code','4301'),part('administrative_area_level_1','Queensland','QLD'),part('country','Australia','AU')];
test('update form loads all four customer fields and submits their edits with the original quote token',async()=>{
 const {ctx,get,sent,quote,select}=setup();
 assert.equal(get('quoteUpdateName').value,'Old Name');
 assert.equal(get('quoteUpdateEmail').value,'old@example.com');
 assert.equal(get('quoteUpdatePhone').value,'0412345678');
 assert.equal(get('quoteUpdateAddress').value,'12 Example Street, Brisbane QLD 4000');
 get('quoteUpdateName').value='New Name';get('quoteUpdateEmail').value='new@example.com';get('quoteUpdatePhone').value='0499887766';
 select(complete);
 await ctx.sendUpdatedQuote({preventDefault(){}});
 assert.equal(sent.length,1);
 assert.equal(sent[0].body.update_quote_token,'same-quote-token');
 assert.equal(sent[0].body.expected_revision,3);
 assert.equal(sent[0].body.customer_name,'New Name');assert.equal(sent[0].body.to_email,'new@example.com');
 assert.equal(sent[0].body.customer_phone,'0499887766');
 assert.equal(sent[0].body.customer_address,'3/16 Moogerah Blvd, Redbank Plains QLD 4301');
 assert.equal(quote.customer_email,'new@example.com');
});
test('editing the Google-selected address invalidates selection and blocks submission',async()=>{
 const {ctx,get,sent,select}=setup();select(complete);
 get('quoteUpdateAddress').value='16 Made Up Street, Brisbane QLD 4000';ctx.onQuoteUpdateAddressInput();
 await ctx.sendUpdatedQuote({preventDefault(){}});
 assert.equal(sent.length,0);assert.match(get('quoteUpdateError').textContent,/Google/);
});
test('incomplete Google result cannot replace the property address',async()=>{
 const {ctx,get,sent,select}=setup();
 get('quoteUpdateAddress').value='Moogerah Boulevard';ctx.onQuoteUpdateAddressInput();
 select(complete.filter(c=>!c.types.includes('street_number')));
 await ctx.sendUpdatedQuote({preventDefault(){}});
 assert.equal(sent.length,0);
});
test('unchanged legacy address can be retained while correcting contact details',async()=>{
 const {ctx,get,sent}=setup();get('quoteUpdateName').value='New Name';
 await ctx.sendUpdatedQuote({preventDefault(){}});
 assert.equal(sent.length,1);
 assert.equal(sent[0].body.customer_address,'12 Example Street, Brisbane QLD 4000');
});
