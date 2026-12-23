/**
 * Provenance: copied from Framework (Vado42-chris/xi-io.net) #1791 feat/framework276-synthetic-provisioner-20261128 (base 2c92e33fa) and #1793 feat/cli-device-possession-verifier-20261129 (base 5e20cb395).
 * Those carriers are UNMERGED and the IBA-13 changes are not yet committed there (payload sha256 a06a89cbd1debe546106a16d51353b921cddfc581ff63654487444c8a9f380e6).
 * Re-verify byte equality against the Framework owner when it lands; the Framework remains the owner of provisioning and identity truth.
 *
 * Framework #276/#1793 managed service credential lifecycle.
 * Closes ADR dataforge-identity-root-first-writer-v1 gaps G1 (credentialRef
 * storage), G2 (rotation and revocation) and G3 (recovery, with Ward).
 *
 * A Framework-managed SERVICE principal authenticates the way an enrolled
 * xi-io-cli device already does: it holds an Ed25519 key and proves possession
 * by signing a one-use challenge (same SPKI fingerprint as
 * cli-device-possession-verifier). Nothing here is a new identity system; it
 * adds the lifecycle the device model lacked for non-human principals.
 *
 * Holder (G1). The private key never leaves the service host. It is written
 * once (O_EXCL) as a PKCS8 PEM, mode 0600, inside a 0700 key directory owned
 * by the host user, and addressed only by the logical credentialRef
 * `keyring:xiio/service/<name>/<env>` (SDK launch-session `keyring:` vocabulary).
 * The holder exposes the public key and sign(); it never returns key material.
 *
 * Registry. Stores public keys, fingerprints, generations and states only,
 * plus a hash-chained append-only audit. Every lifecycle operation requires a
 * Ward decision for its own capability on the exact principal and scope:
 *   issue    first generation only; authorizer must not be the service itself
 *   rotate   Ward + signature by the CURRENT key over the new key's fingerprint
 *   revoke   Ward; no ACTIVE generation remains
 *   recover  lost key: Ward + an authorizer other than the service + a
 *            procedure ref; every earlier generation is revoked
 * Service principals come from #1791 provisioning (principal_kind: service);
 * a human principal can never receive a service credential.
 *
 * Hard: CREDENTIAL_REF != SECRET · REGISTRY = PUBLIC KEYS ONLY · POSSESSION != AUTHORIZATION
 *       LIFECYCLE = WARD · RECOVERY != SELF_AUTHORIZED · SERVICE_AUTH != USER_SIGN_IN
 */
import fs from 'node:fs';
import path from 'node:path';
import {constants} from 'node:fs';
import {createHash,createPrivateKey,createPublicKey,generateKeyPairSync,randomBytes,sign,verify} from 'node:crypto';
/** Same fingerprint as xi-io-cli and Framework #1793 cli-device-possession-verifier: SHA256 of the SPKI DER, unpadded base64. */
export function deviceKeyFingerprint(publicKey){
 const der=publicKey.export({type:'spki',format:'der'});
 return 'SHA256:'+createHash('sha256').update(der).digest('base64').replace(/=+$/,'');
}

export const SERVICE_CREDENTIAL_SCHEMA='xiio.framework.service-credential/v1';
export const SERVICE_CREDENTIAL_CAPABILITIES=Object.freeze({
 ISSUE:'framework.service_credential.issue',
 ROTATE:'framework.service_credential.rotate',
 REVOKE:'framework.service_credential.revoke',
 RECOVER:'framework.service_credential.recover',
});
export const SERVICE_AUTH_PREFIX='xiio-service-challenge/v1\n';
export const SERVICE_ROTATE_PREFIX='xiio-service-rotate/v1\n';
const ID=/^[a-zA-Z0-9][a-zA-Z0-9:._/-]{0,127}$/;
const CREDENTIAL_REF=/^keyring:xiio\/service\/[a-z0-9][a-z0-9._-]{0,63}\/(dev|test|live)$/;
const CHALLENGE=/^xiio-svc-auth:[0-9a-f]{48}$/;
const ENVIRONMENTS=new Set(['dev','test','live']);
const GENESIS='0'.repeat(64);

export class ServiceCredentialRefusal extends Error{
 constructor(code){super(code);this.name='ServiceCredentialRefusal';this.code=code;}
}
const fail=code=>{throw new ServiceCredentialRefusal(code)};
const id=v=>typeof v==='string'&&ID.test(v);
const exactTime=v=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const sha=s=>createHash('sha256').update(s).digest('hex');
const record=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']'
 :record(v)?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v??null);
export const generationRef=n=>'svcgen:'+n;

/** credentialRef for one service principal in one environment; a logical name, never a path. */
export function serviceCredentialRef(name,environment){
 const ref=`keyring:xiio/service/${name}/${environment}`;
 if(!CREDENTIAL_REF.test(ref))fail('SERVICE_CREDENTIAL_REF_INVALID');
 return ref;
}

function publicKeyFrom(pem){
 // createPublicKey() silently derives a public key from a PRIVATE key PEM; refuse that outright.
 if(typeof pem!=='string'||pem.length>4096||/PRIVATE KEY/.test(pem))fail('SECRET_MATERIAL_REFUSED');
 let key;
 try{key=createPublicKey(pem)}catch{fail('SERVICE_PUBLIC_KEY_INVALID')}
 if(key.type!=='public'||key.asymmetricKeyType!=='ed25519')fail('SERVICE_KEY_TYPE_UNSUPPORTED');
 return key;
}

// ---------------------------------------------------------------- holder (G1)
export function createServiceCredentialHolder({keyDir}={}){
 if(typeof keyDir!=='string'||!path.isAbsolute(keyDir))fail('SERVICE_KEY_DIR_ABSOLUTE_REQUIRED');
 const ensureDir=()=>{
  fs.mkdirSync(keyDir,{recursive:true,mode:0o700});
  const st=fs.lstatSync(keyDir);
  if(!st.isDirectory()||st.isSymbolicLink())fail('SERVICE_KEY_DIR_UNSAFE');
  if((st.mode&0o077)!==0)fail('SERVICE_KEY_DIR_PERMISSIONS_TOO_WIDE');
  if(typeof process.getuid==='function'&&st.uid!==process.getuid())fail('SERVICE_KEY_DIR_OWNER_MISMATCH');
 };
 const check=(credential_ref,generation)=>{
  if(typeof credential_ref!=='string'||!CREDENTIAL_REF.test(credential_ref))fail('SERVICE_CREDENTIAL_REF_INVALID');
  if(!/^svcgen:[1-9][0-9]{0,8}$/.test(String(generation)))fail('SERVICE_CREDENTIAL_GENERATION_INVALID');
 };
 // The file name is a digest of (credentialRef, generation); the ref itself never names a path.
 const file=(credential_ref,generation)=>path.join(keyDir,sha(credential_ref+'\n'+generation)+'.pem');
 const load=(credential_ref,generation)=>{
  check(credential_ref,generation);ensureDir();
  const f=file(credential_ref,generation);
  let fd;
  try{fd=fs.openSync(f,constants.O_RDONLY|constants.O_NOFOLLOW)}catch{fail('SERVICE_CREDENTIAL_NOT_HELD')}
  try{
   const st=fs.fstatSync(fd);
   if(!st.isFile()||st.nlink!==1)fail('SERVICE_KEY_FILE_UNSAFE');
   if((st.mode&0o077)!==0)fail('SERVICE_KEY_FILE_PERMISSIONS_TOO_WIDE');
   return createPrivateKey(fs.readFileSync(fd));
  }finally{fs.closeSync(fd)}
 };
 return Object.freeze({
  generate({credential_ref,generation}={}){
   check(credential_ref,generation);ensureDir();
   const {privateKey,publicKey}=generateKeyPairSync('ed25519');
   try{fs.writeFileSync(file(credential_ref,generation),privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600,flag:'wx'})}
   catch(e){if(e?.code==='EEXIST')fail('SERVICE_CREDENTIAL_GENERATION_ALREADY_HELD');throw e}
   return Object.freeze({credential_ref,generation,
    publicKeyPem:publicKey.export({type:'spki',format:'pem'}),fingerprint:deviceKeyFingerprint(publicKey)});
  },
  holds({credential_ref,generation}={}){try{load(credential_ref,generation);return true}catch{return false}},
  sign({credential_ref,generation,message}={}){
   if(typeof message!=='string'||!message)fail('SERVICE_SIGN_MESSAGE_REQUIRED');
   return sign(null,Buffer.from(message),load(credential_ref,generation)).toString('base64');
  },
  /** Removes a retired generation from the holder. Registry state is unaffected. */
  destroy({credential_ref,generation}={}){
   check(credential_ref,generation);
   try{fs.unlinkSync(file(credential_ref,generation));return true}catch(e){if(e?.code==='ENOENT')return false;throw e}
  },
 });
}

// ------------------------------------------------------- registry (G1/G2/G3)
export const SERVICE_CREDENTIAL_SCHEMA_SQL=`
CREATE TABLE IF NOT EXISTS xiio_service_credentials(
 principal_ref TEXT NOT NULL,
 generation INTEGER NOT NULL,
 credential_ref TEXT NOT NULL,
 tenant_ref TEXT NOT NULL,
 workspace_ref TEXT NOT NULL,
 environment TEXT NOT NULL CHECK(environment IN('dev','test','live')),
 public_key_pem TEXT NOT NULL,
 fingerprint TEXT NOT NULL UNIQUE,
 state TEXT NOT NULL CHECK(state IN('ACTIVE','ROTATED','REVOKED')),
 issued_at TEXT NOT NULL,
 retired_at TEXT,
 retired_reason TEXT,
 authority_ref TEXT NOT NULL,
 PRIMARY KEY(principal_ref,generation)
);
CREATE UNIQUE INDEX IF NOT EXISTS xiio_service_credentials_one_active
 ON xiio_service_credentials(principal_ref) WHERE state='ACTIVE';
CREATE TABLE IF NOT EXISTS xiio_service_credential_audit(
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 at TEXT NOT NULL,
 action TEXT NOT NULL,
 principal_ref TEXT NOT NULL,
 generation INTEGER,
 authority_ref TEXT,
 authorized_by_ref TEXT,
 detail_json TEXT NOT NULL,
 prev_digest TEXT NOT NULL,
 digest TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS xiio_service_auth_challenges(
 challenge TEXT PRIMARY KEY,
 principal_ref TEXT NOT NULL,
 issued_at TEXT NOT NULL,
 expires_at TEXT NOT NULL,
 consumed_at TEXT
);
`;

const auditDigest=(prev,row)=>sha(prev+'\n'+canonical({at:row.at,action:row.action,principal_ref:row.principal_ref,
 generation:row.generation??null,authority_ref:row.authority_ref??null,authorized_by_ref:row.authorized_by_ref??null,
 detail:JSON.parse(row.detail_json)}));

export function createServiceCredentialRegistry({
 database,
 servicePrincipalResolver,
 wardAuthorize,
 clock=()=>new Date().toISOString(),
 randomBytesFn=randomBytes,
 challengeTtlMs=2*60*1000,
 authenticationTtlMs=5*60*1000,
}={}){
 if(!database||typeof database.exec!=='function'||typeof database.prepare!=='function')fail('SERVICE_CREDENTIAL_DATABASE_UNBOUND');
 if(typeof servicePrincipalResolver!=='function')fail('SERVICE_PRINCIPAL_RESOLVER_UNBOUND');
 if(!Number.isSafeInteger(challengeTtlMs)||challengeTtlMs<10_000||challengeTtlMs>10*60*1000)fail('SERVICE_CHALLENGE_TTL_INVALID');
 if(!Number.isSafeInteger(authenticationTtlMs)||authenticationTtlMs<10_000||authenticationTtlMs>15*60*1000)fail('SERVICE_AUTHENTICATION_TTL_INVALID');
 try{database.exec(SERVICE_CREDENTIAL_SCHEMA_SQL)}catch{fail('SERVICE_CREDENTIAL_SCHEMA_CREATE_FAILED')}
 const now=()=>{const v=clock();if(!exactTime(v))fail('SERVICE_CREDENTIAL_CLOCK_INVALID');return v;};

 async function principal(principal_id){
  if(!id(principal_id))fail('SERVICE_PRINCIPAL_REF_INVALID');
  let p;
  try{p=await servicePrincipalResolver(principal_id)}catch{fail('SERVICE_PRINCIPAL_UNRESOLVED')}
  if(!record(p)||p.principal_id!==principal_id||p.principal_kind!=='service'||p.managed_by!=='xiio.framework')
   fail('SERVICE_PRINCIPAL_REQUIRED');
  if(p.state!=='active')fail('SERVICE_PRINCIPAL_NOT_ACTIVE');
  if(!id(p.tenant_id)||!id(p.workspace_id)||!ENVIRONMENTS.has(p.environment))fail('SERVICE_PRINCIPAL_SCOPE_INVALID');
  return p;
 }
 async function ward(capability,p,authorized_by_ref){
  if(typeof wardAuthorize!=='function')fail('WARD_ADAPTER_UNBOUND');
  let d;
  try{d=await wardAuthorize(Object.freeze({capability,principal_id:p.principal_id,tenant_id:p.tenant_id,
   workspace_id:p.workspace_id,environment:p.environment,authorized_by_ref}))}catch{fail('WARD_REFUSED')}
  if(!record(d)||d.allowed!==true||d.origin_enforced!==true||d.capability!==capability||d.principal_id!==p.principal_id
   ||d.tenant_id!==p.tenant_id||d.workspace_id!==p.workspace_id||!id(d.authorization_ref)
   ||!exactTime(d.expires_at)||Date.parse(d.expires_at)<=Date.parse(now()))fail('WARD_REFUSED');
  return d;
 }
 const rows=principal_ref=>database.prepare(`SELECT * FROM xiio_service_credentials WHERE principal_ref=? ORDER BY generation`).all(principal_ref);
 function audit(at,action,principal_ref,generation,authority_ref,authorized_by_ref,detail){
  const last=database.prepare('SELECT digest FROM xiio_service_credential_audit ORDER BY seq DESC LIMIT 1').all();
  const prev=last.length?last[0].digest:GENESIS;
  const row={at,action,principal_ref,generation,authority_ref,authorized_by_ref,detail_json:JSON.stringify(detail??{})};
  const digest=auditDigest(prev,row);
  database.prepare(`INSERT INTO xiio_service_credential_audit(at,action,principal_ref,generation,authority_ref,authorized_by_ref,detail_json,prev_digest,digest)
   VALUES(?,?,?,?,?,?,?,?,?)`).run(at,action,principal_ref,generation??null,authority_ref??null,authorized_by_ref??null,row.detail_json,prev,digest);
  return digest;
 }
 function txn(fn){
  database.exec('BEGIN IMMEDIATE');
  try{const r=fn();database.exec('COMMIT');return r}catch(e){try{database.exec('ROLLBACK')}catch{}throw e}
 }
 function insert(p,generation,credential_ref,key,at,authority_ref){
  database.prepare(`INSERT INTO xiio_service_credentials(principal_ref,generation,credential_ref,tenant_ref,workspace_ref,environment,
   public_key_pem,fingerprint,state,issued_at,retired_at,retired_reason,authority_ref) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
   .run(p.principal_id,generation,credential_ref,p.tenant_id,p.workspace_id,p.environment,
    key.export({type:'spki',format:'pem'}),deviceKeyFingerprint(key),'ACTIVE',at,null,null,authority_ref);
 }
 function credentialRefFor(p,credential_ref){
  if(typeof credential_ref!=='string'||!CREDENTIAL_REF.test(credential_ref))fail('SERVICE_CREDENTIAL_REF_INVALID');
  if(!credential_ref.endsWith('/'+p.environment))fail('SERVICE_CREDENTIAL_ENVIRONMENT_MISMATCH');
  return credential_ref;
 }
 function fingerprintUnused(key){
  if(database.prepare('SELECT 1 FROM xiio_service_credentials WHERE fingerprint=?').all(deviceKeyFingerprint(key)).length)
   fail('SERVICE_KEY_REUSE_REFUSED');
 }
 /** Independent readback of the current generation, shaped as the first-writer admission's service_identity. */
 function readServiceIdentity(principal_id){
  if(!id(principal_id))fail('SERVICE_PRINCIPAL_REF_INVALID');
  const all=rows(principal_id);
  if(!all.length)fail('SERVICE_CREDENTIAL_NOT_ISSUED');
  const active=all.filter(r=>r.state==='ACTIVE');
  if(active.length>1)fail('SERVICE_CREDENTIAL_STATE_CORRUPT');
  const cur=active[0]??all[all.length-1];
  return Object.freeze({principal_id,principal_kind:'service',managed_by:'xiio.framework',
   credential_ref:cur.credential_ref,credential_generation:generationRef(cur.generation),credential_state:cur.state});
 }
 const receipt=(action,p,generation,authority_ref,digest)=>Object.freeze({schema:SERVICE_CREDENTIAL_SCHEMA,action,
  principal_id:p.principal_id,tenant_id:p.tenant_id,workspace_id:p.workspace_id,environment:p.environment,
  credential_generation:generation?generationRef(generation):null,ward_authorization_ref:authority_ref,audit_digest:digest,
  readback:readServiceIdentity(p.principal_id),secret_material_retained:false});

 return Object.freeze({
  async issue({principal_id,credential_ref,publicKeyPem,authorized_by_ref}={}){
   const key=publicKeyFrom(publicKeyPem);
   const p=await principal(principal_id);credentialRefFor(p,credential_ref);
   if(!id(authorized_by_ref))fail('ISSUE_AUTHORIZER_REQUIRED');
   if(authorized_by_ref===principal_id)fail('ISSUE_SELF_AUTHORIZATION_REFUSED');
   const d=await ward(SERVICE_CREDENTIAL_CAPABILITIES.ISSUE,p,authorized_by_ref);
   const at=now();
   const digest=txn(()=>{
    if(rows(principal_id).length)fail('SERVICE_CREDENTIAL_ALREADY_ISSUED');
    fingerprintUnused(key);
    insert(p,1,credential_ref,key,at,d.authorization_ref);
    return audit(at,'ISSUE',principal_id,1,d.authorization_ref,authorized_by_ref,{credential_ref,fingerprint:deviceKeyFingerprint(key)});
   });
   return receipt('ISSUE',p,1,d.authorization_ref,digest);
  },

  /** Message the CURRENT key must sign to hand over to the next key. */
  rotationStatement({principal_id,newPublicKeyPem}={}){
   const cur=readServiceIdentity(principal_id);
   if(cur.credential_state!=='ACTIVE')fail('SERVICE_CREDENTIAL_NOT_ACTIVE');
   return SERVICE_ROTATE_PREFIX+principal_id+'\n'+cur.credential_generation+'\n'+deviceKeyFingerprint(publicKeyFrom(newPublicKeyPem));
  },

  async rotate({principal_id,newPublicKeyPem,currentKeySignature,authorized_by_ref}={}){
   const key=publicKeyFrom(newPublicKeyPem);
   const p=await principal(principal_id);
   if(!id(authorized_by_ref))fail('ROTATE_AUTHORIZER_REQUIRED');
   const d=await ward(SERVICE_CREDENTIAL_CAPABILITIES.ROTATE,p,authorized_by_ref);
   const at=now();
   const {generation,digest}=txn(()=>{
    const all=rows(principal_id),cur=all.find(r=>r.state==='ACTIVE');
    if(!cur)fail('SERVICE_CREDENTIAL_NOT_ACTIVE');
    const statement=SERVICE_ROTATE_PREFIX+principal_id+'\n'+generationRef(cur.generation)+'\n'+deviceKeyFingerprint(key);
    let sig;try{sig=Buffer.from(String(currentKeySignature||''),'base64')}catch{sig=Buffer.alloc(0)}
    if(sig.length!==64||!verify(null,Buffer.from(statement),createPublicKey(cur.public_key_pem),sig))fail('ROTATION_POSSESSION_UNVERIFIED');
    fingerprintUnused(key);
    const next=all[all.length-1].generation+1;
    database.prepare(`UPDATE xiio_service_credentials SET state='ROTATED',retired_at=?,retired_reason='ROTATED' WHERE principal_ref=? AND generation=? AND state='ACTIVE'`)
     .run(at,principal_id,cur.generation);
    insert(p,next,cur.credential_ref,key,at,d.authorization_ref);
    // Outstanding challenges were issued for the old key; none survive rotation.
    database.prepare('UPDATE xiio_service_auth_challenges SET consumed_at=? WHERE principal_ref=? AND consumed_at IS NULL').run(at,principal_id);
    return {generation:next,digest:audit(at,'ROTATE',principal_id,next,d.authorization_ref,authorized_by_ref,
     {from_generation:cur.generation,fingerprint:deviceKeyFingerprint(key)})};
   });
   return receipt('ROTATE',p,generation,d.authorization_ref,digest);
  },

  async revoke({principal_id,authorized_by_ref,reason}={}){
   const p=await principal(principal_id);
   if(!id(authorized_by_ref))fail('REVOKE_AUTHORIZER_REQUIRED');
   if(typeof reason!=='string'||!/^[A-Z][A-Z0-9_]{2,63}$/.test(reason))fail('REVOKE_REASON_REQUIRED');
   const d=await ward(SERVICE_CREDENTIAL_CAPABILITIES.REVOKE,p,authorized_by_ref);
   const at=now();
   const digest=txn(()=>{
    const changed=database.prepare(`UPDATE xiio_service_credentials SET state='REVOKED',retired_at=COALESCE(retired_at,?),retired_reason=? WHERE principal_ref=? AND state!='REVOKED'`)
     .run(at,reason,principal_id);
    if(changed.changes<1)fail('SERVICE_CREDENTIAL_NOTHING_TO_REVOKE');
    database.prepare('UPDATE xiio_service_auth_challenges SET consumed_at=? WHERE principal_ref=? AND consumed_at IS NULL').run(at,principal_id);
    return audit(at,'REVOKE',principal_id,null,d.authorization_ref,authorized_by_ref,{reason});
   });
   return receipt('REVOKE',p,null,d.authorization_ref,digest);
  },

  async recover({principal_id,newPublicKeyPem,authorized_by_ref,recovery_procedure_ref}={}){
   const key=publicKeyFrom(newPublicKeyPem);
   const p=await principal(principal_id);
   if(!id(authorized_by_ref))fail('RECOVERY_AUTHORIZER_REQUIRED');
   if(authorized_by_ref===principal_id)fail('RECOVERY_SELF_AUTHORIZATION_REFUSED');
   if(!id(recovery_procedure_ref))fail('RECOVERY_PROCEDURE_REQUIRED');
   const d=await ward(SERVICE_CREDENTIAL_CAPABILITIES.RECOVER,p,authorized_by_ref);
   const at=now();
   const {generation,digest}=txn(()=>{
    const all=rows(principal_id);
    if(!all.length)fail('SERVICE_CREDENTIAL_NOT_ISSUED');
    fingerprintUnused(key);
    database.prepare(`UPDATE xiio_service_credentials SET state='REVOKED',retired_at=COALESCE(retired_at,?),retired_reason='RECOVERY' WHERE principal_ref=? AND state!='REVOKED'`)
     .run(at,principal_id);
    database.prepare('UPDATE xiio_service_auth_challenges SET consumed_at=? WHERE principal_ref=? AND consumed_at IS NULL').run(at,principal_id);
    const next=all[all.length-1].generation+1;
    insert(p,next,all[0].credential_ref,key,at,d.authorization_ref);
    return {generation:next,digest:audit(at,'RECOVER',principal_id,next,d.authorization_ref,authorized_by_ref,
     {recovery_procedure_ref,fingerprint:deviceKeyFingerprint(key),revoked_generations:all.map(r=>r.generation)})};
   });
   return receipt('RECOVER',p,generation,d.authorization_ref,digest);
  },

  readServiceIdentity,

  issueAuthenticationChallenge(principal_id){
   const cur=readServiceIdentity(principal_id);
   if(cur.credential_state!=='ACTIVE')fail('SERVICE_CREDENTIAL_NOT_ACTIVE');
   const at=now(),challenge='xiio-svc-auth:'+Buffer.from(randomBytesFn(24)).toString('hex');
   if(!CHALLENGE.test(challenge))fail('SERVICE_CHALLENGE_GENERATION_INVALID');
   const expires_at=new Date(Date.parse(at)+challengeTtlMs).toISOString();
   database.prepare('INSERT INTO xiio_service_auth_challenges(challenge,principal_ref,issued_at,expires_at) VALUES(?,?,?,?)').run(challenge,principal_id,at,expires_at);
   return Object.freeze({challenge,expires_at,statement:SERVICE_AUTH_PREFIX+principal_id+'\n'+challenge,
    credential_ref:cur.credential_ref,credential_generation:cur.credential_generation});
  },

  /** Service possession proof -> the admission's `authentication` block. Grants nothing. */
  async authenticate({principal_id,challenge,signature}={}){
   const p=await principal(principal_id);
   if(typeof challenge!=='string'||!CHALLENGE.test(challenge))fail('SERVICE_CHALLENGE_INVALID');
   const at=now();
   return txn(()=>{
    const ch=database.prepare('SELECT * FROM xiio_service_auth_challenges WHERE challenge=?').all(challenge)[0];
    if(!ch||ch.principal_ref!==principal_id)fail('SERVICE_CHALLENGE_UNKNOWN');
    if(ch.consumed_at!==null)fail('SERVICE_CHALLENGE_REPLAYED');
    if(Date.parse(ch.expires_at)<=Date.parse(at))fail('SERVICE_CHALLENGE_EXPIRED');
    const cur=rows(principal_id).find(r=>r.state==='ACTIVE');
    if(!cur)fail('SERVICE_CREDENTIAL_NOT_ACTIVE');
    let sig;try{sig=Buffer.from(String(signature||''),'base64')}catch{sig=Buffer.alloc(0)}
    if(sig.length!==64||!verify(null,Buffer.from(SERVICE_AUTH_PREFIX+principal_id+'\n'+challenge),createPublicKey(cur.public_key_pem),sig))
     fail('SERVICE_POSSESSION_UNVERIFIED');
    const used=database.prepare('UPDATE xiio_service_auth_challenges SET consumed_at=? WHERE challenge=? AND consumed_at IS NULL').run(at,challenge);
    if(used.changes!==1)fail('SERVICE_CHALLENGE_REPLAYED');
    const evidence_ref='service-possession:'+sha(challenge+'\n'+principal_id+'\n'+cur.fingerprint);
    audit(at,'AUTHENTICATE',principal_id,cur.generation,null,null,{evidence_ref,environment:p.environment});
    return Object.freeze({state:'VERIFIED',principal_id,credential_generation:generationRef(cur.generation),evidence_ref,
     expires_at:new Date(Date.parse(at)+authenticationTtlMs).toISOString(),via_user_sign_in:false});
   });
  },

  readAudit(principal_id){
   const q=principal_id===undefined?database.prepare('SELECT * FROM xiio_service_credential_audit ORDER BY seq').all()
    :database.prepare('SELECT * FROM xiio_service_credential_audit WHERE principal_ref=? ORDER BY seq').all(principal_id);
   return q.map(r=>Object.freeze({...r}));
  },

  /** Recomputes the whole chain; any edit, deletion or reorder breaks it. */
  verifyAuditChain(){
   let prev=GENESIS,n=0;
   for(const r of database.prepare('SELECT * FROM xiio_service_credential_audit ORDER BY seq').all()){
    if(r.prev_digest!==prev||auditDigest(prev,r)!==r.digest)return Object.freeze({intact:false,broken_at_seq:r.seq});
    prev=r.digest;n++;
   }
   return Object.freeze({intact:true,entries:n,head:prev});
  },
 });
}
