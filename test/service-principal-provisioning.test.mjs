// Hermetic: temp SQLite canonical store, in-process Ward port, no live service.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createServicePrincipalProvisioner,createServicePrincipalResolver,dataforgeIdentityRootWriterRequest,
  SERVICE_PRINCIPAL_PROVISION_CAPABILITY,
} from '@xi-io/sdk/identity/service-principal-provisioning';
import {createHermeticProvisioningStore} from './support/hermetic-provisioning-store.mjs';

const SVC='principal:svc/test/dataforge-provisioner',OWNER='principal:owner-hermetic';
const SCOPE={tenant_id:'tenant:hermetic-1',workspace_id:'workspace:hermetic-1'};
const req=(o={})=>({...dataforgeIdentityRootWriterRequest({environment:'test',...SCOPE,principal_id:SVC,authorized_by_ref:OWNER,
  idempotency_key:'idem:svc-provision-0001',grant_ids:['grant:svc-bootstrap','grant:svc-write']}),...o});
function ward({deny=new Set(),badGrant=false}={}){
  const calls=[];
  const fn=async r=>{
    calls.push(r);
    if(deny.has(r.operation)||deny.has(r.capability))return {allowed:false};
    const d={allowed:true,origin_enforced:true,tenant_id:r.tenant_id,workspace_id:r.workspace_id,principal_id:r.principal_id,
      authorization_ref:'ward:auth/'+(r.grant_id??r.operation)};
    if(r.operation==='ward.grant.issue')d.issued_grant={grant_id:r.grant_id,principal_id:r.principal_id,tenant_id:r.tenant_id,
      workspace_id:r.workspace_id,resource_ref:r.resource_ref,state:'active',
      capabilities:badGrant?['dataforge.identity_root.bootstrap','dataforge.identity_root.write']:[r.capability],authorization_ref:d.authorization_ref};
    return d;
  };
  fn.calls=calls;return fn;
}
const host=(principal_id=OWNER)=>async({tenant_id})=>({state:'VERIFIED',authenticated:true,host_bound:true,synthetic:false,principal_id,tenant_id});
const tmpFile=()=>{const d=fs.mkdtempSync(path.join(os.tmpdir(),'svc-prov-'));return {file:path.join(d,'canonical.sqlite'),rm:()=>fs.rmSync(d,{recursive:true,force:true})};};

test('dev/test: provisions a service principal with two separate Ward-issued grants and reads it back',async()=>{
  const t=tmpFile();
  try{
    const store=createHermeticProvisioningStore(t.file),w=ward();
    const r=await createServicePrincipalProvisioner({canonicalStore:store,wardAuthorize:w})(req());
    assert.equal(r.status,200,JSON.stringify(r.body));
    assert.equal(r.body.code,'SYNTHETIC_SERVICE_PRINCIPAL_PROVISIONED');assert.equal(r.body.environment,'test');
    assert.equal(r.body.principal.principal_kind,'service');assert.equal(r.body.principal.managed_by,'xiio.framework');
    assert.deepEqual(r.body.grants.map(g=>g.capabilities),[['dataforge.identity_root.bootstrap'],['dataforge.identity_root.write']]);
    assert.notEqual(r.body.grants[0].grant_id,r.body.grants[1].grant_id);
    assert.equal(r.body.independently_read_back,true);
    assert.deepEqual(w.calls.map(c=>c.operation),[SERVICE_PRINCIPAL_PROVISION_CAPABILITY,'ward.grant.issue','ward.grant.issue']);
    const resolved=await createServicePrincipalResolver({canonicalStore:store})(SVC);
    assert.equal(resolved.environment,'test');assert.equal(resolved.state,'active');
    assert.equal(await createServicePrincipalResolver({canonicalStore:store})(OWNER),null);
    store.close();
    // Durable: a fresh connection replays the same digest instead of writing again.
    const again=await createServicePrincipalProvisioner({canonicalStore:createHermeticProvisioningStore(t.file),wardAuthorize:ward()})(req());
    assert.equal(again.body.replayed,true);assert.equal(again.body.record_digest,r.body.record_digest);
    const conflict=await createServicePrincipalProvisioner({canonicalStore:createHermeticProvisioningStore(t.file),wardAuthorize:ward()})(
      req({grants:[req().grants[0]]}));
    assert.equal(conflict.body.code,'IDEMPOTENCY_CONFLICT');
  }finally{t.rm()}
});

test('live requires the installed host authority, refuses fixture custody, and binds the authorizer to the host operator',async()=>{
  const live=o=>req({environment:'live',execution_mode:'live',session:{opaque:'host-session'},...o});
  const store=createHermeticProvisioningStore();
  assert.equal((await createServicePrincipalProvisioner({canonicalStore:store,wardAuthorize:ward()})(live())).body.code,'INSTALLED_HOST_AUTHORITY_UNVERIFIED');
  assert.equal((await createServicePrincipalProvisioner({canonicalStore:createHermeticProvisioningStore(':memory:',{fixture_custody:true}),
    wardAuthorize:ward(),verifyInstalledHostAuthority:host()})(live())).body.code,'LIVE_FIXTURE_CUSTODY_REFUSED');
  assert.equal((await createServicePrincipalProvisioner({canonicalStore:store,wardAuthorize:ward(),
    verifyInstalledHostAuthority:host('principal:someone-else')})(live())).body.code,'AUTHORIZER_HOST_MISMATCH');
  const ok=await createServicePrincipalProvisioner({canonicalStore:store,wardAuthorize:ward(),verifyInstalledHostAuthority:host()})(live());
  assert.equal(ok.body.code,'LIVE_SERVICE_PRINCIPAL_PROVISIONED',JSON.stringify(ok.body));
  assert.equal(ok.body.installed_host_authority,'INSTALLED_HOST_AUTHORITY_VERIFIED');
});

test('refusals: environment/mode, self-provisioning, caller authority, credential lifecycle grants, Ward',async()=>{
  const run=async(r,w=ward())=>(await createServicePrincipalProvisioner({canonicalStore:createHermeticProvisioningStore(),wardAuthorize:w})(r)).body.code;
  assert.equal(await run(req({execution_mode:'live'})),'ENVIRONMENT_EXECUTION_MODE_MISMATCH');
  assert.equal(await run(req({environment:'live'})),'ENVIRONMENT_EXECUTION_MODE_MISMATCH');
  assert.equal(await run(req({environment:'staging'})),'ENVIRONMENT_INVALID');
  assert.equal(await run(req({authorized_by_ref:SVC})),'SELF_PROVISIONING_REFUSED');
  assert.equal(await run(req({principal_kind:'service'})),'CALLER_AUTHORITY_FIELD_REFUSED');
  assert.equal(await run(req({credential_ref:'keyring:xiio/service/x/test'})),'CALLER_AUTHORITY_FIELD_REFUSED');
  assert.equal(await run(req({grants:[{grant_id:'grant:x',capability:'framework.service_credential.issue',resource_ref:'dataforge://root/identity'}]})),'CREDENTIAL_LIFECYCLE_NOT_GRANTABLE');
  assert.equal(await run(req({grants:[req().grants[0],{...req().grants[0],grant_id:'grant:dup'}]})),'GRANT_DUPLICATE');
  assert.equal(await run(req({grants:[{...req().grants[0],extra:true}]})),'GRANT_SHAPE_INVALID');
  assert.equal(await run(req(),ward({deny:new Set([SERVICE_PRINCIPAL_PROVISION_CAPABILITY])})),'WARD_ORIGIN_REFUSED');
  assert.equal(await run(req(),ward({deny:new Set(['dataforge.identity_root.write'])})),'WARD_ORIGIN_REFUSED');
  assert.equal(await run(req(),ward({badGrant:true})),'UNBOUND_ACCESS_GRANT');
  assert.equal(await run(req(),null),'WARD_ADAPTER_UNBOUND');
  assert.equal((await createServicePrincipalProvisioner({wardAuthorize:ward()})(req())).body.code,'CANONICAL_STORE_ADAPTER_UNBOUND');
});
