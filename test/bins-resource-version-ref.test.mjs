import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  BINS_VERSION_REF_FORM, formatBinsVersionRef, isBinsVersionRef, parseBinsVersionRef,
  readBinsVersionRecordRef, verifyBinsVersionRef,
} from '../src/bins/resource-version-ref.mjs';

const hex = (s) => createHash('sha256').update(s).digest('hex');
const code = (c) => (e) => { assert.equal(e.code, c); return true; };
const R = 'bins:resource:disposable-' + hex(String(Math.random())).slice(0, 12);

test('format and parse round trip; resource refs may contain colons', () => {
  const d = hex('bytes-1');
  const ref = formatBinsVersionRef({ resourceRef: R, sequence: 3, sha256: d });
  assert.equal(ref, `${R}:v3:sha256:${d}`);
  const p = parseBinsVersionRef(ref);
  assert.equal(p.form, BINS_VERSION_REF_FORM.SEQUENCED);
  assert.equal(p.resourceRef, R);
  assert.equal(p.sequence, 3);
  assert.equal(p.digest, 'sha256:' + d);
  assert.equal(formatBinsVersionRef({ resourceRef: R, sequence: '3', sha256: 'sha256:' + d }), ref);
});

test('digest-only (DataForge custody) form is refused unless explicitly allowed', () => {
  const d = hex('df');
  const ref = `bins:dataforge:abc123:sha256:${d}`;
  assert.throws(() => parseBinsVersionRef(ref), code('BINS_VERSION_REF_SEQUENCE_REQUIRED'));
  const p = parseBinsVersionRef(ref, { allowDigestOnly: true });
  assert.equal(p.form, BINS_VERSION_REF_FORM.DIGEST_ONLY);
  assert.equal(p.sequence, null);
  assert.equal(p.resourceRef, 'bins:dataforge:abc123');
});

test('malformed refs are refused', () => {
  const d = hex('x');
  for (const [bad, c] of [
    [`${R}:v0:sha256:${d}`, 'BINS_VERSION_REF_FORMAT_INVALID'],
    [`${R}:v01:sha256:${d}`, 'BINS_VERSION_REF_FORMAT_INVALID'],
    [`${R}:v1:sha256:${d.toUpperCase()}`, 'BINS_VERSION_REF_FORMAT_INVALID'],
    [`${R}:v1:sha256:${d.slice(1)}`, 'BINS_VERSION_REF_FORMAT_INVALID'],
    [`${R}:v1:md5:${d}`, 'BINS_VERSION_REF_FORMAT_INVALID'],
    [` ${R}:v1:sha256:${d}`, 'BINS_VERSION_REF_INVALID'],
    [`${R} x:v1:sha256:${d}`, 'BINS_VERSION_REF_INVALID'],
    [`:v1:sha256:${d}`, 'BINS_VERSION_REF_FORMAT_INVALID'],
    [`${R}:v1:sha256:${d}:v2:sha256:${d}`, 'BINS_VERSION_REF_RESOURCE_NESTED'],
    ['', 'BINS_VERSION_REF_INVALID'],
    [null, 'BINS_VERSION_REF_INVALID'],
  ]) assert.throws(() => parseBinsVersionRef(bad), code(c), String(bad));
  assert.equal(isBinsVersionRef(`${R}:v1:sha256:${d}`), true);
  assert.equal(isBinsVersionRef(`${R}:sha256:${d}`), false);
});

test('verify against independently read bytes, resource and sequence', () => {
  const d = hex('payload');
  const ref = formatBinsVersionRef({ resourceRef: R, sequence: 2, sha256: d });
  assert.equal(verifyBinsVersionRef(ref, { resourceRef: R, sha256: d, sequence: 2 }).sequence, 2);
  assert.throws(() => verifyBinsVersionRef(ref, { resourceRef: R + 'x', sha256: d }), code('BINS_VERSION_REF_RESOURCE_MISMATCH'));
  assert.throws(() => verifyBinsVersionRef(ref, { resourceRef: R, sha256: hex('tampered') }), code('BINS_VERSION_REF_DIGEST_MISMATCH'));
  assert.throws(() => verifyBinsVersionRef(ref, { resourceRef: R, sha256: d, sequence: 1 }), code('BINS_VERSION_REF_SEQUENCE_MISMATCH'));
  assert.throws(() => verifyBinsVersionRef(ref, { resourceRef: R }), code('BINS_VERSION_REF_EXPECTED_DIGEST_REQUIRED'));
});

test('version record consistency incl. parent lineage', () => {
  const d1 = hex('a'), d2 = hex('b');
  const v1 = formatBinsVersionRef({ resourceRef: R, sequence: 1, sha256: d1 });
  const v2 = formatBinsVersionRef({ resourceRef: R, sequence: 2, sha256: d2 });
  assert.equal(readBinsVersionRecordRef({ resource_ref: R, version_ref: v2, sha256: d2, parent_version_ref: v1 }).sequence, 2);
  assert.equal(readBinsVersionRecordRef({ resource_ref: R, version_ref: v1, digest: { algorithm: 'sha256', value: d1 } }).sequence, 1);
  assert.throws(() => readBinsVersionRecordRef({ resource_ref: R, version_ref: v1, sha256: d1, parent_version_ref: v2 }), code('BINS_VERSION_RECORD_PARENT_SEQUENCE_INVALID'));
  const other = formatBinsVersionRef({ resourceRef: R + '-other', sequence: 1, sha256: d1 });
  assert.throws(() => readBinsVersionRecordRef({ resource_ref: R, version_ref: v2, sha256: d2, parent_version_ref: other }), code('BINS_VERSION_RECORD_PARENT_RESOURCE_MISMATCH'));
  assert.throws(() => readBinsVersionRecordRef({ resource_ref: R, version_ref: v2, sha256: d1 }), code('BINS_VERSION_REF_DIGEST_MISMATCH'));
});
