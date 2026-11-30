import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
test('booking page opens customer status without a password or sending messages',async()=>{
 const html=await readFile(new URL('../smoke-alarms/booking-request.html',import.meta.url),'utf8');
 const script=html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
 const elements=new Map(),requests=[];
 const element=id=>{if(!elements.has(id))elements.set(id,{textContent:'',disabled:false,addEventListener(){}});return elements.get(id);};
 const context=vm.createContext({URLSearchParams,location:{search:'?token=calc-1234567890abcdef1234567890abcdef'},document:{getElementById:element},fetch:async(url,init={})=>{
   requests.push({url,init});return {ok:true,json:async()=>({customer_name:'Example',job_id:37547,ghl_accepted:true,paid:false,email_status:'pending',sms_status:'pending'})};
 }});
 vm.runInContext(script,context);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(elements.get('name').textContent,'Example');assert.equal(elements.get('send').disabled,false);
 assert.equal(requests.length,1);assert.equal(requests[0].init.method,undefined);
 assert.equal(elements.has('staffPassword'),false);assert.equal(elements.has('staffLogin'),false);
});
