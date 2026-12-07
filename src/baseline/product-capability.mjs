import crypto from 'node:crypto';
import { bindHexFloorCurrentness } from '../currentness/hex-floor.mjs';
import { compileStudioRegistryIntake } from './studio-registry-intake.mjs';

export const PRODUCT_BASELINE_SCHEMA = 'xiio.sdk.product-capability-baseline/v1';
export const PRODUCT_BASELINE_CELLS = Object.freeze([
  'REGISTRATION','PRODUCT_CLASSIFICATION','REPO_BINDING','DOMAIN_OWNER','IA_RECIPE','SDK_PRIMITIVE_CENSUS',
  'BRAND_PROFILE','PERSONA_PROFILE','API_CONTRACT','SIMULATION_PROFILE','ACK_PROFILE','RETURN_READBACK',
]);
const INPUT_STATES = new Set(['PASS','PARTIAL','BLOCKED','UNKNOWN','N_A_WITH_EVIDENCE']);
const POSITIVE = new Set(['PASS','N_A_WITH_EVIDENCE']);

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(k=>`${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
function digest(value) { return `sha256:${crypto.createHash('sha256').update(canonical(value)).digest('hex')}`; }
function text(value, field) { if (typeof value !== 'string' || !value.trim() || value.length > 512) throw new TypeError(`${field} requires bounded text`); return value.trim(); }
function optionalText(value) { return typeof value === 'string' && value.trim() && value.length <= 512 ? value.trim() : null; }
function refs(value, field) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new TypeError(`${field} must be an array`);
  return [...new Set(value.map(item => text(item, field)))].sort();
}
function bound(value) { return value && !/^(UNKNOWN|UNBOUND|PENDING|N\/A_PROVIDER)/i.test(value); }
function normalizeObservation(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { state:'UNKNOWN', declared_state:'UNKNOWN', verified:false, proof_ref:null, blocker:'OBSERVATION_NOT_SUPPLIED' };
  const declared = INPUT_STATES.has(value.state) ? value.state : 'UNKNOWN';
  const proof = optionalText(value.proof_ref);
  if (POSITIVE.has(declared) && !proof) return { state:'UNKNOWN', declared_state:'UNKNOWN', verified:false, proof_ref:null, blocker:'POSITIVE_STATE_WITHOUT_PROOF' };
  return {
    state: POSITIVE.has(declared) ? 'SUPPLIED_UNVERIFIED' : declared,
    declared_state: declared,
    verified:false,
    proof_ref:proof,
    blocker:optionalText(value.blocker),
  };
}

export function compileProductCapabilityBaseline(input) {
  const hexCurrentness = bindHexFloorCurrentness(input?.hex_floor);
  if (!input || typeof input !== 'object' || !Array.isArray(input.products) || !input.products.length) throw new TypeError('products required');
  const studioDiscovery = compileStudioRegistryIntake(input.studio_registry);
  const seen = new Set();
  const products = input.products.map((product) => {
    if (!product || typeof product !== 'object' || Array.isArray(product)) throw new TypeError('product must be an object');
    const productRef = text(product.product_ref, 'product_ref');
    if (seen.has(productRef)) throw new TypeError(`duplicate product_ref ${productRef}`);
    seen.add(productRef);
    const observations = product.observations || {};
    const cells = PRODUCT_BASELINE_CELLS.map((id) => ({ id, ...normalizeObservation(observations[id]) }));
    const firstDeclaredOpen = cells.find(c => !POSITIVE.has(c.declared_state)) || null;
    const suppliedResolved = cells.filter(c => POSITIVE.has(c.declared_state)).length;
    const productClass = optionalText(product.product_class) || 'UNKNOWN';
    const repoRefs = refs(product.repo_refs, 'repo_refs');
    return {
      product_ref: productRef,
      studio_product_id: optionalText(product.studio_product_id),
      project_ref: optionalText(product.project_ref),
      product_class: productClass,
      repo_refs: repoRefs,
      capability_family_refs: refs(product.capability_family_refs, 'capability_family_refs'),
      classification_state: bound(productClass) ? 'SUPPLIED_UNVERIFIED' : 'UNBOUND',
      repo_binding_state: repoRefs.length ? 'SUPPLIED_UNVERIFIED' : 'UNBOUND',
      evidence_state:'SUPPLIED_UNVERIFIED',
      cells,
      denominator: cells.length,
      resolved:0,
      supplied_resolved:suppliedResolved,
      supplied_coverage_100:suppliedResolved===cells.length,
      closure_100:false,
      next:firstDeclaredOpen
        ? { cell:firstDeclaredOpen.id, state:firstDeclaredOpen.declared_state, blocker:firstDeclaredOpen.blocker }
        : { cell:'VERIFY_SUPPLIED_BASELINE', state:'SUPPLIED_UNVERIFIED', blocker:'AUTHENTICATED_PRODUCT_BASELINE_REQUIRED' },
    };
  }).sort((a,b)=>a.product_ref.localeCompare(b.product_ref));
  const cellDenominator = products.length * PRODUCT_BASELINE_CELLS.length;
  const presentedMemberIds = new Set(products.map(product => product.studio_product_id).filter(Boolean));
  const missingMemberIds = studioDiscovery.member_ids.filter(id => !presentedMemberIds.has(id));
  const unknownMappingRefs = products.filter(product => !product.studio_product_id)
    .map(product => product.product_ref);
  const payload = {
    schema: PRODUCT_BASELINE_SCHEMA,
    source_generation: text(input.source_generation, 'source_generation'),
    observed_at: text(input.observed_at, 'observed_at'),
    product_denominator: products.length,
    canonical_studio_product_denominator: studioDiscovery.member_count,
    studio_registry_discovery: studioDiscovery,
    missing_canonical_member_ids: missingMemberIds,
    unbound_studio_product_refs: unknownMappingRefs,
    canonical_member_coverage_100: studioDiscovery.counted_from_canonical_registry &&
      studioDiscovery.registry_count_consistent &&
      missingMemberIds.length === 0 && unknownMappingRefs.length === 0,
    relationship_graph_complete: studioDiscovery.relationship_complete,
    affected_set_closed: false,
    cells_per_product: PRODUCT_BASELINE_CELLS.length,
    cell_denominator: cellDenominator,
    verified_resolved_cells:0,
    supplied_resolved_cells:products.reduce((n,p)=>n+p.supplied_resolved,0),
    products_100:0,
    products_not_100:products.length,
    org_product_100:false,
    evidence_state:'SUPPLIED_UNVERIFIED',
    authority_granted:false,
    provider_effect:false,
    source_generation_state: bound(input.source_generation.trim()) ? 'SUPPLIED_UNVERIFIED' : 'UNBOUND',
    source_currentness:hexCurrentness.state,
    hex_projection_ref:hexCurrentness.projection_ref,
    missing_punchcards:hexCurrentness.missing_punchcards,
    live_claim:false,
    products,
    hard: [
      'REPOSITORY != PROJECT != PRODUCT != CAPABILITY_FAMILY',
      'COMMENT_STEW != PRODUCT_REGISTRATION',
      'PRODUCT_REGISTERED != REPO_BASELINED',
      'IA_RECIPE_PRESENT != IA_RECIPE_CURRENT',
      'SIMULATION_EXISTS != SIMULATION_STANDARDIZED',
      'API_ROUTE_EXISTS != ACK_ONBOARDING_READY',
      'SUPPLIED_PROOF_REF != AUTHENTICATED_EVIDENCE',
      'SUPPLIED_COVERAGE != CLOSURE_100',
      'PRODUCT_WITHOUT_REPO != MISSING_PRODUCT',
      'UNKNOWN != NO_EFFECT',
      'SCOPED_INPUT_PRODUCT_COUNT != STUDIO_PRODUCT_DENOMINATOR',
      'PARTIAL_GRAPH != AFFECTED_SET_CLOSED',
    ],
  };
  return { ...payload, product_baseline_generation: digest(payload) };
}

