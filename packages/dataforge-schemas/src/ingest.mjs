/**
 * DataForge ingest: hash-gate first, then schema validation, then optional write.
 * Never writes on veto or validation failure. Does not touch BINS custody.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  CHECKER_REHASH_MATCHES,
  HASH_MISMATCH_VETO,
  RESOURCE_VERSION_REQUIRED,
  REGISTERED_RESOURCE_VERSION_NOT_FOUND,
  RESOURCE_VERSION_REGISTRY_REQUIRED,
  RESOURCE_VERSION_INVALID,
  loadResourceVersionRegistry,
  lookupResourceVersion,
} from './resource-version-checker.mjs';
import { validateIngestEnvelope, IMPUTED_CASH_REJECTED, SCHEMA_VALIDATION_FAILED } from './schemas.mjs';

export {
  HASH_MISMATCH_VETO,
  RESOURCE_VERSION_REQUIRED,
  REGISTERED_RESOURCE_VERSION_NOT_FOUND,
  RESOURCE_VERSION_REGISTRY_REQUIRED,
  RESOURCE_VERSION_INVALID,
  IMPUTED_CASH_REJECTED,
  SCHEMA_VALIDATION_FAILED,
};

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) flags[key] = true;
    else {
      flags[key] = next;
      i += 1;
    }
  }
  return flags;
}

function fail(code, extra = {}) {
  return {
    ok: false,
    wrote: false,
    code,
    schema: 'xiio.dataforge.ingest-result/v1',
    ...extra,
  };
}
/**
 * Ingest one file after CHECKER_REHASH_MATCHES.
 * `bytes` are the exact file bytes already read. `outDir` is optional.
 */
export function ingestDataforgeBytes({
  bytes,
  sourceRef,
  resourceVersionRef,
  registry,
  outDir = null,
} = {}) {
  if (!resourceVersionRef) {
    return fail(RESOURCE_VERSION_REQUIRED, { source_ref: sourceRef });
  }
  if (!registry) {
    return fail(RESOURCE_VERSION_REGISTRY_REQUIRED, { source_ref: sourceRef });
  }
  let registered;
  try {
    registered = lookupResourceVersion(registry, resourceVersionRef);
  } catch (error) {
    return fail(error.code || REGISTERED_RESOURCE_VERSION_NOT_FOUND, {
      source_ref: sourceRef,
      resource_version_ref: resourceVersionRef,
    });
  }

  const check = CHECKER_REHASH_MATCHES({ bytes, resourceVersion: registered });
  if (!check.ok) {
    return fail(check.code || HASH_MISMATCH_VETO, {
      source_ref: sourceRef,
      resource_version_ref: resourceVersionRef,
      observed: check.observed,
      registered: check.registered && {
        version_ref: check.registered.version_ref,
        digest: check.registered.digest,
        size_bytes: check.registered.size_bytes,
      },
    });
  }

  let envelope;
  try {
    envelope = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    return fail('INVALID_JSON', { source_ref: sourceRef, error: String(error?.message || error) });
  }

  const validation = validateIngestEnvelope(envelope, { registry });
  if (!validation.ok) {
    return fail(validation.code, {
      source_ref: sourceRef,
      resource_version_ref: resourceVersionRef,
      errors: validation.errors,
    });
  }

  return {
    ok: true,
    wrote: false,
    code: 'PASS',
    schema: 'xiio.dataforge.ingest-result/v1',
    source_ref: sourceRef,
    resource_version_ref: resourceVersionRef,
    observed: check.observed,
    tables: Object.keys(envelope.tables || envelope).filter((name) => name !== 'schema'),
    envelope,
    out_dir: outDir || null,
  };
}

export async function writeIngestReceipt(result, outDir) {
  if (!result?.ok) {
    throw new Error('REFUSING_WRITE_ON_FAILED_INGEST');
  }
  await mkdir(outDir, { recursive: true });
  const receiptPath = path.join(outDir, 'ingest-receipt.json');
  const tablesPath = path.join(outDir, 'tables.json');
  const receipt = {
    schema: 'xiio.dataforge.ingest-receipt/v1',
    code: 'PASS',
    source_ref: result.source_ref,
    resource_version_ref: result.resource_version_ref,
    observed: result.observed,
    tables: result.tables,
  };
  await writeFile(tablesPath, `${JSON.stringify(result.envelope, null, 2)}\n`, 'utf8');
  await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  return { receiptPath, tablesPath };
}

export async function runDataforgeIngestCli(argv = process.argv.slice(2), { stdout = process.stdout, stderr = process.stderr, readFile } = {}) {
  const args = parseArgs(argv[0] === 'ingest' ? argv.slice(1) : argv);
  const filePath = args.file;
  const versionRef = args['resource-version'];
  const registryPath = args['resource-version-registry'] || process.env.DATAFORGE_RESOURCE_VERSION_REGISTRY || null;
  const outDir = args['out-dir'] || null;

  const writeResult = (payload, exitCode) => {
    const text = `${JSON.stringify(payload, null, 2)}\n`;
    if (exitCode === 0) stdout.write(text);
    else stderr.write(text);
    return exitCode;
  };

  if (!versionRef || versionRef === true) {
    return writeResult(fail(RESOURCE_VERSION_REQUIRED), 1);
  }
  if (!filePath || filePath === true) {
    return writeResult(fail('FILE_REQUIRED', { usage: 'xiio dataforge ingest --file <path> --resource-version <ref> --resource-version-registry <path> [--out-dir <path>]' }), 1);
  }
  if (!registryPath || registryPath === true) {
    return writeResult(fail(RESOURCE_VERSION_REGISTRY_REQUIRED, { source_ref: path.resolve(filePath) }), 1);
  }

  let registry;
  try {
    registry = loadResourceVersionRegistry(registryPath);
  } catch (error) {
    return writeResult(fail(error.code || RESOURCE_VERSION_REGISTRY_REQUIRED, { error: String(error?.message || error) }), 1);
  }

  const { readFile: readFileFn } = await import('node:fs/promises');
  const reader = readFile || readFileFn;
  const sourceRef = path.resolve(filePath);
  const bytes = await reader(sourceRef);

  const result = ingestDataforgeBytes({
    bytes,
    sourceRef,
    resourceVersionRef: versionRef,
    registry,
    outDir,
  });

  if (!result.ok) {
    return writeResult(result, 1);
  }

  if (outDir) {
    const written = await writeIngestReceipt(result, path.resolve(outDir));
    result.wrote = true;
    result.receipt_path = written.receiptPath;
    result.tables_path = written.tablesPath;
    delete result.envelope;
  } else {
    delete result.envelope;
  }

  return writeResult(result, 0);
}
