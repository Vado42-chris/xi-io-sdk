#!/usr/bin/env node
// Qualify the existing SDK reusable gate's optional product-evidence return.
// No product list, deployment authority, provider effect or runner is created.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const workflow = readFileSync(new URL('../.github/workflows/xiio-repo-gate.yml', import.meta.url), 'utf8');
const section = workflow.split('      - name: Validate product evidence scope\n')[1];
assert.ok(section, 'EVIDENCE_SCOPE_STEP_MISSING');
const script = section.split('        run: |\n')[1]
  ?.split('      - name: Upload product evidence from existing gate\n')[0]
  ?.replace(/^          /gm, '').trim();
assert.ok(script, 'EVIDENCE_SCOPE_EXECUTABLE_MISSING');
for (const name of ['evidence_dir:', 'evidence_name:', 'id: evidence_scope',
  'EVIDENCE_DIR_ESCAPE', 'EVIDENCE_ARTIFACT_NAME_INVALID', 'EVIDENCE_DIR_UNSAFE']) {
  assert.ok(workflow.includes(name), 'EVIDENCE_CONTRACT_MISSING:' + name);
}
for (const name of [
  "ref: ${{ github.event.pull_request.head.sha || github.sha }}",
  "EXPECTED_SOURCE_SHA: ${{ github.event.pull_request.head.sha || github.sha }}",
  "XIIO_GATE_CHECKOUT_IDENTITY_MISMATCH",
  "expected_source_sha:",
  "checkout_matches_expected:",
  "workflow_sha:",
]) {
  assert.ok(workflow.includes(name), 'EXACT_HEAD_CONTRACT_MISSING:' + name);
}
const upload = workflow.split('      - name: Upload product evidence from existing gate\n')[1];
assert.ok(upload && upload.includes('if-no-files-found: error') &&
  upload.includes('steps.evidence_scope.outcome') &&
  upload.includes('inputs.working_directory') &&
  upload.includes('inputs.evidence_dir'), 'PRODUCT_EVIDENCE_UPLOAD_GATE_MISSING');
const dir = mkdtempSync(join(tmpdir(), 'xiio-sdk-gate-evidence-'));
try {
  mkdirSync(join(dir, 'artifacts', 'duel'), {recursive:true});
  mkdirSync(join(dir, 'outside'));
  writeFileSync(join(dir, 'artifacts', 'duel', 'result.json'), '{}');
  symlinkSync(join(dir, 'outside'), join(dir, 'artifacts', 'escape'));
  const cases = [
    ['artifacts/duel', 'duel-evidence', true],
    ['artifacts/duel', '', false],
    ['artifacts/duel', '../host', false],
    ['artifacts/escape', 'duel-evidence', false],
    ['artifacts/missing', 'duel-evidence', false],
    ['artifacts/../outside', 'duel-evidence', false],
    ['../outside', 'duel-evidence', false],
    ['artifacts/duel/*', 'duel-evidence', false],
    ['artifacts/duel', 'name/escape', false],
  ];
  for (const [evidenceDir, evidenceName, expected] of cases) {
    const result = spawnSync('bash', ['-c', script], {
      encoding:'utf8',
      env:{...process.env, GITHUB_WORKSPACE:dir, WORKING_DIR:'.',
        EVIDENCE_DIR:evidenceDir, EVIDENCE_NAME:evidenceName},
    });
    assert.equal(result.status === 0, expected,
      'EVIDENCE_SCOPE_WRONG_RESULT ' + JSON.stringify({evidenceDir,evidenceName,
        status:result.status,stdout:result.stdout,stderr:result.stderr}));
  }
  console.log('REPO_GATE_EVIDENCE_PASS cases=' + cases.length +
    ' scope=artifacts-only symlink_escape=DENY missing=DENY upload_fail_closed=true');
} finally {
  rmSync(dir, {recursive:true,force:true});
}

// Exercise the hosted install stanza itself, not a separately maintained copy.
const installSection = workflow.split('      - name: Install locked dependencies\n')[1];
const installScript = installSection?.split('        run: |\n')[1]
  ?.split('      - name: Run gate of record\n')[0]
  ?.replace(/^          /gm, '').trim();
assert.ok(installScript, 'LOCKED_INSTALL_EXECUTABLE_MISSING');
const installRoot = mkdtempSync(join(tmpdir(), 'xiio-sdk-locked-install-'));
try {
  const bin = join(installRoot, 'bin');
  mkdirSync(bin);
  for (const command of ['npm', 'bun', 'pnpm', 'corepack']) {
    writeFileSync(join(bin, command), '#!/bin/bash\nprintf \'%s %s\\n\' "${0##*/}" "$*" >> "$XIIO_INSTALL_MARKER"\nexit "${XIIO_INSTALL_EXIT:-0}"\n', {mode:0o700});
  }
  const matrix = [
    {id:'missing-lock', files:['package.json'], status:2, calls:[], refusal:true},
    {id:'bun', files:['package.json','bun.lock'], status:0, calls:['bun install --frozen-lockfile']},
    {id:'bun-legacy', files:['package.json','bun.lockb'], status:0, calls:['bun install --frozen-lockfile']},
    {id:'pnpm', files:['package.json','pnpm-lock.yaml'], status:0, calls:['corepack enable','pnpm install --frozen-lockfile']},
    {id:'npm', files:['package.json','package-lock.json'], status:0, calls:['npm ci --no-audit --no-fund']},
    {id:'no-manifest', files:[], status:0, calls:[]},
    {id:'npm-failed', files:['package.json','package-lock.json'], status:17, calls:['npm ci --no-audit --no-fund'], childExit:17},
    {id:'pnpm-setup-failed', files:['package.json','pnpm-lock.yaml'], status:17, calls:['corepack enable'], childExit:17},
  ];
  for (const c of matrix) {
    const cwd = join(installRoot, c.id);
    mkdirSync(cwd);
    for (const file of c.files) writeFileSync(join(cwd, file), '{}');
    const marker = join(cwd, 'installer-calls.log');
    writeFileSync(marker, '');
    const result = spawnSync('/bin/bash', ['-eo', 'pipefail', '-c', installScript], {
      cwd, encoding:'utf8', env:{...process.env, PATH:bin,
        XIIO_INSTALL_MARKER:marker, XIIO_INSTALL_EXIT:String(c.childExit ?? 0)},
    });
    assert.ifError(result.error);
    assert.equal(result.status, c.status, 'LOCKED_INSTALL_WRONG_EXIT:' + c.id);
    assert.deepEqual(readFileSync(marker, 'utf8').trim().split('\n').filter(Boolean), c.calls,
      'LOCKED_INSTALL_WRONG_EFFECT:' + c.id);
    if (c.refusal) assert.match(result.stdout, /LOCKFILE_REQUIRED/, 'LOCKFILE_REFUSAL_REASON_MISSING');
  }
  // Use real npm offline as well: a valid minimal lock succeeds; corrupt bytes refuse.
  for (const [id, lock, expected] of [
    ['valid-lock', JSON.stringify({name:'xiio-lock-test',version:'1.0.0',lockfileVersion:3,requires:true,packages:{'':{name:'xiio-lock-test',version:'1.0.0'}}}), true],
    ['invalid-lock', '{not-json', false],
  ]) {
    const cwd = join(installRoot, id);
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({name:'xiio-lock-test',version:'1.0.0',private:true}));
    writeFileSync(join(cwd, 'package-lock.json'), lock);
    const result = spawnSync('/bin/bash', ['-eo', 'pipefail', '-c', installScript], {
      cwd, encoding:'utf8', env:{...process.env, npm_config_offline:'true',
        npm_config_ignore_scripts:'true', npm_config_cache:join(installRoot,'npm-cache'),
        npm_config_userconfig:join(installRoot,'user.npmrc'), npm_config_globalconfig:join(installRoot,'global.npmrc')},
    });
    assert.ifError(result.error);
    assert.notEqual(result.status, null, 'LOCKED_INSTALL_SIGNAL:' + id);
    assert.equal(result.status === 0, expected, 'LOCKED_INSTALL_REAL_NPM_WRONG_RESULT:' + id + '\n' + result.stderr);
  }
  console.log('REPO_GATE_LOCKED_INSTALL_PASS cases=' + (matrix.length + 2) + ' missing_lock_effects=0');
} finally {
  rmSync(installRoot, {recursive:true,force:true});
}

 
// Execute the actual shared workflow install step under a sandboxed PATH.
// The replay's LOCKFILE_REQUIRED regression is retained; this ensures the hosted
// gate consumes the same refusal and never runs an unlocked package installer.
const installStep = workflow.split('      - name: Install locked dependencies\n')[1]
  ?.split('      - name: Run gate of record\n')[0];
const installScript = installStep?.split('        run: |\n')[1]
  ?.replace(/^          /gm, '').trim();
assert.ok(installScript, 'SHARED_LOCKED_INSTALL_STEP_MISSING');
const installRoot = mkdtempSync(join(tmpdir(), 'xiio-sdk-locked-install-'));
try {
  const project = join(installRoot, 'project'), bin = join(installRoot, 'bin'), log = join(installRoot, 'installer-calls.txt');
  mkdirSync(project); mkdirSync(bin);
  for (const name of ['npm', 'bun', 'pnpm', 'corepack']) {
    writeFileSync(join(bin, name),
      `#!/bin/sh\nprintf '%s %s\\n' '${name}' "$*" >> "$XIIO_GATE_CALL_LOG"\nexit 0\n`,
      {mode:0o755});
  }
  const runInstall = () => {
    rmSync(log, {force:true});
    return spawnSync('bash', ['-e', '-o', 'pipefail', '-c', installScript], {
      cwd: project, encoding:'utf8',
      env:{...process.env, PATH:bin+':'+process.env.PATH, XIIO_GATE_CALL_LOG:log}
    });
  };
  writeFileSync(join(project, 'package.json'), '{"name":"locked-gate-hostile"}\n');
  const refused = runInstall();
  assert.equal(refused.status, 2, 'MISSING_LOCKFILE_MUST_EXIT_2');
  assert.match(refused.stdout, /::error::LOCKFILE_REQUIRED/);
  assert.equal(existsSync(log), false, 'UNLOCKED_INSTALLER_WAS_CALLED');
  assert.equal(existsSync(join(project, 'package-lock.json')), false, 'UNLOCKED_INSTALL_GENERATED_LOCKFILE');
  const locked = [
    ['bun.lock', /bun install --frozen-lockfile/],
    ['pnpm-lock.yaml', /corepack enable[\s\S]*pnpm install --frozen-lockfile/],
    ['package-lock.json', /npm ci --no-audit --no-fund/]
  ];
  for (const [file, expected] of locked) {
    writeFileSync(join(project, file), '{}\n');
    const result = runInstall();
    assert.equal(result.status, 0, 'LOCKED_BRANCH_FAILED:'+file);
    assert.match(readFileSync(log, 'utf8'), expected, 'LOCKED_INSTALL_REGRESSED:'+file);
    rmSync(join(project, file));
  }
  rmSync(join(project, 'package.json'));
  const noPackage = runInstall();
  assert.equal(noPackage.status, 0, 'NO_MANIFEST_SKIP_REGRESSED');
  assert.match(noPackage.stdout, /NO_PACKAGE_JSON install skipped/);
  assert.equal(existsSync(log), false, 'NO_MANIFEST_INSTALLER_WAS_CALLED');
  console.log('REPO_GATE_LOCKFILE_PASS cases=5 unlocked=DENY frozen_bun_pnpm_npm=PRESERVED no_manifest=SKIP');
} finally {
  rmSync(installRoot, {recursive:true, force:true});
}
