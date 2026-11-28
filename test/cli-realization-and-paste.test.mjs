import test from 'node:test';
import assert from 'node:assert/strict';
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
