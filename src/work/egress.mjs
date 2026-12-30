const ACTIVE = new Set(['CURRENT','RUNNABLE','WAIT']);
const TERMINAL = new Set(['COMPLETED','SUPERSEDED','CANCELLED']);
const STATES = new Set(['REQUESTED','POSTED','ACK','READ_BACK','BLOCKED_TOOL_OR_PROVIDER','DEGRADED','UNKNOWN']);
const WAKE = new Set(['BLOCKED_TOOL_OR_PROVIDER','DEGRADED','UNKNOWN']);
const KIND = /^[A-Z][A-Z0-9_]{0,63}$/;

function req(v, code) {
  if (typeof v !== 'string' || !v.trim()) throw new Error(code);
  return v.trim();
}

function projection(row, i) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`PROJECTION_OBJECT_REQUIRED:${i}`);
  const ref = req(row.projection_ref, `PROJECTION_REF_REQUIRED:${i}`);
  const kind = req(row.kind, `PROJECTION_KIND_REQUIRED:${ref}`).toUpperCase();
  const status = req(row.status, `PROJECTION_STATUS_REQUIRED:${ref}`).toUpperCase();
  if (!KIND.test(kind)) throw new Error(`PROJECTION_KIND_INVALID:${ref}`);
  if (!STATES.has(status)) throw new Error(`PROJECTION_STATUS_INVALID:${ref}`);
  // The fields checked here must be the values returned below, not later
  // reads of a caller-defined object that can change between operations.
  const providerReadbackRef = String(row.provider_readback_ref || '').trim();
  const wake = String(row.wake || '').trim();
  const registrySizeObserved = row.registry_size_observed;
  if (status === 'READ_BACK' && !providerReadbackRef) throw new Error(`PROVIDER_READBACK_REF_REQUIRED:${ref}`);
  if (WAKE.has(status) && !wake) throw new Error(`PROJECTION_WAKE_REQUIRED:${ref}`);
  if (registrySizeObserved != null && (!Number.isSafeInteger(registrySizeObserved) || registrySizeObserved < 0)) throw new Error(`REGISTRY_SIZE_INVALID:${ref}`);
  const manifestRef = row.manifest_ref;
  const manifestGeneration = row.manifest_generation;
  const registryRef = row.registry_ref;
  const registryGeneration = row.registry_generation;
  // Legal evidence destinations must be selected from the same supplied
  // manifest and registry generation, never an arbitrary CLI directory.
  const evidence = kind === 'EVIDENCE' || kind === 'LEGAL_EVIDENCE';
  const membership = row.destination_membership;
  if (evidence && (!membership || typeof membership !== 'object' || Array.isArray(membership))) {
    throw new Error(`EVIDENCE_DESTINATION_MEMBERSHIP_REQUIRED:${ref}`);
  }
  // Destination membership is an authorization-sensitive *projection*,
  // never an arbitrary metadata bag. Refuse unknown fields and accessors
  // before reading any property, including a private source payload.
  const membershipFields = [
    'manifest_ref','manifest_generation','registry_ref','registry_generation',
    'registered_destination_ref','selected_destination_ref','privacy_class','consumer_ref',
  ];
  let membershipSnapshot = null;
  if (evidence) {
    if (Object.getPrototypeOf(membership) !== Object.prototype &&
        Object.getPrototypeOf(membership) !== null) {
      throw new Error(`EVIDENCE_DESTINATION_MEMBERSHIP_INVALID:${ref}`);
    }
    const keys = Reflect.ownKeys(membership);
    if (keys.length !== membershipFields.length ||
        keys.some(key => typeof key !== 'string' || !membershipFields.includes(key))) {
      throw new Error(`EVIDENCE_DESTINATION_MEMBERSHIP_INVALID:${ref}`);
    }
    // Capture each own data descriptor exactly once. Validate and project the
    // same values; a dynamic property or Proxy must not substitute a later read.
    const entries = membershipFields.map(key => {
      const descriptor = Object.getOwnPropertyDescriptor(membership,key);
      if (!descriptor || !Object.hasOwn(descriptor,'value')) {
        throw new Error(`EVIDENCE_DESTINATION_MEMBERSHIP_INVALID:${ref}`);
      }
      return [key, descriptor.value];
    });
    membershipSnapshot = Object.freeze(Object.fromEntries(entries));
    const bound = [
      ['manifest_ref', manifestRef],
      ['manifest_generation', manifestGeneration],
      ['registry_ref', registryRef],
      ['registry_generation', registryGeneration],
    ];
    for (const [field, expected] of bound) {
      if (req(membershipSnapshot[field], `DESTINATION_${field.toUpperCase()}_REQUIRED:${ref}`) !== expected) {
        throw new Error(`DESTINATION_${field.toUpperCase()}_MISMATCH:${ref}`);
      }
    }
    if (req(membershipSnapshot.registered_destination_ref, `REGISTERED_DESTINATION_REQUIRED:${ref}`) !==
      req(membershipSnapshot.selected_destination_ref, `SELECTED_DESTINATION_REQUIRED:${ref}`)) {
      throw new Error(`UNREGISTERED_EVIDENCE_DESTINATION:${ref}`);
    }
    if (!['legal', 'sensitive'].includes(membershipSnapshot.privacy_class)) {
      throw new Error(`EVIDENCE_PRIVACY_CLASS_INVALID:${ref}`);
    }
    req(membershipSnapshot.consumer_ref, `EVIDENCE_CONSUMER_REQUIRED:${ref}`);
  }
  return {
    projection_ref: ref,
    plugin_ref: req(row.plugin_ref, `PLUGIN_REF_REQUIRED:${ref}`),
    manifest_ref: req(manifestRef, `MANIFEST_REF_REQUIRED:${ref}`),
    manifest_generation: req(manifestGeneration, `MANIFEST_GENERATION_REQUIRED:${ref}`),
    capability_ref: req(row.capability_ref, `CAPABILITY_REF_REQUIRED:${ref}`),
    capability_generation: req(row.capability_generation, `CAPABILITY_GENERATION_REQUIRED:${ref}`),
    provider_family: req(row.provider_family, `PROVIDER_FAMILY_REQUIRED:${ref}`),
    adapter_ref: req(row.adapter_ref, `ADAPTER_REF_REQUIRED:${ref}`),
    adapter_generation: req(row.adapter_generation, `ADAPTER_GENERATION_REQUIRED:${ref}`),
    registry_ref: req(registryRef, `REGISTRY_REF_REQUIRED:${ref}`),
    registry_generation: req(registryGeneration, `REGISTRY_GENERATION_REQUIRED:${ref}`),
    registry_size_observed: registrySizeObserved ?? null,
    surface_ref: req(row.surface_ref, `SURFACE_REF_REQUIRED:${ref}`),
    destination_membership: membershipSnapshot,
    kind,
    status,
    provider_readback_ref: providerReadbackRef || null,
    wake: wake || null,
  };
}

export function compileWorkEgressProjection(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('INPUT_OBJECT_REQUIRED');
  const workState = req(input.work_state, 'WORK_STATE_REQUIRED').toUpperCase();
  if (!ACTIVE.has(workState) && !TERMINAL.has(workState)) throw new Error('WORK_STATE_INVALID');
  const workRevision = input.work_revision;
  if (!Number.isInteger(workRevision) || workRevision < 1) throw new Error('WORK_REVISION_REQUIRED');
  const suppliedProjections = input.projections;
  const rows = Array.isArray(suppliedProjections) ? suppliedProjections.map(projection) : [];
  if (new Set(rows.map(x => x.projection_ref)).size !== rows.length) throw new Error('PROJECTION_REF_DUPLICATE');
  const terminal = TERMINAL.has(workState);
  const unknown = rows.filter(x => x.status === 'UNKNOWN');
  const blocked = rows.filter(x => ['BLOCKED_TOOL_OR_PROVIDER','DEGRADED'].includes(x.status));
  const pending = rows.filter(x => ['REQUESTED','POSTED','ACK'].includes(x.status));
  const read = rows.filter(x => x.status === 'READ_BACK');
  let disposition = 'CONTINUE_INTERNAL_FRONTIER';
  if (terminal) disposition = 'NO_OP_TERMINAL_WORK';
  else if (unknown.length) disposition = 'WAIT_PROVIDER_CURRENTNESS';
  else if (blocked.length) disposition = 'DEGRADED_EGRESS_CONTINUE_INTERNAL';
  else if (pending.length) disposition = 'WAIT_PROVIDER_READBACK_CONTINUE_INTERNAL';
  else if (rows.length && read.length === rows.length) disposition = 'EGRESS_READBACK_SUPPLIED_UNVERIFIED';
  return {
    schema: 'xiio.sdk.work-egress-projection/v2',
    root_ref: req(input.root_ref, 'ROOT_REF_REQUIRED'),
    project_ref: req(input.project_ref, 'PROJECT_REF_REQUIRED'),
    work_ref: req(input.work_ref, 'CANONICAL_WORK_REF_REQUIRED'),
    work_revision: workRevision,
    work_state: workState,
    work_terminal: terminal,
    crm_card_ref: req(input.crm_card_ref, 'CRM_CARD_REF_REQUIRED'),
    punchcard_ref: req(input.punchcard_ref, 'PUNCHCARD_REF_REQUIRED'),
    punchcard_generation: req(input.punchcard_generation, 'PUNCHCARD_GENERATION_REQUIRED'),
    cadence_wake_ref: req(input.cadence_wake_ref, 'CADENCE_WAKE_REF_REQUIRED'),
    hot_folder_ref: req(input.hot_folder_ref, 'HOT_FOLDER_REF_REQUIRED'),
    return_target_ref: req(input.return_target_ref, 'RETURN_TARGET_REF_REQUIRED'),
    projections: rows,
    disposition,
    canonical_work_preserved: true,
    projection_eligible: !terminal,
    authenticated_destination_readbacks: 0,
    custody_destination_verified: false,
    root_stop: false,
    provider_effect_authority: false,
    registry_authority: false,
    hard: [
      'WORDPRESS != SPECIAL_EGRESS_PLANE',
      'PLUGIN_IDENTITY != TARGET_NATIVE_IDENTITY',
      'PLUGIN_MANIFEST_REF != PLUGIN_MANIFEST_CURRENT',
      'CAPABILITY_REF != CAPABILITY_CURRENT',
      'TARGET_REGISTRY_REF != TARGET_REGISTRY_CURRENT',
      'REGISTRY_SIZE != AUTHORITY',
      'PROVIDER_OBJECT_ID != CANONICAL_WORK_ID',
      'PROVIDER_FAILURE != WORK_FAILURE',
      'ONE_EGRESS_BLOCK != ROOT_STOP',
      'WORK_TERMINAL != ROOT_TERMINAL',
      'SUPPLIED_READBACK_REF != AUTHENTICATED_DESTINATION_READBACK',
      'SUPPLIED_REGISTRY_MEMBERSHIP != PROVIDER_AUTHENTICATED_MEMBERSHIP',
      'READ_BACK != OWNER_ACCEPTANCE'
    ],
  };
}
