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
    responseText: 'The build passed cleanly with zero warnings.',
    observedToolCalls: [],
    availableToolNames: ['read_file'],
  });
  assert.equal(textRes.pass, true);
});
