import test from 'node:test';
import assert from 'node:assert/strict';
import { assertSchemaConservation } from '../src/baseline/field-conservation.mjs';
import * as pc from '../src/baseline/product-capability.mjs';

test('conservation passes when every source column is exported', () => {
  const r = assertSchemaConservation({ sourceColumns: ['a','b'], exportedColumns: ['b','a','extra'] });
  assert.equal(r.conserved, 2);
});

test('a dropped column fails closed and is named', () => {
  assert.throws(
    () => assertSchemaConservation({ sourceColumns: ['a','b','c'], exportedColumns: ['a'] }),
    e => e.code === 'SCHEMA_CONSERVATION_FAILED' && JSON.stringify(e.dropped) === '["b","c"]'
  );
});

test('a renamed column counts as dropped (no silent rename)', () => {
  assert.throws(
    () => assertSchemaConservation({ sourceColumns: ['source_type'], exportedColumns: ['Source type'] }),
    e => e.dropped[0] === 'source_type'
  );
});

test('missing required custody field fails closed', () => {
  assert.throws(
    () => assertSchemaConservation({ sourceColumns: ['a'], exportedColumns: ['a'], requiredCustodyFields: ['payload_sha256'] }),
    e => JSON.stringify(e.custody_gaps) === '["payload_sha256"]'
  );
});

test('non-array input is refused', () => {
  assert.throws(() => assertSchemaConservation({ sourceColumns: 'a', exportedColumns: [] }), TypeError);
});
