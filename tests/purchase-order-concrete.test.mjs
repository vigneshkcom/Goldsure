import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { normalisePurchaseOrderItems, normalisePurchaseOrderLine, purchaseOrderRateCard, purchaseOrderWeekEnding, purchaseOrderPayableDate } from '../lib/dataforce-purchase-orders.js';

const html = readFileSync(new URL('../smoke-alarms/purchase-orders.html', import.meta.url), 'utf8');
const reports = readFileSync(new URL('../api/smoke-alarms/reports/index.js', import.meta.url), 'utf8');
const validation = reports.slice(reports.indexOf('export function validatedPurchaseOrder'), reports.indexOf('function buildPaySummaryHtml')).replace('export function', 'function');
const server = vm.createContext({ purchaseOrderRateCard, purchaseOrderWeekEnding, purchaseOrderPayableDate });
vm.runInContext(validation, server);

function page() {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { value: '', disabled: false, textContent: '', style: {},
      classList: { contains: () => false, remove() {}, add() {} }, listeners: {},
      addEventListener(name, callback) { this.listeners[name] = callback; } });
    return elements.get(id);
  };
  const context = vm.createContext({ document: { getElementById: element }, Intl, Date });
  vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], context);
  return { context, run: code => vm.runInContext(code, context) };
}

// Job, hardwired, battery, controller, concrete ceiling, hybrid, ex GST, inc GST.
const supplied = [
  [36905,0,3,1,0,0,70,77], [37196,2,3,1,4,0,136,149.6],
  [37298,0,2,1,0,3,90,99], [37355,2,2,0,0,0,76,83.6],
  [37381,2,0,0,0,3,86,94.6], [37415,1,2,0,1,0,73,80.3],
  [37427,2,3,1,0,0,96,105.6], [37446,0,0,0,0,7,100,110],
  [37447,0,0,1,0,4,80,88], [37449,0,0,0,0,3,60,66],
  [37479,2,0,0,0,3,86,94.6], [37500,2,0,0,0,3,86,94.6],
  [37503,2,0,0,0,3,86,94.6], [37536,0,4,0,3,0,100,110],
];
function rows(gstRegistered = true) {
  return supplied.map(([jobId, ...counts]) => ({
    jobId: String(jobId), installedDate: '2026-12-04', transactionBalance: 0,
    items: normalisePurchaseOrderItems({ productLines: [1,...counts.slice(0,5)]
      .map((lineQty,index) => ({ productId: [3429,3430,3431,3434,3444,3446][index], lineQty, lineRateIncTax: 999 }))
      .filter(line => line.lineQty > 0)
      .concat(jobId === 37355 ? [{ productId: 3443, lineQty: 1, lineRateIncTax: 33 }] : [])
    }, gstRegistered, { id: 1012 }),
  }));
}

test('concrete ceiling 3444 pays $10 per unit regardless of customer invoice price', () => {
  for (const gstRegistered of [true, false]) {
    const item = normalisePurchaseOrderLine({ productId: 3444, lineQty: 4, lineRateIncTax: 199 }, gstRegistered);
    assert.equal(item.key, 'concrete');
    assert.equal(item.payable, true);
    assert.equal(item.invoicePay, undefined);
    assert.equal(item.rateExGst, 10);
    assert.equal(item.subtotalExGst, 40);
    assert.equal(item.totalIncGst, gstRegistered ? 44 : 40);
  }
});

test('all 14 spreadsheet jobs match on the page and server, including GST and hybrid alarms', () => {
  const p = page();
  const jobs = rows();
  p.context.rows = jobs;
  for (let i=0;i<supplied.length;i++) {
    p.context.row = jobs[i];
    const figures = p.run('jobFigures(row)');
    assert.equal(figures.subtotalExGst, supplied[i][6], 'ex GST for '+jobs[i].jobId);
    assert.equal(figures.grossIncGst, supplied[i][7], 'inc GST for '+jobs[i].jobId);
  }
  const totals = p.run('calculate(rows,{gstRegistered:true})');
  assert.equal(totals.concrete, 8);
  assert.equal(totals.battery, 48);
  assert.equal(totals.subtotalExGst, 1225);
  assert.equal(totals.gst, 122.5);
  assert.equal(totals.totalIncGst, 1347.5);
  assert.equal(totals.additionalIncGst, 0);
  server.po = { poNumber:'Concrete regression', electrician:{gstRegistered:true}, jobs, weekEnding:'2026-12-06' };
  const checked = vm.runInContext('validatedPurchaseOrder(po)', server);
  assert.equal(checked.totals.concrete, 8);
  assert.equal(checked.totals.totalIncGst, 1347.5);
  // Server recomputes amounts from quantities, even if the browser supplies altered prices.
  checked.jobs[1].items.find(item => item.key === 'concrete').rateExGst = 999;
  server.po = checked;
  assert.equal(vm.runInContext('validatedPurchaseOrder(po).jobs[1].grossIncGst', server), 149.6);
  server.po = { ...server.po, electrician:{gstRegistered:false}, jobs:rows(false) };
  const noGst = vm.runInContext('validatedPurchaseOrder(po)', server);
  assert.equal(noGst.totals.totalIncGst,1225);
  assert.equal(noGst.totals.gst,0);
});

test('Excel includes concrete quantities, totals and correctly aligned amount columns', async () => {
  const p = page();
  p.context.rows = rows();
  p.run("state.po={poNumber:'Test',jobs:rows.map(row=>({...row,...jobFigures(row)})),additionalLines:[],electrician:{name:'Test'},totals:calculate(rows,{gstRegistered:true})}");
  const sheets = [];
  p.context.window = { XLSX: { utils: {
    aoa_to_sheet(data) { sheets.push(data); return {}; },
    book_new:()=>({}), book_append_sheet() {},
  }, writeFile() {} } };
  await p.run('exportExcel()');
  const data = sheets[0], header = data[0], concreteIndex = header.indexOf('Concrete ceiling');
  assert.equal(data[2][concreteIndex],4);
  assert.equal(data[2][header.indexOf('Pay inc GST')],149.6);
  assert.equal(data.at(-1)[header.indexOf('Pay inc GST')],1347.5);
  assert.ok(data.every(row=>row.length === header.length));
});

test('PDF purchase order and summary tables fit the page with a concrete column', () => {
  const source = readFileSync(new URL('../lib/purchase-order-pdf.js', import.meta.url),'utf8')
    .replace(/import PDFDocument from 'pdfkit';/,'').replaceAll('export async function','async function');
  const context = vm.createContext({ Intl });
  vm.runInContext(source,context);
  for (const expr of ["tableColumns('Pay inc GST',515.28)","summaryColumns(515.28)"]) {
    const columns=vm.runInContext(expr,context);
    assert.equal(columns.filter(col=>col.label==='Concrete ceiling').length,1);
    assert.ok(columns.every(col=>col.width>=30));
    assert.ok(Math.abs(columns.reduce((sum,col)=>sum+col.width,0)-515.28)<0.01);
  }
});


test('Mason receives no rebooking fees while other electricians retain their rates', () => {
  const rebooking = { productId: 3443, lineQty: 1, lineRateIncTax: 33 };
  const booking = { productId: 3429, lineQty: 1, lineRateIncTax: 33 };
  for (const gstRegistered of [true, false]) {
    for (const worker of [{ id: 1012 }, { id: '1012' }, { fieldworkerId: 1012 }]) {
      const items = normalisePurchaseOrderItems({ productLines: [booking, rebooking] }, gstRegistered, worker);
      assert.deepEqual(items.map(item => item.code), ['3429']);
      assert.equal(items[0].totalIncGst, gstRegistered ? 33 : 30);
      assert.deepEqual(normalisePurchaseOrderItems({ productLines: [
        { productName: '[3443] Rebooking Fee', lineQty: 1 },
      ] }, gstRegistered, worker), []);
    }
    for (const worker of [{ id: 1009 }, {}]) {
      const items = normalisePurchaseOrderItems({ productLines: [booking, rebooking] }, gstRegistered, worker);
      assert.equal(items.length, 2);
      assert.equal(items[1].invoicePay, true);
      assert.equal(items[1].payIncGst, gstRegistered ? 33 : 30);
    }
  }
});

test('purchase order preview applies Mason exclusions using the assigned fieldworker', async () => {
  const source = readFileSync(new URL('../api/smoke-alarms/google-key.js', import.meta.url),'utf8');
  const preview = source.slice(source.indexOf('async function dataforcePurchaseOrderPreview('),
    source.indexOf('async function dataforceAppointmentsBetween('));
  const context = vm.createContext({
    dataforceToken: async () => 'test',
    dataforceConfig: () => ({ instance:'test' }),
    dataforceCompletedAppointments: async () => [{ appointmentId:1, jobId:37355, fieldworkerId:1012, scheduledDate:'2026-12-02' }],
    dataforceOptionalFetch: async () => ({ records:[{ fieldworkerId:1012, name:'Mason Adams', gstRegistered:true }] }),
    listFromPayload: payload => payload?.records || [],
    normaliseFieldworker: worker => ({ ...worker, id:worker.fieldworkerId || worker.id }),
    TEAM_FIELDWORKERS: [],
    groupAppointmentsByJob: appointments => appointments.map(representative => ({ jobId:representative.jobId, representative })),
    mapWithConcurrency: async (jobs, limit, callback) => Promise.all(jobs.map(callback)),
    dataforcePurchaseOrderDocument: async () => ({ document:{ productLines:[
      { productId:3429, lineQty:1 }, { productId:3430, lineQty:2 },
      { productId:3431, lineQty:2 }, { productId:3443, lineQty:1, lineRateIncTax:33 },
    ] }, source:'appointment invoice' }),
    customerAddress: () => '',
    normalisePurchaseOrderItems,
    dataforcePaymentFlag: () => ({}),
    dataforceTransactionBalance: () => 0,
    scheduleDateKey: value => value,
    purchaseOrderRateCard,
  });
  vm.runInContext(preview, context);
  const result = await vm.runInContext("dataforcePurchaseOrderPreview('2026-11-30','2026-12-05')", context);
  assert.equal(result.rows.length,1);
  assert.equal(result.rows[0].worker.id,1012);
  assert.deepEqual(Array.from(result.rows[0].items, item=>item.code),['3429','3430','3431']);
  assert.equal(Math.round(result.rows[0].items.reduce((sum,item)=>sum+item.totalIncGst,0)*100)/100,83.6);
});
