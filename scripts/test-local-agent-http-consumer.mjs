// Disposable real SDK process and HTTP consumer; provider IO is intercepted.
// Real native Installer content custody in a disposable test-only HOME.
// The fixture provider is intercepted and never grants publication/effect authority.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import {resolveSdkReceivingGeneration} from '../src/install/installer-dependency-binding-client.mjs';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'xiio-http-consumer-'));
const home = path.join(fixture, 'home');
const state = path.join(fixture, 'state');
const recorded = path.join(fixture, 'provider-requests.jsonl');
const workspace = path.join(fixture, 'workspace');
let child, exited;
const installerPins=Object.freeze({"xiio_installer/__init__.py":"8638a08518d86ef0fd48933d4b0174c026c59136","xiio_installer/cli.py":"d4352b40c197b51e038e88e2851a0c7b8636b00e","xiio_installer/consent.py":"52e6adfbd15da70dc6d18ded1f9025266ac9c2b7","xiio_installer/dependency_binding.py":"f563698c00affb565fa8ae70d853e670f838373c","xiio_installer/dependency_receipt_verification.py":"a4b1fac97dd79310b8fd7b3d3213d86be5deb675","xiio_installer/diagnostics.py":"e173b12fb42b7e33f9e7dd7379491d7048e8e520","xiio_installer/discovery.py":"6b84520098dea4cef3cbf6249fc2437b2184dd14","xiio_installer/managed_update.py":"9b1a9965a54472af9d635b08cfb94fdbbe201caf","xiio_installer/managed_update_cli.py":"89d697e0aae559ffa8d3756179279990e483fa26","xiio_installer/manifest.py":"db3ace83f2ffd700816c78530874241024b0fc08","xiio_installer/observability.py":"a40ceab8f3b25a7a7205c4b9b2eccf58c55cba39","xiio_installer/private_acquisition.py":"75ca07f5185647ab194d4352f5e8dd49209a5110","xiio_installer/redaction.py":"11372bf25339d76d56fc230f7ae1548e8d79a145","xiio_installer/running_generation.py":"b79bd3b6901dcfd9c6e7419a2afd4e9972353af5","xiio_installer/runtime_activation.py":"44980dd45577978e386bdbaa72ee9848742f2f0b","xiio_installer/runtime_binding.py":"79ed756c89ee0b7300e6a232087b5de90ab78a4c","xiio_installer/runtime_config.py":"36c96135b4aa5f57f489e9adf1b4e4edfef4fdbd","xiio_installer/runtime_configuration.py":"98b8b58a126e1750f55290ab289454b698f509a6","xiio_installer/runtime_profile.py":"6b43b597ba8541fd8c58d16a639ce9e727c3e0e0","xiio_installer/service_profile.py":"41f932e0d90027a3332c33dc9a5d6db04fd3039e","xiio_installer/service_unit_materialization.py":"720f223cb11acadbfe8a6e68378b9e4a2c5404e6","xiio_installer/transaction.py":"87d8006dd079e9f5542eb019612d8266d37b4347","xiio_installer/update_request.py":"abe3b7944d061603142f8ca01b180dcc877d1869","xiio_installer/windows_file_custody.py":"a9017ab8b1828a3cab27b05afd3f358eeec4675f","xiio_installer/windows_operation_journal.py":"f4cecc1c81ddd933b70a638739b5cc0fa260339b","xiio_installer/windows_transaction.py":"128d98a87ae710f7e70d21ca43286480c05245e1"});
const installerRoot=process.env.XIIO_TEST_INSTALLER_PYTHONPATH;
assert.ok(installerRoot&&path.isAbsolute(installerRoot),'EXACT_NATIVE_INSTALLER_TEST_INPUT_REQUIRED');
assert.equal(await fs.realpath(installerRoot),installerRoot);
for(const [relative,expected] of Object.entries(installerPins)){
  const file=path.join(installerRoot,relative); const stat=await fs.lstat(file);
  assert.ok(stat.isFile()&&!stat.isSymbolicLink()&&await fs.realpath(file)===file);
  const bytes=await fs.readFile(file);
  assert.equal(createHash('sha1').update(Buffer.from('blob '+bytes.length+'\0')).update(bytes).digest('hex'),expected,'EXACT_INSTALLER_BLOB_MISMATCH:'+relative);
}
const actualInstallerFiles=(await fs.readdir(path.join(installerRoot,'xiio_installer'))).filter(n=>n.endsWith('.py')).sort();
assert.deepEqual(actualInstallerFiles,Object.keys(installerPins).map(n=>path.basename(n)).sort());
const head=spawnSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'});
assert.equal(head.status,0,'REAL_CANDIDATE_GIT_IDENTITY_REQUIRED');
const generation=head.stdout.trim();assert.match(generation,/^[a-f0-9]{40}$/);
const dataRoot=path.join(home,'.local/share'),installerBin=path.join(home,'.local/bin/xi-io-installer');
const installedRoot=path.join(dataRoot,'xi-io/cli/releases',generation);
const binding=path.join(state,'xi-io/installer/dependencies/xiio-local-agent.binding.json');
const receipt=path.join(state,'xi-io/installer/receipts/xiio-native-cli.receipt.json');
const env={...process.env,HOME:home,XDG_DATA_HOME:dataRoot,XDG_STATE_HOME:state,XDG_CONFIG_HOME:path.join(home,'config'),XDG_CACHE_HOME:path.join(home,'cache'),PYTHONPATH:installerRoot,PYTHONDONTWRITEBYTECODE:'1',XIIO_INSTALLER_BIN:installerBin,XIIO_TEST_ONLY_NATIVE_RECEIVER:'1',XIIO_TEST_FIXTURE_ROOT:fixture,XIIO_OLLAMA_MODEL:'fixture-only',NODE_OPTIONS:''};
const run=(command,args)=>{const result=spawnSync(command,args,{cwd:root,env,encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024});assert.equal(result.status,0,String(result.stderr||result.error));return result.stdout};

try {
  await fs.mkdir(workspace);
  for(const directory of [home,path.dirname(installerBin),dataRoot,state,path.dirname(receipt),path.dirname(binding),env.XDG_CONFIG_HOME,env.XDG_CACHE_HOME])
    await fs.mkdir(directory,{recursive:true,mode:0o700});
  const packageStage=path.join(fixture,'package');
  run('python3',['-B',path.join(root,'review/aries-63207a65f03e/prepare_aries_cli_release.py'),'--whole-sdk-source','--test-fixture','--source-repo',root,'--accepted-generation',generation,'--stage',packageStage]);
  const manifest=path.join(packageStage,'manifest.json'),descriptor=path.join(packageStage,'dependency-descriptor.json');
  const packageSpec=JSON.parse(await fs.readFile(manifest,'utf8'));
  assert.equal(packageSpec.fixture,true);assert.equal(packageSpec.version,generation);
  const python=run('python3',['-c','import sys;print(sys.executable)']).trim();
  assert.ok(path.isAbsolute(python));
  await fs.writeFile(installerBin,'#!'+python+'\nfrom xiio_installer.cli import main\nraise SystemExit(main())\n',{mode:0o700});
  run('python3',['-B','-m','xiio_installer.cli','bind-dependency-manifest',manifest,path.join(packageStage,'payload'),receipt,binding,'xiio-local-agent','Vado42-chris/xi-io-sdk',generation,'--descriptor',descriptor,'--approve']);
  const verified=JSON.parse(run(installerBin,['verify-dependency-binding',binding,'xiio-local-agent','Vado42-chris/xi-io-sdk',generation]));
  assert.equal(verified.state,'VERIFIED');assert.equal(verified.custody_verified,true);assert.equal(verified.accepted_generation,generation);
  assert.equal(verified.provider_effect,false);assert.equal(verified.effect_authority,false);
  await fs.writeFile(path.join(dataRoot,'xi-io/cli/sdk.path'),installedRoot+'\n',{mode:0o600});
  const selected=resolveSdkReceivingGeneration({sdkRoot:installedRoot,home,env});
  assert.equal(selected.ok,true);assert.equal(selected.generation,generation);assert.equal(selected.test_fixture,true);
  assert.equal(selected.installer_provenance,'TEST_ONLY_NATIVE_INSTALLER_SOURCE_FIXTURE');
  const planted=path.join(fixture,'planted');await fs.mkdir(planted,{mode:0o700});
  const marker=path.join(planted,'executed');
  await fs.writeFile(path.join(planted,'xi-io-installer'),'#!/bin/sh\ntouch '+marker+'\nexit 1\n',{mode:0o700});
  const missing={...env,PATH:planted};delete missing.XIIO_INSTALLER_BIN;
  assert.equal(resolveSdkReceivingGeneration({sdkRoot:installedRoot,home,env:missing}).first_red,'SDK_LOCAL_AGENT_NATIVE_INSTALLER_REQUIRED');
  assert.equal(resolveSdkReceivingGeneration({sdkRoot:installedRoot,home,env:{...env,XIIO_INSTALLER_BIN:'xi-io-installer',PATH:planted}}).first_red,'SDK_LOCAL_AGENT_NATIVE_INSTALLER_REQUIRED');
  await assert.rejects(fs.access(marker),{code:'ENOENT'});
  const production={...env};delete production.XIIO_TEST_ONLY_NATIVE_RECEIVER;delete production.XIIO_TEST_FIXTURE_ROOT;
  if(typeof process.getuid==='function'&&process.getuid()!==0)
    assert.equal(resolveSdkReceivingGeneration({sdkRoot:installedRoot,home,env:production}).first_red,'SDK_LOCAL_AGENT_INSTALLER_PACKAGE_OWNER_UNVERIFIED');

  const session = path.join(state, 'xi-io/cli', 'session-' + createHash('sha256').update(workspace).digest('hex').slice(0, 16) + '.json');
  await fs.mkdir(path.dirname(session), { recursive: true });
  const legacy = JSON.stringify({ messages: [{ role: 'user', content: 'FIXTURE_LEGACY_MUST_NOT_LEAK' }] });
  await fs.writeFile(session, legacy);
  const preload = path.join(fixture, 'provider-fixture.mjs');
  await fs.writeFile(preload, `import fs from 'node:fs/promises';
globalThis.fetch = async (url, options = {}) => {
  const parsed = new URL(String(url));
  if (parsed.origin !== 'http://127.0.0.1:11434') throw Error('EXTERNAL_IO_REFUSED_BY_FIXTURE');
  if (parsed.pathname === '/api/tags') return {ok:true,json:async()=>({models:[{name:'fixture-only'}]})};
  if (parsed.pathname !== '/api/chat' || options.method !== 'POST') throw Error('UNKNOWN_IO_REFUSED_BY_FIXTURE');
  const request = JSON.parse(options.body);
  await fs.appendFile(${JSON.stringify(recorded)}, JSON.stringify(request) + '\\n');
  return {ok:true,json:async()=>({message:{role:'assistant',content:'Fixture reply'}})};
};\n`);
  const probe = http.createServer();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  child = spawn(process.execPath, ['--import', preload, path.join(installedRoot, 'bin/xi-local-agent.mjs'), '--serve', '--port', String(port)], {
    cwd: workspace,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  exited = once(child, 'exit');
  let output = '', errors = '';
  child.stderr.on('data', data => { errors += data; });
  let timer;
  try {
    await Promise.race([
      new Promise(resolve => child.stdout.on('data', data => { output += data; if (output.includes('local agent door:')) resolve(); })),
      exited.then(([code]) => { throw Error(`SDK exited ${code}: ${errors}`); }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error('SDK_START_TIMEOUT ' + errors)), 5000); }),
    ]);
  } finally { clearTimeout(timer); }
  function request(method, route, body) {
    return new Promise((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path: route, method, agent: false,
        headers: body ? { 'content-type': 'application/json' } : {} }, res => {
        let text = ''; res.on('data', data => { text += data; });
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
      });
      req.setTimeout(4000, () => req.destroy(Error('HTTP_FIXTURE_TIMEOUT')));
      req.on('error', reject); req.end(body ? JSON.stringify(body) : undefined);
    });
  }
  const status = await request('GET', '/v1/status');
  assert.equal(status.status, 200);
  assert.equal(status.body.conversation_context_supported, true);
  assert.equal(status.body.execution, 'PREVIEW');
  assert.equal(status.body.installed_sdk_generation_verified,true);
  assert.equal(status.body.installed_sdk_generation,generation);
  assert.equal(status.body.installed_sdk_test_fixture,true);
  // Genuine native fixture custody must never become execution-generation authority.
  const direct=spawnSync(process.execPath,['--input-type=module','-e',"import {pathToFileURL} from 'node:url'; process.argv.push('--execute'); const m=await import(pathToFileURL(process.argv[2]).href); console.log(JSON.stringify(m.effectGate()));",'native-fixture-probe',path.join(installedRoot,'bin/xi-local-agent.mjs')],{cwd:workspace,env,encoding:'utf8',timeout:15000});
  assert.equal(direct.status,0,direct.stderr);const directGate=JSON.parse(direct.stdout);assert.equal(directGate.first_red,'ROTFL_OOR_CURRENT_SOURCE_GENERATION_UNBOUND');assert.equal(directGate.authority_granted,false);
  const cli=spawnSync(process.execPath,[path.join(installedRoot,'bin/xi.mjs'),'sdk','commands','--execute'],{cwd:workspace,env,encoding:'utf8',timeout:15000});
  assert.equal(cli.status,2);assert.equal(JSON.parse(cli.stdout).admission.first_red,'ROTFL_OOR_CURRENT_SOURCE_GENERATION_UNBOUND');
  const forgedInput=path.join(fixture,'order-input.json'),forgedState=path.join(fixture,'order-forbidden.json');
  await fs.writeFile(forgedInput,JSON.stringify({source_generation:generation,managed_current:{}}));
  const init=spawnSync(process.execPath,[path.join(installedRoot,'bin/xi.mjs'),'ack','order','init','--input',forgedInput,'--state',forgedState],{cwd:workspace,env,encoding:'utf8',timeout:15000});
  assert.equal(init.status,2);assert.equal(JSON.parse(init.stdout).first_red,'ROTFL_OOR_CURRENT_SOURCE_GENERATION_UNBOUND');await assert.rejects(fs.access(forgedState),{code:'ENOENT'});

  const refuse=async()=>{const response=await request('POST','/v1/turn',{message:'Unadmitted fixture'});assert.equal(response.status,503);assert.equal(response.body.authority_granted,false);};
  const absent=binding+'.absent-test';await fs.rename(binding,absent);try{await refuse()}finally{await fs.rename(absent,binding)}
  const rawBinding=await fs.readFile(binding);
  try{const wrong=JSON.parse(rawBinding);wrong.accepted_generation='0'.repeat(40);await fs.writeFile(binding,JSON.stringify(wrong),{mode:0o600});await refuse()}finally{await fs.writeFile(binding,rawBinding,{mode:0o600})}
  const boundFile=path.join(installedRoot,'src/cli/local-agent-http.mjs'),rawFile=await fs.readFile(boundFile);
  try{await fs.appendFile(boundFile,'\n// disposable hostile\n');await refuse()}finally{await fs.writeFile(boundFile,rawFile)}
  await assert.rejects(fs.access(recorded),{code:'ENOENT'});
  assert.equal((await request('GET','/v1/status')).body.installed_sdk_generation,generation);
  for (const label of ['A', 'B']) {
    const reply = await request('POST', '/v1/turn', { message: `Current ${label}`, conversation_ref: `thread:fixture-${label}`, context: [{role:'user',content:`Prior ${label}`}] });
    assert.equal(reply.status, 200);
    assert.equal(reply.body.reply, 'Fixture reply');
    assert.equal(await fs.readFile(session, 'utf8'), legacy, 'bound conversations do not overwrite legacy cache');
  }
  const calls = (await fs.readFile(recorded, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(calls.length, 2);
  for (const [index, label] of ['A', 'B'].entries()) {
    assert.equal(calls[index].model, 'fixture-only');
    assert.deepEqual(calls[index].messages.map(m => m.role), ['system', 'user', 'user']);
    assert.deepEqual(calls[index].messages.slice(1), [{ role:'user',content:`Prior ${label}` }, { role:'user',content:`Current ${label}` }]);
    assert.ok(!JSON.stringify(calls[index]).includes('FIXTURE_LEGACY_MUST_NOT_LEAK'));
  }
  const malformed = await request('POST', '/v1/turn', {message:'Rejected',conversation_ref:'thread:bad',context:[{role:'system',content:'not allowed'}]});
  assert.equal(malformed.status, 400);
  assert.equal((await fs.readFile(recorded, 'utf8')).trim().split('\n').length, 2);
  const ordinary = await request('POST', '/v1/turn', {message:'Ordinary fixture'});
  assert.equal(ordinary.status, 200);
  assert.ok((await fs.readFile(session, 'utf8')).includes('Ordinary fixture'), 'legacy unscoped persistence is retained');
  console.log('HTTP_CONSUMER_PASS: two actual scoped turns, isolated history, unchanged legacy cache, refused invalid context, ordinary persistence; provider mocked, genuine test-only Installer generation custody; no production authority');
} finally {
  if (child && child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await exited; }
  await fs.rm(fixture, { recursive: true, force: true });
}
