const PASS_STATES = new Set(['100', 'PASS', 'CURRENT', 'N_A_WITH_EVIDENCE']);
const REQUIRED_SCALES = ['MICRO', 'MESO', 'MACRO', 'META'];
const REAP_CLASSES = new Set([
  'STALE_CURRENT',
  'COMPLETED_BLOCKER_ATTACHED',
  'PROSE_ONLY_DEPENDENCY',
  'STALE_CUSTODY',
  'ORPHANED_NEXT',
  'DUPLICATE_OWNER_CANDIDATE',
  'RETIRED_LINEAGE_STILL_CURRENT',
  'UNKNOWN_DEPENDENCY_TARGET',
  'SECURITY_SMOKE',
]);
const PHASE_EVENTS = new Set([
  'PRE_ENTRY',
  'POST_RESULT',
  'POST_EFFECT_READBACK',
  'BOUNDARY_PROMOTION',
  'DEADMAN',
  'FIXED_POINT',
]);

function clean(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function inspectCollection(input, key, identityKeys) {
  const slot = Object.getOwnPropertyDescriptor(input, key);
  const value = slot && Object.hasOwn(slot, 'value') ? slot.value : undefined;
  const valid = [];
  let complete = Array.isArray(value);
  if (complete) {
    const indices = Object.getOwnPropertyNames(value).filter((key) => {
      const index = Number(key);
      return Number.isInteger(index) && index >= 0 && index < value.length && String(index) === key;
    });
    complete = indices.length === value.length;
    for (const index of indices) {
      const itemSlot = Object.getOwnPropertyDescriptor(value, index);
      const item = itemSlot && Object.hasOwn(itemSlot, 'value') ? itemSlot.value : undefined;
      if (!item || typeof item !== 'object' || Array.isArray(item) ||
          !identityKeys.some((field) => clean(item[field]))) {
        complete = false;
        continue;
      }
      valid.push(item);
    }
  }
  return { valid, complete };
}

function state(value) {
  return clean(value)?.toUpperCase() ?? 'UNKNOWN';
}

function allScalesCurrent(fourScale) {
  if (!fourScale || typeof fourScale !== 'object') return false;
  return REQUIRED_SCALES.every((key) => PASS_STATES.has(state(fourScale[key])));
}

function classifyBacklog(backlog) {
  const out = { runnable: [], blocked: [], wait: [], unknown: [], done: [] };
  for (const item of backlog) {
    const id = clean(item.id) ?? clean(item.work_ref) ?? 'UNKNOWN_WORK';
    const entry = { id, priority: Number.isFinite(item.priority) ? item.priority : null };
    switch (state(item.state)) {
      case 'RUNNABLE':
      case 'ACTIVE_ELIGIBLE':
        out.runnable.push(entry);
        break;
      case 'BLOCKED':
        out.blocked.push(entry);
        break;
      case 'WAIT':
      case 'TRUE_WAIT':
        out.wait.push(entry);
        break;
      case 'DONE':
      case 'RETIRED':
        out.done.push(entry);
        break;
      default:
        out.unknown.push(entry);
    }
  }
  out.runnable.sort((a, b) => (a.priority ?? Number.MAX_SAFE_INTEGER) - (b.priority ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id, 'en'));
  return out;
}

function completeReturnReadback(item) {
  return clean(item.result_ref) !== null
    && clean(item.return_ref) !== null
    && clean(item.apply_return_ref) !== null
    && clean(item.readback_ref) !== null
    && clean(item.consumer_ref) !== null;
}

function classifyReturns(returnRows) {
  const out = { results: [], returned: [], applied: [], stranded: [], unknown: [] };
  for (const item of returnRows) {
    const id = clean(item.id) ?? clean(item.result_ref) ?? clean(item.return_ref) ?? 'UNKNOWN_RETURN';
    const s = state(item.state);
    const complete = item.applied === true && completeReturnReadback(item);
    if (s === 'RESULT') {
      out.results.push(id);
      // Result transport, RETURN state and applied label are all weaker than
      // the existing worker lifecycle's exact return + readback coordinates.
      if (item.returned !== true || !complete) out.stranded.push(id);
    } else if (s === 'RETURN') {
      out.returned.push(id);
      if (!complete) out.stranded.push(id);
    } else if (s === 'APPLY_RETURN') {
      if (complete) out.applied.push(id);
      else out.stranded.push(id);
    } else {
      out.unknown.push(id);
    }
  }
  return out;
}

function classifyResidue(residue) {
  const findings = [];
  const unknown = [];
  for (const item of residue) {
    const id = clean(item.id) ?? 'UNKNOWN_RESIDUE';
    const klass = state(item.class);
    if (REAP_CLASSES.has(klass)) findings.push({ id, class: klass });
    else unknown.push({ id, class: klass });
  }
  return { findings, unknown };
}

function classifyOccurrences(occurrences) {
  const unconsumed = [];
  const consumed = [];
  for (const item of occurrences) {
    const id = clean(item.id) ?? clean(item.occurrence_ref) ?? 'UNKNOWN_OCCURRENCE';
    if (item.consumed === true) consumed.push(id);
    else unconsumed.push(id);
  }
  return { unconsumed, consumed };
}

export function compileContinuationCycle(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('INVALID_INPUT');
  const rootRef = clean(input.root_ref);
  const workerRef = clean(input.worker_ref);
  const subjectGeneration = clean(input.subject_generation);
  const currentGeneration = clean(input.current_generation);
  const phaseEvent = state(input.phase_event);
  if (!rootRef || !workerRef || !subjectGeneration || !currentGeneration || !PHASE_EVENTS.has(phaseEvent)) {
    throw new Error('INVALID_INPUT');
  }

  // An absent collection, sparse row or unidentified item is not an empty denominator.
  // Keep valid siblings available while withholding terminal closure.
  const collections = {
    backlog: inspectCollection(input, 'backlog', ['id', 'work_ref']),
    returns: inspectCollection(input, 'returns', ['id', 'result_ref', 'return_ref']),
    residue: inspectCollection(input, 'residue', ['id']),
    occurrences: inspectCollection(input, 'occurrences', ['id', 'occurrence_ref']),
  };
  const denominatorGaps = Object.entries(collections)
    .filter(([, value]) => !value.complete).map(([key]) => key);
  const backlog = classifyBacklog(collections.backlog.valid);
  const returns = classifyReturns(collections.returns.valid);
  const residue = classifyResidue(collections.residue.valid);
  const occurrences = classifyOccurrences(collections.occurrences.valid);
  const inbox = input.worker_inbox && typeof input.worker_inbox === 'object' ? input.worker_inbox : {};
  const workerInboxRef = clean(inbox.ref);
  const workerInboxCurrent = inbox.current === true;
  const workerInboxCountKnown = Number.isSafeInteger(inbox.actionable_count) && inbox.actionable_count >= 0;
  const workerInboxActionable = workerInboxCountKnown && inbox.actionable_count > 0;
  const asyncContinuationRequired = input.async_continuation_required !== false;
  if ((asyncContinuationRequired || workerInboxRef || workerInboxCurrent) && !workerInboxCountKnown) {
    denominatorGaps.push('worker_inbox.actionable_count');
  }

  const rebaseRequired = subjectGeneration !== currentGeneration || input.currentness_invalidated === true;
  const reapRequired = residue.findings.length > 0;
  const eatRequired = occurrences.unconsumed.length > 0 || returns.stranded.length > 0 || workerInboxActionable;
  const backlogRefreshRequired = true;
  const inboxGap = asyncContinuationRequired && (!workerInboxRef || !workerInboxCurrent);
  const requiredUnknown = denominatorGaps.length > 0 || backlog.unknown.length > 0 || returns.unknown.length > 0 || residue.unknown.length > 0;
  const scaleCurrent = allScalesCurrent(input.four_scale);

  const nextActions = [];
  if (rebaseRequired) nextActions.push('REBASE');
  if (reapRequired) nextActions.push('REAP');
  if (eatRequired) nextActions.push('EAT');
  nextActions.push('BACKLOG_REFRESH');

  let disposition;
  let reason;
  if (rebaseRequired) {
    disposition = 'REBASE_REQUIRED';
    reason = 'SUBJECT_GENERATION_STALE_OR_INVALIDATED';
  } else if (eatRequired) {
    disposition = 'EAT_REQUIRED';
    reason = returns.stranded.length ? 'RESULT_OR_RETURN_NOT_REJOINED' : workerInboxActionable ? 'WORKER_INBOX_ACTIONABLE' : 'UNCONSUMED_OCCURRENCE';
  } else if (reapRequired) {
    disposition = 'REAP_REQUIRED';
    reason = 'CURRENT_RESIDUE_PRESENT';
  } else if (backlog.runnable.length > 0) {
    disposition = 'CONTINUE_WORK';
    reason = 'RUNNABLE_BACKLOG_PRESENT';
    nextActions.push('CONTINUE_NEXT_GOLDEN_WORK');
  } else if (requiredUnknown) {
    disposition = 'WAIT_CURRENTNESS';
    reason = denominatorGaps.length ? 'REQUIRED_CONTINUATION_DENOMINATOR_UNKNOWN' : 'REQUIRED_BACKLOG_OR_RETURN_STATE_UNKNOWN';
  } else if (inboxGap) {
    disposition = 'WAIT_WORKER_INBOX_BINDING';
    reason = 'ASYNC_CONTINUATION_ENDPOINT_NOT_CURRENT';
  } else if (backlog.wait.length > 0 || backlog.blocked.length > 0) {
    disposition = 'WAIT_TRUE_GATE';
    reason = backlog.wait.length ? 'ONLY_TRUE_WAITS_REMAIN' : 'ONLY_BLOCKED_WORK_REMAINS';
  } else if (scaleCurrent && returns.stranded.length === 0 && residue.findings.length === 0 && occurrences.unconsumed.length === 0) {
    disposition = 'TERMINAL_FIXED_POINT';
    reason = 'FOUR_SCALE_CURRENT_AND_ZERO_ACTIONABLE_REMAINDER';
  } else {
    disposition = 'CONTINUE_QUALIFICATION';
    reason = 'PASS_DOES_NOT_SATISFY_TERMINAL_DENOMINATOR';
  }

  const terminal = disposition === 'TERMINAL_FIXED_POINT';
  if (!terminal && !nextActions.includes('CONTINUE_NEXT_GOLDEN_WORK') && disposition === 'CONTINUE_QUALIFICATION') {
    nextActions.push('CONTINUE_QUALIFICATION');
  }

  return {
    schema: 'xiio.sdk.continuation-cycle/v1',
    root_ref: rootRef,
    worker_ref: workerRef,
    phase_event: phaseEvent,
    subject_generation: subjectGeneration,
    current_generation: currentGeneration,
    pass_state: state(input.pass_state),
    disposition,
    reason,
    terminal,
    rebase_required: rebaseRequired,
    reap_required: reapRequired,
    eat_required: eatRequired,
    backlog_refresh_required: backlogRefreshRequired,
    worker_inbox: {
      ref: workerInboxRef,
      current: workerInboxCurrent,
      actionable_count: workerInboxCountKnown ? inbox.actionable_count : null,
      async_continuation_required: asyncContinuationRequired,
      gap: inboxGap,
    },
    denominator_gaps: denominatorGaps,
    backlog,
    returns,
    residue,
    occurrences,
    four_scale_current: scaleCurrent,
    next_actions: nextActions,
    eat_pipeline: [
      'OBSERVE',
      'CLASSIFY',
      'HARVEST',
      'PRESERVE',
      'DISPOSITION',
      'SIMULATE_RECOMPILE',
      'RETURN',
    ],
    hard: [
      'PASS != STOP',
      'PASS != TERMINAL',
      'REAP != DELETE',
      'EAT != EFFECT_AUTHORITY',
      'BLOCKED_CELL != TEAM_STOP',
      'UNKNOWN != NO_EFFECT',
      'MISSING_OR_MALFORMED_DENOMINATOR != EMPTY_DENOMINATOR',
      'RESULT != RETURN != APPLY_RETURN',
      'WORKER_INBOX_ADDRESS != AUTHORITY',
      'MESSAGE_RECEIVED != WORK_SELECTED',
      'SAME_INPUT_AND_NO_DELTA != NEW_PROGRESS',
    ],
  };
}
