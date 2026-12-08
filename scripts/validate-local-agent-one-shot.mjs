#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { initializeRotflOrderRuntime, advanceRotflOrderRuntime } from '../src/preflight/order-runtime.mjs';
import { validateWorkspaceCommand } from '../bin/xi-local-agent.mjs';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const bin=fileURLToPath(new URL('../bin/xi.mjs',import.meta.url));
const agent=fs.readFileSync(new URL('../bin/xi-local-agent.mjs',import.meta.url),'utf8');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'xiio-one-shot-oor-'));
const oorState=path.join(tmp,'order.current.json');
const sdkHead=spawnSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).stdout.trim();
const managedCurrent={
  provider_current_ref:'fixture:provider-current',
  studio_handoff_ref:'fixture:studio-handoff',
  studio_session_ingress_ref:'fixture:studio-session',
  current_selector_ref:'fixture:selector',
  waterfall_ref:'fixture:waterfall',
  registered_backlog_ref:'fixture:backlog',
  waterfall_generation:'g1',
  registered_backlog_generation:'g1',
  owner_restatement_count:0,
};
initializeRotflOrderRuntime({source_generation:sdkHead,managed_current:managedCurrent,state_path:oorState});
for(let i=0;i<=11;i++) advanceRotflOrderRuntime({
  step_id:`O${i}`,
  evidence_ref:`fixture:evidence:O${i}`,
  preflight_ref:`fixture:preflight:O${i}`,
  current_source_generation:sdkHead,
  state_path:oorState,
});

function invoke(args,{input=''}={}){
  const run=spawnSync(process.execPath,[bin,'chat',...args],{
    cwd:root,
    input,
    encoding:'utf8',
    timeout:10_000,
    maxBuffer:1_048_576,
    env:{...process.env,XIIO_OOR_STATE_PATH:oorState,XIIO_OLLAMA_MODEL:'validation-model-do-not-call'},
  });
  assert.equal(run.error,undefined);
  assert.equal(run.stderr,'');
  const value=JSON.parse(run.stdout);
  return {code:run.status,value,output:run.stdout};
}

// Source boundary: the headless mode must stay local, bounded, and explicit.
assert.match(agent,/process\.argv\.includes\('--once'\)/);
assert.match(agent,/argValue\('--input'\)/);
assert.match(agent,/MAX_ONCE_INPUT_BYTES = 65_536/);
assert.match(agent,/http:\/\/127\.0\.0\.1:11434/);
assert.match(agent,/automatic_cloud_fallback:false/);
assert.match(agent,/provider_effect:false/);
assert.match(agent,/RESULT -> RETURN -> APPLY_RETURN/);
assert.match(agent,/SHELL_STRING_DENIED/);
// Exercise the real gate rather than matching a retired error string.
for(const args of [
  ['status'], ['pull','origin','main'], ['switch','main'],
  ['branch','-D','feature'], ['diff','--output=outside.txt']
]) assert.throws(()=>validateWorkspaceCommand('git',args),/COMMAND_DENIED/);
assert.match(agent,/TOOL_SPIN_LIMIT/);
assert.doesNotMatch(agent,/api\.openai\.com|anthropic\.com|generativelanguage\.googleapis\.com/i);

// Empty one-shot input must fail before any Ollama request and still emit typed JSON.
const empty=invoke(['--once'],{input:''});
assert.equal(empty.code,1);
assert.equal(empty.value.schema,'xiio.cli.local-one-shot/v1');
assert.equal(empty.value.status,'BLOCKED');
assert.equal(empty.value.first_red,'ONCE_INPUT_EMPTY');
assert.equal(empty.value.provider_effect,false);
assert.equal(empty.value.automatic_cloud_fallback,false);
assert.equal(empty.value.execution,'PREVIEW');

// Workspace traversal must be rejected before model/provider contact.
const escape=invoke(['--once','--input','../escape']);
assert.equal(escape.code,1);
assert.equal(escape.value.schema,'xiio.cli.local-one-shot/v1');
assert.equal(escape.value.status,'BLOCKED');
assert.equal(escape.value.first_red,'PATH_DENIED');
assert.equal(escape.value.provider_effect,false);
assert.equal(escape.value.automatic_cloud_fallback,false);

// --execute changes only the bounded-tool admission flag; it does not grant provider effects.
const bounded=invoke(['--execute','--once'],{input:''});
assert.equal(bounded.code,1);
assert.equal(bounded.value.status,'BLOCKED');
assert.equal(bounded.value.first_red,'ONCE_INPUT_EMPTY');
assert.equal(bounded.value.execution,'BOUNDED');
assert.equal(bounded.value.provider_effect,false);
assert.equal(bounded.value.automatic_cloud_fallback,false);

const unknownTool=invoke(['--once','--require-tool','unknown-tool'],{input:'synthetic'});
assert.equal(unknownTool.code,1);
assert.equal(unknownTool.value.first_red,'REQUIRED_TOOL_UNKNOWN');

// Piped local commands must drain queued lines and exit cleanly at EOF.
const piped=spawnSync(process.execPath,[bin,'chat'],{
  cwd:root,
  input:'/model\n/help\n',
  encoding:'utf8',
  timeout:10_000,
  env:{...process.env,XIIO_OOR_STATE_PATH:oorState,XIIO_OLLAMA_MODEL:'validation-model-do-not-call'},
});
assert.equal(piped.error,undefined);
assert.equal(piped.status,0,piped.stderr);
assert.equal(piped.stderr,'');
assert.match(piped.stdout,/model=validation-model-do-not-call/);
assert.match(piped.stdout,/close xi-io/);

const projectionArgs=['work','egress','--input','fixtures/cadence/surface-egress-ten.synthetic.json'];
let issueToolCall=false;
let wrongCommand=false;
let toolResult;
const ollama=createServer(async(req,res)=>{
  try {
    let body='';
    for await(const chunk of req)body+=chunk;
    const {messages,tools}=JSON.parse(body);
    assert.deepEqual(tools.map(entry=>entry.function.name),['run_xiio_cli_command']);
    const currentTurn=messages.slice(messages.findLastIndex(message=>message.role==='user'));
    const output=currentTurn.findLast(message=>message.role==='tool');
    if(output)toolResult=JSON.parse(output.content);
    const message=issueToolCall && !output
      ? {role:'assistant',content:'',tool_calls:[{function:{name:'run_xiio_cli_command',arguments:{
          args:wrongCommand?['work','egress']:projectionArgs,
        }}}]}
      : {role:'assistant',content:'The projection count is 9.'};
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify({message}));
  } catch {
    res.writeHead(500);
    res.end();
  }
});
ollama.listen(0,'127.0.0.1');
await once(ollama,'listening');
async function requireProjectionTool(){
  const child=spawn(process.execPath,[bin,'chat','--once','--require-tool','run_xiio_cli_command','--require-tool-args',JSON.stringify(projectionArgs)],{
    cwd:root,
    env:{...process.env,XIIO_OOR_STATE_PATH:oorState,XDG_STATE_HOME:tmp,OLLAMA_HOST:'http://127.0.0.1:'+ollama.address().port},
  });
  let output='';
  child.stdout.setEncoding('utf8').on('data',chunk=>{output+=chunk;});
  child.stdin.end('Project synthetic Work.');
  const [code]=await once(child,'close');
  return {code,value:JSON.parse(output)};
}
try {
  const missing=await requireProjectionTool();
  assert.equal(missing.code,1);
  assert.equal(missing.value.first_red,'REQUIRED_TOOL_RESULT_MISSING:run_xiio_cli_command');
  issueToolCall=true;
  wrongCommand=true;
  const wrong=await requireProjectionTool();
  assert.equal(wrong.code,1);
  assert.equal(toolResult.reason,'REQUIRED_COMMAND_ARGUMENTS_MISMATCH');
  wrongCommand=false;
  toolResult=undefined;
  const verified=await requireProjectionTool();
  assert.equal(verified.code,0,JSON.stringify(verified.value));
  assert.equal(verified.value.verified_tool,'run_xiio_cli_command');
  assert.equal(JSON.parse(toolResult.stdout).projections.length,10);
  assert.deepEqual(verified.value.verified_projection,{
    schema:'xiio.sdk.work-egress-projection/v2',
    disposition:'EGRESS_READBACK_SUPPLIED_UNVERIFIED',
    count:10,
  });
} finally {
  ollama.close();
  await once(ollama,'close');
}
fs.rmSync(tmp,{recursive:true,force:true});

console.log(JSON.stringify({
  status:'PASS',
  schema:'xiio.cli.local-one-shot/v1',
  hostile_cases:6,
  live_model_calls:0,
  fixture_projection_verified:true,
  provider_effects:0,
  cloud_fallback:false,
  next:'QUALIFIED_HOST_RUNTIME_PROOF_WITH_LOCAL_OLLAMA'
}));
