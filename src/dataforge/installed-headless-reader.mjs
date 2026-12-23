/**
 * Import only Installer-verified Framework dependency exports.
 * Framework owns the first-party headless session and fresh effect-time Ward check.
 */
import {importVerifiedInstallerDependencyModule} from '../install/installer-dependency-binding-client.mjs';
import path from 'node:path';
import {FRAMEWORK_READER_SCHEMA,assertStructuredRecordSelection,reopenAuthorizedHeadlessStructuredRecord} from './authorized-record-read-client.mjs';
const DEPENDENCY_ID='xiio-framework-headless-dataforge-reader';
const OWNER_REPO='Vado42-chris/xi-io.net';
const EXPORT_NAME='XIIO_HEADLESS_DATAFORGE_READER_MODULE';
function refuse(code){const e=new Error(code);e.code=code;throw e;}
// This only parses the owner's installed binding coordinates. It does not
// certify custody, presence, platform availability, or session authority.
export function resolveHeadlessReaderBinding(env,platform=process.platform){
  const receipt=env.XIIO_HEADLESS_DATAFORGE_BINDING_RECEIPT;
  const generation=env.XIIO_HEADLESS_DATAFORGE_GENERATION;
  const paths=platform==='win32'?path.win32:path.posix;
  if(typeof receipt!=='string'||receipt!==receipt.trim()||/[\r\n\0]/.test(receipt)||
    !paths.isAbsolute(receipt)||paths.normalize(receipt)!==receipt||
    receipt.endsWith(paths.sep)||
    (platform==='win32'&&(!/^[A-Za-z]:\\/.test(receipt)||receipt.slice(2).includes(':')||
      receipt.slice(3).split('\\').some(part=>/[. ]$/.test(part)||
        /[<>"|?*\x00-\x1f]/.test(part)||
        /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(part))))||
    typeof generation!=='string'||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(generation))
    refuse('HEADLESS_SESSION_BINDING_UNBOUND');
  return Object.freeze({receipt,generation});
}
export async function openInstalledAuthorizedHeadlessReader(env=process.env){
  const {receipt,generation}=resolveHeadlessReaderBinding(env);
  // The generic importer uses ambient Installer selection, not native Windows owner custody.
  if(process.platform==='win32')refuse('HEADLESS_SESSION_NATIVE_INSTALLER_REQUIRED');
  const loaded=await importVerifiedInstallerDependencyModule({
    binding_receipt_path:receipt,
    expected_dependency_id:DEPENDENCY_ID,
    expected_owner_repo:OWNER_REPO,
    expected_generation:generation,
    export_name:EXPORT_NAME,
  });
  if(typeof loaded.module?.createAuthorizedHeadlessStructuredRecordReader!=='function')
    refuse('HEADLESS_SESSION_PRODUCER_EXPORT_MISSING');
  // Never pass browser cookie, session handle, provider credentials or Ward decision.
  const reader=await loaded.module.createAuthorizedHeadlessStructuredRecordReader();
  if(!reader||reader.schema!==FRAMEWORK_READER_SCHEMA||
      typeof reader.reopenSelected!=='function')
    refuse('HEADLESS_SESSION_PRODUCER_INVALID');
  return reader;
}

// Both CLI parsing and API-level read validation use the same exact selector.
// Reject duplicates instead of silently selecting the final occurrence.
export function parseDataForgeReopenArgs(argv){
  if(!Array.isArray(argv)||argv[0]!=='dataforge'||argv[1]!=='reopen')
    refuse('STRUCTURED_RECORD_EXACT_TARGET_REQUIRED');
  const flags=new Map();
  const accepted=['matter','record','version-ref','record-generation','source-lineage-ref','payload-digest'];
  for(let i=2;i<argv.length;i++){
    const raw=argv[i];
    if(typeof raw!=='string'||!raw.startsWith('--'))refuse('STRUCTURED_RECORD_EXACT_TARGET_REQUIRED');
    const eq=raw.indexOf('=');
    const key=raw.slice(2,eq<0?undefined:eq);
    const value=eq<0?argv[++i]:raw.slice(eq+1);
    if(!accepted.includes(key)||flags.has(key)||typeof value!=='string'||value.startsWith('--'))
      refuse('STRUCTURED_RECORD_EXACT_TARGET_REQUIRED');
    flags.set(key,value);
  }
  return assertStructuredRecordSelection({
    matterRef:flags.get('matter'),recordRef:flags.get('record'),
    versionRef:flags.get('version-ref'),recordGeneration:flags.get('record-generation'),
    sourceLineageRef:flags.get('source-lineage-ref'),payloadDigest:flags.get('payload-digest'),
  });
}

export async function runDataForgeReopen(argv,{openReader=openInstalledAuthorizedHeadlessReader}={}){
  try{
    const selection=parseDataForgeReopenArgs(argv);
    const reader=await openReader();
    const read=await reopenAuthorizedHeadlessStructuredRecord({...selection,reader});
    // Record observation is useful but not a cross-client isolation or custody proof.
    return {...read,state:'PARTIAL',first_red:'CROSS_CLIENT_FRESH_SESSION_ISOLATION_UNQUALIFIED'};
  }catch(error){
    const code=String(error?.code||error?.message||'').trim();
    return {schema:'xiio.cli.dataforge-reopen/v1',state:'BLOCKED',
      first_red:/^[A-Z][A-Z0-9_]{4,100}$/.test(code)?code:'HEADLESS_RECORD_READ_REFUSED',
      authority_granted:false,provider_effect:false,writes:0};
  }
}
