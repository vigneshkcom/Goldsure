import PDFDocument from 'pdfkit';
import {readFileSync} from 'node:fs';
import {expiresAt} from '../Battery/quotes/lifecycle.js';
import {batteryPricing,batteryPackageName,batteryPackageSubtitle,hasSpecificationDocuments} from '../Battery/quotes/pricing.js';
import {batteryStcs} from '../Battery/quotes/stc.js';

// Goldsure's standard typical-home assumptions. They are NOT the customer's own bills: the quote builder
// collects no electricity details. The same assumptions and method are used in the NETCC example estimate.
export const DESIGN_ASSUMPTIONS=Object.freeze({
  solarKwhYear:9100,        // 6.6 kW system, typical Melbourne conditions
  solarKw:6.6,
  dayKwh:8,                 // use during sunlight hours
  eveningKwh:16,            // use in the evening and overnight
  importTariff:0.30,        // $/kWh bought
  feedInTariff:0.06,        // $/kWh exported
  supplyChargeDay:1.00,     // $/day
  roundTrip:0.95,
  yearlyDecline:0.02,
  // Share of the year's solar produced in each month (Jan..Dec), typical for Melbourne.
  monthShare:[12.44,10.72,9.61,7.08,4.68,3.63,4.11,5.54,7.69,10.42,11.74,12.34].map(v=>v/100)
});
const DAYS=[31,28,31,30,31,30,31,31,30,31,30,31];
// Usable capacity where the package record does not state it. Dyness STACK100 Pro, 4 modules: 4 x 4.864 kWh.
const USABLE_BY_ID={'BAT-001':19.456};

export function usableKwh(p){return Number(p.usable_kwh)||USABLE_BY_ID[p.id]||Number(p.capacity_kwh)||0;}

export function designEstimate(p,price,a=DESIGN_ASSUMPTIONS){
  const usable=usableKwh(p);
  const useKwh=(a.dayKwh+a.eveningKwh)*365;
  const solar=a.solarKwhYear;
  const selfNo=Math.min(a.dayKwh*365,solar);
  const gridNo=useKwh-selfNo,exportNo=solar-selfNo;
  let supplied=0;
  DAYS.forEach((d,i)=>{const sd=solar*a.monthShare[i]/d;const charge=Math.min(usable,Math.max(0,sd-a.dayKwh));supplied+=Math.min(charge*a.roundTrip,a.eveningKwh)*d;});
  const gridWith=gridNo-supplied,exportWith=exportNo-supplied/a.roundTrip;
  const bill=(grid,exp)=>grid*a.importTariff+365*a.supplyChargeDay-exp*a.feedInTariff;
  const billNo=Math.round(bill(gridNo,exportNo)),billWith=Math.round(bill(gridWith,exportWith)),saving=billNo-billWith;
  const selfWith=solar-exportWith;
  const years=[];let total=0;
  for(let y=1;y<=20;y++){const s=saving*Math.pow(1-a.yearlyDecline,y-1);total+=s;years.push({y,saving:s,total,net:total-price});}
  const payback=saving>0?price/saving:null;
  let paybackDecline=null;{let cum=0;for(let y=1;y<=60;y++){const s=saving*Math.pow(1-a.yearlyDecline,y-1);if(cum+s>=price){paybackDecline=y-1+(price-cum)/s;break;}cum+=s;}}
  return {usable,useKwh,solar,gridNo,exportNo,gridWith,exportWith,selfNo:selfNo/solar,selfWith:selfWith/solar,billNo,billWith,saving,supplied,years,payback,paybackDecline};
}

const money0=v=>(v<0?'-':'')+'$'+Math.abs(Math.round(v)).toLocaleString('en-AU');
const money=v=>'$'+Number(v).toLocaleString('en-AU',{minimumFractionDigits:2,maximumFractionDigits:2});
const kwh=v=>Math.round(v).toLocaleString('en-AU')+' kWh';
const date=v=>new Date(v).toLocaleDateString('en-AU',{day:'numeric',month:'long',year:'numeric',timeZone:'Australia/Sydney'});

export async function batteryDesignEstimatePdf(q){
  const doc=new PDFDocument({size:'A4',margin:50,bufferPages:true,info:{Title:`Battery design and performance estimate ${q.reference}`,Author:'Goldsure Pty Ltd'}});
  const chunks=[];const ready=new Promise((resolve,reject)=>{doc.on('data',v=>chunks.push(v));doc.on('end',()=>resolve(Buffer.concat(chunks)));doc.on('error',reject)});
  const L=50,W=495,ink='#111111',muted='#555555',cream='#f4eedc';
  const clean=v=>String(v??'').replace(/[‐-―]/g,'-');
  const p=q.package_snapshot,detailed=hasSpecificationDocuments(p),pricing=batteryPricing(p),A=DESIGN_ASSUMPTIONS;
  const exclusive=p.tax_treatment==='exclusive';
  const price=exclusive?Math.round(Number(p.oop)*1.1*100)/100:Number(p.oop);
  const taxLabel={inclusive:' (GST included)',exclusive:' (GST excluded)'}[p.tax_treatment]||'';
  const E=designEstimate(p,price,A);
  const system=batteryPackageName(p),inverter=detailed?batteryPackageSubtitle(p):`${p.inverter_kw}kW ${p.inverter_brand} Inverter · ${p.phase}`;
  const issued=q.first_sent_at||q.sent_at||q.created_at,valid=date(q.expires_at||expiresAt(issued));
  const num=n=>n.toFixed(3).replace(/\.?0+$/,'');

  const header=()=>{
    doc.rect(0,0,596,80).fill('#000000');
    try{doc.image(readFileSync(new URL('../assets/goldsure-inverted-logo.jpg',import.meta.url)),L,14,{fit:[140,52]});}catch{doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(20).text('Goldsure',L,28)}
    doc.fillColor('#d1af59').font('Helvetica-Bold').fontSize(9).text('BATTERY DESIGN AND PERFORMANCE ESTIMATE',250,30,{width:295,align:'right'});
    doc.fillColor('#c1c9d4').font('Helvetica').fontSize(9).text(`Quote ${q.reference}`,250,45,{width:295,align:'right'});
    doc.y=98;
  };
  const room=h=>{if(doc.y+h>770){doc.addPage();header()}};
  const heading=t=>{room(60);doc.moveDown(.5);doc.fillColor(ink).font('Helvetica-Bold').fontSize(12).text(t,L,doc.y,{width:W});doc.moveTo(L,doc.y+2).lineTo(L+W,doc.y+2).lineWidth(.8).strokeColor('#b3862b').stroke();doc.y+=9};
  const para=(t,size=9.5,bold=false)=>{const s=clean(t);room(doc.heightOfString(s,{width:W,lineGap:1.5})+6);doc.font(bold?'Helvetica-Bold':'Helvetica').fontSize(size).fillColor(ink).text(s,L,doc.y,{width:W,lineGap:1.5});doc.moveDown(.4)};
  const table=(head,rows,widths)=>{
    const hgt=row=>Math.max(...row.map((c,i)=>doc.font(i===0?'Helvetica-Bold':'Helvetica').fontSize(9).heightOfString(clean(c),{width:widths[i]-10})))+9;
    const draw=(row,isHead)=>{const h=hgt(row);room(h+2);const y=doc.y;let x=L;
      row.forEach((c,i)=>{
        if(isHead)doc.rect(x,y,widths[i],h).fill('#000000');
        else{doc.rect(x,y,widths[i],h).fill(i===0?cream:'#ffffff');doc.rect(x,y,widths[i],h).lineWidth(.4).strokeColor('#cfcfcf').stroke();}
        doc.font(isHead||i===0?'Helvetica-Bold':'Helvetica').fontSize(9).fillColor(isHead?'#d1af59':ink).text(clean(c),x+5,y+4,{width:widths[i]-10});x+=widths[i];});
      doc.y=y+h};
    if(head)draw(head,true);rows.forEach(r=>draw(r,false));doc.moveDown(.5);
  };
  header();

  doc.font('Helvetica-Bold').fontSize(17).fillColor(ink).text('Battery Design and Performance Estimate',L,doc.y,{width:W});doc.moveDown(.15);
  doc.font('Helvetica').fontSize(11).fillColor(muted).text(`${num(E.usable)} kWh battery with ${p.inverter_kw} kW inverter`,L,doc.y,{width:W});doc.moveDown(.2);
  para('Goldsure Pty Ltd  |  ABN 66 683 305 106  |  Attachment B to the Battery Sales and Installation Agreement',9);

  heading('1. Prepared for');
  table(null,[['Addressed to',`${q.customer.name}  |  ${q.customer.address}`],['Prepared by','Goldsure Pty Ltd, info@goldsure.com.au, 03 7050 2846'],['Prepared on',date(issued)],['Offer valid until',valid]],[150,345]);
  para('These figures use Goldsure\'s standard typical-home assumptions (section 8), not your own electricity bills. They are estimates, not guarantees. Ask us to recalculate with your own bills for a result based on your home.',9);

  heading('2. The property and the typical home used');
  table(null,[
    ['Property',q.customer.address],
    ['Electricity network','Confirmed in the network connection application'],
    ['Supply',`${p.phase}, existing switchboard (confirmed at the site check)`],
    ['Existing solar (assumed)',`${A.solarKw} kW system producing about ${A.solarKwhYear.toLocaleString('en-AU')} kWh a year`],
    ['Daily electricity use (assumed)',`About ${A.dayKwh+A.eveningKwh} kWh a day (${A.dayKwh} kWh during sunlight hours and ${A.eveningKwh} kWh in the evening and overnight)`],
    ['Electricity prices (assumed)',`Usage ${Math.round(A.importTariff*100)} cents/kWh, solar export ${Math.round(A.feedInTariff*100)} cents/kWh, supply charge ${money(A.supplyChargeDay)} a day`],
    ['What the customer wants','Use more of their own solar in the evening and reduce the power bought from the grid. Blackout backup is not included']
  ],[150,345]);

  heading('3. The proposed system');
  table(null,[
    ['Battery',[p.battery_manufacturer,p.battery_model].filter(Boolean).join(' ')||system],
    ['Capacity',`${num(E.usable)} kWh${p.usable_kwh?' usable':' used for these estimates'}${p.battery_quantity?`, ${p.battery_quantity} modules`:''}`],
    ['Inverter',inverter],
    ['System efficiency',`Battery round-trip efficiency ${Math.round(A.roundTrip*100)}%`],
    ['Export limit','As approved by the network'],
    ['Operating mode','Grid-connected self-consumption. Solar supplies the home first, then charges the battery, and the battery supplies the home in the evening'],
    ['Backup','Not included. This system will not power the home in a blackout unless your quotation says backup is included'],
    ['Network connection','Goldsure applies for the network connection approval. Installation does not start until it is approved'],
    ['Installation and workmanship warranty','Licensed electrician and registered electrical contractor, with the Victorian Certificate of Electrical Safety and independent inspection. Workmanship warranty: 5 years from commissioning']
  ],[150,345]);

  heading('4. Battery location');
  para('The battery location is confirmed at the site check. Goldsure records the exact location with photos, the distance to the switchboard and the clearances from doors, windows and other equipment, and confirms they meet AS/NZS 5139 and the manufacturer\'s requirements. If the site check changes this design, Goldsure tells you before any work starts.');

  heading('5. Estimated performance');
  para('These results use the typical home and the assumptions in section 8. They are estimates, not guarantees.',9);
  table(['Per year','Without battery','With battery'],[
    ['Solar generated (existing system)',kwh(E.solar),kwh(E.solar)],
    ['Electricity bought from the grid',kwh(E.gridNo),kwh(E.gridWith)],
    ['Solar exported to the grid',kwh(E.exportNo),kwh(E.exportWith)],
    ['Share of solar used at home',Math.round(E.selfNo*100)+'%',Math.round(E.selfWith*100)+'%'],
    ['Estimated electricity bill',money0(E.billNo),money0(E.billWith)],
    ['Estimated saving','',`${money0(E.saving)} a year`]
  ],[195,150,150]);
  para(`The battery supplies about ${Math.round(E.supplied).toLocaleString('en-AU')} kWh a year to the home. It does more in summer, when there is plenty of spare solar, and less in winter, when there is not.`,9);

  heading('6. Savings over 20 years');
  para(`This assumes electricity prices stay the same and the saving drops ${Math.round(A.yearlyDecline*100)}% each year as the battery ages. Real prices usually change, which would change these figures.`,9);
  table(['Year','Saving in that year','Total saved so far','Total saved less price'],
    E.years.filter(r=>[1,5,10,15,20].includes(r.y)).map(r=>[String(r.y),money0(r.saving),money0(r.total),money0(r.net)]),[60,145,145,145]);

  heading('7. Cost, federal discount and payback');
  const est=batteryStcs(E.usable,'2026-12-31');
  table(null,[
    ['Package',`${p.id}: ${system} with ${inverter}`],
    ['Price after the estimated federal discount (incl. GST)',money(price)+taxLabel],
    ['Simple payback (price divided by yearly saving)',E.payback?`About ${E.payback.toFixed(1)} years`:'Not available'],
    ['Payback allowing for the saving dropping 2% a year',E.paybackDecline?`About ${E.paybackDecline.toFixed(1)} years`:'Not available']
  ],[200,295]);
  room(150);para('How the federal discount (STCs) is estimated',9.5,true);
  const w1=Math.min(E.usable,14),w2=Math.min(Math.max(E.usable-14,0),14),w3=Math.min(Math.max(E.usable-28,0),22);
  const stcRows=[['Usable capacity',`${num(E.usable)} kWh`],['Certificate rate, installs May to Dec 2026','6.8 per kWh of usable capacity (Clean Energy Regulator)'],[`First ${num(w1)} kWh at 100%`,`${num(w1)} x 6.8 = ${(w1*6.8).toFixed(1)}`]];
  if(w2>0)stcRows.push([`Next ${num(w2)} kWh at 60%`,`${num(w2)} x 60% x 6.8 = ${(w2*0.6*6.8).toFixed(1)}`]);
  if(w3>0)stcRows.push([`Next ${num(w3)} kWh at 15%`,`${num(w3)} x 15% x 6.8 = ${(w3*0.15*6.8).toFixed(1)}`]);
  stcRows.push(['Estimated certificates',`${est!==null?`About ${est} (`:'('}Goldsure’s quote uses ${p.stcs} certificates at ${money(pricing.rate)} each, ${money(pricing.deduction)} in total)`]);
  table(['Step','Calculation'],stcRows,[200,295]);
  para('The rate is lower for installations from 1 January 2027 (5.7). Your discount depends on your installation date, your eligibility, an approved battery and your solar system, and is an estimate until the claim is accepted.',9);

  heading('8. Assumptions and what this does not include');
  table(['Assumption','Value used'],[
    ['Solar generation',`${A.solarKwhYear.toLocaleString('en-AU')} kWh a year, based on a ${A.solarKw} kW system with typical Melbourne conditions`],
    ['Electricity prices',`${Math.round(A.importTariff*100)} cents/kWh bought, ${Math.round(A.feedInTariff*100)} cents/kWh exported, ${money(A.supplyChargeDay)} a day supply charge. Prices assumed not to change`],
    ['Battery',`${num(E.usable)} kWh, ${Math.round(A.roundTrip*100)}% round-trip efficiency, charged only from spare solar`],
    ['Method','Daily averages for each month, using the daily use in section 2. Real homes vary day to day with weather and use'],
    ['Source of discount rates','Clean Energy Regulator solar batteries page']
  ],[150,345]);
  para('Not included: blackout backup, switchboard or meter work not listed in your written quote.',9);
  para('The design may change after the site check if the site differs from what we expected. This system is designed for the location confirmed at the site check and should not be moved without a professional.',9);
  para('End of life: the battery\'s expected life follows the manufacturer warranty. Removal and disposal at the end of its life may cost extra. Please ask us about disposal options.',9);
  para('This estimate is based on the assumptions above and is not a guarantee of savings. Actual results depend on your electricity use, tariff, weather, solar system and battery settings.',9);

  const pages=doc.bufferedPageRange();
  for(let i=pages.start;i<pages.start+pages.count;i++){doc.switchToPage(i);doc.page.margins.bottom=0;doc.font('Helvetica').fontSize(8).fillColor(muted).text(`Goldsure Pty Ltd | ABN 66 683 305 106 | ${q.reference} | Page ${i+1} of ${pages.count}`,L,800,{width:W,align:'center',lineBreak:false})}
  doc.end();return ready;
}
