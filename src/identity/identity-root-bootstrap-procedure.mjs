/**
 * Provenance: copied from Framework (Vado42-chris/xi-io.net) #1791 feat/framework276-synthetic-provisioner-20261128 (base 2c92e33fa) and #1793 feat/cli-device-possession-verifier-20261129 (base 5e20cb395).
 * Those carriers are UNMERGED and the IBA-13 changes are not yet committed there (payload sha256 a06a89cbd1debe546106a16d51353b921cddfc581ff63654487444c8a9f380e6).
 * Re-verify byte equality against the Framework owner when it lands; the Framework remains the owner of provisioning and identity truth.
 *
 * Framework #276/#1791 authorized identity-root bootstrap procedure
 * (ADR dataforge-identity-root-first-writer-v1, G4) and the Framework-side
 * first-writer binding that consumers (xi-io_bins #149 DataForge custody) bind.
 *
 * Ceremony, independent of ordinary user sign-in:
 *   1. open()       Framework records one bootstrap statement for exactly one
 *                   environment, tenant, workspace, resource, service principal
 *                   and named authorizer, with a one-use challenge.
 *   2. authorize()  The authorizer signs the challenge with an ENROLLED DEVICE
 *                   key (`xi-io-cli device sign <challenge>`, the existing
 *                   xiio.cli.device-signature/v1 format). A browser/user session,
 *                   cookie or token is refused outright; the verifier port must
 *                   resolve the device to the authorizer and the authorizer to an
 *                   owner of the tenant. The service can never authorize itself.
 *   3. assembleBootstrapAdmission()  composes the first-writer admission from the
 *                   service credential readback and possession proof (#1793),
 *                   the #1791 provisioning readback and the Ward decision, and
 *                   verifies it with the contract. The ceremony is CONSUMED only
 *                   once the consumer's own root state shows the root exists
 *                   (confirmCommitted), so a refused or failed write never burns
 *                   it, and it can only ever bootstrap its one named writer
 *                   before it expires. The idempotency key is derived from the scope and
 *                   service principal, so re-running bootstrap for the same
 *                   writer replays (writes nothing) and any other writer is
 *                   refused IDENTITY_ROOT_EXISTS. Nothing is ever replaced.
 *
 * Hard: BOOTSTRAP != USER_SIGN_IN · AUTHORIZER != SERVICE · CEREMONY = ONE WRITER, ONE ROOT
 *       DEVICE_POSSESSION != OWNERSHIP (the port must prove both)
 */
import {createHash,createPublicKey,randomBytes,verify} from 'node:crypto';
import {verifyIdentityRootFirstWriterAdmission,IDENTITY_ROOT_FIRST_WRITER_SCHEMA,IDENTITY_ROOT_FIRST_WRITER_DECISION_REF,
  DATAFORGE_IDENTITY_ROOT_REF,IDENTITY_ROOT_CAPABILITIES,IDENTITY_ROOT_ENVIRONMENTS} from './identity-root-first-writer-contract.mjs';

export const BOOTSTRAP_PROCEDURE_ID='xi-io.net/framework/identity-root-bootstrap/v1';
export const BOOTSTRAP_STATEMENT_PREFIX='xiio-identity-root-bootstrap/v1\n';
const DEVICE_SIGNATURE_SCHEMA='xiio.cli.device-signature/v1';
const DEVICE_SIGNED_PREFIX='xiio-device-challenge/v1\n';
const DEVICE_REF=/^device:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ID=/^[a-zA-Z0-9][a-zA-Z0-9:._/-]{0,127}$/;
const SIGN_IN=/^(session|session_?token|session_?ref|cookie|bearer|access_?token|id_?token|refresh_?token|password|oauth.*|sign_?in.*)$/i;

class BootstrapRefusal extends Error{constructor(code){super(code);this.name='BootstrapRefusal';this.code=code;}}
const fail=code=>{throw new BootstrapRefusal(code);};
const id=v=>typeof v==='string'&&ID.test(v);
const record=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exactTime=v=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const sha=s=>createHash('sha256').update(s).digest('hex');

export const BOOTSTRAP_CEREMONY_SCHEMA_SQL=`
CREATE TABLE IF NOT EXISTS xiio_identity_root_bootstrap_ceremonies(
 ceremony_ref TEXT PRIMARY KEY,
 environment TEXT NOT NULL CHECK(environment IN('dev','test','live')),
 tenant_ref TEXT NOT NULL,
 workspace_ref TEXT NOT NULL,
 resource_ref TEXT NOT NULL,
 service_principal_ref TEXT NOT NULL,
 authorizer_ref TEXT NOT NULL,
 challenge TEXT NOT NULL UNIQUE,
 statement_sha256 TEXT NOT NULL,
 idempotency_key TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN('OPEN','AUTHORIZED','CONSUMED')),
 opened_at TEXT NOT NULL,
 expires_at TEXT NOT NULL,
 authorized_at TEXT,
 authorization_evidence_ref TEXT,
 consumed_at TEXT,
 admission_digest TEXT
);
`;

/** Deterministic per (environment, tenant, workspace, resource, service principal): replay, never replacement. */
export function bootstrapIdempotencyKey({environment,tenant_id,workspace_id,resource_ref=DATAFORGE_IDENTITY_ROOT_REF,service_principal_id}){
  return 'idem:identity-root:'+sha([environment,tenant_id,workspace_id,resource_ref,service_principal_id].join('\n')).slice(0,40);
}

export function createIdentityRootBootstrapProcedure({
  database,verifyOwnerAuthorization,clock=()=>new Date().toISOString(),randomBytesFn=randomBytes,ceremonyTtlMs=10*60*1000,
}={}){
  if(!database||typeof database.exec!=='function'||typeof database.prepare!=='function')fail('BOOTSTRAP_DATABASE_UNBOUND');
  if(!Number.isSafeInteger(ceremonyTtlMs)||ceremonyTtlMs<60_000||ceremonyTtlMs>30*60*1000)fail('BOOTSTRAP_CEREMONY_TTL_INVALID');
  database.exec(BOOTSTRAP_CEREMONY_SCHEMA_SQL);
  const now=()=>{const v=clock();if(!exactTime(v))fail('BOOTSTRAP_CLOCK_INVALID');return v;};
  const row=ref=>{
    const r=database.prepare('SELECT * FROM xiio_identity_root_bootstrap_ceremonies WHERE ceremony_ref=?').all(ref)[0];
    if(!r)fail('BOOTSTRAP_CEREMONY_UNKNOWN');return r;
  };
  const statementOf=r=>BOOTSTRAP_STATEMENT_PREFIX+[r.environment,r.tenant_ref,r.workspace_ref,r.resource_ref,
    r.service_principal_ref,r.authorizer_ref,r.idempotency_key,r.challenge].join('\n');

  return Object.freeze({
    open({environment,tenant_id,workspace_id,service_principal_id,authorizer_principal_id,resource_ref=DATAFORGE_IDENTITY_ROOT_REF}={}){
      if(!IDENTITY_ROOT_ENVIRONMENTS.includes(environment))fail('BOOTSTRAP_ENVIRONMENT_INVALID');
      for(const v of [tenant_id,workspace_id,service_principal_id,authorizer_principal_id])if(!id(v))fail('BOOTSTRAP_REF_INVALID');
      if(resource_ref!==DATAFORGE_IDENTITY_ROOT_REF)fail('BOOTSTRAP_RESOURCE_UNSUPPORTED');
      if(authorizer_principal_id===service_principal_id)fail('BOOTSTRAP_SELF_AUTHORIZATION_REFUSED');
      const at=now(),hex=Buffer.from(randomBytesFn(24)).toString('hex');
      if(!/^[0-9a-f]{48}$/.test(hex))fail('BOOTSTRAP_RANDOM_INVALID');
      const r={ceremony_ref:'bootstrap-ceremony:'+hex.slice(0,32),environment,tenant_ref:tenant_id,workspace_ref:workspace_id,resource_ref,
        service_principal_ref:service_principal_id,authorizer_ref:authorizer_principal_id,challenge:'xiio-bootstrap:'+hex,
        idempotency_key:bootstrapIdempotencyKey({environment,tenant_id,workspace_id,resource_ref,service_principal_id}),
        opened_at:at,expires_at:new Date(Date.parse(at)+ceremonyTtlMs).toISOString()};
      const statement=statementOf(r);
      database.prepare(`INSERT INTO xiio_identity_root_bootstrap_ceremonies(ceremony_ref,environment,tenant_ref,workspace_ref,resource_ref,
        service_principal_ref,authorizer_ref,challenge,statement_sha256,idempotency_key,state,opened_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(r.ceremony_ref,environment,tenant_id,workspace_id,resource_ref,service_principal_id,authorizer_principal_id,r.challenge,
          sha(statement),r.idempotency_key,'OPEN',at,r.expires_at);
      return Object.freeze({ceremony_ref:r.ceremony_ref,statement,challenge:r.challenge,expires_at:r.expires_at,
        idempotency_key:r.idempotency_key,signWith:'xi-io-cli device sign '+r.challenge});
    },

    async authorize({ceremony_ref,...authorization}={}){
      // Ordinary sign-in artifacts are refused before anything else is looked at.
      for(const k of Object.keys(authorization))if(SIGN_IN.test(k))fail('BOOTSTRAP_MUST_BE_INDEPENDENT_OF_USER_SIGN_IN');
      const r=row(ceremony_ref),at=now();
      if(r.state!=='OPEN')fail('BOOTSTRAP_CEREMONY_NOT_OPEN');
      if(Date.parse(r.expires_at)<=Date.parse(at))fail('BOOTSTRAP_CEREMONY_EXPIRED');
      if(sha(statementOf(r))!==r.statement_sha256)fail('BOOTSTRAP_CEREMONY_TAMPERED');
      if(authorization.authorizer_principal_id!==r.authorizer_ref)fail('BOOTSTRAP_AUTHORIZER_MISMATCH');
      if(typeof verifyOwnerAuthorization!=='function')fail('BOOTSTRAP_OWNER_AUTHORIZATION_UNBOUND');
      let v;
      try{v=await verifyOwnerAuthorization(Object.freeze({authorizer_principal_id:r.authorizer_ref,environment:r.environment,
        tenant_id:r.tenant_ref,workspace_id:r.workspace_ref,challenge:r.challenge,
        signature:authorization.signature,publicKeyPem:authorization.publicKeyPem}));}catch{fail('BOOTSTRAP_OWNER_AUTHORIZATION_REFUSED');}
      if(!record(v)||v.state!=='VERIFIED'||v.principal_id!==r.authorizer_ref||v.via_user_sign_in!==false
        ||v.tenant_owner!==true||!id(v.evidence_ref))fail('BOOTSTRAP_OWNER_AUTHORIZATION_REFUSED');
      const done=database.prepare(`UPDATE xiio_identity_root_bootstrap_ceremonies SET state='AUTHORIZED',authorized_at=?,authorization_evidence_ref=?
        WHERE ceremony_ref=? AND state='OPEN'`).run(at,v.evidence_ref,ceremony_ref);
      if(done.changes!==1)fail('BOOTSTRAP_CEREMONY_RACE');
      return Object.freeze({state:'AUTHORIZED',ceremony_ref,authorized_by_ref:r.authorizer_ref,evidence_ref:v.evidence_ref});
    },

    /**
     * Compose and verify the BOOTSTRAP admission. rootState is read by the caller
     * from the consumer's own store. Assembling does not consume the ceremony.
     */
    assembleBootstrapAdmission({ceremony_ref,service_identity,authentication,provisioning,ward,rootState,now:nowMs}={}){
      const r=row(ceremony_ref);
      if(r.state==='OPEN')fail('BOOTSTRAP_CEREMONY_NOT_AUTHORIZED');
      if(r.state==='CONSUMED'&&!(record(rootState)&&rootState.exists===true))fail('BOOTSTRAP_CEREMONY_ALREADY_CONSUMED');
      if(r.state==='AUTHORIZED'&&Date.parse(r.expires_at)<=Date.parse(now()))fail('BOOTSTRAP_CEREMONY_EXPIRED');
      const admission={schema:IDENTITY_ROOT_FIRST_WRITER_SCHEMA,decision_ref:IDENTITY_ROOT_FIRST_WRITER_DECISION_REF,
        resource_ref:r.resource_ref,phase:'BOOTSTRAP',environment:r.environment,tenant_id:r.tenant_ref,workspace_id:r.workspace_ref,
        service_identity,authentication,provisioning,ward,
        bootstrap:{procedure_ref:'bootstrap:identity-root/v1/'+r.ceremony_ref.slice('bootstrap-ceremony:'.length),
          authorized_by_ref:r.authorizer_ref,idempotency_key:r.idempotency_key}};
      if(service_identity?.principal_id!==r.service_principal_ref)fail('BOOTSTRAP_SERVICE_PRINCIPAL_MISMATCH');
      const verdict=verifyIdentityRootFirstWriterAdmission(admission,{tenant_id:r.tenant_ref,workspace_id:r.workspace_ref,
        environment:r.environment,rootState,...(Number.isFinite(nowMs)?{now:nowMs}:{})});
      if(r.state==='AUTHORIZED')database.prepare(`UPDATE xiio_identity_root_bootstrap_ceremonies SET admission_digest=?
          WHERE ceremony_ref=? AND state='AUTHORIZED'`).run(verdict.admission_digest,ceremony_ref);
      return Object.freeze({admission,verdict});
    },

    /** Marks the ceremony CONSUMED once the consumer's own readback shows the root exists. */
    confirmCommitted({ceremony_ref,rootState}={}){
      const r=row(ceremony_ref);
      if(!(record(rootState)&&rootState.exists===true))fail('BOOTSTRAP_ROOT_NOT_COMMITTED');
      if(rootState.bootstrap_idempotency_key!=null&&rootState.bootstrap_idempotency_key!==r.idempotency_key)fail('IDENTITY_ROOT_EXISTS');
      if(r.state==='OPEN')fail('BOOTSTRAP_CEREMONY_NOT_AUTHORIZED');
      if(r.state==='AUTHORIZED'){
        if(r.admission_digest===null)fail('BOOTSTRAP_CEREMONY_NEVER_ASSEMBLED');
        database.prepare(`UPDATE xiio_identity_root_bootstrap_ceremonies SET state='CONSUMED',consumed_at=?
          WHERE ceremony_ref=? AND state='AUTHORIZED'`).run(now(),ceremony_ref);
      }
      return this.status(ceremony_ref);
    },

    status(ceremony_ref){const r=row(ceremony_ref);return Object.freeze({ceremony_ref,state:r.state,environment:r.environment,
      tenant_id:r.tenant_ref,workspace_id:r.workspace_ref,service_principal_id:r.service_principal_ref,authorized_by_ref:r.authorizer_ref,
      idempotency_key:r.idempotency_key,authorization_evidence_ref:r.authorization_evidence_ref,admission_digest:r.admission_digest});},
  });
}

/**
 * verifyOwnerAuthorization port: the authorizer proves possession of an enrolled
 * device key over the ceremony challenge (xi-io-cli device signature format).
 * enrolledDeviceReader({principal_id, device_ref, tenant_id, workspace_id}) must
 * return the canonical enrollment: {state:'ACTIVE', principal_id, device_ref,
 * fingerprint, tenant_owner:boolean}. Possession alone never proves ownership.
 */
export function createEnrolledDeviceOwnerAuthorizationVerifier({enrolledDeviceReader}={}){
  if(typeof enrolledDeviceReader!=='function')fail('ENROLLED_DEVICE_READER_UNBOUND');
  return async function verifyOwnerAuthorization({authorizer_principal_id,tenant_id,workspace_id,challenge,signature,publicKeyPem}={}){
    if(!record(signature)||signature.schema!==DEVICE_SIGNATURE_SCHEMA||signature.state!=='PASS'||signature.challenge!==challenge)
      fail('OWNER_DEVICE_SIGNATURE_RECORD_INVALID');
    if(!DEVICE_REF.test(String(signature.device_id||'')))fail('OWNER_DEVICE_REF_INVALID');
    if(typeof publicKeyPem!=='string'||/PRIVATE KEY/.test(publicKeyPem))fail('SECRET_MATERIAL_REFUSED');
    let key;try{key=createPublicKey(publicKeyPem)}catch{fail('OWNER_DEVICE_PUBLIC_KEY_INVALID')}
    if(key.asymmetricKeyType!=='ed25519')fail('OWNER_DEVICE_KEY_TYPE_UNSUPPORTED');
    const fingerprint='SHA256:'+createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('base64').replace(/=+$/,'');
    if(fingerprint!==signature.fingerprint)fail('OWNER_DEVICE_FINGERPRINT_MISMATCH');
    const bytes=Buffer.from(String(signature.signature||''),'base64');
    if(bytes.length!==64||!verify(null,Buffer.from(DEVICE_SIGNED_PREFIX+signature.device_id+'\n'+challenge),key,bytes))
      fail('OWNER_DEVICE_SIGNATURE_INVALID');
    const e=await enrolledDeviceReader(Object.freeze({principal_id:authorizer_principal_id,device_ref:signature.device_id,tenant_id,workspace_id}));
    if(!record(e)||e.state!=='ACTIVE'||e.principal_id!==authorizer_principal_id||e.device_ref!==signature.device_id
      ||e.fingerprint!==fingerprint)fail('OWNER_DEVICE_NOT_ENROLLED');
    return Object.freeze({state:'VERIFIED',principal_id:authorizer_principal_id,tenant_owner:e.tenant_owner===true,
      via_user_sign_in:false,evidence_ref:'owner-device-possession:'+sha(challenge+'\n'+signature.device_id+'\n'+fingerprint)});
  };
}

/**
 * Framework-side first-writer binding in the shape xi-io_bins #149 binds as
 * `identityRootFirstWriter`. Each admission is built from fresh evidence:
 *   service_identity  registry.readServiceIdentity (#1793 readback)
 *   authentication    holder signs a one-use challenge -> registry.authenticate (#1793)
 *   provisioning      readProvisioningReadback() (#1791 independent readback)
 *   ward              wardAuthorize for exactly the phase capability
 * and cached unchanged until shortly before expiry, so the consumer's
 * authorize-then-commit re-check sees the same admission.
 */
export function createIdentityRootFirstWriterBinding({
  environment,tenant_id,workspace_id,service_principal_id,registry,holder,readProvisioningReadback,wardAuthorize,
  procedure,ceremony_ref=null,readRootState,clock=()=>Date.now(),refreshMarginMs=60_000,phase:forcedPhase='AUTO',
}={}){
  if(forcedPhase!=='AUTO'&&forcedPhase!=='BOOTSTRAP')fail('BINDING_PHASE_INVALID');
  if(!IDENTITY_ROOT_ENVIRONMENTS.includes(environment))fail('BINDING_ENVIRONMENT_INVALID');
  for(const v of [tenant_id,workspace_id,service_principal_id])if(!id(v))fail('BINDING_REF_INVALID');
  for(const [n,f] of Object.entries({readProvisioningReadback,wardAuthorize,readRootState}))if(typeof f!=='function')fail('BINDING_PORT_UNBOUND:'+n);
  if(typeof registry?.readServiceIdentity!=='function'||typeof registry?.authenticate!=='function'||typeof holder?.sign!=='function')
    fail('BINDING_SERVICE_CREDENTIAL_UNBOUND');
  let cache=null;
  async function build(phase,rootState){
    const service_identity=registry.readServiceIdentity(service_principal_id);
    const c=registry.issueAuthenticationChallenge(service_principal_id);
    const authentication=await registry.authenticate({principal_id:service_principal_id,challenge:c.challenge,
      signature:holder.sign({credential_ref:c.credential_ref,generation:c.credential_generation,message:c.statement})});
    const provisioning=await readProvisioningReadback();
    const ward=await wardAuthorize(Object.freeze({capability:IDENTITY_ROOT_CAPABILITIES[phase],principal_id:service_principal_id,
      tenant_id,workspace_id,environment,resource_ref:DATAFORGE_IDENTITY_ROOT_REF}));
    if(phase==='BOOTSTRAP'){
      if(!procedure||!ceremony_ref)fail('BOOTSTRAP_CEREMONY_REQUIRED');
      return procedure.assembleBootstrapAdmission({ceremony_ref,service_identity,authentication,provisioning,ward,rootState}).admission;
    }
    const admission={schema:IDENTITY_ROOT_FIRST_WRITER_SCHEMA,decision_ref:IDENTITY_ROOT_FIRST_WRITER_DECISION_REF,
      resource_ref:DATAFORGE_IDENTITY_ROOT_REF,phase,environment,tenant_id,workspace_id,service_identity,authentication,provisioning,ward};
    verifyIdentityRootFirstWriterAdmission(admission,{tenant_id,workspace_id,environment,rootState});
    return admission;
  }
  const expiry=a=>Math.min(Date.parse(a.authentication.expires_at),Date.parse(a.ward.expires_at));
  async function resolveAdmission(){
    const rootState=await readRootState();
    // The consumer's readback shows a root: close this binding's ceremony if it bootstrapped it.
    if(rootState.exists&&procedure&&ceremony_ref&&forcedPhase==='AUTO'){
      const st=procedure.status(ceremony_ref);
      if(st.state==='AUTHORIZED'&&st.admission_digest)procedure.confirmCommitted({ceremony_ref,rootState});
    }
    const phase=forcedPhase==='BOOTSTRAP'||!rootState.exists?'BOOTSTRAP':'WRITE';
    const key=phase+'|'+rootState.exists+'|'+(rootState.bootstrap_idempotency_key??'');
    if(cache&&cache.key===key&&expiry(cache.admission)-clock()>refreshMarginMs)return cache.admission;
    cache={key,admission:await build(phase,rootState)};
    return cache.admission;
  }
  return Object.freeze({
    tenant_id,workspace_id,environment,readRootState,resolveAdmission,
    /** Caller = the service whose fresh possession proof built the current admission; any failure is no caller. */
    async resolveVerifiedCaller(){
      let a;try{a=await resolveAdmission()}catch{return null}
      return {principal_ref:service_principal_id,issuer_ref:'xiio.framework/service-credential',
        evidence_class:'SERVICE_KEY_POSSESSION',evidence_ref:a.authentication.evidence_ref};
    },
    invalidate(){cache=null;},
  });
}
