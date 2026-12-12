#!/usr/bin/env node
// Isolated, effect-free source regression for the candidate no-tools constraint.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const file = new URL('./xi-local-agent.no-tool-review.mjs', import.meta.url);
const source = fs.readFileSync(file, 'utf8');
const start = source.indexOf('export function noToolRequested(messages) {');
const end = start < 0 ? -1 : source.indexOf('\n}\n', start);
const pure = start < 0 || end < 0 ? null : source.slice(start, end + 2).replace('export ', '');
assert.ok(pure, 'noToolRequested declaration missing');
const sandbox = vm.createContext({});
vm.runInContext(pure + ';globalThis.noToolRequested=noToolRequested', sandbox);
const decide = sandbox.noToolRequested;
for (const [prompt, expected] of [
  ['Reply with exactly the word READY. Do not call any tools.', true],
  ['Reply with the single word: hello. Do not call any tool.', true],
  ['Answer without using tools.', true],
  ['Read the runtime with a tool.', false],
  ['Call read_local_runtime_status', false],
]) assert.equal(decide([{role:'user',content:prompt}]), expected, prompt);
assert.equal(decide([
  {role:'user',content:'Do not call any tools.'},
  {role:'assistant',content:'ok'},
  {role:'user',content:'Call read_local_runtime_status'},
]), false, 'no-tool opt-out must be per-turn, not sticky');
assert.ok(source.includes('...(noTools?{}:{tools:modelTools})'), 'Ollama tools must not be advertised on an opted-out turn');
assert.ok(source.includes("if(noTools) throw new Error('NO_TOOL_TURN_UNEXPECTED_TOOL_CALL')"), 'host must reject unexpected calls without dispatch');
console.log('PASS: 6 no-tool regression scenarios plus request and dispatch guard presence. Integration and Aries acceptance remain open.');
