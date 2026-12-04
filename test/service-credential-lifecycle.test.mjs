// Hermetic tests for the managed service credential lifecycle (ADR G1–G3).
// Disposable Ed25519 keys in temp dirs only; no real credential is created or read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {generateKeyPairSync} from 'node:crypto';
import {
 createServiceCredentialHolder,createServiceCredentialRegistry,serviceCredentialRef,
 SERVICE_CREDENTIAL_CAPABILITIES as CAP,
} from '@xi-io/sdk/identity/service-credential-lifecycle';

const SVC='principal:svc/test/dataforge-provisioner';
const OWNER='principal:owner-hermetic';
const SCOPE={tenant_id:'tenant:hermetic-1',workspace_id:'workspace:hermetic-1'};
const PRINCIPALS={
 [SVC]:{principal_id:SVC,principal_kind:'service',managed_by:'xiio.framework',state:'active',environment:'test',...SCOPE},
 [OWNER]:{principal_id:OWNER,principal_kind:'human',managed_by:'xiio.framework',state:'active',environment:'test',...SCOPE},
};
const REF=serviceCredentialRef('dataforge-provisioner','test');
let t0=Date.parse('2026-12-04T10:00:00Z');
const clock=()=>new Date(t0).toISOString();

function tmp(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'svc-cred-'));
 return {dir,keyDir:path.join(dir,'keys'),dbFile:path.join(dir,'registry.sqlite'),
  cleanup:()=>fs.rmSync(dir,{recursive:true,force:true})};
}
function wardFor(allowed=new Set(Object.values(CAP)),log=[]){
 return async req=>{
  log.push(req);
  if(!allowed.has(req.capability))return {allowed:false};
  return {allowed:true,origin_enforced:true,capability:req.capability,principal_id:req.principal_id,
   tenant_id:req.tenant_id,workspace_id:req.workspace_id,authorization_ref:'ward:auth/'+req.capability,
   expires_at:new Date(t0+3600_000).toISOString()};
 };
}
function setup({ward=wardFor(),dbFile=':memory:'}={}){
 const database=new DatabaseSync(dbFile);
 const registry=createServiceCredentialRegistry({database,clock,wardAuthorize:ward,
  servicePrincipalResolver:async id=>PRINCIPALS[id]??null});
 return {database,registry};
}
async function issued(t){
 const holder=createServiceCredentialHolder({keyDir:t.keyDir});
 const {database,registry}=setup({dbFile:t.dbFile});
 const k=holder.generate({credential_ref:REF,generation:'svcgen:1'});
 await registry.issue({principal_id:SVC,credential_ref:REF,publicKeyPem:k.publicKeyPem,authorized_by_ref:OWNER});
 return {holder,database,registry};
}
async function authenticate(registry,holder,generation){
 const c=registry.issueAuthenticationChallenge(SVC);
 return registry.authenticate({principal_id:SVC,challenge:c.challenge,
  signature:holder.sign({credential_ref:REF,generation,message:c.statement})});
}
const refuses=async(p,code)=>assert.rejects(p,e=>e.code===code||assert.fail(`expected ${code}, got ${e.code||e.message}`));

test('G1 holder keeps the private key in a 0600 file under a 0700 dir and never returns it',()=>{
 const t=tmp();
 try{
  const holder=createServiceCredentialHolder({keyDir:t.keyDir});
  const k=holder.generate({credential_ref:REF,generation:'svcgen:1'});
  assert.doesNotMatch(JSON.stringify(k),/PRIVATE KEY/);
  assert.match(k.publicKeyPem,/BEGIN PUBLIC KEY/);
  assert.equal(fs.statSync(t.keyDir).mode&0o777,0o700);
  const files=fs.readdirSync(t.keyDir);
  assert.equal(files.length,1);
  assert.doesNotMatch(files[0],/dataforge|keyring|svcgen/,'file name is a digest, not the logical ref');
  assert.equal(fs.statSync(path.join(t.keyDir,files[0])).mode&0o777,0o600);
  assert.throws(()=>holder.generate({credential_ref:REF,generation:'svcgen:1'}),{code:'SERVICE_CREDENTIAL_GENERATION_ALREADY_HELD'});
  assert.throws(()=>holder.generate({credential_ref:'/etc/secret.pem',generation:'svcgen:2'}),{code:'SERVICE_CREDENTIAL_REF_INVALID'});
  fs.chmodSync(t.keyDir,0o755);
  assert.throws(()=>holder.sign({credential_ref:REF,generation:'svcgen:1',message:'x'}),{code:'SERVICE_KEY_DIR_PERMISSIONS_TOO_WIDE'});
  fs.chmodSync(t.keyDir,0o700);
  fs.chmodSync(path.join(t.keyDir,files[0]),0o644);
  assert.throws(()=>holder.sign({credential_ref:REF,generation:'svcgen:1',message:'x'}),{code:'SERVICE_KEY_FILE_PERMISSIONS_TOO_WIDE'});
 }finally{t.cleanup()}
});

test('G1 issuance: service principals only, Ward-authorized, not self-authorized, public key only, once',async()=>{
 const t=tmp();
 try{
  const holder=createServiceCredentialHolder({keyDir:t.keyDir});
  const k=holder.generate({credential_ref:REF,generation:'svcgen:1'});
  const {registry}=setup();
  const base={principal_id:SVC,credential_ref:REF,publicKeyPem:k.publicKeyPem,authorized_by_ref:OWNER};
  await refuses(registry.issue({...base,principal_id:OWNER}),'SERVICE_PRINCIPAL_REQUIRED');
  await refuses(registry.issue({...base,principal_id:'principal:unknown'}),'SERVICE_PRINCIPAL_REQUIRED');
  await refuses(registry.issue({...base,authorized_by_ref:SVC}),'ISSUE_SELF_AUTHORIZATION_REFUSED');
  await refuses(registry.issue({...base,credential_ref:serviceCredentialRef('dataforge-provisioner','live')}),'SERVICE_CREDENTIAL_ENVIRONMENT_MISMATCH');
  const priv=generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'});
  await refuses(registry.issue({...base,publicKeyPem:priv}),'SECRET_MATERIAL_REFUSED');
  await refuses(setup({ward:wardFor(new Set())}).registry.issue(base),'WARD_REFUSED');
  await refuses(setup({ward:null}).registry.issue(base),'WARD_ADAPTER_UNBOUND');
  const r=await registry.issue(base);
  assert.equal(r.secret_material_retained,false);
  assert.deepEqual({...r.readback},{principal_id:SVC,principal_kind:'service',managed_by:'xiio.framework',
   credential_ref:REF,credential_generation:'svcgen:1',credential_state:'ACTIVE'});
  await refuses(registry.issue(base),'SERVICE_CREDENTIAL_ALREADY_ISSUED');
 }finally{t.cleanup()}
});

test('service authentication is a one-use possession proof, never user sign-in',async()=>{
 const t=tmp();
 try{
  const {holder,registry}=await issued(t);
  const a=await authenticate(registry,holder,'svcgen:1');
  assert.equal(a.state,'VERIFIED');assert.equal(a.via_user_sign_in,false);
  assert.equal(a.credential_generation,'svcgen:1');assert.match(a.evidence_ref,/^service-possession:[0-9a-f]{64}$/);
  const c=registry.issueAuthenticationChallenge(SVC);
  const sig=holder.sign({credential_ref:REF,generation:'svcgen:1',message:c.statement});
  await registry.authenticate({principal_id:SVC,challenge:c.challenge,signature:sig});
  await refuses(registry.authenticate({principal_id:SVC,challenge:c.challenge,signature:sig}),'SERVICE_CHALLENGE_REPLAYED');
  const c2=registry.issueAuthenticationChallenge(SVC);
  const stranger=generateKeyPairSync('ed25519').privateKey;
  const {sign}=await import('node:crypto');
  await refuses(registry.authenticate({principal_id:SVC,challenge:c2.challenge,
   signature:sign(null,Buffer.from(c2.statement),stranger).toString('base64')}),'SERVICE_POSSESSION_UNVERIFIED');
  const c3=registry.issueAuthenticationChallenge(SVC);
  t0+=3*60*1000;
  await refuses(registry.authenticate({principal_id:SVC,challenge:c3.challenge,
   signature:holder.sign({credential_ref:REF,generation:'svcgen:1',message:c3.statement})}),'SERVICE_CHALLENGE_EXPIRED');
 }finally{t.cleanup()}
});

test('G2 rotation needs Ward and the current key; the old key stops authenticating',async()=>{
 const t=tmp();
 try{
  const {holder,registry}=await issued(t);
  const k2=holder.generate({credential_ref:REF,generation:'svcgen:2'});
  const stmt=registry.rotationStatement({principal_id:SVC,newPublicKeyPem:k2.publicKeyPem});
  await refuses(registry.rotate({principal_id:SVC,newPublicKeyPem:k2.publicKeyPem,authorized_by_ref:SVC,
   currentKeySignature:holder.sign({credential_ref:REF,generation:'svcgen:2',message:stmt})}),'ROTATION_POSSESSION_UNVERIFIED');
  const good=holder.sign({credential_ref:REF,generation:'svcgen:1',message:stmt});
  const denied=createServiceCredentialRegistry({database:new DatabaseSync(t.dbFile),clock,wardAuthorize:wardFor(new Set([CAP.ISSUE])),
   servicePrincipalResolver:async id=>PRINCIPALS[id]});
  await refuses(denied.rotate({principal_id:SVC,newPublicKeyPem:k2.publicKeyPem,authorized_by_ref:SVC,currentKeySignature:good}),'WARD_REFUSED');
  const pending=registry.issueAuthenticationChallenge(SVC);
  const r=await registry.rotate({principal_id:SVC,newPublicKeyPem:k2.publicKeyPem,authorized_by_ref:SVC,currentKeySignature:good});
  assert.equal(r.readback.credential_generation,'svcgen:2');assert.equal(r.readback.credential_state,'ACTIVE');
  await refuses(registry.authenticate({principal_id:SVC,challenge:pending.challenge,
   signature:holder.sign({credential_ref:REF,generation:'svcgen:1',message:pending.statement})}),'SERVICE_CHALLENGE_REPLAYED');
  await refuses(authenticate(registry,holder,'svcgen:1'),'SERVICE_POSSESSION_UNVERIFIED');
  assert.equal((await authenticate(registry,holder,'svcgen:2')).credential_generation,'svcgen:2');
  // A retired key can never come back.
  const s3=holder.sign({credential_ref:REF,generation:'svcgen:2',message:registry.rotationStatement({principal_id:SVC,newPublicKeyPem:k2.publicKeyPem})});
  await refuses(registry.rotate({principal_id:SVC,newPublicKeyPem:k2.publicKeyPem,authorized_by_ref:SVC,currentKeySignature:s3}),'SERVICE_KEY_REUSE_REFUSED');
 }finally{t.cleanup()}
});

test('G2 revocation leaves no active credential and no authentication path',async()=>{
 const t=tmp();
 try{
  const {holder,registry}=await issued(t);
  await refuses(registry.revoke({principal_id:SVC,authorized_by_ref:OWNER}),'REVOKE_REASON_REQUIRED');
  const r=await registry.revoke({principal_id:SVC,authorized_by_ref:OWNER,reason:'OPERATOR_REVOKED'});
  assert.equal(r.readback.credential_state,'REVOKED');
  assert.throws(()=>registry.issueAuthenticationChallenge(SVC),{code:'SERVICE_CREDENTIAL_NOT_ACTIVE'});
  await refuses(registry.revoke({principal_id:SVC,authorized_by_ref:OWNER,reason:'AGAIN'}),'SERVICE_CREDENTIAL_NOTHING_TO_REVOKE');
  await refuses(registry.issue({principal_id:SVC,credential_ref:REF,authorized_by_ref:OWNER,
   publicKeyPem:holder.generate({credential_ref:REF,generation:'svcgen:2'}).publicKeyPem}),'SERVICE_CREDENTIAL_ALREADY_ISSUED');
 }finally{t.cleanup()}
});

test('G3 recovery: Ward plus a distinct authorizer and procedure; every earlier generation is revoked',async()=>{
 const t=tmp();
 try{
  const {holder,registry}=await issued(t);
  const lostDir=fs.mkdtempSync(path.join(t.dir,'new-'));
  const fresh=createServiceCredentialHolder({keyDir:path.join(lostDir,'keys')});
  holder.destroy({credential_ref:REF,generation:'svcgen:1'}); // the key is lost
  const k2=fresh.generate({credential_ref:REF,generation:'svcgen:2'});
  const base={principal_id:SVC,newPublicKeyPem:k2.publicKeyPem,authorized_by_ref:OWNER,recovery_procedure_ref:'recovery:service-credential/v1'};
  await refuses(registry.recover({...base,authorized_by_ref:SVC}),'RECOVERY_SELF_AUTHORIZATION_REFUSED');
  await refuses(registry.recover({...base,recovery_procedure_ref:undefined}),'RECOVERY_PROCEDURE_REQUIRED');
  const noRecover=createServiceCredentialRegistry({database:new DatabaseSync(t.dbFile),clock,
   wardAuthorize:wardFor(new Set([CAP.ISSUE,CAP.ROTATE,CAP.REVOKE])),servicePrincipalResolver:async id=>PRINCIPALS[id]});
  await refuses(noRecover.recover(base),'WARD_REFUSED');
  const r=await registry.recover(base);
  assert.equal(r.readback.credential_generation,'svcgen:2');assert.equal(r.readback.credential_state,'ACTIVE');
  const states=registry.readAudit(SVC).map(a=>a.action);
  assert.deepEqual(states,['ISSUE','RECOVER']);
  assert.equal((await authenticate(registry,fresh,'svcgen:2')).state,'VERIFIED');
 }finally{t.cleanup()}
});

test('audit chain is tamper-evident and the registry is durable across reopen',async()=>{
 const t=tmp();
 try{
  const {holder,registry,database}=await issued(t);
  await authenticate(registry,holder,'svcgen:1');
  database.close();
  const reopened=setup({dbFile:t.dbFile});
  assert.equal(reopened.registry.readServiceIdentity(SVC).credential_state,'ACTIVE');
  const chain=reopened.registry.verifyAuditChain();
  assert.equal(chain.intact,true);assert.equal(chain.entries,2);
  assert.doesNotMatch(JSON.stringify(reopened.registry.readAudit()),/PRIVATE KEY/);
  reopened.database.prepare(`UPDATE xiio_service_credential_audit SET detail_json='{}' WHERE seq=1`).run();
  assert.deepEqual({...reopened.registry.verifyAuditChain()},{intact:false,broken_at_seq:1});
 }finally{t.cleanup()}
});
