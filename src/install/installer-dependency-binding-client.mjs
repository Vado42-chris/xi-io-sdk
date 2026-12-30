import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import {createHash} from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const INSTALLER_DEPENDENCY_BINDING_CLIENT_SCHEMA='xiio.sdk.installer-dependency-binding-client/v1';
export const INSTALLER_RUNTIME_ACTIVATION_CLIENT_SCHEMA='xiio.sdk.installer-runtime-activation-client/v1';
const REF=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const REPO=/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GENERATION=/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const UNIT=/^[A-Za-z0-9_.@-]+\.service$/;
const GENERATION_FIELD=/^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const MAX_OUTPUT_BYTES=256*1024;

function fail(code){
  const error=new TypeError(code);
  error.code=code;
  throw error;
}
function text(value,code,max=512){
  if(typeof value!=='string'||!value.trim()||value!==value.trim()||value.length>max||/[\r\n\0]/.test(value))fail(code);
  return value;
}
function object(value,code){
  if(!value||typeof value!=='object'||Array.isArray(value))fail(code);
  const descriptors=Object.getOwnPropertyDescriptors(value);
  for(const key of Reflect.ownKeys(descriptors)){
    if(typeof key!=='string'||!Object.hasOwn(descriptors[key],'value'))fail(code);
  }
  return value;
}

async function runInstallerReadOnly(args,{timeout_ms,prefix}){
  const selectedPrefix=text(prefix,'INSTALLER_VERIFIER_PREFIX_REQUIRED',96);
  return await new Promise((resolve,reject)=>{
    const child=spawn('xi-io-installer',args,{shell:false,stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='',bytes=0,settled=false;
    const finish=(error,value)=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      if(error)reject(error);else resolve(value);
    };
    const consume=(chunk,kind)=>{
      bytes+=chunk.length;
      if(bytes>MAX_OUTPUT_BYTES){
        child.kill('SIGKILL');
        finish(Object.assign(new Error(selectedPrefix+'_OUTPUT_TOO_LARGE'),{code:selectedPrefix+'_OUTPUT_TOO_LARGE'}));
        return;
      }
      if(kind==='stdout')stdout+=chunk.toString('utf8');else stderr+=chunk.toString('utf8');
    };
    child.stdout.on('data',chunk=>consume(chunk,'stdout'));
    child.stderr.on('data',chunk=>consume(chunk,'stderr'));
    child.once('error',()=>finish(Object.assign(
      new Error(selectedPrefix+'_VERIFIER_UNAVAILABLE'),
      {code:selectedPrefix+'_VERIFIER_UNAVAILABLE'},
    )));
    child.once('close',code=>{
      if(code!==0){
        const error=new Error(selectedPrefix+'_VERIFICATION_REFUSED');
        error.code=selectedPrefix+'_VERIFICATION_REFUSED';
        error.exit_code=code;
        error.stderr=stderr.slice(0,4096);
        return finish(error);
      }
      finish(null,{stdout,stderr});
    });
    const timer=setTimeout(()=>{
      child.kill('SIGKILL');
      finish(Object.assign(
        new Error(selectedPrefix+'_VERIFICATION_TIMEOUT'),
        {code:selectedPrefix+'_VERIFICATION_TIMEOUT'},
      ));
    },timeout_ms);
  });
}
function stableProjection(value,{dependencyId,ownerRepo,generation,windowsFixture=false}){
  const row=object(value,'INSTALLER_DEPENDENCY_RESULT_INVALID');
  if(row.schema!=='xiio.installer-dependency-binding-receipt/v1'||
     row.state!=='VERIFIED'||row.custody_verified!==true||
     row.dependency_id!==dependencyId||row.owner_repo!==ownerRepo||
     row.accepted_generation!==generation||
     row.provider_effect!==false||row.effect_authority!==false){
    fail('INSTALLER_DEPENDENCY_RESULT_UNVERIFIED');
  }
  if(typeof row.binding_sha256!=='string'||!/^[0-9a-f]{64}$/.test(row.binding_sha256))fail('INSTALLER_DEPENDENCY_BINDING_DIGEST_INVALID');
  const fields=object(row.fields,'INSTALLER_DEPENDENCY_FIELDS_INVALID');
  const exports=object(row.runtime_exports,'INSTALLER_DEPENDENCY_EXPORTS_INVALID');
  const fieldKeys=Object.keys(fields).sort(),exportKeys=Object.keys(exports).sort();
  if(!fieldKeys.length||fieldKeys.join('\0')!==exportKeys.join('\0'))fail('INSTALLER_DEPENDENCY_EXPORT_FIELDS_MISMATCH');
  const outFields={};
  const outExports={};
  for(const name of fieldKeys){
    if(!REF.test(name))fail('INSTALLER_DEPENDENCY_EXPORT_NAME_INVALID');
    const target=text(fields[name],'INSTALLER_DEPENDENCY_EXPORT_PATH_INVALID',4096);
    if(!path.isAbsolute(target))fail('INSTALLER_DEPENDENCY_EXPORT_PATH_INVALID');
    const spec=object(exports[name],'INSTALLER_DEPENDENCY_EXPORT_METADATA_INVALID');
    if(typeof spec.sha256!=='string'||!/^[0-9a-f]{64}$/.test(spec.sha256)||
       typeof spec.mode!=='string'||!(windowsFixture?(spec.mode==='content'&&spec.mode_semantics==='WINDOWS_CONTENT_ONLY'):/^0[0-7]{3}$/.test(spec.mode))||
       typeof spec.destination_scope!=='string'||typeof spec.destination!=='string'){
      fail('INSTALLER_DEPENDENCY_EXPORT_METADATA_INVALID');
    }
    outFields[name]=target;
    outExports[name]=Object.freeze({
      destination_scope:spec.destination_scope,
      destination:spec.destination,
      sha256:spec.sha256,
      mode:spec.mode,
      ...(windowsFixture?{mode_semantics:spec.mode_semantics}:{}),
    });
  }
  return Object.freeze({
    schema:INSTALLER_DEPENDENCY_BINDING_CLIENT_SCHEMA,
    state:'VERIFIED',
    dependency_id:dependencyId,
    owner_repo:ownerRepo,
    accepted_generation:generation,
    binding_receipt_path:text(row.binding_receipt_path,'INSTALLER_DEPENDENCY_RECEIPT_PATH_INVALID',4096),
    binding_sha256:row.binding_sha256,
    fields:Object.freeze(outFields),
    runtime_exports:Object.freeze(outExports),
    custody_verified:true,
    authority_granted:false,
    provider_effect:false,
    effect_authority:false,
  });
}

export async function readVerifiedInstallerDependencyBinding({
  binding_receipt_path,
  expected_dependency_id,
  expected_owner_repo,
  expected_generation,
  timeout_ms=15000,
}={}){
  const receipt=text(binding_receipt_path,'INSTALLER_DEPENDENCY_RECEIPT_PATH_REQUIRED',4096);
  if(!path.isAbsolute(receipt))fail('INSTALLER_DEPENDENCY_RECEIPT_PATH_NOT_ABSOLUTE');
  const dependencyId=text(expected_dependency_id,'INSTALLER_DEPENDENCY_ID_REQUIRED',128);
  if(!REF.test(dependencyId))fail('INSTALLER_DEPENDENCY_ID_INVALID');
  const ownerRepo=text(expected_owner_repo,'INSTALLER_DEPENDENCY_OWNER_REQUIRED',256);
  if(!REPO.test(ownerRepo))fail('INSTALLER_DEPENDENCY_OWNER_INVALID');
  const generation=text(expected_generation,'INSTALLER_DEPENDENCY_GENERATION_REQUIRED',64);
  if(!GENERATION.test(generation))fail('INSTALLER_DEPENDENCY_GENERATION_INVALID');
  if(!Number.isSafeInteger(timeout_ms)||timeout_ms<1000||timeout_ms>60000)fail('INSTALLER_DEPENDENCY_TIMEOUT_INVALID');

  const args=[
    'verify-dependency-binding',
    receipt,
    dependencyId,
    ownerRepo,
    generation,
  ];
  const result=await runInstallerReadOnly(args,{
    timeout_ms,
    prefix:'INSTALLER_DEPENDENCY',
  });

  let parsed;
  try{parsed=JSON.parse(result.stdout)}
  catch{fail('INSTALLER_DEPENDENCY_VERIFIER_JSON_INVALID')}
  return stableProjection(parsed,{dependencyId,ownerRepo,generation});
}

function loopbackHealthUrl(value){
  const selected=text(value,'INSTALLER_RUNTIME_ACTIVATION_HEALTH_URL_INVALID',1024);
  let url;
  try{url=new URL(selected)}
  catch{fail('INSTALLER_RUNTIME_ACTIVATION_HEALTH_URL_INVALID')}
  if((url.protocol!=='http:'&&url.protocol!=='https:')||
     url.hostname!=='127.0.0.1'||!url.port||url.username||url.password){
    fail('INSTALLER_RUNTIME_ACTIVATION_HEALTH_URL_INVALID');
  }
  return url.href;
}
function stableRuntimeActivationProjection(value,{profileId,productId,generation}){
  const row=object(value,'INSTALLER_RUNTIME_ACTIVATION_RESULT_INVALID');
  if(row.schema!=='xiio.installer-runtime-activation-verification/v1'||
     row.state!=='VERIFIED'||row.custody_verified!==true||
     row.profile_id!==profileId||row.product_id!==productId||
     row.profile_generation!==generation||
     row.provider_effect!==false||row.effect_authority!==false){
    fail('INSTALLER_RUNTIME_ACTIVATION_RESULT_UNVERIFIED');
  }
  const receiptPath=text(
    row.activation_receipt_path,
    'INSTALLER_RUNTIME_ACTIVATION_RECEIPT_PATH_INVALID',
    4096,
  );
  if(!path.isAbsolute(receiptPath))fail('INSTALLER_RUNTIME_ACTIVATION_RECEIPT_PATH_INVALID');
  if(typeof row.activation_receipt_sha256!=='string'||
     !/^[0-9a-f]{64}$/.test(row.activation_receipt_sha256)){
    fail('INSTALLER_RUNTIME_ACTIVATION_RECEIPT_DIGEST_INVALID');
  }
  if(!Array.isArray(row.services))fail('INSTALLER_RUNTIME_ACTIVATION_SERVICES_INVALID');
  const seenServices=new Set(),seenUnits=new Set(),services=[];
  for(const raw of row.services){
    const service=object(raw,'INSTALLER_RUNTIME_ACTIVATION_SERVICE_INVALID');
    const serviceId=text(service.service_id,'INSTALLER_RUNTIME_ACTIVATION_SERVICE_ID_INVALID',192);
    if(seenServices.has(serviceId))fail('INSTALLER_RUNTIME_ACTIVATION_SERVICE_ID_INVALID');
    seenServices.add(serviceId);
    const unit=text(service.unit,'INSTALLER_RUNTIME_ACTIVATION_SERVICE_UNIT_INVALID',256);
    if(!UNIT.test(unit)||seenUnits.has(unit))fail('INSTALLER_RUNTIME_ACTIVATION_SERVICE_UNIT_INVALID');
    seenUnits.add(unit);
    const healthUrl=loopbackHealthUrl(service.health_url);
    const componentGeneration=text(
      service.declared_component_generation,
      'INSTALLER_RUNTIME_ACTIVATION_COMPONENT_GENERATION_INVALID',
      192,
    );
    if(service.profile_generation!==generation||service.active!==true){
      fail('INSTALLER_RUNTIME_ACTIVATION_SERVICE_NOT_CURRENT');
    }
    const readback=object(
      service.generation_readback,
      'INSTALLER_RUNTIME_ACTIVATION_GENERATION_READBACK_INVALID',
    );
    const generationField=text(
      readback.generation_field,
      'INSTALLER_RUNTIME_ACTIVATION_GENERATION_FIELD_INVALID',
      128,
    );
    if(readback.schema!=='xiio.installer-running-generation-readback/v1'||
       readback.state!=='CURRENT'||!GENERATION_FIELD.test(generationField)||
       readback.declared_generation!==componentGeneration||
       readback.running_generation!==componentGeneration||
       readback.provider_effect!==false||readback.effect_authority!==false){
      fail('INSTALLER_RUNTIME_ACTIVATION_GENERATION_READBACK_INVALID');
    }
    services.push(Object.freeze({
      service_id:serviceId,
      unit,
      health_url:healthUrl,
      profile_generation:generation,
      declared_component_generation:componentGeneration,
      generation_readback:Object.freeze({
        schema:'xiio.installer-running-generation-readback/v1',
        state:'CURRENT',
        declared_generation:componentGeneration,
        running_generation:componentGeneration,
        generation_field:generationField,
        provider_effect:false,
        effect_authority:false,
      }),
      health_schema:service.health_schema==null?null:
        text(service.health_schema,'INSTALLER_RUNTIME_ACTIVATION_HEALTH_SCHEMA_INVALID',192),
      active:true,
    }));
  }
  return Object.freeze({
    schema:INSTALLER_RUNTIME_ACTIVATION_CLIENT_SCHEMA,
    state:'VERIFIED',
    profile_id:profileId,
    profile_generation:generation,
    product_id:productId,
    activation_receipt_path:receiptPath,
    activation_receipt_sha256:row.activation_receipt_sha256,
    services:Object.freeze(services),
    custody_verified:true,
    authority_granted:false,
    provider_effect:false,
    effect_authority:false,
  });
}

export async function readVerifiedInstallerRuntimeActivation({
  activation_receipt_path,
  expected_profile_id,
  expected_product_id,
  expected_profile_generation,
  timeout_ms=15000,
}={}){
  const receipt=text(
    activation_receipt_path,
    'INSTALLER_RUNTIME_ACTIVATION_RECEIPT_PATH_REQUIRED',
    4096,
  );
  if(!path.isAbsolute(receipt))fail('INSTALLER_RUNTIME_ACTIVATION_RECEIPT_PATH_NOT_ABSOLUTE');
  const profileId=text(expected_profile_id,'INSTALLER_RUNTIME_ACTIVATION_PROFILE_ID_REQUIRED',192);
  const productId=text(expected_product_id,'INSTALLER_RUNTIME_ACTIVATION_PRODUCT_ID_REQUIRED',192);
  const generation=text(
    expected_profile_generation,
    'INSTALLER_RUNTIME_ACTIVATION_PROFILE_GENERATION_REQUIRED',
    192,
  );
  if(!Number.isSafeInteger(timeout_ms)||timeout_ms<1000||timeout_ms>60000){
    fail('INSTALLER_RUNTIME_ACTIVATION_TIMEOUT_INVALID');
  }
  const args=[
    'verify-runtime-activation',
    receipt,
    profileId,
    productId,
    generation,
  ];
  const result=await runInstallerReadOnly(args,{
    timeout_ms,
    prefix:'INSTALLER_RUNTIME_ACTIVATION',
  });
  let parsed;
  try{parsed=JSON.parse(result.stdout)}
  catch{fail('INSTALLER_RUNTIME_ACTIVATION_VERIFIER_JSON_INVALID')}
  return stableRuntimeActivationProjection(parsed,{profileId,productId,generation});
}

function sameExport(left,right,name){
  return left?.fields?.[name]===right?.fields?.[name]
    && left?.runtime_exports?.[name]?.sha256===right?.runtime_exports?.[name]?.sha256
    && left?.runtime_exports?.[name]?.mode===right?.runtime_exports?.[name]?.mode
    && left?.runtime_exports?.[name]?.destination_scope===right?.runtime_exports?.[name]?.destination_scope
    && left?.runtime_exports?.[name]?.destination===right?.runtime_exports?.[name]?.destination;
}

export async function importVerifiedInstallerDependencyModule({
  binding_receipt_path,
  expected_dependency_id,
  expected_owner_repo,
  expected_generation,
  export_name,
  timeout_ms=15000,
}={}){
  const name=text(export_name,'INSTALLER_DEPENDENCY_EXPORT_NAME_REQUIRED',128);
  if(!REF.test(name))fail('INSTALLER_DEPENDENCY_EXPORT_NAME_INVALID');
  const input={binding_receipt_path,expected_dependency_id,expected_owner_repo,expected_generation,timeout_ms};
  const before=await readVerifiedInstallerDependencyBinding(input);
  const modulePath=before.fields[name];
  const metadata=before.runtime_exports[name];
  if(typeof modulePath!=='string'||!metadata)fail('INSTALLER_DEPENDENCY_EXPORT_UNBOUND');
  let loaded;
  try{
    loaded=await import(`${pathToFileURL(modulePath).href}?sha256=${metadata.sha256}`);
  }catch{
    fail('INSTALLER_DEPENDENCY_MODULE_IMPORT_FAILED');
  }
  const after=await readVerifiedInstallerDependencyBinding(input);
  if(before.dependency_id!==after.dependency_id||
     before.owner_repo!==after.owner_repo||
     before.accepted_generation!==after.accepted_generation||
     before.binding_receipt_path!==after.binding_receipt_path||
     before.binding_sha256!==after.binding_sha256||
     !sameExport(before,after,name)){
    fail('INSTALLER_DEPENDENCY_MODULE_CHANGED_DURING_IMPORT');
  }
  return Object.freeze({
    schema:'xiio.sdk.installer-dependency-module-import/v1',
    state:'VERIFIED',
    dependency_id:after.dependency_id,
    owner_repo:after.owner_repo,
    accepted_generation:after.accepted_generation,
    export_name:name,
    module_path:after.fields[name],
    module_sha256:after.runtime_exports[name].sha256,
    module:loaded,
    custody_verified:true,
    authority_granted:false,
    provider_effect:false,
    effect_authority:false,
  });
}
// A packaged local-agent must join the existing native Installer binding; a
// version string, selector alone, or ambient Git parent is not source identity.
const SDK_LOCAL_AGENT_DEPENDENCY='xiio-local-agent';
const SDK_LOCAL_AGENT_OWNER='Vado42-chris/xi-io-sdk';
function sdkGenerationRef(value){return typeof value==='string'&&/^[a-f0-9]{40}$/.test(value)}
function privateRegular(file,{executable=false}={}){
  const st=fs.lstatSync(file);
  if(!st.isFile()||st.isSymbolicLink()||fs.realpathSync(file)!==file||
     (typeof process.getuid==='function'&&st.uid!==process.getuid()&&(!executable||st.uid!==0))||
     (executable?((st.mode&0o022)!==0||(st.mode&0o100)===0):((st.mode&0o077)!==0)))
    fail('SDK_LOCAL_AGENT_PRIVATE_CUSTODY_INVALID');
  return st;
}

// Windows qualification uses a bounded, exact source fixture only. This is not
// Windows package-owner admission. The native verifier itself checks held NTFS
// receipt identities and ACLs; Node must not infer ACLs from POSIX mode bits.
function windowsFixtureRegular(file){
 const st=fs.lstatSync(file);
 if(!st.isFile()||st.isSymbolicLink()||fs.realpathSync(file)!==file)fail('SDK_LOCAL_AGENT_PRIVATE_CUSTODY_INVALID');
 return st;
}
function windowsFixtureContext(home,env){
 if(process.platform!=='win32'||env.XIIO_TEST_ONLY_NATIVE_RECEIVER!=='1')fail('SDK_LOCAL_AGENT_NATIVE_PLATFORM_UNQUALIFIED');
 const root=env.XIIO_TEST_FIXTURE_ROOT;
 if(typeof root!=='string'||!path.isAbsolute(root)||fs.realpathSync(root)!==root||
    !/^xiio-sdk-native-receiving-win-[a-f0-9]+$/.test(path.basename(root))||home!==path.join(root,'home')||
    env.LOCALAPPDATA!==path.join(home,'.local','share')||env.XDG_DATA_HOME!==env.LOCALAPPDATA||
    env.APPDATA!==path.join(root,'config')||env.XDG_STATE_HOME!==path.join(home,'.local','state')||
    env.XIIO_TEST_INSTALLER_PYTHONPATH!==path.join(root,'installer-source')||env.PYTHONPATH!==env.XIIO_TEST_INSTALLER_PYTHONPATH)
   fail('SDK_LOCAL_AGENT_TEST_INSTALLER_SCOPE_INVALID');
 return {root,dataRoot:env.LOCALAPPDATA,source:env.XIIO_TEST_INSTALLER_PYTHONPATH};
}
function windowsFixtureInstaller(file,home,env){
 const {source}=windowsFixtureContext(home,env);
 if(path.basename(file).toLowerCase()!=='python.exe')fail('SDK_LOCAL_AGENT_TEST_INSTALLER_ENTRYPOINT_INVALID');
 const st=windowsFixtureRegular(file);
 if(st.size<=0||st.size>64*1024*1024)fail('SDK_LOCAL_AGENT_INSTALLER_SIZE_INVALID');
 const digest=createHash('sha256').update(fs.readFileSync(file)).digest('hex');
 const files=fs.readdirSync(path.join(source,'xiio_installer')).sort();
 if(!files.length||files.length>100||files.some(name=>!/^[a-z_]+\.py$/.test(name)))fail('SDK_LOCAL_AGENT_TEST_INSTALLER_SOURCE_INVALID');
 const hash=createHash('sha256');
 for(const name of files){const target=path.join(source,'xiio_installer',name);windowsFixtureRegular(target);hash.update(name+'\0'+createHash('sha256').update(fs.readFileSync(target)).digest('hex')+'\0');}
 const sourceDigest=hash.digest('hex');
 if(!/^[0-9a-f]{64}$/.test(env.XIIO_TEST_INSTALLER_SOURCE_SHA256||'')||sourceDigest!==env.XIIO_TEST_INSTALLER_SOURCE_SHA256)fail('SDK_LOCAL_AGENT_TEST_INSTALLER_SOURCE_MISMATCH');
 return {digest,dev:st.dev,ino:st.ino,size:st.size,provenance:'TEST_ONLY_NATIVE_WINDOWS_INSTALLER_SOURCE_FIXTURE',fixture:true,windowsFixture:true,sourceDigest};
}

// Explicit profile-selected Installer only. Production Linux currently uses the
// actual root-owned Installer kernel Debian package. Test-only native fixture
// wrappers are separated from production and never establish release authority.
function inspectInstallerExecutable(file,{home,env}){
  if(process.platform==='win32')return windowsFixtureInstaller(file,home,env);
  const st=privateRegular(file,{executable:true});
  if(st.size<=0||st.size>64*1024*1024)fail('SDK_LOCAL_AGENT_INSTALLER_SIZE_INVALID');
  const digest=createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const fixture=env.XIIO_TEST_ONLY_NATIVE_RECEIVER==='1';
  if(fixture){
    const root=env.XIIO_TEST_FIXTURE_ROOT;
    // Only the actual process-selected, canonical temporary parent is eligible.
    // Caller-supplied env.TMPDIR cannot broaden this test-only boundary.
    const temporaryRoot=os.tmpdir();
    if(typeof root!=='string'||!path.isAbsolute(root)||
       !path.isAbsolute(temporaryRoot)||path.resolve(temporaryRoot)!==temporaryRoot||
       path.dirname(root)!==temporaryRoot||fs.realpathSync(temporaryRoot)!==temporaryRoot||
       !/^xiio-(?:http-consumer|sdk-native-receiving)-[A-Za-z0-9_-]+$/.test(path.basename(root))||
       fs.realpathSync(root)!==root||home!==path.join(root,'home')||
       env.XDG_DATA_HOME!==path.join(home,'.local/share')||
       ![path.join(root,'state'),path.join(home,'.local/state')].includes(env.XDG_STATE_HOME)||
       file!==path.join(home,'.local/bin/xi-io-installer')||
       !path.isAbsolute(env.XIIO_TEST_INSTALLER_PYTHONPATH||'')||env.PYTHONPATH!==env.XIIO_TEST_INSTALLER_PYTHONPATH)
      fail('SDK_LOCAL_AGENT_TEST_INSTALLER_SCOPE_INVALID');
    const fixtureStat=fs.lstatSync(root);
    if(!fixtureStat.isDirectory()||fixtureStat.isSymbolicLink()||
       (typeof process.getuid==='function'&&fixtureStat.uid!==process.getuid())||
       (fixtureStat.mode&0o077)!==0)fail('SDK_LOCAL_AGENT_TEST_INSTALLER_SCOPE_INVALID');
    const wrapper=fs.readFileSync(file,'utf8');
    const lines=wrapper.split('\n');
    if(lines.length!==4||!lines[0].startsWith('#!')||!path.isAbsolute(lines[0].slice(2))||
       lines[1]!=='from xiio_installer.cli import main'||lines[2]!=='raise SystemExit(main())'||lines[3]!=='')
      fail('SDK_LOCAL_AGENT_TEST_INSTALLER_ENTRYPOINT_INVALID');
    return {digest,dev:st.dev,ino:st.ino,size:st.size,provenance:'TEST_ONLY_NATIVE_INSTALLER_SOURCE_FIXTURE',fixture:true};
  }
  if(st.uid!==0)fail('SDK_LOCAL_AGENT_INSTALLER_PACKAGE_OWNER_UNVERIFIED');
  const query='/usr/bin/dpkg-query',dpkg='/usr/bin/dpkg';
  for(const tool of [query,dpkg])if(privateRegular(tool,{executable:true}).uid!==0)fail('SDK_LOCAL_AGENT_PACKAGE_VERIFIER_UNTRUSTED');
  const call=(command,args)=>{
    const run=spawnSync(command,args,{shell:false,encoding:'utf8',timeout:15000,maxBuffer:MAX_OUTPUT_BYTES,env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'}});
    if(run.status!==0||run.error||run.signal||String(run.stderr||'').trim())fail('SDK_LOCAL_AGENT_INSTALLER_PACKAGE_INTEGRITY_UNVERIFIED');
    return String(run.stdout||'').trim();
  };
  const ownership=call(query,['-S',file]);
  const suffix=': '+file;
  if(!ownership.endsWith(suffix)||ownership.includes('\n'))fail('SDK_LOCAL_AGENT_INSTALLER_PACKAGE_OWNER_UNVERIFIED');
  const packageId=ownership.slice(0,-suffix.length);
  if(!/^xi-io-installer-kernel(?::[a-z0-9-]+)?$/.test(packageId))fail('SDK_LOCAL_AGENT_INSTALLER_PACKAGE_OWNER_UNVERIFIED');
  const status=call(query,['-W','-f=${Status}',packageId]);
  if(status!=='install ok installed'||call(dpkg,['--verify',packageId])!=='')fail('SDK_LOCAL_AGENT_INSTALLER_PACKAGE_INTEGRITY_UNVERIFIED');
  return {digest,dev:st.dev,ino:st.ino,size:st.size,provenance:'DPKG_PACKAGE_OWNER_VERIFIED',fixture:false};
}


// Consumer classification is independent from the caller's test environment.
// Exact native owner install receipt rows must reconcile with all verified
// dependency exports. A fixture receipt is never a production receipt.
export function assertSdkInstallReceiptClassification({row,verified,generation,expectedFixture}={}){
  if(!row||row.schema_version!=='xiio-installer-receipt-v1'||row.product_id!=='xiio-native-cli'||
     row.version!==generation||typeof row.fixture!=='boolean'||!Array.isArray(row.entries))
    fail('SDK_LOCAL_AGENT_INSTALL_RECEIPT_INVALID');
  if(row.fixture===true&&expectedFixture!==true)fail('SDK_LOCAL_AGENT_FIXTURE_RECEIPT_NOT_PRODUCTION');
  if(expectedFixture===true?(row.fixture!==true||row.channel!=='fixture'||row.profile_id!=='xiio-native-cli:whole-sdk-receiving-fixture'):
    (row.fixture!==false||row.channel!=='stable'||row.profile_id!=='xiio-native-cli:unified-order7'))
    fail('SDK_LOCAL_AGENT_INSTALL_RECEIPT_CLASSIFICATION_INVALID');
  const exports=Object.values(verified.runtime_exports||{});
  const expected=new Map(exports.map(spec=>[spec.destination_scope+'\0'+spec.destination,spec]));
  if(!exports.length||expected.size!==exports.length||row.entries.length!==expected.size)fail('SDK_LOCAL_AGENT_INSTALL_RECEIPT_CLOSURE_MISMATCH');
  const prefix='xi-io/cli/releases/'+generation+'/';
  for(const entry of row.entries){
    const key=entry?.destination_scope+'\0'+entry?.destination;
    const spec=expected.get(key);
    if(!spec||entry.destination_scope!=='xdg_data'||!entry.destination.startsWith(prefix)||
       entry.source!=='generation/'+entry.destination.slice(prefix.length)||entry.write_committed!==true||
       entry.action!=='create'||entry.overwrite!=='fail'||entry.expected_sha256!==spec.sha256||
       entry.installed_sha256!==spec.sha256||entry.expected_mode!==parseInt(spec.mode,8)||entry.installed_mode!==parseInt(spec.mode,8))
      fail('SDK_LOCAL_AGENT_INSTALL_RECEIPT_ENTRY_MISMATCH');
    expected.delete(key);
  }
  if(expected.size)fail('SDK_LOCAL_AGENT_INSTALL_RECEIPT_CLOSURE_MISMATCH');
  return true;
}
function readSdkInstallReceipt({binding,verified,nativeProjection,home,env,generation,expectedFixture,windowsFixture=false}){
  if(binding.product_id!=='xiio-native-cli'||binding.dependency_id!==SDK_LOCAL_AGENT_DEPENDENCY||
     binding.owner_repo!==SDK_LOCAL_AGENT_OWNER||binding.accepted_generation!==generation)
    fail('SDK_LOCAL_AGENT_INSTALL_RECEIPT_BINDING_IDENTITY_MISMATCH');
  const installation=binding.install_receipt_path??binding.install_receipt;
  const state=path.join(windowsFixture?windowsFixtureContext(home,env).dataRoot:path.resolve(env.XDG_STATE_HOME||path.join(home,'.local/state')),'xi-io','installer');
  if(typeof installation!=='string'||!path.isAbsolute(installation)||path.resolve(installation)!==installation||
     !installation.startsWith(state+path.sep)||(binding.install_receipt!==undefined&&binding.install_receipt!==installation))
    fail('SDK_LOCAL_AGENT_INSTALL_RECEIPT_UNBOUND');
  const regular=windowsFixture?windowsFixtureRegular:privateRegular;
  const before=regular(installation);
  if(before.size<=0||before.size>4*1024*1024)fail('SDK_LOCAL_AGENT_INSTALL_RECEIPT_BOUNDS');
  const bytes=fs.readFileSync(installation);
  const digest=createHash('sha256').update(bytes).digest('hex');
  let row;try{row=JSON.parse(bytes)}catch{fail('SDK_LOCAL_AGENT_INSTALL_RECEIPT_INVALID')}
  if(windowsFixture){
    const manifest=binding.install_receipt_manifest;
    const available=new Map(Object.values(verified.runtime_exports).map(x=>[x.destination_scope+'\0'+x.destination,x]));
    if(!expectedFixture||row.schema_version!=='xiio-installer-windows-native-origin/v2'||row.state!=='FRESH_CONTENT_VERIFIED'||
       row.fixture!==true||row.channel!=='fixture'||row.profile_id!=='xiio-native-cli:whole-sdk-receiving-fixture'||row.product_id!=='xiio-native-cli'||row.version!==generation||
       row.native_predecessor!==true||row.platform_family!=='windows'||row.mode_semantics!=='WINDOWS_CONTENT_ONLY'||row.provider_effect!==false||row.effect_authority!==false||
       !manifest||manifest.fixture!==true||manifest.channel!==row.channel||manifest.profile_id!==row.profile_id||manifest.product_id!==row.product_id||manifest.version!==row.version||
       nativeProjection.installed_manifest_sha256!==row.manifest_sha256||!Array.isArray(row.entries)||!Array.isArray(manifest.payload)||
       row.entries.length!==available.size||manifest.payload.length!==available.size||nativeProjection.installed_content_files_verified!==available.size)
      fail('SDK_LOCAL_AGENT_INSTALL_RECEIPT_CLASSIFICATION_INVALID');
    for(const [index,entry] of row.entries.entries()){
      const key=entry.destination_scope+'\0'+entry.destination,spec=available.get(key),source=manifest.payload[index];
      if(!spec||entry.destination_scope!=='xdg_data'||!entry.destination.startsWith('xi-io/cli/releases/'+generation+'/')||
         spec.sha256!==entry.sha256||spec.mode!=='content'||spec.mode_semantics!=='WINDOWS_CONTENT_ONLY'||
         !/^[0-9a-f]+:[0-9a-f]+$/.test(entry.file_id||'')||!/^[0-9a-f]+:[0-9a-f]+$/.test(entry.parent_id||'')||
         source.destination_scope!==entry.destination_scope||source.destination!==entry.destination||source.sha256!==entry.sha256||source.size!==entry.size||source.mode!=='0644'||source.overwrite!=='fail'||source.source!=='generation/'+entry.destination.slice(('xi-io/cli/releases/'+generation+'/').length))
        fail('SDK_LOCAL_AGENT_INSTALL_RECEIPT_ENTRY_MISMATCH');
      available.delete(key);
    }
    if(available.size)fail('SDK_LOCAL_AGENT_INSTALL_RECEIPT_CLOSURE_MISMATCH');
  }else assertSdkInstallReceiptClassification({row,verified,generation,expectedFixture});
  const ownerFields={
    install_receipt_path:installation,install_receipt_sha256:digest,
    install_receipt_product_id:row.product_id,install_receipt_profile_id:row.profile_id,
    install_receipt_version:row.version,install_receipt_channel:row.channel,install_receipt_fixture:row.fixture,
    install_receipt_custody_verified:true,
  };
  const hasOwnerFields=Object.keys(ownerFields).some(key=>Object.hasOwn(nativeProjection,key)||Object.hasOwn(binding,key));
  if(!expectedFixture||hasOwnerFields||windowsFixture){
    for(const [key,value] of Object.entries(ownerFields))
      if(nativeProjection[key]!==value||binding[key]!==value)fail('SDK_LOCAL_AGENT_INSTALL_RECEIPT_OWNER_CUSTODY_UNVERIFIED');
  }
  const after=regular(installation);
  if(after.dev!==before.dev||after.ino!==before.ino||after.size!==before.size||
     createHash('sha256').update(fs.readFileSync(installation)).digest('hex')!==digest)
    fail('SDK_LOCAL_AGENT_INSTALL_RECEIPT_DRIFT');
  return Object.freeze({...ownerFields,install_receipt_custody_verified:hasOwnerFields});
}

export function readVerifiedInstallerDependencyBindingSync({
  binding_receipt_path,expected_dependency_id,expected_owner_repo,expected_generation,installer_bin,timeout_ms=15000,home=os.homedir(),env=process.env,
}={}){
  const receipt=text(binding_receipt_path,'INSTALLER_DEPENDENCY_RECEIPT_PATH_REQUIRED',4096);
  const dependencyId=text(expected_dependency_id,'INSTALLER_DEPENDENCY_ID_REQUIRED',128);
  const ownerRepo=text(expected_owner_repo,'INSTALLER_DEPENDENCY_OWNER_REQUIRED',256);
  const generation=text(expected_generation,'INSTALLER_DEPENDENCY_GENERATION_REQUIRED',64);
  if(!REF.test(dependencyId)||!REPO.test(ownerRepo)||!GENERATION.test(generation))fail('INSTALLER_DEPENDENCY_EXPECTATION_INVALID');
  if(!path.isAbsolute(receipt)||path.resolve(receipt)!==receipt)fail('INSTALLER_DEPENDENCY_RECEIPT_PATH_NOT_ABSOLUTE');
  if(typeof installer_bin!=='string'||!path.isAbsolute(installer_bin)||path.resolve(installer_bin)!==installer_bin)fail('SDK_LOCAL_AGENT_NATIVE_INSTALLER_REQUIRED');
  if(!Number.isSafeInteger(timeout_ms)||timeout_ms<1000||timeout_ms>60000)fail('INSTALLER_DEPENDENCY_TIMEOUT_INVALID');
  const before=inspectInstallerExecutable(installer_bin,{home,env});
  // The production package verifier must not inherit caller module/loader paths.
  // A separate disposable fixture uses only its externally checked #70 source.
  const nativeEnv={HOME:home,PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C',PYTHONNOUSERSITE:'1',PYTHONDONTWRITEBYTECODE:'1'};
  for(const key of ['XDG_DATA_HOME','XDG_STATE_HOME','XDG_CONFIG_HOME','XDG_CACHE_HOME'])
    if(typeof env[key]==='string')nativeEnv[key]=env[key];
  if(before.fixture)nativeEnv.PYTHONPATH=env.XIIO_TEST_INSTALLER_PYTHONPATH;
  if(before.windowsFixture){
    const systemRoot=process.env.SystemRoot;
    if(typeof systemRoot!=='string'||!path.isAbsolute(systemRoot))fail('SDK_LOCAL_AGENT_TEST_INSTALLER_SCOPE_INVALID');
    Object.assign(nativeEnv,{SystemRoot:systemRoot,WINDIR:systemRoot,PATH:path.dirname(installer_bin)+';'+path.join(systemRoot,'System32'),LOCALAPPDATA:env.LOCALAPPDATA,APPDATA:env.APPDATA,USERPROFILE:home});
  }
  const verifyArgs=['verify-dependency-binding',receipt,dependencyId,ownerRepo,generation];
  if(!before.fixture||before.windowsFixture)verifyArgs.push('--require-install-receipt-custody');
  const run=spawnSync(installer_bin,before.windowsFixture?['-B','-m','xiio_installer.cli',...verifyArgs]:verifyArgs,{
    shell:false,encoding:'utf8',timeout:timeout_ms,maxBuffer:MAX_OUTPUT_BYTES,env:nativeEnv,
  });
  if(run.error||run.signal||run.status!==0)fail('INSTALLER_DEPENDENCY_VERIFICATION_REFUSED');
  let parsed;try{parsed=JSON.parse(run.stdout)}catch{fail('INSTALLER_DEPENDENCY_VERIFIER_JSON_INVALID')}
  const after=inspectInstallerExecutable(installer_bin,{home,env});
  if(after.digest!==before.digest||after.dev!==before.dev||after.ino!==before.ino||after.size!==before.size||after.provenance!==before.provenance||after.sourceDigest!==before.sourceDigest)fail('SDK_LOCAL_AGENT_INSTALLER_EXECUTABLE_DRIFT');
  const verified=stableProjection(parsed,{dependencyId,ownerRepo,generation,windowsFixture:before.windowsFixture===true});
  if(verified.binding_receipt_path!==receipt)fail('INSTALLER_DEPENDENCY_RECEIPT_PATH_MISMATCH');
  (before.windowsFixture?windowsFixtureRegular:privateRegular)(receipt);
  const bindingBytes=fs.readFileSync(receipt);
  if(createHash('sha256').update(bindingBytes).digest('hex')!==verified.binding_sha256)fail('INSTALLER_DEPENDENCY_RECEIPT_DRIFT');
  const binding=JSON.parse(bindingBytes);
  const installation=readSdkInstallReceipt({binding,verified,nativeProjection:parsed,home,env,generation,expectedFixture:after.fixture,windowsFixture:after.windowsFixture===true});
  if(createHash('sha256').update(fs.readFileSync(receipt)).digest('hex')!==verified.binding_sha256)fail('INSTALLER_DEPENDENCY_RECEIPT_DRIFT');
  return Object.freeze({...verified,...installation,installer_executable_sha256:after.digest,
    installer_provenance:after.provenance,test_fixture:installation.install_receipt_fixture});
}
function installedTreeFiles(root){
  const expected=[];
  function walk(directory){
    for(const name of fs.readdirSync(directory)){
      const absolute=path.join(directory,name),st=fs.lstatSync(absolute);
      if(st.isSymbolicLink())fail('SDK_LOCAL_AGENT_RUNTIME_LINK_REFUSED');
      if(st.isDirectory())walk(absolute);
      else if(st.isFile())expected.push(absolute);
      else fail('SDK_LOCAL_AGENT_RUNTIME_NOT_REGULAR');
      if(expected.length>4096)fail('SDK_LOCAL_AGENT_RUNTIME_CLOSURE_TOO_LARGE');
    }
  }
  const top=fs.readdirSync(root).sort();
  if(top.join('\0')!==['bin','package.json','src'].join('\0'))fail('SDK_LOCAL_AGENT_RUNTIME_CLOSURE_UNBOUND');
  walk(root);
  return expected.sort();
}
export function resolveSdkReceivingGeneration({
  sdkRoot,home=os.homedir(),env=process.env,requireInstalled=false,
}={}){
  const blocked=first_red=>Object.freeze({ok:false,first_red,generation:null,authority_granted:false,provider_effect:false});
  try{
    if(typeof sdkRoot!=='string'||!path.isAbsolute(sdkRoot))return blocked('SDK_LOCAL_AGENT_ROOT_REQUIRED');
    const root=fs.realpathSync(sdkRoot);
    if(root!==path.resolve(sdkRoot))return blocked('SDK_LOCAL_AGENT_ROOT_DRIFT');
    const dataRoot=path.resolve(env.XDG_DATA_HOME||path.join(home,'.local/share'));
    const releaseRoot=path.join(dataRoot,'xi-io','cli','releases');
    const inRelease=root.startsWith(releaseRoot+path.sep);
    if(!requireInstalled&&!inRelease){
      // Source checkout only: never discover an unrelated parent repository.
      const source=spawnSync('git',['-C',root,'rev-parse','--show-toplevel','HEAD'],{encoding:'utf8',timeout:5000});
      const lines=String(source.stdout||'').trim().split(/\r?\n/);
      if(source.status===0&&lines.length===2&&fs.realpathSync(lines[0])===root&&sdkGenerationRef(lines[1]))
        return Object.freeze({ok:true,first_red:null,generation:lines[1],sdk_root:root,source_checkout:true,authority_granted:false,provider_effect:false});
      return blocked('SDK_LOCAL_AGENT_NATIVE_BINDING_REQUIRED');
    }
    const windowsFixture=process.platform==='win32'&&env.XIIO_TEST_ONLY_NATIVE_RECEIVER==='1';
    if(process.platform!=='linux'&&!windowsFixture)return blocked('SDK_LOCAL_AGENT_NATIVE_PLATFORM_UNQUALIFIED');
    if(windowsFixture)windowsFixtureContext(home,env);
    if(path.dirname(root)!==releaseRoot||!sdkGenerationRef(path.basename(root)))return blocked('SDK_LOCAL_AGENT_RELEASE_IDENTITY_INVALID');
    const generation=path.basename(root);
    const selector=path.join(home,'.local','share','xi-io','cli','sdk.path');
    (windowsFixture?windowsFixtureRegular:privateRegular)(selector);
    if(fs.readFileSync(selector,'utf8')!==root+'\n')return blocked('SDK_LOCAL_AGENT_SELECTOR_DRIFT');
    const state=windowsFixture?windowsFixtureContext(home,env).dataRoot:path.resolve(env.XDG_STATE_HOME||path.join(home,'.local/state'));
    const receipt=path.join(state,'xi-io','installer','dependencies',SDK_LOCAL_AGENT_DEPENDENCY+'.binding.json');
    const installer=env.XIIO_INSTALLER_BIN;
    const binding=readVerifiedInstallerDependencyBindingSync({binding_receipt_path:receipt,expected_dependency_id:SDK_LOCAL_AGENT_DEPENDENCY,
      expected_owner_repo:SDK_LOCAL_AGENT_OWNER,expected_generation:generation,installer_bin:installer,home,env});
    const fields=[],prefix='xi-io/cli/releases/'+generation+'/';
    for(const [name,spec] of Object.entries(binding.runtime_exports)){
      const field=binding.fields[name]; if(spec.destination_scope!=='xdg_data'||!spec.destination.startsWith(prefix)||
        path.join(dataRoot,spec.destination)!==field||!field.startsWith(root+path.sep))return blocked('SDK_LOCAL_AGENT_EXPORT_SCOPE_MISMATCH');
      fields.push(field);
    }
    const actual=installedTreeFiles(root);
    if(fields.sort().join('\0')!==actual.join('\0'))return blocked('SDK_LOCAL_AGENT_RUNTIME_CLOSURE_UNBOUND');
    for(const [field,relative] of Object.entries({sdk_cli_module:'bin/xi.mjs',local_agent_entrypoint_module:'bin/xi-local-agent.mjs',
      local_agent_service_module:'src/install/local-agent-service.mjs',sdk_package_manifest:'package.json'}))
      if(binding.fields[field]!==path.join(root,relative))return blocked('SDK_LOCAL_AGENT_NAMED_EXPORT_MISMATCH');
    return Object.freeze({ok:true,first_red:null,generation,sdk_root:root,binding_sha256:binding.binding_sha256,
      custody_verified:true,source_checkout:false,installer_provenance:binding.installer_provenance,installer_executable_sha256:binding.installer_executable_sha256,install_receipt_custody_verified:binding.install_receipt_custody_verified,install_receipt_sha256:binding.install_receipt_sha256,test_fixture:binding.test_fixture,authority_granted:false,provider_effect:false});
  }catch(error){return blocked(typeof error?.code==='string'&&/^[A-Z][A-Z0-9_]+$/.test(error.code)?error.code:'SDK_LOCAL_AGENT_NATIVE_BINDING_UNVERIFIED')}
}
