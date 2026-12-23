// Hermetic: temp/in-memory SQLite, disposable Ed25519 keys, in-process ports. No live service, no real credential.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash,generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import {
  createIdentityRootBootstrapProcedure,createEnrolledDeviceOwnerAuthorizationVerifier,createIdentityRootFirstWriterBinding,
  bootstrapIdempotencyKey,
} from '@xi-io/sdk/identity/identity-root-bootstrap';
import {admitIdentityRootFirstWriter,IDENTITY_ROOT_CAPABILITIES,DATAFORGE_IDENTITY_ROOT_REF} from '@xi-io/sdk/identity/identity-root-first-writer';

const SCOPE={tenant_id:'tenant:hermetic-1',workspace_id:'workspace:hermetic-1'};
const SVC='principal:svc/test/dataforge-provisioner',OWNER='principal:owner-hermetic',ENV='test';
const fp=k=>'SHA256:'+createHash('sha256').update(k.export({type:'spki',format:'der'})).digest('base64').replace(/=+$/,'');

// Owner's enrolled xi-io-cli device (same signature format as `xi-io-cli device sign`).
function device(){
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const device_id='device:'+randomUUID();
  return {device_id,publicKeyPem:publicKey.export({type:'spki',format:'pem'}),fingerprint:fp(publicKey),
    sign:challenge=>({schema:'xiio.cli.device-signature/v1',state:'PASS',challenge,device_id,fingerprint:fp(publicKey),
      signature:sign(null,Buffer.from('xiio-device-challenge/v1\n'+device_id+'\n'+challenge),privateKey).toString('base64')})};
}
const enrolled=(dev,{owner=true,principal=OWNER}={})=>async q=>q.device_ref===dev.device_id&&q.principal_id===principal
  ?{state:'ACTIVE',principal_id:principal,device_ref:dev.device_id,fingerprint:dev.fingerprint,tenant_owner:owner}:null;

// Minimal stand-in with the #1793 service-credential registry/holder interface.
function serviceCredential(principal=SVC){
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const ref=`keyring:xiio/service/${principal.split('/').pop()}/${ENV}`;let n=0;
  const registry={
    readServiceIdentity:p=>({principal_id:p,principal_kind:'service',managed_by:'xiio.framework',credential_ref:ref,credential_generation:'svcgen:1',credential_state:'ACTIVE'}),
    issueAuthenticationChallenge:p=>{const c='xiio-svc-auth:'+String(++n).padStart(48,'0');return {challenge:c,statement:'xiio-service-challenge/v1\n'+p+'\n'+c,credential_ref:ref,credential_generation:'svcgen:1'};},
    authenticate:async({principal_id,challenge,signature})=>{
      const {verify}=await import('node:crypto');
      assert.ok(verify(null,Buffer.from('xiio-service-challenge/v1\n'+principal_id+'\n'+challenge),publicKey,Buffer.from(signature,'base64')));
      return {state:'VERIFIED',principal_id,credential_generation:'svcgen:1',evidence_ref:'service-possession:'+n,
        expires_at:new Date(Date.now()+300_000).toISOString(),via_user_sign_in:false};
    },
  };
  return {registry,holder:{sign:({message})=>sign(null,Buffer.from(message),privateKey).toString('base64')}};
}
const provisioning={schema:'xiio.framework.workspace-provisioning/v1',ok:true,code:'SYNTHETIC_PROVISIONING_VERIFIED',execution_mode:'synthetic',
  fixture_host_boundary:'FIXTURE_HOST_BOUNDARY_PASS',installed_host_authority_verified:false,independently_read_back:true,...SCOPE,record_digest:'b'.repeat(64)};
const ward=async r=>({allowed:true,origin_enforced:true,capability:r.capability,principal_id:r.principal_id,...SCOPE,resource_ref:DATAFORGE_IDENTITY_ROOT_REF,
  grant_id:r.capability===IDENTITY_ROOT_CAPABILITIES.BOOTSTRAP?'grant:svc-bootstrap':'grant:svc-write',authorization_ref:'ward:auth/'+r.capability,
  expires_at:new Date(Date.now()+3600_000).toISOString()});

function setup({dev=device(),reader}={}){
  const procedure=createIdentityRootBootstrapProcedure({database:new DatabaseSync(':memory:'),
    verifyOwnerAuthorization:createEnrolledDeviceOwnerAuthorizationVerifier({enrolledDeviceReader:reader??enrolled(dev)})});
  let root={exists:false,bootstrap_idempotency_key:null};
  return {dev,procedure,root:()=>root,setRoot:r=>{root=r;}};
}
async function authorized(s,principal=SVC){
  const c=s.procedure.open({environment:ENV,...SCOPE,service_principal_id:principal,authorizer_principal_id:OWNER});
  await s.procedure.authorize({ceremony_ref:c.ceremony_ref,authorizer_principal_id:OWNER,signature:s.dev.sign(c.challenge),publicKeyPem:s.dev.publicKeyPem});
  return c;
}
const binding=(s,c,cred,o={})=>createIdentityRootFirstWriterBinding({environment:ENV,...SCOPE,service_principal_id:SVC,...cred,
  readProvisioningReadback:async()=>provisioning,wardAuthorize:ward,procedure:s.procedure,ceremony_ref:c?.ceremony_ref,readRootState:async()=>s.root(),...o});

test('G4 ceremony: owner device possession authorizes; the admission verifies for its own environment only',async()=>{
  const s=setup(),c=await authorized(s),cred=serviceCredential();
  assert.equal(s.procedure.status(c.ceremony_ref).state,'AUTHORIZED');
  assert.match(s.procedure.status(c.ceremony_ref).authorization_evidence_ref,/^owner-device-possession:/);
  const b=binding(s,c,cred);
  const a=await b.resolveAdmission();
  assert.equal(a.phase,'BOOTSTRAP');assert.equal(a.bootstrap.authorized_by_ref,OWNER);
  assert.equal(a.bootstrap.idempotency_key,bootstrapIdempotencyKey({environment:ENV,...SCOPE,service_principal_id:SVC}));
  assert.equal(s.procedure.status(c.ceremony_ref).state,'AUTHORIZED','assembly alone never burns the ceremony');
  assert.equal(await b.resolveAdmission(),a,'stable between authorize and commit');
  assert.equal((await b.resolveVerifiedCaller()).principal_ref,SVC);
  const v=admitIdentityRootFirstWriter(a,{...SCOPE,environment:ENV,rootState:s.root()});
  assert.equal(v.admitted,true);assert.equal(v.environment,'test');
  assert.equal(admitIdentityRootFirstWriter(a,{...SCOPE,rootState:s.root()}).reason,'ENVIRONMENT_MISMATCH','test admission never admissible live');
  const relabelled=structuredClone(a);relabelled.environment='live';
  assert.equal(admitIdentityRootFirstWriter(relabelled,{...SCOPE,rootState:s.root()}).reason,'SERVICE_CREDENTIAL_ENVIRONMENT_MISMATCH');
  assert.doesNotMatch(JSON.stringify(a),/PRIVATE KEY/);
});

test('G4 refusals: user sign-in, unenrolled or non-owner device, self-authorization, wrong authorizer, ordering, expiry',async()=>{
  const s=setup();
  const open=()=>s.procedure.open({environment:ENV,...SCOPE,service_principal_id:SVC,authorizer_principal_id:OWNER});
  const auth=(c,o={})=>s.procedure.authorize({ceremony_ref:c.ceremony_ref,authorizer_principal_id:OWNER,signature:s.dev.sign(c.challenge),publicKeyPem:s.dev.publicKeyPem,...o});
  const refuses=(p,code)=>assert.rejects(p,e=>e.code===code||assert.fail(`${code} != ${e.code||e.message}`));
  let c=open();
  for(const k of ['session_token','cookie','bearer','sessionRef','oauth_code'])await refuses(auth(c,{[k]:'x'}),'BOOTSTRAP_MUST_BE_INDEPENDENT_OF_USER_SIGN_IN');
  await refuses(auth(c,{authorizer_principal_id:'principal:other'}),'BOOTSTRAP_AUTHORIZER_MISMATCH');
  const stranger=device();
  await refuses(auth(c,{signature:stranger.sign(c.challenge),publicKeyPem:stranger.publicKeyPem}),'BOOTSTRAP_OWNER_AUTHORIZATION_REFUSED');
  await refuses(auth(c,{signature:s.dev.sign('xiio-bootstrap:'+'0'.repeat(48))}),'BOOTSTRAP_OWNER_AUTHORIZATION_REFUSED');
  const nonOwner=setup({dev:s.dev,reader:enrolled(s.dev,{owner:false})});
  const c2=nonOwner.procedure.open({environment:ENV,...SCOPE,service_principal_id:SVC,authorizer_principal_id:OWNER});
  await refuses(nonOwner.procedure.authorize({ceremony_ref:c2.ceremony_ref,authorizer_principal_id:OWNER,signature:s.dev.sign(c2.challenge),publicKeyPem:s.dev.publicKeyPem}),'BOOTSTRAP_OWNER_AUTHORIZATION_REFUSED');
  assert.throws(()=>s.procedure.open({environment:ENV,...SCOPE,service_principal_id:SVC,authorizer_principal_id:SVC}),{code:'BOOTSTRAP_SELF_AUTHORIZATION_REFUSED'});
  assert.throws(()=>s.procedure.open({environment:'staging',...SCOPE,service_principal_id:SVC,authorizer_principal_id:OWNER}),{code:'BOOTSTRAP_ENVIRONMENT_INVALID'});
  const cred=serviceCredential();
  await assert.rejects(binding(s,c,cred).resolveAdmission(),{code:'BOOTSTRAP_CEREMONY_NOT_AUTHORIZED'});
  await auth(c);
  await refuses(auth(c),'BOOTSTRAP_CEREMONY_NOT_OPEN');
  assert.throws(()=>s.procedure.confirmCommitted({ceremony_ref:c.ceremony_ref,rootState:{exists:true}}),{code:'BOOTSTRAP_CEREMONY_NEVER_ASSEMBLED'});
  const a=await binding(s,c,cred).resolveAdmission();
  assert.throws(()=>s.procedure.confirmCommitted({ceremony_ref:c.ceremony_ref,rootState:{exists:false}}),{code:'BOOTSTRAP_ROOT_NOT_COMMITTED'});
  assert.equal(s.procedure.confirmCommitted({ceremony_ref:c.ceremony_ref,rootState:{exists:true,bootstrap_idempotency_key:a.bootstrap.idempotency_key}}).state,'CONSUMED');
  await assert.rejects(binding(s,c,cred).resolveAdmission(),{code:'BOOTSTRAP_CEREMONY_ALREADY_CONSUMED'},'root absent again: a consumed ceremony cannot bootstrap twice');
  let t=Date.parse('2026-12-04T10:00:00Z');
  const timed=createIdentityRootBootstrapProcedure({database:new DatabaseSync(':memory:'),clock:()=>new Date(t).toISOString(),
    verifyOwnerAuthorization:createEnrolledDeviceOwnerAuthorizationVerifier({enrolledDeviceReader:enrolled(s.dev)})});
  const c3=timed.open({environment:ENV,...SCOPE,service_principal_id:SVC,authorizer_principal_id:OWNER});
  t+=11*60*1000;
  await refuses(timed.authorize({ceremony_ref:c3.ceremony_ref,authorizer_principal_id:OWNER,signature:s.dev.sign(c3.challenge),publicKeyPem:s.dev.publicKeyPem}),'BOOTSTRAP_CEREMONY_EXPIRED');
  assert.throws(()=>createEnrolledDeviceOwnerAuthorizationVerifier({}),{code:'ENROLLED_DEVICE_READER_UNBOUND'});
});

test('idempotent replay for the same writer; another writer can never replace the root; WRITE after bootstrap',async()=>{
  const s=setup(),c=await authorized(s),cred=serviceCredential();
  const a=await binding(s,c,cred).resolveAdmission();
  s.setRoot({exists:true,bootstrap_idempotency_key:a.bootstrap.idempotency_key});
  await binding(s,c,cred).resolveAdmission();
  assert.equal(s.procedure.status(c.ceremony_ref).state,'CONSUMED','binding closes its ceremony once the root reads back');
  const replay=await binding(s,c,cred,{phase:'BOOTSTRAP'}).resolveAdmission();
  assert.equal(admitIdentityRootFirstWriter(replay,{...SCOPE,environment:ENV,rootState:s.root()}).idempotent_replay,true);
  const second=await authorized(s,'principal:svc/test/other-writer');
  const other=serviceCredential('principal:svc/test/other-writer');
  await assert.rejects(binding(s,second,other,{service_principal_id:'principal:svc/test/other-writer',phase:'BOOTSTRAP'}).resolveAdmission(),{code:'IDENTITY_ROOT_EXISTS'});
  assert.equal(s.procedure.status(second.ceremony_ref).state,'AUTHORIZED','a refused bootstrap consumes nothing');
  const w=await binding(s,null,cred).resolveAdmission();
  assert.equal(w.phase,'WRITE');assert.equal(Object.hasOwn(w,'bootstrap'),false);
  assert.equal(w.ward.capability,IDENTITY_ROOT_CAPABILITIES.WRITE);
});
