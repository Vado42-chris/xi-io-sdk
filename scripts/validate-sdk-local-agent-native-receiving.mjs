// Exact native Installer custody regression. Run only in an explicitly named
// disposable Linux fixture; never point this at a user's actual HOME.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {resolveSdkReceivingGeneration,readVerifiedInstallerDependencyBindingSync} from '../src/install/installer-dependency-binding-client.mjs';
import {readInstalledSdkGeneration} from '../src/cli/local-agent-http.mjs';
const fixture=path.resolve(process.env.XIIO_TEST_FIXTURE_ROOT||'');
const generation=process.env.XIIO_TEST_SDK_GENERATION;
const windows=process.platform==='win32';
assert.ok((process.platform==='linux'||windows)&&process.env.XIIO_TEST_ONLY_NATIVE_RECEIVER==='1');
assert.match(generation,/^[a-f0-9]{40}$/);
assert.ok((windows?/^xiio-sdk-native-receiving-win-[a-f0-9]+$/.test(path.basename(fixture)):path.dirname(fixture)==='/tmp'&&/^xiio-sdk-native-receiving-[A-Za-z0-9_-]+$/.test(path.basename(fixture)))&&fs.realpathSync(fixture)===fixture);
const home=path.join(fixture,'home'),dataRoot=path.join(home,'.local/share'),stateRoot=path.join(home,'.local/state');
assert.equal(process.env.HOME,home);assert.equal(process.env.XDG_DATA_HOME,dataRoot);assert.equal(process.env.XDG_STATE_HOME,stateRoot);
const root=path.join(dataRoot,'xi-io','cli','releases',generation), source=path.resolve(process.env.XIIO_TEST_SDK_GIT_ROOT);
const proof=(label,v)=>console.log(JSON.stringify({label,ok:v.ok,first_red:v.first_red,generation:v.generation,custody:v.custody_verified,authority:v.authority_granted}));
let v=resolveSdkReceivingGeneration({sdkRoot:root});proof('genuine-installed',v);assert.equal(v.ok,true);assert.equal(v.generation,generation);assert.equal(v.custody_verified,true);assert.equal(v.authority_granted,false);
assert.equal(v.test_fixture,true);
const args={home,argv1:path.join(root,'bin/xi-local-agent.mjs'),doorModuleUrl:pathToFileURL(path.join(root,'src/cli/local-agent-http.mjs')).href};
v=readInstalledSdkGeneration(args);proof('http-owner-exact',v);assert.equal(v.generation,generation);assert.equal(v.ok,true);
const actualGit=spawnSync('git',['-C',source,'rev-parse','HEAD'],{encoding:'utf8'}).stdout.trim();
assert.match(actualGit,/^[a-f0-9]{40}$/);
const wrongGeneration=actualGit===generation?spawnSync('git',['-C',source,'rev-parse','HEAD^1'],{encoding:'utf8'}).stdout.trim():actualGit;assert.match(wrongGeneration,/^[a-f0-9]{40}$/);assert.notEqual(wrongGeneration,generation);
v=resolveSdkReceivingGeneration({sdkRoot:source});proof('exact-source-checkout',v);assert.equal(v.generation,actualGit);assert.equal(v.source_checkout,true);
const reviewRoot=path.join(fixture,'package','payload','generation');
assert.ok(fs.existsSync(reviewRoot));v=resolveSdkReceivingGeneration({sdkRoot:reviewRoot});proof('unbound-package',v);assert.equal(v.generation,null);assert.equal(v.ok,false);
const receipt=path.join(windows?dataRoot:stateRoot,'xi-io/installer/dependencies/xiio-local-agent.binding.json');
const moved=receipt+'.absent-test';assert.ok(!fs.existsSync(moved));fs.renameSync(receipt,moved);
try{
  v=resolveSdkReceivingGeneration({sdkRoot:root});proof('missing-receipt',v);assert.equal(v.ok,false);
  v=readInstalledSdkGeneration(args);proof('selector-only-http',v);assert.equal(v.ok,false);
}finally{fs.renameSync(moved,receipt)}
assert.throws(()=>readVerifiedInstallerDependencyBindingSync({binding_receipt_path:receipt,expected_dependency_id:'xiio-local-agent',expected_owner_repo:'Vado42-chris/xi-io-sdk',expected_generation:wrongGeneration,installer_bin:windows?process.env.XIIO_INSTALLER_BIN:path.join(home,'.local/bin/xi-io-installer')}),/INSTALLER_DEPENDENCY_VERIFICATION_REFUSED/);
console.log('WRONG_GENERATION_REFUSED');
if(windows){const production=resolveSdkReceivingGeneration({sdkRoot:root,home,env:{...process.env,XIIO_TEST_ONLY_NATIVE_RECEIVER:'0'}});assert.equal(production.ok,false);assert.equal(production.first_red,'SDK_LOCAL_AGENT_NATIVE_PLATFORM_UNQUALIFIED');console.log('WINDOWS_FIXTURE_NOT_PRODUCTION');}

const file=path.join(root,'src/cli/local-agent-http.mjs'),raw=fs.readFileSync(file);
try{fs.appendFileSync(file,'\n// test-only tamper\n');v=resolveSdkReceivingGeneration({sdkRoot:root});proof('tampered-bound-byte',v);assert.equal(v.ok,false);}finally{fs.writeFileSync(file,raw);}
v=resolveSdkReceivingGeneration({sdkRoot:root});proof('restored-real-binding',v);assert.equal(v.generation,generation);assert.equal(v.ok,true);
console.log('SDK_REAL_BINDING_REGRESSION_PASS');
