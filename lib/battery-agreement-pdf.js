import PDFDocument from 'pdfkit';
import {readFileSync} from 'node:fs';
import {expiresAt,depositOf} from '../Battery/quotes/lifecycle.js';
import {batteryPricing,batteryPackageName,batteryPackageSubtitle,hasSpecificationDocuments} from '../Battery/quotes/pricing.js';
import {AGREEMENT_VERSION,IMPORTANT,ACKNOWLEDGEMENTS,TERMS} from './battery-agreement-terms.js';

export {AGREEMENT_VERSION};
// Deposit Goldsure charges when none is recorded on the quote.
export const DEFAULT_DEPOSIT=500;
export const AGREEMENT_CONSENT_TEXT='I have read this Sales and Installation Agreement, including the price, the cancellation rights and the terms. I agree to it and sign it electronically by typing my name.';

const money=v=>'$'+Number(v).toLocaleString('en-AU',{minimumFractionDigits:2,maximumFractionDigits:2});
const day=v=>new Date(v).toLocaleDateString('en-AU',{day:'numeric',month:'long',year:'numeric',timeZone:'Australia/Sydney'});
const dateTime=v=>new Date(v).toLocaleString('en-AU',{day:'numeric',month:'long',year:'numeric',hour:'numeric',minute:'2-digit',timeZone:'Australia/Sydney'})+' (Sydney time)';
const clean=v=>String(v??'').replace(/[‐-―]/g,'-');

// signature: {name, signed_at, ip, user_agent} once signed; omitted for the preview shown before signing.
export async function batteryAgreementPdf(q,signature=null){
  const doc=new PDFDocument({size:'A4',margin:50,bufferPages:true,info:{Title:`Sales and Installation Agreement ${q.reference}`,Author:'Goldsure Pty Ltd'}});
  const chunks=[];const ready=new Promise((resolve,reject)=>{doc.on('data',v=>chunks.push(v));doc.on('end',()=>resolve(Buffer.concat(chunks)));doc.on('error',reject)});
  const L=50,W=495,ink='#111111',muted='#555555',gold='#8a6a1f';
  const p=q.package_snapshot,pricing=batteryPricing(p),detailed=hasSpecificationDocuments(p);
  const exclusive=p.tax_treatment==='exclusive';
  const inc=exclusive?Math.round(pricing.gross*1.1*100)/100:pricing.gross;
  const ex=exclusive?pricing.gross:Math.round(pricing.gross/1.1*100)/100,gst=Math.round((inc-ex)*100)/100;
  const total=exclusive?Math.round(Number(p.oop)*1.1*100)/100:Number(p.oop);
  const deposit=depositOf(q)>0?depositOf(q):DEFAULT_DEPOSIT,balance=Math.round((total-deposit)*100)/100;
  const system=batteryPackageName(p),inverter=detailed?batteryPackageSubtitle(p):`${p.inverter_kw}kW ${p.inverter_brand} Inverter · ${p.phase}`;
  const issued=q.first_sent_at||q.sent_at||q.created_at,valid=day(q.expires_at||expiresAt(issued));
  const ref=q.reference;

  const header=()=>{
    doc.rect(0,0,596,80).fill('#000000');
    try{doc.image(readFileSync(new URL('../assets/goldsure-inverted-logo.jpg',import.meta.url)),L,14,{fit:[140,52]});}catch{doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(20).text('Goldsure',L,28)}
    doc.fillColor('#d1af59').font('Helvetica-Bold').fontSize(9).text('BATTERY SALES AND INSTALLATION AGREEMENT',250,30,{width:295,align:'right'});
    doc.fillColor('#c1c9d4').font('Helvetica').fontSize(9).text(ref,250,45,{width:295,align:'right'});
    doc.y=100;
  };
  const room=h=>{if(doc.y+h>765){doc.addPage();header()}};
  const heading=t=>{room(44);doc.moveDown(.5);doc.fillColor(gold).font('Helvetica-Bold').fontSize(10).text(t,L,doc.y,{width:W});doc.moveTo(L,doc.y+2).lineTo(L+W,doc.y+2).lineWidth(.7).strokeColor('#d6c28a').stroke();doc.y+=8};
  const row=(k,v)=>{const val=clean(v),h=Math.max(doc.heightOfString(val,{width:335,lineGap:1}),11)+5;room(h);const y=doc.y;doc.font('Helvetica-Bold').fontSize(8.5).fillColor(muted).text(k,L,y,{width:150});doc.font('Helvetica').fontSize(9.5).fillColor(ink).text(val,L+160,y,{width:335,lineGap:1});doc.y=y+h};
  const para=(t,size=9,bold=false)=>{const s=clean(t);room(doc.heightOfString(s,{width:W,lineGap:1.5})+6);doc.font(bold?'Helvetica-Bold':'Helvetica').fontSize(size).fillColor(ink).text(s,L,doc.y,{width:W,lineGap:1.5});doc.moveDown(.35)};
  header();

  doc.font('Helvetica-Bold').fontSize(16).fillColor(ink).text('Battery Sales & Installation Agreement',L,doc.y,{width:W});doc.moveDown(.2);
  para(`Goldsure Pty Ltd | Quote and agreement ${ref} | Issued ${day(issued)} | Valid until ${valid}`,9);
  if(!signature)para('PREVIEW. This is the agreement you will sign when you accept your quotation online. It is not signed yet.',9,true);

  heading('Important consumer information');
  para('Before signing, review the full quote, these terms and the site-specific design and performance estimate emailed with your quotation. Ask us to explain any unclear item, additional charge, financing arrangement or incentive assumption.');
  for(const t of IMPORTANT)para(t,8.5);

  heading('A. Customer and contractor');
  row('Customer',q.customer.name);row('Installation address',q.customer.address);row('Customer contact',`${q.customer.phone}  |  ${q.customer.email}`);
  row('Contractor','Goldsure Pty Ltd, ABN 66 683 305 106 (ACN 683 305 106)');
  row('Business address','Suite 4, Level 1, High Street, Preston, Victoria 3072');
  row('Contact','03 7050 2846  |  info@goldsure.com.au  (8:30 am to 5:30 pm, Monday to Friday)');
  row('Complaints contact','info@goldsure.com.au  |  03 7050 2846  |  www.goldsure.com.au  (see clause 15)');
  row('How this agreement came about','The Customer requested a quotation from Goldsure.');

  heading('B. System and work required');
  row('Battery',[p.battery_manufacturer,p.battery_model].filter(Boolean).join(' ')||system);
  row(p.usable_kwh?'Usable capacity':'Battery capacity',`${p.usable_kwh||p.capacity_kwh} kWh${p.battery_quantity?`  /  ${p.battery_quantity} modules`:''}`);
  row('Inverter',inverter);
  row('Operating mode','Grid-connected self-consumption. Stores spare solar and supplies the home later, as set out in the design and performance estimate.');
  row('Backup capability','None. This battery does not provide backup in a blackout unless the quotation states it is included in the price.');
  row('Inclusions','Battery and control equipment, inverter, standard electrical installation and labour, commissioning, Certificate of Electrical Safety, monitoring set-up and handover documents.');
  row('Exclusions','Blackout backup circuits, switchboard upgrades, meter work, civil works and extra cabling beyond a standard installation. Nothing extra is charged without a signed variation.');
  row('Site check','Goldsure confirms the battery location, clearances, switchboard condition and compatibility with any existing solar before installation. If it changes the design or price, Goldsure tells the Customer and nothing proceeds without a signed variation (clause 6).');
  row('Medical equipment','Tell Goldsure before installation if anyone at the site depends on life-support or medical equipment.');
  row('Strata property','If the property is strata titled, the Customer must obtain written Owners Corporation approval and give it to Goldsure before installation.');
  row('Customer responsibilities','Give site access, disclose hazards, keep monitoring connected to the internet, follow the operating and safety instructions, and do not modify the equipment.');
  row('Expected product life and disposal','Manufacturer warranty terms are in the product documents linked from the quotation. Warranty periods are not a promise of how long the equipment will last. Removal and disposal at end of life must be done by qualified people and may cost extra.');
  row('Portability','The system is installed for this site and is not portable. Moving it needs a licensed electrician and may affect warranties and incentives.');
  row('Ongoing agreements','Manufacturer online monitoring where fitted. No virtual power plant or other paid ongoing agreement is included.');
  row('Design and performance estimate','Attachment B: the site-specific battery design and performance estimate for this quotation, emailed with it. Estimates, not guarantees.');

  heading('C. Price, rebates and assumptions');
  row('System price before incentives',`${money(ex)} ex GST + ${money(gst)} GST = ${money(inc)} inc GST`);
  row('Federal STC discount',`-${money(pricing.deduction)}  (${p.stcs} STCs x ${money(pricing.rate)})`);
  if(pricing.discount>0)row(pricing.discountLabel||'Discount',`-${money(pricing.discount)}`);
  doc.moveDown(.1);row('TOTAL CUSTOMER PRICE (incl. GST)',money(total));
  row('Rebate arrangement','Federal battery STCs. The Customer assigns the STCs to Goldsure at installation. The discount depends on eligibility, an approved product, an eligible solar system, accredited designer and installer, the installation date and a successful claim.');
  row('Price if incentive unavailable','Goldsure will not increase the agreed price because an incentive is unavailable (clause 7).');
  row('Possible extra charges (not in this price)','Meter exchange or reconfiguration, repairs to existing electrical faults, changes to dedicated off-peak control devices, switchboard upgrades and extra cabling found necessary at the site check. Nothing extra is charged without a signed variation.');
  row('Design fee','None. The site-specific design and performance estimate are free, with no obligation to proceed.');
  row('Price validity','The price is valid for at least 10 Business Days (see Valid until) and changes only by a signed variation.');

  heading('D. Payment, financing and cancellation');
  row('Deposit (incl. GST)',`${money(deposit)}, payable after signing. Goldsure will confirm how to pay.`);
  row(p.finance?'Balance (financed)':'Final balance',`${money(balance)}${p.finance?', paid through the Brighte Green Loan (see the finance estimate in the quotation)':', payable on completion and handover'}`);
  row('Payment method','Bank transfer unless otherwise agreed in writing.');
  row('Finance',p.finance?'Brighte Capital Pty Ltd, ABN 74 609 165 906, Australian Credit Licence 508217, provides the Brighte Green Loan if approved. Finance is voluntary: the Customer may pay outright at the same price. The loan costs more in total than paying outright; the estimated repayments, fees and total cost are in the quotation. A 5 year loan is shorter than the manufacturer warranty, and the Customer owns the system at the end of the loan. Goldsure does not provide credit. Loan questions and complaints go to Brighte (1300 274 448), then the Australian Financial Complaints Authority (1800 931 678).':'Finance is optional; the Customer may pay outright at the same price. Finance questions and complaints go to the credit provider.');
  row('Cancellation costs','See clause 14. No fixed cancellation fee. After any cooling-off period, only reasonable costs actually incurred may be charged.');

  heading('E. Installation, approval and timing');
  row('Estimated installation date','Goldsure will contact the Customer to book installation and confirm the date in writing before work starts. Installation does not start before network approval, and not during any cooling-off period unless the Customer asks in writing.');
  row('Electrician / installer','A registered electrical contractor and licensed electricians engaged by Goldsure, with the credentials required by the Clean Energy Regulator and Energy Safe Victoria. Goldsure remains responsible for their work (clause 16).');
  row('Network connection approval','Goldsure applies on the Customer\'s behalf. Charge: $0.');
  row('Approval steps','Application with system details to the electricity distributor, review and approval, installation, then meter changes if needed.');
  row('Energy supplier','The energy supplier may charge for connection or meter reconfiguration, and the energy supply contract and pricing may change. Check with the energy supplier before signing and after installation.');
  row('Commissioning and handover','Testing and commissioning, grid settings, demonstration and safety shutdown training, Certificate of Electrical Safety, manuals, warranties, serial numbers and monitoring access.');

  heading('F. Warranties, performance and support');
  row('Manufacturer warranties','As stated in the manufacturer warranty documents linked from the quotation.');
  row('Installation workmanship warranty','5 years from commissioning, covering the installation work. This is in addition to Australian Consumer Law rights.');
  row('Support and faults','info@goldsure.com.au  |  03 7050 2846  (8:30 am to 5:30 pm, Monday to Friday). Safety emergencies: 000.');
  para('Consumer guarantees under the Australian Consumer Law apply independently of manufacturer and business warranties. No part of this agreement excludes rights that cannot lawfully be excluded.',8.5);

  heading('G. Acceptance and customer acknowledgements');
  para('By signing, the Customer confirms:',9,true);
  for(const a of ACKNOWLEDGEMENTS)para('- '+a,8.5);
  para('- If the property is strata titled, I will give Goldsure the Owners Corporation\'s written approval before installation.',8.5);
  para('Electronic signature is accepted (clause 10).',8.5);

  room(120);doc.moveDown(.4);
  const y0=doc.y;doc.rect(L,y0,W,signature?104:70).lineWidth(.8).strokeColor('#b3862b').stroke();
  doc.font('Helvetica-Bold').fontSize(9).fillColor(gold).text('CUSTOMER SIGNATURE',L+10,y0+8);
  if(signature){
    doc.font('Helvetica').fontSize(9).fillColor(ink).text(clean(AGREEMENT_CONSENT_TEXT),L+10,y0+22,{width:W-20});
    doc.font('Helvetica-Bold').fontSize(12).text(clean(signature.name),L+10,y0+50,{width:W-20});
    doc.font('Helvetica').fontSize(8.5).fillColor(muted).text(`Signed electronically on ${dateTime(signature.signed_at)}. Customer: ${clean(q.customer.name)}.`,L+10,y0+68,{width:W-20});
    doc.text(`Recorded with this signature: IP address ${clean(signature.ip||'not available')}; device ${clean((signature.user_agent||'not available').slice(0,110))}.`,L+10,y0+82,{width:W-20});
    doc.y=y0+112;
  }else{
    doc.font('Helvetica').fontSize(9).fillColor(muted).text('Not signed yet. You sign by typing your full name when you accept the quotation online.',L+10,y0+24,{width:W-20});
    doc.y=y0+78;
  }
  doc.font('Helvetica-Bold').fontSize(9).fillColor(gold).text('GOLDSURE',L,doc.y);doc.moveDown(.2);
  para(`Issued by Goldsure Pty Ltd (ABN 66 683 305 106) on ${day(issued)}. Goldsure's offer is made on these terms and its acceptance is given when the Customer signs within the validity period.`,8.5);

  room(160);doc.moveDown(.8);
  doc.font('Helvetica-Bold').fontSize(13).fillColor(ink).text('Schedule 1  |  General terms and conditions',L,doc.y,{width:W});doc.moveDown(.4);
  for(const c of TERMS){
    room(50);doc.moveDown(.3);doc.font('Helvetica-Bold').fontSize(10).fillColor(gold).text(clean(c.h),L,doc.y,{width:W});doc.moveDown(.2);
    for(const t of c.p)para(t,8.5);
    if(c.table){
      for(const [when,refund] of c.table.slice(1)){const h=Math.max(doc.heightOfString(clean(when),{width:300}),doc.heightOfString(clean(refund),{width:170}))+8;room(h);const y=doc.y;doc.font('Helvetica').fontSize(8.5).fillColor(ink).text(clean(when),L,y,{width:300});doc.text(clean(refund),L+315,y,{width:180});doc.moveTo(L,y+h-3).lineTo(L+W,y+h-3).lineWidth(.4).strokeColor('#dddddd').stroke();doc.y=y+h}
      doc.moveDown(.3);for(const t of c.after||[])para(t,8.5);
    }
  }

  doc.moveDown(.6);room(120);
  doc.font('Helvetica-Bold').fontSize(13).fillColor(ink).text('Schedule 2  |  Special conditions',L,doc.y,{width:W});doc.moveDown(.3);para('None. Special conditions apply only if both parties agree them in a signed variation. They cannot override statutory consumer protections.',8.5);
  doc.font('Helvetica-Bold').fontSize(13).fillColor(ink).text('Schedule 3  |  Attachments',L,doc.y,{width:W});doc.moveDown(.3);
  para('A. Delay and site factors: estimated dates depend on network approval, equipment supply, weather, safe access and the site check. Goldsure tells the Customer by phone and email as soon as a delay is known, with a new estimated date.',8.5);
  para('B. Site-specific design and performance estimate: emailed with the quotation and available from the quotation page.',8.5);
  para('C. Connection and metering process: Goldsure applies to the electricity distributor with system details, installation only starts after approval, and the Customer is refunded under clause 14 if approval is not obtained. Any energy retailer or meter charge is paid by the Customer.',8.5);
  para('D. Operating and maintenance information: given at handover.',8.5);
  para('E. Warranties, incentive and finance disclosures: manufacturer warranty documents are linked from the quotation. The STC assignment form is completed at installation.',8.5);

  const pages=doc.bufferedPageRange();
  for(let i=pages.start;i<pages.start+pages.count;i++){doc.switchToPage(i);doc.page.margins.bottom=0;doc.font('Helvetica').fontSize(8).fillColor(muted).text(`Goldsure Pty Ltd | ABN 66 683 305 106 | ${ref} | Agreement ${AGREEMENT_VERSION} | Page ${i+1} of ${pages.count}`,L,800,{width:W,align:'center',lineBreak:false})}
  doc.end();return ready;
}
