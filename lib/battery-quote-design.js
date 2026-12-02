import PDFDocument from 'pdfkit';
import {readFileSync} from 'node:fs';
import {expiresAt} from '../Battery/quotes/lifecycle.js';
import {batteryPricing,batteryPackageName,batteryPackageSubtitle,hasSpecificationDocuments} from '../Battery/quotes/pricing.js';

// Fixed, clearly labelled typical-household assumptions. They are NOT the customer's own bills.
// The quote builder collects no electricity details, so every performance figure below is generic.
export const DESIGN_ASSUMPTIONS=Object.freeze({
  importTariff:0.30,      // $/kWh bought from the grid
  feedInTariff:0.06,      // $/kWh export credit
  surplusKwhDay:14,       // average daily solar that would otherwise be exported
  eveningKwhDay:14,       // average daily evening and overnight home use
  roundTrip:0.95          // round-trip efficiency
});

const r2=n=>Math.round(n*100)/100;
export function designEstimate(p,pricing,a=DESIGN_ASSUMPTIONS){
  const usable=Number(p.usable_kwh||p.capacity_kwh)||0;
  const stored=Math.min(usable,a.surplusKwhDay);
  const delivered=Math.min(stored*a.roundTrip,a.eveningKwhDay);
  const usedFromSolar=delivered/a.roundTrip;
  const dailySaving=delivered*a.importTariff-usedFromSolar*a.feedInTariff;
  const yearlySaving=Math.max(0,Math.round(dailySaving*365));
  const kwhYear=Math.round(delivered*365);
  const payback=yearlySaving>0?r2(pricing.out/yearlySaving):null;
  return {usable,kwhYear,yearlySaving,payback};
}

const money=v=>'$'+Number(v).toLocaleString('en-AU',{minimumFractionDigits:2,maximumFractionDigits:2});
const date=v=>new Date(v).toLocaleDateString('en-AU',{day:'numeric',month:'long',year:'numeric',timeZone:'Australia/Sydney'});

export async function batteryDesignEstimatePdf(q){
  const doc=new PDFDocument({size:'A4',margin:50,bufferPages:true,info:{Title:`Battery design and performance estimate ${q.reference}`,Author:'Goldsure Pty Ltd'}});
  const chunks=[];const ready=new Promise((resolve,reject)=>{doc.on('data',v=>chunks.push(v));doc.on('end',()=>resolve(Buffer.concat(chunks)));doc.on('error',reject)});
  const L=50,W=495,ink='#111111',muted='#555555',gold='#8a6a1f';
  const clean=v=>String(v??'').replace(/[‐-―]/g,'-');
  const p=q.package_snapshot,detailed=hasSpecificationDocuments(p),pricing=batteryPricing(p),A=DESIGN_ASSUMPTIONS;
  const est=designEstimate(p,{out:p.oop},A);
  const system=batteryPackageName(p),inverter=detailed?batteryPackageSubtitle(p):`${p.inverter_kw}kW ${p.inverter_brand} Inverter · ${p.phase}`;
  const valid=date(q.expires_at||expiresAt(q.first_sent_at||q.sent_at||q.created_at));
  const header=()=>{
    doc.rect(0,0,596,92).fill('#000000');
    try{doc.image(readFileSync(new URL('../assets/goldsure-inverted-logo.jpg',import.meta.url)),L,16,{fit:[150,58]});}catch{doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(20).text('Goldsure',L,34)}
    doc.fillColor('#d1af59').font('Helvetica-Bold').fontSize(9).text('BATTERY DESIGN AND PERFORMANCE ESTIMATE',280,34,{width:265,align:'right'});
    doc.fillColor('#c1c9d4').font('Helvetica').fontSize(9).text(`Quote ${q.reference}`,280,50,{width:265,align:'right'});
    doc.y=112;
  };
  const room=h=>{if(doc.y+h>770){doc.addPage();header()}};
  const heading=t=>{room(40);doc.moveDown(.6);doc.fillColor(gold).font('Helvetica-Bold').fontSize(9).text(t.toUpperCase(),L,doc.y,{width:W,characterSpacing:.6});doc.moveTo(L,doc.y+3).lineTo(L+W,doc.y+3).lineWidth(.7).strokeColor('#d6c28a').stroke();doc.y+=10};
  const row=(k,v)=>{const h=Math.max(doc.heightOfString(clean(v),{width:340}),12)+6;room(h);const y=doc.y;doc.font('Helvetica').fontSize(9).fillColor(muted).text(k,L,y,{width:140});doc.font('Helvetica').fontSize(10).fillColor(ink).text(clean(v),L+150,y,{width:340});doc.y=y+h};
  const para=(t,size=9.5)=>{room(doc.heightOfString(clean(t),{width:W})+8);doc.font('Helvetica').fontSize(size).fillColor(ink).text(clean(t),L,doc.y,{width:W,lineGap:2});doc.moveDown(.4)};
  header();

  doc.font('Helvetica-Bold').fontSize(16).fillColor(ink).text('Battery design and performance estimate',L,doc.y,{width:W});doc.moveDown(.3);
  para(`Prepared for ${q.customer.name} for the proposed battery system in quote ${q.reference}. Issued ${date(q.sent_at||q.created_at)}. Valid until ${valid}.`);
  para('This is an estimate, not a guarantee. The performance figures use typical household assumptions listed below, not your own electricity bills. Your installer confirms the design at the site check before anything is installed.',9);

  heading('Customer and site');
  row('Customer',q.customer.name);row('Installation address',q.customer.address);
  row('Prepared by','Goldsure Pty Ltd, ABN 66 683 305 106, info@goldsure.com.au, 03 7050 2846');

  heading('Proposed system');
  row('Battery',[p.battery_manufacturer,p.battery_model].filter(Boolean).join(' ')||system);
  if(p.battery_quantity)row('Battery modules',String(p.battery_quantity));
  row(p.usable_kwh?'Usable capacity':'Battery capacity',`${p.usable_kwh||p.capacity_kwh} kWh`);
  if(p.battery_chemistry)row('Chemistry',p.battery_chemistry);
  row('Inverter',inverter);
  row('Phase',p.phase);
  row('Operation','Grid-connected. The battery stores surplus solar for evening use. Blackout backup is not included unless stated in your quotation.');
  row('Installation','By a licensed electrician and registered electrical contractor, with a Certificate of Electrical Safety.');

  heading('Price and STC discount');
  row('System price',money(pricing.gross));
  row('Federal STC discount',`${p.stcs} STCs x ${money(pricing.rate)} = -${money(pricing.deduction)}`);
  if(pricing.discount>0)row(pricing.discountLabel||'Discount','-'+money(pricing.discount));
  row('Total payable',money(p.oop)+({inclusive:' (GST included)',exclusive:' (GST excluded)'}[p.tax_treatment]||''));
  para('The STC discount is an estimate subject to eligibility and claim acceptance. The unit value of an STC can change. Your quotation sets the final price.',9);

  heading('Estimated performance (typical household)');
  if(est.yearlySaving>0){
    row('Energy the battery supplies',`About ${est.kwhYear.toLocaleString('en-AU')} kWh a year`);
    row('Estimated saving',`About ${money(est.yearlySaving).replace('.00','')} a year`);
    if(est.payback)row('Simple payback',`About ${est.payback.toFixed(1)} years on the total payable`);
  }else para('A performance figure is not available for this configuration.');
  para('How these figures are worked out',9.5);
  para(`Assumed solar that would otherwise be exported: ${A.surplusKwhDay} kWh a day. Assumed evening and overnight use: ${A.eveningKwhDay} kWh a day. Electricity bought at ${(A.importTariff*100).toFixed(0)} c/kWh and exported at ${(A.feedInTariff*100).toFixed(0)} c/kWh. Round-trip efficiency ${(A.roundTrip*100).toFixed(0)}%. The saving is the evening electricity you no longer buy, less the export credit you give up. Payback is the total payable divided by the yearly saving, with no allowance for finance costs or tariff changes. Savings can fall over time as batteries age.`,9);
  para('Your own saving depends on how much solar you have, when you use power and your electricity plan. It can be higher or lower. Ask us to recalculate it with your own bills.',9);

  heading('Confirmed at the site check');
  para('Battery location and clearances from doors, windows and other equipment, switchboard condition and capacity, existing solar and inverter compatibility, network connection approval and export limit, and any asbestos or access issues. If the site check finds anything that changes this design or the price, you are told before any work starts and nothing extra is charged without your signed agreement.',9);

  heading('Warranty and agreement');
  para('Manufacturer warranty terms for the battery and inverter are on the product documents linked from your quotation. Workmanship warranty and all other terms are in the Sales and Installation Agreement, which you receive and sign before installation. Accepting the quotation is not the agreement.',9);

  const pages=doc.bufferedPageRange();
  for(let i=pages.start;i<pages.start+pages.count;i++){doc.switchToPage(i);doc.page.margins.bottom=0;doc.font('Helvetica').fontSize(8).fillColor(muted).text(`Goldsure Pty Ltd | ABN 66 683 305 106 | ${q.reference} | Page ${i+1} of ${pages.count}`,L,800,{width:W,align:'center',lineBreak:false})}
  doc.end();return ready;
}
