import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
const component=(type,long_name,short_name=long_name)=>({types:[type],long_name,short_name});
const components=[component('subpremise','3'),component('street_number','16'),component('route','Moogerah Boulevard','Moogerah Blvd'),component('locality','Redbank Plains'),component('administrative_area_level_1','Queensland','QLD'),component('postal_code','4301'),component('country','Australia','AU')];
const portal=await readFile(new URL('../accept-quote.html',import.meta.url),'utf8');
function portalContext(parts=components){
 const elements=new Map();
 const get=id=>{if(!elements.has(id))elements.set(id,{value:'',innerText:'',classList:{toggle(){}},focus(){}});return elements.get(id);};
 let listener;
 const google={maps:{places:{Autocomplete:class{addListener(_,fn){listener=fn;}getPlace(){return {address_components:parts,formatted_address:'ignored raw display'};}}}}};
 const ctx=vm.createContext({document:{getElementById:get},window:{google},google});
 vm.runInContext(portal.slice(portal.indexOf('let addressConfirmed'),portal.indexOf('async function loadGoogleAddressAutocomplete')),ctx);
 ctx.window.initPropertyAddressAutocomplete();listener();
 return {ctx,get};
}
test('portal saves canonical Google street, unit, suburb and postcode',()=>{
 const {ctx,get}=portalContext();
 assert.equal(get('propertyAddress').value,'3/16 Moogerah Blvd, Redbank Plains QLD 4301');
 assert.equal(get('propertyStreet').value,'3/16 Moogerah Blvd');
 assert.equal(vm.runInContext('addressConfirmed',ctx),true);
 vm.runInContext('clearAddressParts()',ctx);
 assert.equal(vm.runInContext('addressConfirmed',ctx),false);
});
for(const missing of ['street_number','route','country','postal_code']){
 test('portal rejects incomplete Google result without '+missing,()=>{
  const {ctx}=portalContext(components.filter(c=>!c.types.includes(missing)));
  assert.equal(vm.runInContext('addressConfirmed',ctx),false);
 });
}
test('portal does not silently accept stored or manually typed addresses',()=>{
 const submit=portal.slice(portal.indexOf('async function submitAcceptance'),portal.indexOf('function showAcceptedPayment'));
 assert.doesNotMatch(submit,/manuallyParsed|parseStoredAddress/);
 assert.match(submit,/if \(!addressConfirmed/);
 const prefill=portal.slice(portal.indexOf("document.getElementById('propertyAddress').value = row.customer_address"),portal.indexOf("showState('stateConfirm')"));
 assert.match(prefill,/clearAddressParts\(\)/);
});
