import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {bookingWindowLimits,unavailableFor} from '../electrician-availability/availability.js';

const html=readFileSync(new URL('../electrician-availability/index.html',import.meta.url),'utf8');
const source=html.slice(html.indexOf('function setSessionCounts('),html.indexOf('function setCount('))+'\nthis.render=setSessionCounts;';
function element(tag,className='',textContent='') {
 return {tag,className,textContent,children:[],attributes:{},
  appendChild(child){child.parentElement=this;this.children.push(child);return child;},
  replaceChildren(){this.children=[];},
  setAttribute(name,value){this.attributes[name]=value;},
  querySelector(selector){return this.children.find(child=>child.className.split(' ').includes(selector.slice(1)))||null;},
  remove(){this.parentElement.children=this.parentElement.children.filter(child=>child!==this);}
 };
}
function render(name,counts,stale=false) {
 const context={createElement:element,bookingWindowLimits,unavailableFor};
 vm.runInNewContext(source,context);
 const chip=element('span','chip '+name),counter=element('span','chip-count');
 counter.dataset={date:'2026-12-18'};chip.appendChild(counter);
 context.render(counter,name,counts,stale);
 return {chip,sessions:chip.querySelector('.session-counts').children,render:()=>context.render(counter,name,counts,stale)};
}
test('eight-job day shows separate four-job hard caps and a DO NOT BOOK warning when full',()=>{
 const {sessions}=render('Nigel',{AM:4,PM:4,unknown:0});
 assert.equal(sessions[0].textContent,'4/4');assert.equal(sessions[1].textContent,'4/4');
 for(const session of sessions){assert.match(session.className,/full/);assert.match(session.title,/DO NOT BOOK/);}
});

test('Bradley afternoons show unavailable mornings and four PM slots while counts are pending',()=>{
 const {sessions}=render('Bradley',null);
 assert.equal(sessions[0].textContent,'N/A');
 assert.match(sessions[0].title,/Not available. DO NOT BOOK/);
 assert.equal(sessions[1].textContent,'-/4');
 assert.match(sessions[1].title,/Counts unverified/);
});
test('any Bradley morning bookings remain visible as overbooked',()=>{
 const {sessions}=render('Bradley',{AM:1,PM:2,unknown:0});
 assert.equal(sessions[0].textContent,'1/0');
 assert.match(sessions[0].className,/overbooked/);
 assert.equal(sessions[1].textContent,'2/4');
});

test('ten jobs in AM is overbooked by six even when PM is empty',()=>{
 const {sessions}=render('Nigel',{AM:10,PM:0,unknown:0});
 assert.match(sessions[0].className,/overbooked/);assert.equal(sessions[0].children[0].textContent,'+6');
 assert.match(sessions[0].title,/move 6 jobs/);assert.equal(sessions[1].textContent,'0/4');
 assert.doesNotMatch(sessions[1].className,/full|overbooked/);
});
test('John keeps his seven-job daily limit split four AM and three PM',()=>{
 const {sessions}=render('John',{AM:4,PM:2,unknown:0});
 assert.equal(sessions[0].textContent,'4/4');assert.match(sessions[0].title,/FULL/);
 assert.equal(sessions[1].textContent,'2/3');assert.match(sessions[1].title,/1 spaces left/);
});
test('missing and stale counts warn staff to check rather than claiming empty sessions',()=>{
 for(const counts of [null,{AM:0,PM:0,unknown:0}]) {
  const {sessions}=render('Nigel',counts,counts!==null);
  for(const session of sessions){assert.match(session.className,/unknown/);assert.match(session.title,/Counts unverified: DO NOT BOOK/);}
 }
});
test('refresh replaces warning rows and keeps unallocated booking times visible',()=>{
 const {chip,sessions,render:refresh}=render('Nigel',{AM:2,PM:1,unknown:1});
 assert.match(chip.querySelector('.session-warning').textContent,/1 time unknown/);
 refresh();assert.equal(chip.querySelector('.session-counts').children.length,2);
 assert.equal(chip.children.filter(child=>child.className==='session-warning').length,1);
});
