import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  admitIdentityRootFirstWriter as admit,
  IDENTITY_ROOT_FIRST_WRITER_SCHEMA, IDENTITY_ROOT_FIRST_WRITER_DECISION_REF,
  DATAFORGE_IDENTITY_ROOT_REF, IDENTITY_ROOT_CAPABILITIES,
} from '@xi-io/sdk/identity/identity-root-first-writer';

const NOW=Date.parse('2026-12-04T09:00:00Z');
const LATER='2026-12-04T10:00:00Z', EARLIER='2026-12-04T08:00:00Z';
const SCOPE={tenant_id:'tenant:hermetic-1',workspace_id:'workspace:hermetic-1'};
const clone=v=>structuredClone(v);
function admission(phase='BOOTSTRAP'){
  const a={
    schema:IDENTITY_ROOT_FIRST_WRITER_SCHEMA,decision_ref:IDENTITY_ROOT_FIRST_WRITER_DECISION_REF,
    resource_ref:DATAFORGE_IDENTITY_ROOT_REF,phase,...SCOPE,
    service_identity:{principal_id:'principal:svc-provisioner-hermetic',principal_kind:'service',managed_by:'xiio.framework',
      credential_ref:'credentialRef:hermetic-provisioner',credential_generation:'gen-1',credential_state:'ACTIVE'},
    authentication:{state:'VERIFIED',principal_id:'principal:svc-provisioner-hermetic',credential_generation:'gen-1',
      evidence_ref:'device-possession:hermetic-1',expires_at:LATER,via_user_sign_in:false},
    provisioning:{schema:'xiio.framework.workspace-provisioning/v1',ok:true,code:'LIVE_PROVISIONING_READBACK_VERIFIED',
      execution_mode:'live',fixture_host_boundary:null,installed_host_authority_verified:true,independently_read_back:true,
      ...SCOPE,record_digest:'a'.repeat(64)},
    ward:{allowed:true,origin_enforced:true,capability:IDENTITY_ROOT_CAPABILITIES[phase],principal_id:'principal:svc-provisioner-hermetic',
      ...SCOPE,resource_ref:DATAFORGE_IDENTITY_ROOT_REF,grant_id:'grant:hermetic-1',authorization_ref:'ward:auth-hermetic-1',expires_at:LATER},
  };
  if(phase==='BOOTSTRAP')a.bootstrap={procedure_ref:'bootstrap:identity-root-v1',authorized_by_ref:'principal:owner-hermetic',idempotency_key:'idem:identity-root-0001'};
  return a;
}
const absent={...SCOPE,now:NOW,rootState:{exists:false}};
const present={...SCOPE,now:NOW,rootState:{exists:true,bootstrap_idempotency_key:'idem:identity-root-0001'}};

test('bootstrap admits the managed service identity for the first root only',()=>{
  const r=admit(admission(),absent);
  assert.equal(r.admitted,true);assert.equal(r.phase,'BOOTSTRAP');assert.equal(r.idempotent_replay,false);
  assert.match(r.admission_digest,/^[a-f0-9]{64}$/);assert.equal(r.decision_ref,IDENTITY_ROOT_FIRST_WRITER_DECISION_REF);
});
test('first-root creation is idempotent and never silently replaces an existing root',()=>{
  assert.equal(admit(admission(),present).idempotent_replay,true);
  const other=admission();other.bootstrap.idempotency_key='idem:identity-root-9999';
  assert.equal(admit(other,present).reason,'IDENTITY_ROOT_EXISTS');
  assert.equal(admit(admission(),{...present,rootState:{exists:true}}).reason,'IDENTITY_ROOT_EXISTS');
});
test('ongoing writes use a separate capability and require an existing root',()=>{
  assert.equal(admit(admission('WRITE'),present).admitted,true);
  assert.equal(admit(admission('WRITE'),absent).reason,'IDENTITY_ROOT_NOT_BOOTSTRAPPED');
  const crossed=admission('WRITE');crossed.ward.capability=IDENTITY_ROOT_CAPABILITIES.BOOTSTRAP;
  assert.equal(admit(crossed,present).reason,'WARD_AUTHORIZATION_REFUSED');
  const smuggled=admission('WRITE');smuggled.bootstrap=admission().bootstrap;
  assert.equal(admit(smuggled,present).reason,'BOOTSTRAP_FIELDS_ON_WRITE_REFUSED');
});
test('unauthorized writers fail closed with named refusals',()=>{
  const cases=[
    [a=>{a.service_identity.principal_kind='human';},'SERVICE_IDENTITY_INVALID'],
    [a=>{a.service_identity.managed_by='self';},'SERVICE_IDENTITY_INVALID'],
    [a=>{a.service_identity.credential_state='REVOKED';},'SERVICE_CREDENTIAL_NOT_ACTIVE'],
    [a=>{a.service_identity.credential_state='ROTATED_OUT';},'SERVICE_CREDENTIAL_NOT_ACTIVE'],
    [a=>{a.authentication.credential_generation='gen-0';},'SERVICE_AUTHENTICATION_UNVERIFIED'],
    [a=>{a.authentication.principal_id='principal:someone-else';},'SERVICE_AUTHENTICATION_UNVERIFIED'],
    [a=>{a.authentication.expires_at=EARLIER;},'SERVICE_AUTHENTICATION_EXPIRED'],
    [a=>{a.authentication.via_user_sign_in=true;},'BOOTSTRAP_MUST_BE_INDEPENDENT_OF_USER_SIGN_IN'],
    [a=>{a.provisioning.execution_mode='synthetic';},'PROVISIONING_READBACK_REQUIRED'],
    [a=>{a.provisioning.independently_read_back=false;},'PROVISIONING_READBACK_REQUIRED'],
    [a=>{a.provisioning.workspace_id='workspace:other';},'PROVISIONING_SCOPE_MISMATCH'],
    [a=>{a.provisioning.capability='dataforge.identity_root.bootstrap';},'AUTHORITY_CONFLATED'],
    [a=>{a.authentication.grant_id='grant:x';},'AUTHORITY_CONFLATED'],
    [a=>{a.ward.allowed=false;},'WARD_AUTHORIZATION_REFUSED'],
    [a=>{a.ward.origin_enforced=false;},'WARD_AUTHORIZATION_REFUSED'],
    [a=>{a.ward.principal_id='principal:someone-else';},'WARD_AUTHORIZATION_REFUSED'],
    [a=>{a.ward.resource_ref='dataforge://root/other';},'WARD_AUTHORIZATION_REFUSED'],
    [a=>{a.ward.expires_at=EARLIER;},'WARD_AUTHORIZATION_EXPIRED'],
    [a=>{a.bootstrap.authorized_by_ref=a.service_identity.principal_id;},'BOOTSTRAP_SELF_AUTHORIZATION_REFUSED'],
    [a=>{delete a.bootstrap;},'BOOTSTRAP_PROCEDURE_REQUIRED'],
    [a=>{a.tenant_id='tenant:other';},'TENANT_WORKSPACE_SCOPE_MISMATCH'],
    [a=>{a.resource_ref='dataforge://root/other';},'RESOURCE_SCOPE_MISMATCH'],
    [a=>{a.decision_ref='somewhere-else';},'DECISION_REF_MISMATCH'],
    [a=>{a.schema='x';},'ADMISSION_SCHEMA_INVALID'],
    [a=>{a.phase='ADMIN';},'PHASE_INVALID'],
  ];
  for(const [mutate,code] of cases){const a=admission();mutate(a);assert.equal(admit(a,absent).reason,code,code);}
  assert.equal(admit(null,absent).reason,'ADMISSION_REQUIRED');
  assert.equal(admit(admission(),{...SCOPE,now:NOW}).reason,'ROOT_STATE_REQUIRED');
  assert.equal(admit(admission(),{now:NOW,rootState:{exists:false}}).reason,'EXPECTED_SCOPE_REQUIRED');
});
test('secret material is refused anywhere and never echoed',()=>{
  for(const key of ['token','private_key','client_secret','password','api_key','credential_material']){
    const a=admission();a.service_identity[key]='do-not-echo';
    const r=admit(a,absent);
    assert.equal(r.reason,'SECRET_MATERIAL_REFUSED');assert.doesNotMatch(JSON.stringify(r),/do-not-echo/);
  }
});
test('the SDK-carried JSON schema agrees with the verifier',()=>{
  const schema=JSON.parse(fs.readFileSync(new URL('../docs/identity/identity-root-first-writer-admission.v1.schema.json',import.meta.url),'utf8'));
  assert.equal(schema.properties.schema.const,IDENTITY_ROOT_FIRST_WRITER_SCHEMA);
  assert.equal(schema.properties.decision_ref.const,IDENTITY_ROOT_FIRST_WRITER_DECISION_REF);
  assert.equal(schema.properties.resource_ref.const,DATAFORGE_IDENTITY_ROOT_REF);
  assert.deepEqual(schema.properties.ward.properties.capability.enum,Object.values(IDENTITY_ROOT_CAPABILITIES));
  assert.deepEqual(Object.keys(admission()).filter(k=>k!=='bootstrap').sort(),[...schema.required].sort());
});
