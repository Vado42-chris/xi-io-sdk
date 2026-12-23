/**
 * Provenance: copied from Framework (Vado42-chris/xi-io.net) #1791 feat/framework276-synthetic-provisioner-20261128 (base 2c92e33fa) and #1793 feat/cli-device-possession-verifier-20261129 (base 5e20cb395).
 * Those carriers are UNMERGED and the IBA-13 changes are not yet committed there (payload sha256 a06a89cbd1debe546106a16d51353b921cddfc581ff63654487444c8a9f380e6).
 * Re-verify byte equality against the Framework owner when it lands; the Framework remains the owner of provisioning and identity truth.
 *
 * Framework contract: DataForge identity-root first writer.
 * Decision: docs/framework/adr/dataforge-identity-root-first-writer-v1.md
 *
 * The trusted first writer of dataforge://root/identity is a dedicated,
 * Framework-managed provisioning SERVICE identity, subject to Ward. This module
 * is the pure verifier of the admission a consumer (BINS DataForge custody)
 * must hold before writing that root. It composes existing primitives only:
 *   authentication  Framework #344/#1793 device-possession / device session
 *   provisioning    Framework #276/#1791 workspace-provisioning readback
 *   authorization   Ward grant for one capability and one phase
 * It issues nothing, stores nothing, reads no secret and creates no identity.
 *
 * Environments (G5): `environment` is dev | test | live, default live. The
 * consumer states its own environment in `expected.environment`; an admission
 * for another environment is refused. live needs #1791 LIVE provisioning
 * readback; dev/test need the #1791 synthetic readback and a credentialRef for
 * that environment, so a dev/test identity can never act as a live first writer.
 *
 * Hard: AUTHENTICATION != PROVISIONING != WRITE_AUTHORITY · BOOTSTRAP != ORDINARY_SIGN_IN
 *       FIRST_ROOT = IDEMPOTENT · EXISTING_ROOT != REPLACEABLE · SECRET_MATERIAL != ADMISSION
 *       DEV/TEST ADMISSION != LIVE ADMISSION
 */
import {createHash} from 'node:crypto';

export const IDENTITY_ROOT_FIRST_WRITER_SCHEMA='xiio.framework.identity-root-first-writer-admission/v1';
export const IDENTITY_ROOT_FIRST_WRITER_DECISION_REF='xi-io.net/docs/framework/adr/dataforge-identity-root-first-writer-v1.md';
export const DATAFORGE_IDENTITY_ROOT_REF='dataforge://root/identity';
export const IDENTITY_ROOT_CAPABILITIES=Object.freeze({
  BOOTSTRAP:'dataforge.identity_root.bootstrap',
  WRITE:'dataforge.identity_root.write',
});
export const IDENTITY_ROOT_ENVIRONMENTS=Object.freeze(['dev','test','live']);
const PROVISIONER_SCHEMA='xiio.framework.workspace-provisioning/v1';
const SERVICE_KEYRING_REF=/^keyring:xiio\/service\/[a-z0-9][a-z0-9._-]{0,63}\/(dev|test|live)$/;
const ID=/^[a-zA-Z0-9][a-zA-Z0-9:._/-]{0,127}$/;
const KEY=/^[a-zA-Z0-9][a-zA-Z0-9:_-]{7,127}$/;
const SECRET=/^(token|access_?token|refresh_?token|id_?token|bearer|secret|client_?secret|password|passphrase|private_?key|api_?key|credential_?material|key_?material|seed)$/i;

class FirstWriterRefusal extends Error {
  constructor(code){super(code);this.name='FirstWriterRefusal';this.code=code;}
}
const refuse=code=>{throw new FirstWriterRefusal(code);};
const record=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
const id=v=>typeof v==='string'&&ID.test(v);
const future=(v,now)=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&Date.parse(v)>now;
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']'
  :record(v)?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);

function refuseSecretMaterial(value,depth=0){
  if(depth>8)refuse('ADMISSION_TOO_DEEP');
  if(Array.isArray(value)){for(const item of value)refuseSecretMaterial(item,depth+1);return;}
  if(!record(value))return;
  for(const [k,v] of Object.entries(value)){
    if(SECRET.test(k))refuse('SECRET_MATERIAL_REFUSED');
    refuseSecretMaterial(v,depth+1);
  }
}

/**
 * @param {object} admission  first-writer admission assembled by the Framework owner
 * @param {{tenant_id:string, workspace_id:string, now?:number, environment?:'dev'|'test'|'live',
 *          rootState:{exists:boolean, bootstrap_idempotency_key?:string|null}}} expected
 * @returns {{admitted:true, phase:'BOOTSTRAP'|'WRITE', environment:string, idempotent_replay:boolean, principal_id:string,
 *            tenant_id:string, workspace_id:string, ward_authorization_ref:string, grant_id:string,
 *            credential_generation:string, decision_ref:string, admission_digest:string}}
 * Throws FirstWriterRefusal with a stable code; callers must treat any throw as a refusal.
 */
export function verifyIdentityRootFirstWriterAdmission(admission,expected={}){
  const now=Number.isFinite(expected.now)?expected.now:Date.now();
  if(!record(admission))refuse('ADMISSION_REQUIRED');
  refuseSecretMaterial(admission);
  if(admission.schema!==IDENTITY_ROOT_FIRST_WRITER_SCHEMA)refuse('ADMISSION_SCHEMA_INVALID');
  if(admission.decision_ref!==IDENTITY_ROOT_FIRST_WRITER_DECISION_REF)refuse('DECISION_REF_MISMATCH');
  if(admission.resource_ref!==DATAFORGE_IDENTITY_ROOT_REF)refuse('RESOURCE_SCOPE_MISMATCH');
  const phase=admission.phase;
  if(phase!=='BOOTSTRAP'&&phase!=='WRITE')refuse('PHASE_INVALID');
  if(!id(expected.tenant_id)||!id(expected.workspace_id))refuse('EXPECTED_SCOPE_REQUIRED');
  if(admission.tenant_id!==expected.tenant_id||admission.workspace_id!==expected.workspace_id)refuse('TENANT_WORKSPACE_SCOPE_MISMATCH');
  if(!record(expected.rootState)||typeof expected.rootState.exists!=='boolean')refuse('ROOT_STATE_REQUIRED');
  const environment=expected.environment===undefined?'live':expected.environment;
  if(!IDENTITY_ROOT_ENVIRONMENTS.includes(environment))refuse('EXPECTED_ENVIRONMENT_INVALID');
  if((admission.environment===undefined?'live':admission.environment)!==environment)refuse('ENVIRONMENT_MISMATCH');
  const live=environment==='live';

  // 1. Managed service identity (not a person, not a remembered key).
  const svc=admission.service_identity;
  if(!record(svc)||!id(svc.principal_id)||svc.principal_kind!=='service'||svc.managed_by!=='xiio.framework'
     ||!id(svc.credential_ref)||!id(svc.credential_generation))refuse('SERVICE_IDENTITY_INVALID');
  if(svc.credential_state!=='ACTIVE')refuse('SERVICE_CREDENTIAL_NOT_ACTIVE');
  // A Framework service keyring ref names its environment; it must be this one.
  const keyring=SERVICE_KEYRING_REF.exec(svc.credential_ref);
  if(keyring?keyring[1]!==environment:!live)refuse('SERVICE_CREDENTIAL_ENVIRONMENT_MISMATCH');

  // 2. Authentication: who is calling. Grants nothing.
  const auth=admission.authentication;
  if(!record(auth)||auth.state!=='VERIFIED'||auth.principal_id!==svc.principal_id||!id(auth.evidence_ref)
     ||auth.credential_generation!==svc.credential_generation)refuse('SERVICE_AUTHENTICATION_UNVERIFIED');
  if(!future(auth.expires_at,now))refuse('SERVICE_AUTHENTICATION_EXPIRED');
  if(auth.via_user_sign_in!==false)refuse('BOOTSTRAP_MUST_BE_INDEPENDENT_OF_USER_SIGN_IN');

  // 3. Provisioning: the scope exists, independently read back. Grants nothing.
  const prov=admission.provisioning;
  if(!record(prov)||prov.schema!==PROVISIONER_SCHEMA||prov.ok!==true||prov.independently_read_back!==true)refuse('PROVISIONING_READBACK_REQUIRED');
  if(live?(prov.code!=='LIVE_PROVISIONING_READBACK_VERIFIED'||prov.execution_mode!=='live'
            ||prov.installed_host_authority_verified!==true||prov.fixture_host_boundary!==null)
         :(prov.code!=='SYNTHETIC_PROVISIONING_VERIFIED'||prov.execution_mode!=='synthetic'
            ||prov.installed_host_authority_verified!==false||prov.fixture_host_boundary!=='FIXTURE_HOST_BOUNDARY_PASS'))
    refuse('PROVISIONING_READBACK_REQUIRED');
  if(prov.tenant_id!==admission.tenant_id||prov.workspace_id!==admission.workspace_id
     ||typeof prov.record_digest!=='string'||!/^[a-f0-9]{64}$/.test(prov.record_digest))refuse('PROVISIONING_SCOPE_MISMATCH');

  // Authority is never smuggled through the authentication or provisioning results.
  for(const block of [svc,auth,prov])
    if(['capability','capabilities','grant_id','allowed','authorization_ref'].some(k=>Object.hasOwn(block,k)))refuse('AUTHORITY_CONFLATED');

  // 4. Ward: one capability, one phase, this principal, this scope.
  const ward=admission.ward;
  const capability=IDENTITY_ROOT_CAPABILITIES[phase];
  if(!record(ward)||ward.allowed!==true||ward.origin_enforced!==true||ward.capability!==capability
     ||ward.principal_id!==svc.principal_id||ward.tenant_id!==admission.tenant_id||ward.workspace_id!==admission.workspace_id
     ||ward.resource_ref!==DATAFORGE_IDENTITY_ROOT_REF||!id(ward.grant_id)||!id(ward.authorization_ref))refuse('WARD_AUTHORIZATION_REFUSED');
  if(!future(ward.expires_at,now))refuse('WARD_AUTHORIZATION_EXPIRED');

  // 5. Phase rules: idempotent first root, never a silent replacement.
  let idempotentReplay=false;
  if(phase==='BOOTSTRAP'){
    const b=admission.bootstrap;
    if(!record(b)||!id(b.procedure_ref)||!id(b.authorized_by_ref)||typeof b.idempotency_key!=='string'||!KEY.test(b.idempotency_key))
      refuse('BOOTSTRAP_PROCEDURE_REQUIRED');
    if(b.authorized_by_ref===svc.principal_id)refuse('BOOTSTRAP_SELF_AUTHORIZATION_REFUSED');
    if(expected.rootState.exists){
      if(expected.rootState.bootstrap_idempotency_key!==b.idempotency_key)refuse('IDENTITY_ROOT_EXISTS');
      idempotentReplay=true;
    }
  }else{
    if(Object.hasOwn(admission,'bootstrap'))refuse('BOOTSTRAP_FIELDS_ON_WRITE_REFUSED');
    if(!expected.rootState.exists)refuse('IDENTITY_ROOT_NOT_BOOTSTRAPPED');
  }
  return Object.freeze({
    admitted:true,phase,environment,idempotent_replay:idempotentReplay,principal_id:svc.principal_id,
    tenant_id:admission.tenant_id,workspace_id:admission.workspace_id,
    ward_authorization_ref:ward.authorization_ref,grant_id:ward.grant_id,
    credential_generation:svc.credential_generation,decision_ref:IDENTITY_ROOT_FIRST_WRITER_DECISION_REF,
    admission_digest:createHash('sha256').update(canonical(admission)).digest('hex'),
  });
}

/** Non-throwing wrapper for consumers: every failure is a named refusal. */
export function admitIdentityRootFirstWriter(admission,expected){
  try{return verifyIdentityRootFirstWriterAdmission(admission,expected);}
  catch(e){return Object.freeze({admitted:false,reason:e instanceof FirstWriterRefusal?e.code:'FIRST_WRITER_VERIFIER_INTERNAL_REFUSED'});}
}
