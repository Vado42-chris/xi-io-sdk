import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readNativeRunnerSurfaces } from '../src/recovery/native-runner-readback.mjs';
import {
  advanceRotflOrderRuntime,
  initializeRotflOrderRuntime,
} from '../src/preflight/order-runtime.mjs';

const cli=new URL('../bin/xi.mjs',import.meta.url);
const agent=new URL('../bin/xi-local-agent.mjs',import.meta.url);
const workspace=await mkdtemp(path.join(tmpdir(),'xiio-onboard-status-'));
const statePath=path.join(workspace,'order.json');
const priorState=process.env.XIIO_OOR_STATE_PATH;
process.env.XIIO_OOR_STATE_PATH=statePath;
const managedCurrent={
  provider_current_ref:'test:provider',studio_handoff_ref:'test:handoff',
  studio_session_ingress_ref:'test:ingress',current_selector_ref:'test:selector',
  waterfall_ref:'test:waterfall',registered_backlog_ref:'test:backlog',
  waterfall_generation:'test:g1',registered_backlog_generation:'test:g1',
  owner_restatement_count:0,
};

let invocation=0;
async function readAck() {
  const originalArgs=process.argv;
  const originalWrite=process.stdout.write;
  let output='';
  try {
    process.argv=[process.execPath,cli.pathname,'ack','order','status'];
    process.stdout.write=(chunk)=>{output+=chunk;return true;};
    await import(cli.href+'?onboarding-test='+invocation++);
    return JSON.parse(output);
  } finally {
    process.stdout.write=originalWrite;
    process.argv=originalArgs;
  }
}

async function readLocal(probe) {
  const originalFetch=globalThis.fetch;
  try {
    globalThis.fetch=probe;
    const {localRuntimeStatus}=await import(agent.href);
    return await localRuntimeStatus();
  } finally {
    globalThis.fetch=originalFetch;
  }
}

function admitFixture(generation) {
  initializeRotflOrderRuntime({
    source_generation:generation,managed_current:managedCurrent,state_path:statePath,
  });
  for (let i=0;i<=11;i+=1) {
    const result=advanceRotflOrderRuntime({
      step_id:`O${i}`,evidence_ref:`test:evidence:${i}`,preflight_ref:`test:preflight:${i}`,
      current_source_generation:generation,state_path:statePath,
    });
    assert.equal(result.state,'PASS');
  }
}

try {
  assert.equal((await readAck()).admission.first_red,'ROTFL_OOR_RUNTIME_STATE_MISSING');
  admitFixture('sdk:test:stale-generation');
  const stale=await readAck();
  assert.equal(stale.state,'PASS');
  assert.equal(stale.mutation_admitted,false);
  assert.equal(stale.admission.first_red,'ROTFL_OOR_SOURCE_GENERATION_DRIFT');
  assert.equal(stale.admission.observed,'sdk:test:stale-generation');

  for (const [code, firstRed] of [
    ['EPERM','OLLAMA_LOOPBACK_PERMISSION_DENIED'],
    ['EACCES','OLLAMA_LOOPBACK_PERMISSION_DENIED'],
    ['ECONNREFUSED','OLLAMA_CONNECTION_REFUSED'],
    ['ETIMEDOUT','OLLAMA_CONNECTION_TIMEOUT'],
  ]) {
    const outcome=await readLocal(async()=>{
      throw new TypeError('fetch failed',{cause:{code,detail:'not for output'}});
    });
    assert.equal(outcome.ollama_state,'UNREACHABLE');
    assert.equal(outcome.ollama_first_red,firstRed);
    assert.equal(outcome.ack_admission.first_red,stale.admission.first_red);
    assert.equal(outcome.automatic_cloud_fallback,false);
    assert.equal(JSON.stringify(outcome).includes('not for output'),false);
  }
  const listedModel=process.env.XIIO_OLLAMA_MODEL || 'llama3.1:8b';
  const ready=await readLocal(async()=>({ok:true,json:async()=>({models:[{name:listedModel}]})}));
  assert.equal(ready.ollama_state,'READY_MODEL_PRESENT');
  assert.equal(ready.ollama_first_red,null);
  assert.equal(ready.ack_admission.admitted,false);
  admitFixture(stale.admission.expected);
  assert.equal((await readAck()).mutation_admitted,true);
  const missingModel=await readLocal(async()=>({ok:true,json:async()=>({models:[]})}));
  assert.equal(missingModel.ollama_first_red,'OLLAMA_MODEL_NOT_LISTED');
  assert.equal(missingModel.ack_admission.admitted,true);
  const native=readNativeRunnerSurfaces({
    unitDir:'/test/systemd/user',
    exists:file=>file.endsWith('/xiio-sdk-local-agent.service') || file.endsWith('/xi-io-hex-rc.service'),
    exec:()=>({status:1,stderr:'Failed to connect to bus: Operation not permitted'}),
    host:'test-aries',
  });
  assert.deepEqual(native.native_services.flatMap(row=>row.unit_observations.map(unit=>unit.manager_state)),['ACCESS_DENIED','ACCESS_DENIED']);
  assert.ok(native.native_services.every(row=>!row.running_verified));
  assert.equal(native.native_services[0].candidate_unit_files[0],'/test/systemd/user/xiio-sdk-local-agent.service');
  assert.equal(native.native_services[0].endpoint,'http://127.0.0.1:3109/v1/status');
  assert.equal(native.authority_granted,false);
  const observed=readNativeRunnerSurfaces({
    exists:()=>false,
    exec:(_command,args)=>args.at(-1)==='xi-io-hex-rc.service'
      ? {status:0,stdout:'LoadState=loaded\nActiveState=inactive\n'}
      : {status:1,stdout:'LoadState=not-found\nActiveState=inactive\n'},
  });
  assert.deepEqual(observed.native_services.flatMap(row=>row.unit_observations.map(unit=>unit.manager_state)),
    ['SERVICE_MISSING','SERVICE_MISSING','SERVICE_STOPPED']);
  const active=readNativeRunnerSurfaces({
    exists:()=>true,
    exec:()=>({status:0,stdout:'LoadState=loaded\nActiveState=active\n'}),
  });
  assert.ok(active.native_services.every(row=>!row.running_verified &&
    row.unit_observations.every(unit=>unit.manager_state==='MANAGER_REPORTS_ACTIVE')));

  console.log('PASS local worker onboarding status');
} finally {
  if(priorState===undefined) delete process.env.XIIO_OOR_STATE_PATH;
  else process.env.XIIO_OOR_STATE_PATH=priorState;
  await rm(workspace,{recursive:true,force:true});
}
