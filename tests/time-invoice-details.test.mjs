import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { resolveTimeAgentDetails } from '../lib/time-agent-details.js';

test('generic private override still changes only its named contractor', () => {
  const baseline = resolveTimeAgentDetails({});
  const details = resolveTimeAgentDetails({
    TIME_AGENT_DETAILS: JSON.stringify({ David: { bank: 'Example Bank' } }),
  });

  assert.equal(details.David.bank, 'Example Bank');
  for (const agent of ['Shanira', 'Alda Amonaki', 'Bharath']) {
    assert.deepEqual(details[agent], baseline[agent]);
  }
});

test('manager invoice can display the Fiji bank and SWIFT fields safely', () => {
  const html = readFileSync(new URL('../time/index.html', import.meta.url), 'utf8');
  const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);
  new vm.Script(script);
  assert.match(script, /Pay in Fiji dollars \(FJD\)/);
  assert.match(script, /escapeHtml\(d\.bank\)/);
  assert.match(script, /escapeHtml\(d\.swift\)/);
});

test('Bharath private override changes Bharath only', () => {
  const baseline = resolveTimeAgentDetails({});
  const details = resolveTimeAgentDetails({
    TIME_BHARATH_DETAILS: JSON.stringify({
      name: 'Example Legal Name',
      lines: ['Example Street', 'Example City 000000'],
      phone: '0000000000',
      email: 'private@example.test',
      bank: 'Example Bank',
      branch: 'Example Branch',
      payName: 'Example Payee',
      acct: '000000',
      ifsc: 'EXAMPLE0000',
    }),
  });

  assert.equal(details.Bharath.name, 'Example Legal Name');
  assert.deepEqual(details.Bharath.lines, ['Example Street', 'Example City 000000']);
  assert.equal(details.Bharath.phone, '0000000000');
  assert.equal(details.Bharath.email, 'private@example.test');
  assert.equal(details.Bharath.branch, 'Example Branch');
  assert.equal(details.Bharath.ifsc, 'EXAMPLE0000');
  for (const agent of ['David', 'Shanira', 'Alda Amonaki']) {
    assert.deepEqual(details[agent], baseline[agent]);
  }
});

test('manager invoice renders Indian bank fields and omits blank optional fields', () => {
  const html = readFileSync(new URL('../time/index.html', import.meta.url), 'utf8');
  const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)?.[1];
  const functionSource = script?.match(/function invoicePaymentHtml\(d\) \{[\s\S]*?\n    \}/)?.[0];
  assert.ok(functionSource);

  const context = {};
  vm.runInNewContext(`
    const escapeHtml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    ${functionSource}
    globalThis.renderPayment = invoicePaymentHtml;
  `, context);
  const rendered = context.renderPayment({
    bank: 'Example & Bank',
    branch: 'Example Branch',
    payName: 'Example Payee',
    acct: '000000',
    ifsc: 'EXAMPLE0000',
    swift: '',
  });

  assert.match(rendered, /Bank[\s\S]*Example &amp; Bank/);
  assert.match(rendered, /Branch[\s\S]*Example Branch/);
  assert.match(rendered, /Account name[\s\S]*Example Payee/);
  assert.match(rendered, /Account number[\s\S]*000000/);
  assert.match(rendered, /IFSC[\s\S]*EXAMPLE0000/);
  assert.doesNotMatch(rendered, /SWIFT\/BIC|Account type/);
});
