import test from 'node:test';
import assert from 'node:assert/strict';
import { splitDataforceStreet } from '../lib/dataforce-smoke-quote.js';

for (const [street, unitNo, streetNo] of [
  ['14-24 Solandra Rd', '', '14-24'],
  ['14 - 24 Solandra Rd', '', '14-24'],
  ['14\u201324 Solandra Rd', '', '14-24'],
  ['14 \u2014 24 Solandra Rd', '', '14-24'],
  ['14A-24B Solandra Rd', '', '14A-24B'],
  ['Unit 3/14-24 Solandra Rd', '3', '14-24'],
  ['3/14-24 Solandra Rd', '3', '14-24'],
  ['3-5/14 Solandra Rd', '3-5', '14'],
  ['14A Solandra Rd', '', '14A'],
]) test('preserves property numbers for '+street, () => {
  assert.deepEqual(splitDataforceStreet(street), {
    unitNo, streetNo, streetName: 'Solandra', streetType: 'ROAD',
  });
});

for (const street of ['Solandra Rd', '14- Solandra Rd', '14-24-30 Solandra Rd']) {
  test('does not invent a street number for '+street, () => {
    assert.equal(splitDataforceStreet(street).streetNo, '');
  });
}
