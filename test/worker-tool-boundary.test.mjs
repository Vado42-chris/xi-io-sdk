import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initializeRotflOrderRuntime, advanceRotflOrderRuntime } from '../src/preflight/order-runtime.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const generation = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-boundary-'));
const workspace = path.join(root, 'workspace');
fs.mkdirSync(workspace);
const notes = path.join(workspace, 'notes.txt');
const original = 'alpha\nbeta\n\ngamma\n';
const sha = (text) => createHash('sha256').update(text).digest('hex');

// Scoped test admission: a ROTFL order state in a temp file, built with the runtime's own API, for this test process only.
const stateDir = path.join(root, 'state');
fs.mkdirSync(stateDir);
const admittedState = path.join(stateDir, 'order.current.json');
const managed_current = {
  provider_current_ref: 'github:xi-io-sdk@test', studio_handoff_ref: 'studio:handoff:test',
  studio_session_ingress_ref: 'studio:session:test', current_selector_ref: 'studio:selector:test',
  waterfall_ref: 'waterfall:test', registered_backlog_ref: 'backlog:test',
  waterfall_generation: 'g1', registered_backlog_generation: 'g1', owner_restatement_count: 0,
};
initializeRotflOrderRuntime({ source_generation: generation, managed_current, state_path: admittedState });
for (let i = 0; i <= 11; i += 1) {
  const step = advanceRotflOrderRuntime({ step_id: 'O' + i, evidence_ref: 'evidence:O' + i, preflight_ref: 'preflight:O' + i, current_source_generation: generation, state_path: admittedState });
  assert.equal(step.state, 'PASS', 'test admission step O' + i);
}
process.env.XIIO_OOR_STATE_PATH = admittedState;
process.argv.push('--execute');
process.chdir(workspace);
const { chat } = await import(pathToFileURL(path.join(repo, 'bin/xi-local-agent.mjs')).href);

let replies = [];
let calls = 0;
globalThis.fetch = async () => { calls += 1; return { ok: true, json: async () => ({ message: replies.shift() }) }; };
const editCall = { role: 'assistant', content: '', tool_calls: [{ function: { name: 'edit_workspace_text_file', arguments: { path: 'notes.txt', old_text: 'beta', new_text: 'BETA' } } }] };
const newUser = () => [{ role: 'system', content: 's' }, { role: 'user', content: 'replace beta with BETA' }];
const reset = () => { fs.writeFileSync(notes, original); calls = 0; };

test('approved edit: the prompt shows old and new text, yes writes and reports a receipt', async () => {
  reset(); replies = [editCall];
  const asked = [];
  const reply = await chat(newUser(), { approve: async (text) => { asked.push(text); return true; } });
  assert.equal(asked.length, 1, 'approval callback reached once');
  assert.match(asked[0], /- beta\n\+ BETA/);
  assert.equal(fs.readFileSync(notes, 'utf8'), 'alpha\nBETA\n\ngamma\n');
  assert.match(reply, /^Done\. notes\.txt was written and read back/);
});

test('declined edit: the callback is reached, the decline leaves bytes unchanged', async () => {
  reset(); replies = [editCall];
  const before = sha(fs.readFileSync(notes, 'utf8'));
  const asked = [];
  const reply = await chat(newUser(), { approve: async (text) => { asked.push(text); return false; } });
  assert.equal(asked.length, 1, 'approval callback reached once, not stopped at admission');
  assert.match(asked[0], /- beta\n\+ BETA/);
  assert.match(reply, /^Stopped: edit_workspace_text_file was refused \(HUMAN_DECLINED\)/);
  assert.equal(sha(fs.readFileSync(notes, 'utf8')), before, 'declined edit changed notes.txt');
});

test('no admission: the edit is refused before anyone is asked', async () => {
  reset(); replies = [editCall];
  const before = sha(fs.readFileSync(notes, 'utf8'));
  process.env.XIIO_OOR_STATE_PATH = path.join(root, 'missing', 'order.current.json');
  try {
    const asked = [];
    const reply = await chat(newUser(), { approve: async (text) => { asked.push(text); return true; } });
    assert.equal(asked.length, 0, 'no approval was asked without admission');
    assert.match(reply, /^Stopped: edit_workspace_text_file was refused \(ROTFL_LIFECYCLE_ADMISSION_REQUIRED: ROTFL_OOR_RUNTIME_STATE_MISSING\)/);
    assert.equal(sha(fs.readFileSync(notes, 'utf8')), before);
  } finally {
    process.env.XIIO_OOR_STATE_PATH = admittedState;
  }
});

test('a refusal stops the turn: no second model round', async () => {
  reset(); replies = [editCall, { role: 'assistant', content: 'Done, I replaced beta.' }];
  await chat(newUser(), { approve: async () => false });
  assert.equal(calls, 1, 'no further model rounds after a refusal');
});

test('prose claiming a change with no receipt is not reported as done', async () => {
  reset(); replies = [{ role: 'assistant', content: 'Done. The file is updated.' }];
  const reply = await chat(newUser(), {});
  assert.equal(calls, 1);
  assert.match(reply, /^Not done: the model claimed a change, but no successful change was observed/);
});

test('an unknown tool name is refused and ends the turn', async () => {
  reset(); replies = [{ role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_workspace_file', arguments: { path: 'notes.txt' } } }] }, { role: 'assistant', content: 'retrying' }];
  const reply = await chat(newUser(), {});
  assert.equal(calls, 1, 'no retry after an unknown tool');
  assert.match(reply, /^Stopped: read_workspace_file was refused/);
});

test('receipt carries the sha256 of the exact bytes on disk, not a character count', async () => {
  reset(); replies = [editCall];
  const reply = await chat(newUser(), { approve: async () => true });
  const onDisk = fs.readFileSync(notes);
  assert.equal(reply, `Done. notes.txt was written and read back byte for byte (${onDisk.length} bytes, sha256 ${sha(onDisk).slice(0, 12)}).`);
});

test('replacement text containing $-patterns is written literally, as approved', async () => {
  reset();
  const dollar = { role: 'assistant', content: '', tool_calls: [{ function: { name: 'edit_workspace_text_file', arguments: { path: 'notes.txt', old_text: 'beta', new_text: '$& $$ $1' } } }] };
  replies = [dollar];
  const asked = [];
  await chat(newUser(), { approve: async (text) => { asked.push(text); return true; } });
  assert.equal(fs.readFileSync(notes, 'utf8'), 'alpha\n$& $$ $1\n\ngamma\n');
  assert.match(asked[0], /\+ \$& \$\$ \$1/);
});

test('stale source: a file changed after approval is refused and nothing is written', async () => {
  reset(); replies = [editCall];
  const reply = await chat(newUser(), { approve: async () => { fs.writeFileSync(notes, 'changed by someone else\n'); return true; } });
  assert.match(reply, /^Stopped: edit_workspace_text_file was refused \(EDIT_STALE_SOURCE/);
  assert.equal(fs.readFileSync(notes, 'utf8'), 'changed by someone else\n');
  assert.doesNotMatch(reply, /^Done/);
});

test('stale source: an old_text that no longer matches is refused before anyone is asked', async () => {
  reset(); fs.writeFileSync(notes, 'nothing relevant here\n'); replies = [editCall];
  const asked = [];
  const reply = await chat(newUser(), { approve: async (t) => { asked.push(t); return true; } });
  assert.equal(asked.length, 0, 'no approval asked for an edit that cannot apply');
  assert.match(reply, /EDIT_STALE_OR_AMBIGUOUS/);
  assert.equal(fs.readFileSync(notes, 'utf8'), 'nothing relevant here\n');
});

test('resulting-byte mismatch: fails closed, no Done, and the mismatch is reported', async () => {
  reset(); replies = [editCall];
  const realWrite = fsp.writeFile;
  fsp.writeFile = async (p, data, opts) => realWrite.call(fsp, p, Buffer.concat([Buffer.from(data), Buffer.from('X')]), opts);
  try {
    const reply = await chat(newUser(), { approve: async () => true });
    assert.match(reply, /^Stopped: edit_workspace_text_file was refused \(EDIT_READBACK_MISMATCH/);
    assert.doesNotMatch(reply, /Done/);
  } finally {
    fsp.writeFile = realWrite;
  }
});
