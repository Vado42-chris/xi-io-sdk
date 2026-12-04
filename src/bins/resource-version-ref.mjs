/**
 * Canonical BINS resource/version reference (P0.2, provider-gaps 2026-12-04).
 *
 *   <resource_ref>:v<n>:sha256:<digest>
 *
 * Source of truth: BINS docs/bins-library-api-v1.md ("Every content write is a new
 * version_ref = <resource_ref>:v<n>:sha256:<digest>") and BINS library-store.
 * This module is product-neutral: any XI-IO app (SAM_LAW, Articles, Publisher,
 * DataForge consumers) parses and verifies BINS refs through it instead of
 * inventing its own convention.
 *
 * DataForge custody records written before this contract use the digest-only form
 * <resource_ref>:sha256:<digest>. That form is accepted only when the caller opts in
 * with { allowDigestOnly: true } and is always reported as form 'DIGEST_ONLY', never
 * silently upgraded to a sequenced ref.
 */
export const BINS_VERSION_REF_SCHEMA = 'xiio.sdk.bins-resource-version-ref/v1';
export const BINS_VERSION_REF_FORM = Object.freeze({ SEQUENCED: 'SEQUENCED', DIGEST_ONLY: 'DIGEST_ONLY' });

const HEX = /^[a-f0-9]{64}$/;
const SEQUENCED = /^(.+):v([1-9][0-9]*):sha256:([a-f0-9]{64})$/;
const DIGEST_ONLY = /^(.+):sha256:([a-f0-9]{64})$/;
const MAX_REF = 1024;

export class BinsVersionRefError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fail = (code) => { throw new BinsVersionRefError(code); };

function cleanRef(value, code) {
  if (typeof value !== 'string' || !value || value !== value.trim() || value.length > MAX_REF
    || /[\s\u0000-\u001f\u007f]/.test(value)) fail(code);
  return value;
}
function cleanDigest(value) {
  const v = typeof value === 'string' && value.startsWith('sha256:') ? value.slice(7) : value;
  if (typeof v !== 'string' || !HEX.test(v)) fail('BINS_VERSION_REF_DIGEST_INVALID');
  return v;
}
function cleanSequence(value) {
  const n = typeof value === 'string' && /^[1-9][0-9]*$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < 1) fail('BINS_VERSION_REF_SEQUENCE_INVALID');
  return n;
}
function checkResourceRef(resourceRef) {
  cleanRef(resourceRef, 'BINS_VERSION_REF_RESOURCE_INVALID');
  // A resource ref must not itself look like a version ref (no nesting).
  if (SEQUENCED.test(resourceRef) || DIGEST_ONLY.test(resourceRef)) fail('BINS_VERSION_REF_RESOURCE_NESTED');
  return resourceRef;
}

/** Build `<resource_ref>:v<n>:sha256:<digest>`. Digest may be bare hex or `sha256:<hex>`. */
export function formatBinsVersionRef({ resourceRef, sequence, sha256 } = {}) {
  return `${checkResourceRef(resourceRef)}:v${cleanSequence(sequence)}:sha256:${cleanDigest(sha256)}`;
}

/**
 * Parse a BINS version ref. Returns a frozen
 * { schema, form, resourceRef, sequence (number|null), sha256 (hex), digest ('sha256:<hex>'), versionRef }.
 */
export function parseBinsVersionRef(versionRef, { allowDigestOnly = false } = {}) {
  const ref = cleanRef(versionRef, 'BINS_VERSION_REF_INVALID');
  let m = SEQUENCED.exec(ref);
  if (m) {
    const resourceRef = checkResourceRef(m[1]);
    const sequence = cleanSequence(m[2]);
    return Object.freeze({ schema: BINS_VERSION_REF_SCHEMA, form: BINS_VERSION_REF_FORM.SEQUENCED, resourceRef, sequence, sha256: m[3], digest: 'sha256:' + m[3], versionRef: ref });
  }
  // A malformed sequence segment is a malformed sequenced ref, never a digest-only ref.
  if (/:v[^:]*:sha256:[^:]*$/.test(ref)) fail('BINS_VERSION_REF_FORMAT_INVALID');
  m = DIGEST_ONLY.exec(ref);
  if (m) {
    if (!allowDigestOnly) fail('BINS_VERSION_REF_SEQUENCE_REQUIRED');
    const resourceRef = checkResourceRef(m[1]);
    return Object.freeze({ schema: BINS_VERSION_REF_SCHEMA, form: BINS_VERSION_REF_FORM.DIGEST_ONLY, resourceRef, sequence: null, sha256: m[2], digest: 'sha256:' + m[2], versionRef: ref });
  }
  return fail('BINS_VERSION_REF_FORMAT_INVALID');
}

/** True when the string is a well-formed ref (sequenced; digest-only only if allowed). */
export function isBinsVersionRef(versionRef, options) {
  try { parseBinsVersionRef(versionRef, options); return true; } catch { return false; }
}

/**
 * Verify a version ref against independently known facts (resource, digest of the
 * bytes actually read, optional sequence). Throws a coded error on any mismatch.
 */
export function verifyBinsVersionRef(versionRef, { resourceRef, sha256, sequence, allowDigestOnly = false } = {}) {
  const parsed = parseBinsVersionRef(versionRef, { allowDigestOnly });
  if (resourceRef !== undefined && parsed.resourceRef !== resourceRef) fail('BINS_VERSION_REF_RESOURCE_MISMATCH');
  if (sha256 === undefined) fail('BINS_VERSION_REF_EXPECTED_DIGEST_REQUIRED');
  if (parsed.sha256 !== cleanDigest(sha256)) fail('BINS_VERSION_REF_DIGEST_MISMATCH');
  if (sequence !== undefined && sequence !== null) {
    if (parsed.sequence === null) fail('BINS_VERSION_REF_SEQUENCE_REQUIRED');
    if (parsed.sequence !== cleanSequence(sequence)) fail('BINS_VERSION_REF_SEQUENCE_MISMATCH');
  }
  return parsed;
}

/**
 * Check a BINS library/custody version record ({resource_ref, version_ref, sha256 |
 * digest:{algorithm,value}, parent_version_ref?}) for internal consistency and
 * return the parsed ref. Parent refs must name the same resource.
 */
export function readBinsVersionRecordRef(record, { allowDigestOnly = false } = {}) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) fail('BINS_VERSION_RECORD_INVALID');
  const sha = record.sha256 ?? (record.digest?.algorithm === 'sha256' ? record.digest.value : undefined);
  const parsed = verifyBinsVersionRef(record.version_ref, { resourceRef: record.resource_ref, sha256: sha, allowDigestOnly });
  if (record.parent_version_ref != null) {
    const parent = parseBinsVersionRef(record.parent_version_ref, { allowDigestOnly });
    if (parent.resourceRef !== parsed.resourceRef) fail('BINS_VERSION_RECORD_PARENT_RESOURCE_MISMATCH');
    if (parsed.sequence !== null && parent.sequence !== null && parent.sequence >= parsed.sequence) {
      fail('BINS_VERSION_RECORD_PARENT_SEQUENCE_INVALID');
    }
  }
  return parsed;
}
