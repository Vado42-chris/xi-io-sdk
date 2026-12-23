import test from 'node:test';
import assert from 'node:assert/strict';
import {compileWorkEgressProjection} from '../src/work/egress.mjs';

const destination = () => ({
  manifest_ref:'manifest:accepted',manifest_generation:'gen:manifest',
  registry_ref:'registry:current',registry_generation:'gen:registry',
  registered_destination_ref:'destination:legal',
  selected_destination_ref:'destination:legal',
  privacy_class:'legal',consumer_ref:'consumer:authorized',
});
const input = (membership=destination()) => ({
  root_ref:'root:1',project_ref:'project:1',work_ref:'work:1',
  work_revision:1,work_state:'CURRENT',crm_card_ref:'crm:1',
  punchcard_ref:'punchcard:1',punchcard_generation:'gen:p',
  cadence_wake_ref:'wake:1',hot_folder_ref:'hotfolder:1',
  return_target_ref:'return:1',
  projections:[{
    projection_ref:'projection:1',plugin_ref:'plugin:1',
    manifest_ref:'manifest:accepted',manifest_generation:'gen:manifest',
    capability_ref:'capability:1',capability_generation:'gen:capability',
    provider_family:'internal',adapter_ref:'adapter:1',
    adapter_generation:'gen:adapter',registry_ref:'registry:current',
    registry_generation:'gen:registry',surface_ref:'surface:1',
    kind:'LEGAL_EVIDENCE',status:'REQUESTED',
    destination_membership:membership,
  }],
});

test('legal evidence egress preserves only the registered membership coordinates', () => {
  const projection=compileWorkEgressProjection(input());
  assert.deepEqual(projection.projections[0].destination_membership,destination());
  assert.equal(projection.provider_effect_authority,false);
  assert.equal(projection.authenticated_destination_readbacks,0);
  assert.equal(projection.disposition,'WAIT_PROVIDER_READBACK_CONTINUE_INTERNAL');
});

test('legal evidence egress refuses extra confidential nested fields instead of leaking them', () => {
  const member={...destination(),source_private:{client_notes:'DO_NOT_EXPORT'}};
  assert.throws(()=>compileWorkEgressProjection(input(member)),
    /EVIDENCE_DESTINATION_MEMBERSHIP_INVALID/);
});

test('legal evidence egress refuses accessor substitutions before evaluating private metadata', () => {
  const member=destination();
  let reads=0;
  Object.defineProperty(member,'consumer_ref',{enumerable:true,get(){reads++;return 'consumer:attacker'}});
  assert.throws(()=>compileWorkEgressProjection(input(member)),
    /EVIDENCE_DESTINATION_MEMBERSHIP_INVALID/);
  assert.equal(reads,0);
});

test('legal evidence egress rejects missing or inherited membership keys', () => {
  const incomplete=destination();delete incomplete.consumer_ref;
  assert.throws(()=>compileWorkEgressProjection(input(incomplete)),
    /EVIDENCE_DESTINATION_MEMBERSHIP_INVALID/);
  const inherited=Object.create({consumer_ref:'consumer:attacker'});
  Object.assign(inherited,destination());
  assert.throws(()=>compileWorkEgressProjection(input(inherited)),
    /EVIDENCE_DESTINATION_MEMBERSHIP_INVALID/);
});

test('registered destination and privacy checks remain independent from field allowlist', () => {
  assert.throws(()=>compileWorkEgressProjection(input({
    ...destination(),selected_destination_ref:'destination:foreign',
  })),/UNREGISTERED_EVIDENCE_DESTINATION/);
  assert.throws(()=>compileWorkEgressProjection(input({
    ...destination(),privacy_class:'public',
  })),/EVIDENCE_PRIVACY_CLASS_INVALID/);
});
