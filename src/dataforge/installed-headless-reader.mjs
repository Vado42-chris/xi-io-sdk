/**
 * Import only Installer-verified Framework dependency exports.
 * Framework owns the first-party headless session and fresh effect-time Ward check.
 */
import {importVerifiedInstallerDependencyModule} from '../install/installer-dependency-binding-client.mjs';
import {FRAMEWORK_READER_SCHEMA} from './authorized-record-read-client.mjs';
const DEPENDENCY_ID='xiio-framework-headless-dataforge-reader';
const OWNER_REPO='Vado42-chris/xi-io.net';
const EXPORT_NAME='XIIO_HEADLESS_DATAFORGE_READER_MODULE';
function refuse(code){const e=new Error(code);e.code=code;throw e;}
export async function openInstalledAuthorizedHeadlessReader(env=process.env){
  const receipt=env.XIIO_HEADLESS_DATAFORGE_BINDING_RECEIPT;
  const generation=env.XIIO_HEADLESS_DATAFORGE_GENERATION;
  if(typeof receipt!=='string'||!receipt.startsWith('/')||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(String(generation||'')))
    refuse('HEADLESS_SESSION_BINDING_UNBOUND');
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
