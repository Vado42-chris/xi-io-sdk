/**
 * Non-authorizing projection of a first-party admitted DataForge read.
 * No CLI-supplied tokens, tenant, session, Ward grant, endpoint or provider paths.
 */
export const HEADLESS_RECORD_READ_SCHEMA='xiio.sdk.dataforge-headless-read/v1';
export const FRAMEWORK_READER_SCHEMA='xiio.framework.headless-dataforge-reader/v1';
const REF=/^[A-Za-z0-9][A-Za-z0-9._:@/+-]{0,255}$/;
const HASH=/^sha256:[a-f0-9]{64}$/;
function refuse(code){const error=new Error(code);error.code=code;throw error;}
function validRef(v,p){return typeof v==='string'&&REF.test(v)&&v.startsWith(p)&&v.length>p.length;}

export function assertStructuredRecordSelection({matterRef,recordRef}={}){
  if(!validRef(matterRef,'matter:')||!validRef(recordRef,'ws:'))
    refuse('STRUCTURED_RECORD_EXACT_TARGET_REQUIRED');
  return Object.freeze({matterRef,recordRef});
}

export async function reopenAuthorizedHeadlessStructuredRecord({matterRef,recordRef,reader}={}){
  assertStructuredRecordSelection({matterRef,recordRef});
  if(!reader||typeof reader!=='object'||reader.schema!==FRAMEWORK_READER_SCHEMA||
      typeof reader.reopenSelected!=='function') refuse('HEADLESS_SESSION_BINDING_UNBOUND');
  let received;
  try {
    received=await reader.reopenSelected(Object.freeze({
      schema:'xiio.sdk.dataforge-headless-read-request/v1',
      operation:'STRUCTURED_RECORD_READ',matterRef,recordRef,requireFreshSession:true,
    }));
  } catch(error) {
    const code=String(error?.code||error?.message||'').trim();
    refuse(/^[A-Z][A-Z0-9_]{4,100}$/.test(code)?code:'HEADLESS_RECORD_READ_REFUSED');
  }
  if(!received||typeof received!=='object'||Array.isArray(received)||
    received.ok!==true||received.schema!=='xiio.sam_law.binder-fact-receiving/v1'||
    received.state!=='FRESH_OWNER_RECORD_MATCHED'||
    received.matterRef!==matterRef||received.recordRef!==recordRef||
    !validRef(received.versionRef,'version:')||
    !validRef(received.recordGeneration,'generation:')||
    !validRef(received.sourceLineageRef,'lineage:')||
    !validRef(received.readContextRef,'')||!HASH.test(received.payloadDigest)||
    received.authority_granted!==false||received.provider_effect!==false||
    received.writes!==0) refuse('HEADLESS_RECORD_READBACK_MISMATCH');
  // Ref count is not original-byte custody. Never put payload or session secrets in CLI output.
  return Object.freeze({
    schema:HEADLESS_RECORD_READ_SCHEMA,
    state:'READBACK_OBSERVED_NOT_GATE_QUALIFIED',
    matterRef,recordRef,versionRef:received.versionRef,
    recordGeneration:received.recordGeneration,
    sourceLineageRef:received.sourceLineageRef,
    payloadDigest:received.payloadDigest,readContextRef:received.readContextRef,
    binsRefsCount:Array.isArray(received.binsRefs)?received.binsRefs.length:0,
    bins_custody_qualified:false,fresh_session_qualified:false,
    account_isolation_qualified:false,authority_granted:false,provider_effect:false,writes:0,
  });
}
