import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  CHECKER_REHASH_MATCHES,
  HASH_MISMATCH_VETO,
  RESOURCE_VERSION_REQUIRED,
  REGISTERED_RESOURCE_VERSION_NOT_FOUND,
  digestFileBytes,
  loadResourceVersionRegistry,
} from '../src/resource-version-checker.mjs';
import { ingestDataforgeBytes, runDataforgeIngestCli, writeIngestReceipt } from '../src/ingest.mjs';
import {
  IMPUTED_CASH_REJECTED,
  SCHEMA_VALIDATION_FAILED,
  validateIngestEnvelope,
} from '../src/schemas.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, '../../..', 'bin/xi.mjs');
const SYNTHETIC = path.join(HERE, 'fixtures/synthetic');

const BANK_RESOURCE = 'resource:synthetic-bank-credit-line-4411';
const BANK_VERSION = 'version:synthetic-bank-credit-line-4411-v1';
const OBLIGATION_RESOURCE = 'resource:synthetic-obligation-note-009';
const OBLIGATION_VERSION = 'version:synthetic-obligation-note-009-v1';
const INVOICE_RESOURCE = 'resource:synthetic-invoice-plated-77';
const INVOICE_VERSION = 'version:synthetic-invoice-plated-77-v1';
const FILE_VERSION = 'version:synthetic-ingest-file-v1';
const FILE_RESOURCE = 'resource:synthetic-ingest-file';

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function validEnvelope() {
  return {
    schema: 'xiio.dataforge.ingest-envelope/v1',
    tables: {
      Table_Household_Cashflow_Actuals: [
        {
          Entry_ID: 'SYN-CASH-001',
          Date: '2026-01-15',
          Source_Party: 'Avery Quill',
          Category: 'rent_cash',
          Claimed_Contract_Rate: 87.25,
          Actual_Cash_Received: 87.25,
          Shortfall_Arrears: 0,
          BINS_Ref: BANK_VERSION,
        },
      ],
      Table_Vehicle_Mitigation_Waste: [
        {
          Expense_ID: 'SYN-VEH-001',
          Asset: 'Cyan Hatchback',
          Item_Description: 'Replacement plating and battery diagnostic after delayed document delivery',
          Invoiced_Amount: 42.8,
          Cause_Attribution: 'counsel_delivery_delay',
          BINS_Ref: INVOICE_VERSION,
        },
      ],
      Table_Utility_Deficit_Ledger: [
        {
          Billing_Period: '2026-01',
          Utility_Provider: 'Northgrid Electric',
          Invoiced_Amount: 61.4,
          Tenant_Contribution: 18.0,
          Net_Carried_By_Respondent: 43.4,
          Status: 'CARRIED',
        },
      ],
      Table_Arrears_Bad_Debt: [
        {
          Entry_ID: 'SYN-ARR-001',
          Date: '2026-02-01',
          Source_Party: 'Blair Nym',
          Obligation_Type: 'unpaid_rent',
          Claimed_Contract_Rate: 91.0,
          Amount_Unpaid: 91.0,
          Status: 'OPEN',
          BINS_Ref: OBLIGATION_VERSION,
        },
      ],
    },
  };
}

function resourceSetForFile(fileBytes, extraVersions = [], extraResources = []) {
  const digest = digestFileBytes(fileBytes);
  return {
    schema: 'xiio.bins.resource-set/v1',
    resources: [
      {
        resource_ref: FILE_RESOURCE,
        resource_class: 'dataforge_ingest_envelope',
        provenance_refs: ['synthetic-fixture'],
      },
      {
        resource_ref: BANK_RESOURCE,
        resource_class: 'bank_credit_line',
        provenance_refs: ['verified_bank_credit_line'],
      },
      {
        resource_ref: OBLIGATION_RESOURCE,
        resource_class: 'obligation_record',
        provenance_refs: ['synthetic-fixture'],
      },
      {
        resource_ref: INVOICE_RESOURCE,
        resource_class: 'invoice_record',
        provenance_refs: ['synthetic-fixture'],
      },
      ...extraResources,
    ],
    versions: [
      {
        version_ref: FILE_VERSION,
        resource_ref: FILE_RESOURCE,
        provenance_refs: ['synthetic-fixture'],
        digest: { algorithm: 'sha-256', value: digest.value },
        size_bytes: digest.size_bytes,
        media_type: 'application/json',
      },
      {
        version_ref: BANK_VERSION,
        resource_ref: BANK_RESOURCE,
        provenance_refs: ['verified_bank_credit_line'],
        digest: { algorithm: 'sha-256', value: 'ab'.repeat(32) },
        size_bytes: 128,
      },
      {
        version_ref: OBLIGATION_VERSION,
        resource_ref: OBLIGATION_RESOURCE,
        provenance_refs: ['synthetic-fixture'],
        digest: { algorithm: 'sha-256', value: 'cd'.repeat(32) },
        size_bytes: 64,
      },
      {
        version_ref: INVOICE_VERSION,
        resource_ref: INVOICE_RESOURCE,
        provenance_refs: ['synthetic-fixture'],
        digest: { algorithm: 'sha-256', value: 'ef'.repeat(32) },
        size_bytes: 96,
      },
      ...extraVersions,
    ],
  };
}

async function writeWorkspace(envelope, { mutateFile = null, mutateRegistry = null } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'iba51-dataforge-'));
  let bytes = Buffer.from(`${JSON.stringify(envelope, null, 2)}\n`, 'utf8');
  if (mutateFile) bytes = mutateFile(bytes);
  const filePath = path.join(dir, 'ingest.json');
  await writeFile(filePath, bytes);
  let registry = resourceSetForFile(bytes);
  if (mutateRegistry) registry = mutateRegistry(registry, bytes);
  const registryPath = path.join(dir, 'resource-versions.json');
  await writeFile(registryPath, `${JSON.stringify(registry, null, 2)}\n`);
  return { dir, filePath, registryPath, bytes, registry };
}

function runCliProcess(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { encoding: 'utf8' });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('CHECKER_REHASH_MATCHES accepts an exact sha-256 and byte count', async () => {
  const { bytes, registry } = await writeWorkspace(validEnvelope());
  const version = registry.versions.find((item) => item.version_ref === FILE_VERSION);
  const result = CHECKER_REHASH_MATCHES({ bytes, resourceVersion: version });
  assert.equal(result.ok, true);
  assert.equal(result.observed.value, sha256(bytes));
  assert.equal(result.observed.size_bytes, bytes.length);
});

test('hash mismatch vetoes before any write', async () => {
  const { dir, bytes, registry } = await writeWorkspace(validEnvelope());
  const version = { ...registry.versions[0], digest: { algorithm: 'sha-256', value: '00'.repeat(32) } };
  const outDir = path.join(dir, 'out');
  const loaded = {
    versionByRef: new Map([[FILE_VERSION, version]]),
    resourceByRef: new Map(),
  };
  const result = ingestDataforgeBytes({
    bytes,
    sourceRef: path.join(dir, 'ingest.json'),
    resourceVersionRef: FILE_VERSION,
    registry: loaded,
    outDir,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, HASH_MISMATCH_VETO);
  assert.equal(result.wrote, false);
  assert.equal(existsSync(outDir), false);
});

test('missing ResourceVersion is refused before write', async () => {
  const { dir, bytes, registryPath } = await writeWorkspace(validEnvelope());
  const registry = loadResourceVersionRegistry(registryPath);
  const result = ingestDataforgeBytes({
    bytes,
    sourceRef: path.join(dir, 'ingest.json'),
    resourceVersionRef: null,
    registry,
    outDir: path.join(dir, 'out'),
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, RESOURCE_VERSION_REQUIRED);
  assert.equal(existsSync(path.join(dir, 'out')), false);

  const unknown = ingestDataforgeBytes({
    bytes,
    sourceRef: path.join(dir, 'ingest.json'),
    resourceVersionRef: 'version:does-not-exist',
    registry,
    outDir: path.join(dir, 'out'),
  });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, REGISTERED_RESOURCE_VERSION_NOT_FOUND);
  assert.equal(existsSync(path.join(dir, 'out')), false);
});

test('imputed or theoretical rent is rejected on cash actuals', async () => {
  const envelope = validEnvelope();
  envelope.tables.Table_Household_Cashflow_Actuals[0].Category = 'imputed_rent';
  envelope.tables.Table_Household_Cashflow_Actuals[0].Actual_Cash_Received = 87.25;
  const { bytes, registryPath, dir } = await writeWorkspace(envelope);
  const registry = loadResourceVersionRegistry(registryPath);
  const result = ingestDataforgeBytes({
    bytes,
    sourceRef: path.join(dir, 'ingest.json'),
    resourceVersionRef: FILE_VERSION,
    registry,
    outDir: path.join(dir, 'out'),
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, IMPUTED_CASH_REJECTED);
  assert.equal(existsSync(path.join(dir, 'out')), false);
});

test('Actual_Cash_Received without a verified bank-credit line is rejected', async () => {
  const envelope = validEnvelope();
  envelope.tables.Table_Household_Cashflow_Actuals[0].BINS_Ref = OBLIGATION_VERSION;
  const { bytes, registryPath, dir } = await writeWorkspace(envelope);
  const registry = loadResourceVersionRegistry(registryPath);
  const result = ingestDataforgeBytes({
    bytes,
    sourceRef: path.join(dir, 'ingest.json'),
    resourceVersionRef: FILE_VERSION,
    registry,
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, IMPUTED_CASH_REJECTED);
});

test('schema validation rejects missing required fields', () => {
  const envelope = validEnvelope();
  delete envelope.tables.Table_Vehicle_Mitigation_Waste[0].BINS_Ref;
  delete envelope.tables.Table_Household_Cashflow_Actuals[0].Entry_ID;
  const bankVersion = { version_ref: BANK_VERSION, resource_ref: BANK_RESOURCE, provenance_refs: ['verified_bank_credit_line'] };
  const result = validateIngestEnvelope(envelope, {
    registry: {
      versionByRef: new Map([[BANK_VERSION, bankVersion]]),
      resourceByRef: new Map([[BANK_RESOURCE, { resource_ref: BANK_RESOURCE, resource_class: 'bank_credit_line', provenance_refs: ['verified_bank_credit_line'] }]]),
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, SCHEMA_VALIDATION_FAILED);
  assert.ok(result.errors.some((item) => item.field === 'BINS_Ref'));
  assert.ok(result.errors.some((item) => item.field === 'Entry_ID'));
});

test('arrears stay off the actuals table and cash stays off arrears', () => {
  const envelope = validEnvelope();
  envelope.tables.Table_Arrears_Bad_Debt[0].Actual_Cash_Received = 91.0;
  const result = validateIngestEnvelope(envelope, {
    registry: {
      versionByRef: new Map(),
      resourceByRef: new Map([[BANK_RESOURCE, { resource_class: 'bank_credit_line' }]]),
    },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.code === 'CASH_NOT_ALLOWED_ON_ARREARS'));
});

test('successful ingest writes only after the hash matches', async () => {
  const { dir, filePath, registryPath, bytes } = await writeWorkspace(validEnvelope());
  const registry = loadResourceVersionRegistry(registryPath);
  const outDir = path.join(dir, 'out');
  const result = ingestDataforgeBytes({
    bytes,
    sourceRef: filePath,
    resourceVersionRef: FILE_VERSION,
    registry,
    outDir,
  });
  assert.equal(result.ok, true);
  assert.equal(result.wrote, false);
  const written = await writeIngestReceipt(result, outDir);
  assert.equal(existsSync(written.receiptPath), true);
  const receipt = JSON.parse(await readFile(written.receiptPath, 'utf8'));
  assert.equal(receipt.resource_version_ref, FILE_VERSION);
  assert.ok(receipt.tables.includes('Table_Arrears_Bad_Debt'));
  const names = await readdir(outDir);
  assert.deepEqual(names.sort(), ['ingest-receipt.json', 'tables.json']);
});

test('xiio dataforge ingest: match, mismatch veto, and missing ResourceVersion', async () => {
  const { dir, filePath, registryPath, bytes } = await writeWorkspace(validEnvelope());
  const outDir = path.join(dir, 'cli-out');

  const pass = await runCliProcess([
    'dataforge', 'ingest',
    '--file', filePath,
    '--resource-version', FILE_VERSION,
    '--resource-version-registry', registryPath,
    '--out-dir', outDir,
  ]);
  assert.equal(pass.code, 0, pass.stderr);
  const body = JSON.parse(pass.stdout);
  assert.equal(body.code, 'PASS');
  assert.equal(body.wrote, true);
  assert.equal(existsSync(path.join(outDir, 'ingest-receipt.json')), true);

  const mismatchDir = path.join(dir, 'mismatch-out');
  const mutated = Buffer.concat([bytes, Buffer.from(' ')]);
  const mutatedPath = path.join(dir, 'mutated.json');
  await writeFile(mutatedPath, mutated);
  const veto = await runCliProcess([
    'dataforge', 'ingest',
    '--file', mutatedPath,
    '--resource-version', FILE_VERSION,
    '--resource-version-registry', registryPath,
    '--out-dir', mismatchDir,
  ]);
  assert.equal(veto.code, 1);
  assert.match(veto.stderr, /HASH_MISMATCH_VETO/);
  assert.equal(existsSync(mismatchDir), false);

  const missing = await runCliProcess([
    'dataforge', 'ingest',
    '--file', filePath,
    '--resource-version-registry', registryPath,
  ]);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /RESOURCE_VERSION_REQUIRED/);
});

test('synthetic fixture names stay invented and off the live case set', async () => {
  const fixture = JSON.parse(await readFile(path.join(SYNTHETIC, 'cashflow-and-ledgers.json'), 'utf8'));
  const blob = JSON.stringify(fixture);
  assert.doesNotMatch(blob, /Seth|Cary|Leanne|Corvette|Kia|\$600|\$500|\$400/);
  assert.match(blob, /Avery Quill/);
  assert.match(blob, /Blair Nym/);
  assert.match(blob, /Cyan Hatchback/);
});
