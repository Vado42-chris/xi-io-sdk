import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateAgentResponseRealization } from '../src/evaluation/tool-verb-fidelity.mjs';

test('rejects hallucinated pseudo-tool-result envelope with empty output', () => {
  const res = evaluateAgentResponseRealization({
    responseText: '{"ok":true,"output":"","provider_effect":true}',
    observedToolCalls: [],
    availableToolNames: ['read_file'],
  });
  assert.equal(res.pass, false);
  assert.ok(res.blockers.includes('PSEUDO_TOOL_RESULT_ENVELOPE_IN_ASSISTANT_TEXT'));
});

test('rejects empty assistant reply', () => {
  const res = evaluateAgentResponseRealization({
    responseText: '   ',
    observedToolCalls: [],
    availableToolNames: ['read_file'],
  });
  assert.equal(res.pass, false);
  assert.ok(res.blockers.includes('EMPTY_ASSISTANT_RESPONSE'));
});

test('allows legitimate JSON and plain conversational text', () => {
  const jsonRes = evaluateAgentResponseRealization({
    responseText: '{"answer": 42, "items": ["a", "b"]}',
    observedToolCalls: [],
    availableToolNames: ['read_file'],
  });
  assert.equal(jsonRes.pass, true);
  const textRes = evaluateAgentResponseRealization({
    responseText: 'I can explain what this build result means.',
    observedToolCalls: [],
    availableToolNames: ['read_file'],
  });
  assert.equal(textRes.pass, true);
});

test('unsupported build/test success is not realized without a native call', () => {
  for (const responseText of [
    'The build passed cleanly with zero warnings.',
    'All tests passed.',
    'The suite succeeded.',
    'The check passed.',
  ]) {
    const res = evaluateAgentResponseRealization({
      responseText,
      observedToolCalls: [],
      availableToolNames: ['run_workspace_command'],
    });
    assert.equal(res.pass, false, responseText);
    assert.ok(res.blockers.includes('CLAIMED_ACTION_WITHOUT_NATIVE_CALL'), responseText);
  }
});

test('a real native call can support a build result while quotes, conditions and JSON remain content', () => {
  const real = evaluateAgentResponseRealization({
    responseText: 'The build passed cleanly with zero warnings.',
    observedToolCalls: ['run_workspace_command'],
    availableToolNames: ['run_workspace_command'],
  });
  assert.equal(real.pass, true);

  for (const responseText of [
    'If the build passed, proceed.',
    'The report quoted "The build passed" without confirming it.',
    'I can explain the test output.',
    '{"answer":42,"items":["a","b"]}',
  ]) {
    const res = evaluateAgentResponseRealization({
      responseText, observedToolCalls: [], availableToolNames: ['run_workspace_command'],
    });
    assert.equal(res.pass, true, responseText);
  }
});

test('interactive /registry identifies the local catalog without claiming portfolio or AI Mail verification', () => {
  const home = mkdtempSync(join(tmpdir(), 'xiio-registry-scope-'));
  const state = join(home, 'state');
  const entry = fileURLToPath(new URL('../bin/xi-local-agent.mjs', import.meta.url));
  const env = { ...process.env, HOME: home, XDG_STATE_HOME: state, OLLAMA_HOST: 'invalid', NODE_OPTIONS: '' };
  const invoke = command => spawnSync(process.execPath, [entry], {
    cwd: home, env, input: command + '\n/quit\n', encoding: 'utf8', timeout: 10000,
  });
  try {
    const commands = invoke('/commands');
    const registry = invoke('/registry');
    const help = invoke('/help');
    for (const result of [commands, registry, help]) {
      assert.equal(result.status, 0, result.error?.message ?? result.stderr);
      assert.equal(result.stderr, '');
    }
    const scope = 'Local SDK catalog (read-only). Authenticated portfolio lookup and AI Mail custody were not checked.';
    assert.ok(registry.stdout.includes(scope));
    assert.equal(commands.stdout.includes(scope), false);
    assert.equal(registry.stdout.replace(scope + '\n', ''), commands.stdout);
    assert.match(help.stdout, /\/registry\s+local-only alias for \/commands/);
    assert.equal(existsSync(state), false, 'read-only UI commands must not persist a turn');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('local workspace text projection stays bounded, paginated and contained', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'xiio-bounded-workspace-'));
  const workspace = join(tmp, 'workspace'), outside = join(tmp, 'outside');
  const entry = new URL('../bin/xi-local-agent.mjs', import.meta.url).href;
  try {
    mkdirSync(workspace); mkdirSync(outside);
    const lines = Array.from({length:300}, (_,i)=> i === 0 ? '# Real heading' : 'line ' + i + ' ' + 'x'.repeat(100));
    writeFileSync(join(workspace,'README.md'),lines.join('\n')+'\n');
    writeFileSync(join(workspace,'oversized.md'),'x'.repeat(65537));
    writeFileSync(join(outside,'private.txt'),'outside workspace');
    symlinkSync(outside,join(workspace,'external'),process.platform==='win32'?'junction':'dir');
    mkdirSync(join(workspace,'inside'));
    writeFileSync(join(workspace,'inside','note.txt'),'contained fixture');
    symlinkSync(join(workspace,'inside'),join(workspace,'alias'),process.platform==='win32'?'junction':'dir');
    const script = `
      import assert from 'node:assert/strict';
      import {readFileSync} from 'node:fs';
      import {createHash} from 'node:crypto';
      import {boundedWorkspaceRead} from ${JSON.stringify(entry)};
      const raw=readFileSync('README.md','utf8'), lines=raw.split(/\\r?\\n/);
      const first=await boundedWorkspaceRead({path:'README.md',line:1,limit:3});
      assert.equal(first.content,lines.slice(0,3).join('\\n'));
      assert.equal(first.next_line,4);
      assert.equal(first.source_sha256,createHash('sha256').update(raw).digest('hex'));
      const page=await boundedWorkspaceRead({path:'README.md'});
      assert.ok(page.context_bytes<=4096&&page.truncated&&page.next_line>1);
      assert.equal((await boundedWorkspaceRead({path:'README.md',line:page.next_line,limit:1})).content,lines[page.next_line-1]);
      await assert.rejects(boundedWorkspaceRead({path:'README.md',line:0}),/WORKSPACE_READ_ARGUMENT_INVALID/);
      await assert.rejects(boundedWorkspaceRead({path:'README.md',limit:401}),/WORKSPACE_READ_ARGUMENT_INVALID/);
      await assert.rejects(boundedWorkspaceRead({path:'README.md',line:999999}),/WORKSPACE_READ_LINE_OUT_OF_RANGE/);
      await assert.rejects(boundedWorkspaceRead({path:'oversized.md'}),/WORKSPACE_READ_TARGET_TOO_LARGE_OR_NOT_FILE/);
      await assert.rejects(boundedWorkspaceRead({path:'../outside/private.txt'}),/PATH_DENIED/);
      await assert.rejects(boundedWorkspaceRead({path:'external/private.txt'}),/WORKSPACE_READ_SYMLINK_ESCAPE_DENIED/);
      await assert.rejects(boundedWorkspaceRead({path:'alias/note.txt'}),/WORKSPACE_READ_COORDINATE_DRIFT/);
    `;
    const result=spawnSync(process.execPath,['--input-type=module','-e',script],{
      cwd:workspace,env:{...process.env,HOME:tmp,XDG_STATE_HOME:join(tmp,'state'),OLLAMA_HOST:'invalid',NODE_OPTIONS:''},encoding:'utf8',timeout:20000,
    });
    assert.equal(result.status,0,result.error?.message??result.stderr);
  } finally { rmSync(tmp,{recursive:true,force:true}); }
});
