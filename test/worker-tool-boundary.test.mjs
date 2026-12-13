import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-boundary-'));
fs.writeFileSync(path.join(workspace, 'notes.txt'), 'alpha\nbeta\n\ngamma\n');
const before = fs.readFileSync(path.join(workspace, 'notes.txt'), 'utf8');

let replies = [];
let calls = 0;
globalThis.fetch = async () => { calls += 1; return { ok: true, json: async () => ({ message: replies.shift() }) }; };
process.chdir(workspace);
const { chat } = await import(pathToFileURL(path.join(repo, 'bin/xi-local-agent.mjs')).href);
const editCall = (args) => ({ role: 'assistant', content: '', tool_calls: [{ function: { name: 'edit_workspace_text_file', arguments: args } }] });

test('a refused edit stops the turn and names the refusal', async () => {
  replies = [editCall({ path: 'notes.txt', old_text: 'beta', new_text: 'BETA' }), { role: 'assistant', content: 'Done, I replaced beta.' }];
  calls = 0;
  const reply = await chat([{ role: 'system', content: 's' }, { role: 'user', content: 'replace beta' }]);
  assert.equal(calls, 1, 'no further model rounds after a refusal');
  assert.match(reply, /^Stopped: edit_workspace_text_file was refused \(/);
  assert.equal(fs.readFileSync(path.join(workspace, 'notes.txt'), 'utf8'), before);
});

test('prose claiming a change with no receipt is not reported as done', async () => {
  replies = [{ role: 'assistant', content: 'Done. The file is updated.' }];
  calls = 0;
  const reply = await chat([{ role: 'system', content: 's' }, { role: 'user', content: 'do it' }]);
  assert.equal(calls, 1);
  assert.match(reply, /^Not done: the model claimed a change, but no successful change was observed/);
});

test('an unknown tool name is refused and ends the turn', async () => {
  replies = [{ role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_workspace_file', arguments: { path: 'notes.txt' } } }] }, { role: 'assistant', content: 'retrying' }];
  calls = 0;
  const reply = await chat([{ role: 'system', content: 's' }, { role: 'user', content: 'read it' }]);
  assert.equal(calls, 1, 'no retry after an unknown tool');
  assert.match(reply, /^Stopped: read_workspace_file was refused/);
});

test('an approval that is declined changes nothing', async () => {
  replies = [editCall({ path: 'notes.txt', old_text: 'beta', new_text: 'BETA' })];
  calls = 0;
  const reply = await chat([{ role: 'system', content: 's' }, { role: 'user', content: 'replace beta' }], { approve: async () => false });
  assert.equal(calls, 1);
  assert.match(reply, /^Stopped: edit_workspace_text_file was refused/);
  assert.equal(fs.readFileSync(path.join(workspace, 'notes.txt'), 'utf8'), before);
});
