/**
 * CHECKER_REHASH_MATCHES
 *
 * Reuses the BINS ResourceVersion contract from xi-io_bins
 * `src/bins/resource-contract.js` (`createResourceVersion`):
 * version_ref, resource_ref, parent_version_ref, provenance_refs,
 * digest: { algorithm, value }, size_bytes, media_type, provider_version_ref.
 *
 * StorageBinding / file path is never treated as identity.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';

const VERSION_ALLOWED_KEYS = new Set([
  'version_ref',
  'resource_ref',
  'parent_version_ref',
  'provenance_refs',
  'digest',
  'size_bytes',
  'media_type',
  'provider_version_ref',
]);

const DIGEST_ALLOWED_KEYS = new Set(['algorithm', 'value']);

export const HASH_MISMATCH_VETO = 'HASH_MISMATCH_VETO';
export const RESOURCE_VERSION_REQUIRED = 'RESOURCE_VERSION_REQUIRED';
export const REGISTERED_RESOURCE_VERSION_NOT_FOUND = 'REGISTERED_RESOURCE_VERSION_NOT_FOUND';
export const RESOURCE_VERSION_REGISTRY_REQUIRED = 'RESOURCE_VERSION_REGISTRY_REQUIRED';
export const RESOURCE_VERSION_INVALID = 'RESOURCE_VERSION_INVALID';

function requireObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
}

function rejectUnknownKeys(input, allowed, label) {
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      throw new Error(`${label} contains unsupported key: ${key}`);
    }
  }
}

function requireNonEmptyString(value, label) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

function requireStringArray(value, label, { nonEmpty = false } = {}) {
  if (!Array.isArray(value) || (nonEmpty && value.length === 0)) {
    throw new TypeError(`${label} must be ${nonEmpty ? 'a non-empty ' : 'an '}array`);
  }
  const normalized = value.map((entry, index) =>
    requireNonEmptyString(entry, `${label}[${index}]`)
  );
  if (new Set(normalized).size !== normalized.length) {
    throw new Error(`${label} must not contain duplicates`);
  }
  return normalized;
}

function normalizeDigest(value, label) {
  if (value == null) return null;
  requireObject(value, label);
  rejectUnknownKeys(value, DIGEST_ALLOWED_KEYS, label);
  const algorithm = requireNonEmptyString(value.algorithm, `${label}.algorithm`).toLowerCase();
  const digestValue = requireNonEmptyString(value.value, `${label}.value`).toLowerCase();
  return Object.freeze({ algorithm, value: digestValue });
}

/**
 * Normalize a registered BINS ResourceVersion (same fields as createResourceVersion).
 */
export function createResourceVersion(input) {
  requireObject(input, 'ResourceVersion');
  rejectUnknownKeys(input, VERSION_ALLOWED_KEYS, 'ResourceVersion');

  const sizeBytes = input.size_bytes == null ? null : input.size_bytes;
  if (sizeBytes != null && (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0)) {
    throw new TypeError('size_bytes must be a non-negative safe integer or null');
  }

  return Object.freeze({
    version_ref: requireNonEmptyString(input.version_ref, 'version_ref'),
    resource_ref: requireNonEmptyString(input.resource_ref, 'resource_ref'),
    parent_version_ref:
      input.parent_version_ref == null
        ? null
        : requireNonEmptyString(input.parent_version_ref, 'parent_version_ref'),
    provenance_refs: Object.freeze(
      requireStringArray(input.provenance_refs, 'provenance_refs', { nonEmpty: true })
    ),
    digest: normalizeDigest(input.digest, 'digest'),
    size_bytes: sizeBytes,
    media_type: input.media_type == null ? null : requireNonEmptyString(input.media_type, 'media_type'),
    provider_version_ref:
      input.provider_version_ref == null
        ? null
        : requireNonEmptyString(input.provider_version_ref, 'provider_version_ref'),
  });
}

export function digestFileBytes(bytes) {
  if (!Buffer.isBuffer(bytes)) {
    throw new TypeError('bytes must be a Buffer');
  }
  return {
    algorithm: 'sha-256',
    value: createHash('sha256').update(bytes).digest('hex'),
    size_bytes: bytes.length,
  };
}

export function digestAlgorithmIsSha256(algorithm) {
  const normalized = String(algorithm || '').toLowerCase().replace(/_/g, '-');
  return normalized === 'sha-256' || normalized === 'sha256';
}

/**
 * Recompute SHA-256 and byte count; compare to a registered ResourceVersion.
 * Returns { ok: true, observed, registered } or { ok: false, code: HASH_MISMATCH_VETO, ... }.
 * Never writes.
 */
export function CHECKER_REHASH_MATCHES({ bytes, resourceVersion } = {}) {
  if (!Buffer.isBuffer(bytes)) {
    throw new TypeError('bytes must be a Buffer');
  }
  if (resourceVersion == null) {
    return { ok: false, code: RESOURCE_VERSION_REQUIRED, observed: null, registered: null };
  }
  let registered;
  try {
    registered = createResourceVersion(resourceVersion);
  } catch (error) {
    return {
      ok: false,
      code: RESOURCE_VERSION_INVALID,
      error: String(error?.message || error),
      observed: digestFileBytes(bytes),
      registered: null,
    };
  }
  const observed = digestFileBytes(bytes);
  const digest = registered.digest;
  const digestMatches =
    digest != null &&
    digestAlgorithmIsSha256(digest.algorithm) &&
    digest.value === observed.value;
  const sizeMatches =
    registered.size_bytes == null ? true : registered.size_bytes === observed.size_bytes;
  if (!digestMatches || !sizeMatches) {
    return { ok: false, code: HASH_MISMATCH_VETO, observed, registered };
  }
  return { ok: true, observed, registered };
}

export async function CHECKER_REHASH_MATCHES_FILE({ filePath, resourceVersion } = {}) {
  const bytes = await readFile(filePath);
  return { ...CHECKER_REHASH_MATCHES({ bytes, resourceVersion }), bytes };
}

export function loadResourceVersionRegistry(registryPath) {
  if (!registryPath || !existsSync(registryPath)) {
    const error = new Error(RESOURCE_VERSION_REGISTRY_REQUIRED);
    error.code = RESOURCE_VERSION_REGISTRY_REQUIRED;
    throw error;
  }
  const raw = JSON.parse(readFileSync(registryPath, 'utf8'));
  const versions = Array.isArray(raw) ? raw : raw.versions || [];
  const resources = Array.isArray(raw) ? [] : raw.resources || [];
  const versionByRef = new Map();
  for (const entry of versions) {
    const version = createResourceVersion(entry);
    if (versionByRef.has(version.version_ref)) {
      throw new Error(`duplicate version_ref: ${version.version_ref}`);
    }
    versionByRef.set(version.version_ref, version);
  }
  const resourceByRef = new Map();
  for (const entry of resources) {
    if (!entry || typeof entry !== 'object' || !entry.resource_ref) continue;
    resourceByRef.set(entry.resource_ref, entry);
  }
  return { versionByRef, resourceByRef, raw };
}

export function lookupResourceVersion(registry, versionRef) {
  if (!versionRef || typeof versionRef !== 'string' || versionRef.trim() === '') {
    const error = new Error(RESOURCE_VERSION_REQUIRED);
    error.code = RESOURCE_VERSION_REQUIRED;
    throw error;
  }
  const found = registry.versionByRef.get(versionRef);
  if (!found) {
    const error = new Error(REGISTERED_RESOURCE_VERSION_NOT_FOUND);
    error.code = REGISTERED_RESOURCE_VERSION_NOT_FOUND;
    throw error;
  }
  return found;
}
