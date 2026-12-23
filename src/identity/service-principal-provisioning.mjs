/**
 * Provenance: copied from Framework (Vado42-chris/xi-io.net) #1791 feat/framework276-synthetic-provisioner-20261128 (base 2c92e33fa) and #1793 feat/cli-device-possession-verifier-20261129 (base 5e20cb395).
 * Those carriers are UNMERGED and the IBA-13 changes are not yet committed there (payload sha256 a06a89cbd1debe546106a16d51353b921cddfc581ff63654487444c8a9f380e6).
 * Re-verify byte equality against the Framework owner when it lands; the Framework remains the owner of provisioning and identity truth.
 *
 * Framework #276/#1791 service-principal provisioning (ADR dataforge-identity-root-first-writer-v1, G5).
 *
 * Provisions a Framework-managed SERVICE principal (UserPrincipal of kind
 * `service`, docs/framework/user-workspace-lifecycle-standard-v1.md) into one
 * tenant/workspace, with its standing access grants, through the same
 * canonical-store transaction shape and installed-host authority port as
 * createWorkspaceProvisioner: idempotency key with conflict refusal, no
 * automatic retry, independent readback digest. Reusable for any XI-IO
 * product; DataForge's identity-root writer is one profile (below).
 *
 * Environments: live requires execution_mode live + verified installed host
 * authority and refuses fixture custody. dev/test require execution_mode
 * synthetic and are stamped with their environment, so their principals and
 * grants are never admissible as live (see first-writer contract).
 *
 * Authority stays separate: this provisions WHO the service is and WHICH
 * standing grants Ward issued (one capability per grant). It issues no
 * credential (#1793 service-credential-lifecycle does, under its own Ward
 * capabilities, which are never standing grants) and it authorizes no write.
 *
 * Hard: SERVICE_PRINCIPAL != HUMAN · PROVISIONING != CREDENTIAL != WRITE_AUTHORITY
 *       ONE GRANT = ONE CAPABILITY · DEV/TEST != LIVE · AUTHORIZER != SUBJECT
 */
import {createHash} from 'node:crypto';
// Same literals as Framework #1791 workspace-provisioning-runtime (inlined; the SDK does not carry that runtime).
const INSTALLED_HOST_AUTHORITY_VERIFIED='INSTALLED_HOST_AUTHORITY_VERIFIED';
const FIXTURE_HOST_BOUNDARY_PASS='FIXTURE_HOST_BOUNDARY_PASS';

export const SERVICE_PRINCIPAL_SCHEMA='xiio.framework.service-principal-provisioning/v1';
export const SERVICE_PRINCIPAL_PROVISION_CAPABILITY='framework.service_principal.provision';
export const SERVICE_PRINCIPAL_ENVIRONMENTS=Object.freeze(['dev','test','live']);
/** DataForge identity-root first writer: two separate standing grants, bootstrap != ongoing write. */
export const DATAFORGE_IDENTITY_ROOT_WRITER_PROFILE=Object.freeze({
  profile_ref:'xiio.framework.service-profile/dataforge-identity-root-writer/v1',
  resource_ref:'dataforge://root/identity',
  capabilities:Object.freeze(['dataforge.identity_root.bootstrap','dataforge.identity_root.write']),
});
const ID=/^[a-zA-Z0-9][a-zA-Z0-9:._/-]{0,127}$/;
const KEY=/^[a-zA-Z0-9][a-zA-Z0-9:_-]{7,127}$/;
const CAP=/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,5}$/;
const NOT_GRANTABLE=/^framework\.(service_credential|service_principal)\./;

class Refusal extends Error{constructor(status,code){super(code);this.name='ServicePrincipalProvisioningRefusal';this.status=status;this.code=code;}}
const refuse=(status,code)=>{throw new Refusal(status,code);};
const id=v=>typeof v==='string'&&ID.test(v);
const own=(v,k)=>v!=null&&Object.prototype.hasOwnProperty.call(v,k);
const record=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']'
  :record(v)?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v??null);
const digest=v=>createHash('sha256').update(canonical(v)).digest('hex');

function validate(request){
  if(!record(request))refuse(400,'REQUEST_INVALID');
  if(request.schema!==SERVICE_PRINCIPAL_SCHEMA||request.operation!=='provision_service_principal')refuse(400,'REQUEST_SCHEMA_INVALID');
  if(!SERVICE_PRINCIPAL_ENVIRONMENTS.includes(request.environment))refuse(400,'ENVIRONMENT_INVALID');
  const wantMode=request.environment==='live'?'live':'synthetic';
  if(request.execution_mode!==wantMode)refuse(403,'ENVIRONMENT_EXECUTION_MODE_MISMATCH');
  for(const f of ['tenant_id','workspace_id','principal_id','purpose_ref','authorized_by_ref'])if(!id(request[f]))refuse(400,'REQUEST_ID_INVALID');
  if(request.authorized_by_ref===request.principal_id)refuse(403,'SELF_PROVISIONING_REFUSED');
  if(typeof request.idempotency_key!=='string'||!KEY.test(request.idempotency_key))refuse(400,'IDEMPOTENCY_KEY_INVALID');
  // Callers name the grants they want; they never author kind, state, credentials or Ward results.
  if(['principal_kind','managed_by','state','credential','credential_ref','ward_approved','authorization_ref','allowed']
    .some(k=>own(request,k)))refuse(403,'CALLER_AUTHORITY_FIELD_REFUSED');
  if(!Array.isArray(request.grants)||request.grants.length<1||request.grants.length>16)refuse(400,'GRANTS_REQUIRED');
  const seenCap=new Set(),seenId=new Set();
  for(const g of request.grants){
    if(!record(g)||Object.keys(g).sort().join(',')!=='capability,grant_id,resource_ref')refuse(400,'GRANT_SHAPE_INVALID');
    if(!id(g.grant_id)||!id(g.resource_ref)||typeof g.capability!=='string'||!CAP.test(g.capability))refuse(400,'GRANT_SHAPE_INVALID');
    if(NOT_GRANTABLE.test(g.capability))refuse(403,'CREDENTIAL_LIFECYCLE_NOT_GRANTABLE');
    if(seenCap.has(g.capability)||seenId.has(g.grant_id))refuse(400,'GRANT_DUPLICATE');
    seenCap.add(g.capability);seenId.add(g.grant_id);
  }
}

/** Request for the DataForge identity-root writer profile: two grants, never one grant with both capabilities. */
export function dataforgeIdentityRootWriterRequest({environment,tenant_id,workspace_id,principal_id,authorized_by_ref,idempotency_key,session,grant_ids}={}){
  const [b,w]=DATAFORGE_IDENTITY_ROOT_WRITER_PROFILE.capabilities;
  return {schema:SERVICE_PRINCIPAL_SCHEMA,operation:'provision_service_principal',environment,
    execution_mode:environment==='live'?'live':'synthetic',tenant_id,workspace_id,principal_id,
    purpose_ref:DATAFORGE_IDENTITY_ROOT_WRITER_PROFILE.profile_ref,authorized_by_ref,idempotency_key,
    ...(session===undefined?{}:{session}),
    grants:[{grant_id:grant_ids?.[0],capability:b,resource_ref:DATAFORGE_IDENTITY_ROOT_WRITER_PROFILE.resource_ref},
            {grant_id:grant_ids?.[1],capability:w,resource_ref:DATAFORGE_IDENTITY_ROOT_WRITER_PROFILE.resource_ref}]};
}

/**
 * @param {{canonicalStore:{readOperation:Function,commitProvisioning:Function,readIndependent:Function,fixture_custody?:boolean},
 *          wardAuthorize:Function, verifyInstalledHostAuthority?:Function}} ports
 */
export function createServicePrincipalProvisioner({canonicalStore,wardAuthorize,verifyInstalledHostAuthority}={}){
  return async function provisionServicePrincipal(request){
    try{
      validate(request);
      const live=request.environment==='live';
      for(const m of ['readOperation','commitProvisioning','readIndependent'])
        if(typeof canonicalStore?.[m]!=='function')refuse(503,'CANONICAL_STORE_ADAPTER_UNBOUND');
      if(typeof wardAuthorize!=='function')refuse(503,'WARD_ADAPTER_UNBOUND');
      let host=null;
      if(live){
        if(canonicalStore.fixture_custody===true)refuse(403,'LIVE_FIXTURE_CUSTODY_REFUSED');
        if(typeof verifyInstalledHostAuthority!=='function')refuse(403,'INSTALLED_HOST_AUTHORITY_UNVERIFIED');
        try{host=await verifyInstalledHostAuthority({session:request.session,tenant_id:request.tenant_id,operation:SERVICE_PRINCIPAL_PROVISION_CAPABILITY});}
        catch{refuse(403,'INSTALLED_HOST_AUTHORITY_UNVERIFIED');}
        if(host?.state!=='VERIFIED'||host?.authenticated!==true||host?.host_bound!==true||host?.synthetic===true
          ||!id(host.principal_id)||host.tenant_id!==request.tenant_id)refuse(403,'INSTALLED_HOST_AUTHORITY_UNVERIFIED');
        // The host-verified operator is the authorizer of record; a caller cannot name someone else.
        if(host.principal_id!==request.authorized_by_ref)refuse(403,'AUTHORIZER_HOST_MISMATCH');
      }
      const scope={tenant_id:request.tenant_id,workspace_id:request.workspace_id,environment:request.environment};
      // Ward: one decision to provision the principal, one per standing grant.
      const decide=async(capability,extra)=>{
        let d;
        try{d=await wardAuthorize(Object.freeze({operation:capability,principal_id:request.principal_id,
          authorized_by_ref:request.authorized_by_ref,...scope,...extra}));}catch{refuse(403,'WARD_ORIGIN_REFUSED');}
        if(!record(d)||d.allowed!==true||d.origin_enforced!==true||d.tenant_id!==request.tenant_id
          ||d.workspace_id!==request.workspace_id||d.principal_id!==request.principal_id||!id(d.authorization_ref))
          refuse(403,'WARD_ORIGIN_REFUSED');
        return d;
      };
      const pd=await decide(SERVICE_PRINCIPAL_PROVISION_CAPABILITY,{});
      const grants=[];
      for(const g of request.grants){
        const d=await decide('ward.grant.issue',{capability:g.capability,grant_id:g.grant_id,resource_ref:g.resource_ref});
        const ig=d.issued_grant;
        if(!record(ig)||ig.grant_id!==g.grant_id||ig.principal_id!==request.principal_id||ig.tenant_id!==request.tenant_id
          ||ig.workspace_id!==request.workspace_id||ig.resource_ref!==g.resource_ref||ig.state!=='active'
          ||!Array.isArray(ig.capabilities)||ig.capabilities.length!==1||ig.capabilities[0]!==g.capability
          ||ig.authorization_ref!==d.authorization_ref)refuse(403,'UNBOUND_ACCESS_GRANT');
        grants.push({grant_id:g.grant_id,principal_id:request.principal_id,...scope,resource_ref:g.resource_ref,
          capabilities:[g.capability],state:'active',authorization_ref:d.authorization_ref});
      }
      const records={
        ServicePrincipal:{principal_id:request.principal_id,principal_kind:'service',managed_by:'xiio.framework',
          ...scope,purpose_ref:request.purpose_ref,state:'active',authorized_by_ref:request.authorized_by_ref,
          provisioning_authorization_ref:pd.authorization_ref},
        ServiceAccessGrants:grants,
      };
      const requested=digest({schema:SERVICE_PRINCIPAL_SCHEMA,...scope,records});
      let previous;
      try{previous=await canonicalStore.readOperation({tenant_id:request.tenant_id,idempotency_key:request.idempotency_key});}
      catch{refuse(409,'UNCERTAIN_WRITE_OUTCOME');}
      if(previous){
        if(previous.digest!==requested)refuse(409,'IDEMPOTENCY_CONFLICT');
        if(previous.state!=='committed')refuse(409,'UNCERTAIN_WRITE_OUTCOME');
      }else{
        try{await canonicalStore.commitProvisioning({tenant_id:request.tenant_id,idempotency_key:request.idempotency_key,
          digest:requested,records,authority_ref:pd.authorization_ref});}
        catch{refuse(409,'UNCERTAIN_WRITE_OUTCOME');} // never retried automatically
      }
      let back;
      try{back=await canonicalStore.readIndependent({tenant_id:request.tenant_id,workspace_id:request.workspace_id,idempotency_key:request.idempotency_key});}
      catch{refuse(409,'INDEPENDENT_READBACK_UNAVAILABLE');}
      if(!record(back)||back.digest!==requested||back.tenant_id!==request.tenant_id
        ||digest({schema:SERVICE_PRINCIPAL_SCHEMA,...scope,records:back.records})!==requested)refuse(409,'INDEPENDENT_READBACK_MISMATCH');
      return {status:200,body:{ok:true,schema:SERVICE_PRINCIPAL_SCHEMA,
        code:live?'LIVE_SERVICE_PRINCIPAL_PROVISIONED':'SYNTHETIC_SERVICE_PRINCIPAL_PROVISIONED',
        environment:request.environment,execution_mode:request.execution_mode,
        installed_host_authority:live?INSTALLED_HOST_AUTHORITY_VERIFIED:null,
        fixture_host_boundary:live?null:FIXTURE_HOST_BOUNDARY_PASS,
        principal:records.ServicePrincipal,grants:records.ServiceAccessGrants,record_digest:requested,
        replayed:!!previous,independently_read_back:true,automatic_retries:0}};
    }catch(e){
      if(!(e instanceof Refusal))return {status:503,body:{ok:false,code:'SERVICE_PRINCIPAL_PROVISIONING_INTERNAL_REFUSED'}};
      return {status:e.status,body:{ok:false,code:e.code}};
    }
  };
}

/**
 * #1793 servicePrincipalResolver port over the same canonical store: resolves a
 * provisioned service principal only from its independently read-back record.
 */
export function createServicePrincipalResolver({canonicalStore}={}){
  if(typeof canonicalStore?.readServicePrincipal!=='function')refuse(503,'CANONICAL_STORE_ADAPTER_UNBOUND');
  return async principal_id=>{
    const r=await canonicalStore.readServicePrincipal({principal_id});
    if(!record(r)||r.principal_id!==principal_id||r.principal_kind!=='service'||r.managed_by!=='xiio.framework')return null;
    return Object.freeze({...r});
  };
}
