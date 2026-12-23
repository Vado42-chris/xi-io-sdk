import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const bin=fileURLToPath(new URL('../bin/xi-local-agent.mjs',import.meta.url));
const listen=(server,port=0)=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>resolve(`http://127.0.0.1:${server.address().port}`));});
const stop=server=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);});
function invoke(root,origin,status=false,prompt='Synthetic receiver continuity check.'){return new Promise((resolve,reject)=>{const child=spawn(process.execPath,status?['--input-type=module','-e',`import {localRuntimeStatus} from ${JSON.stringify(new URL('../bin/xi-local-agent.mjs',import.meta.url).href)}; console.log(JSON.stringify(await localRuntimeStatus()));`]:[bin,'--once'],{cwd:root,env:{...process.env,XDG_STATE_HOME:path.join(root,'state'),XIIO_OLLAMA_MODEL:'receiver-test',OLLAMA_HOST:origin}});let out='';child.stdout.on('data',x=>out+=x);child.on('error',reject);child.on('close',code=>{try{resolve({code,value:JSON.parse(out)});}catch(e){reject(e);}});child.stdin.end(prompt);});}
for(const status of [301,302,303,307,308,200,503])test(`SDK local-agent receiver continuity ${status}`,async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'xi-local-receiver-'));
 let replacementRequests=0; let originRequests=0;
 const reply=(req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(req.url==='/api/tags'?{models:[{name:'receiver-test'}]}:{message:{role:'assistant',content:'Hello.'}}));};
 const replacement=http.createServer((req,res)=>{replacementRequests++;reply(req,res);});
 const target=await listen(replacement);
 const origin=http.createServer((req,res)=>{originRequests++;res.setHeader('connection','close');if(status===200)reply(req,res);else if(status===503){res.writeHead(503);res.end('{}');}else{res.writeHead(status,{location:target+req.url});res.end();}});
 try{
  const bound=await listen(origin);
  const runtime=(await invoke(root,bound,true)).value;
  const turn=await invoke(root,bound);
  assert.equal(originRequests,2,'both operations consume the bound deployment');
  if(status===200){assert.match(runtime.ollama_state,/^READY_MODEL_/);assert.equal(turn.value.status,'PASS_LOCAL');}
  else if(status===503){assert.equal(runtime.ollama_state,'HTTP_503');assert.equal(turn.value.status,'BLOCKED');assert.equal(turn.value.first_red,'OLLAMA_HTTP_503');}
  else {assert.equal(runtime.ollama_state,'UNREACHABLE');assert.equal(turn.value.status,'BLOCKED');assert.equal(replacementRequests,0);assert.equal(fs.existsSync(path.join(root,'state','xi-io','cli')),false);}
  assert.equal(replacementRequests,0);
 }finally{await stop(origin);await stop(replacement);fs.rmSync(root,{recursive:true,force:true});}
});
for(const endpoint of ['', 'not-a-url', 'https://127.0.0.1:11434', 'http://localhost:11434', 'http://example.invalid:11434', 'http://user:secret@127.0.0.1:11434', 'http://127.0.0.1:11434/path', 'http://127.0.0.1:11434/?token=secret', 'http://127.0.0.1:11434/#secret'])test(`invalid explicit model deployment refuses ${endpoint}`,async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'xi-model-invalid-'));
 try{
  const status=(await invoke(root,endpoint,true)).value;
  const turn=(await invoke(root,endpoint)).value;
  assert.equal(status.ollama_state,'DEPLOYMENT_INVALID');
  assert.equal(status.ollama_endpoint,null);
  assert.equal(turn.status,'BLOCKED');
  assert.equal(turn.first_red,'OLLAMA_DEPLOYMENT_INVALID');
  assert.equal(JSON.stringify({status,turn}).includes('secret'),false);
  assert.equal(fs.existsSync(path.join(root,'state','xi-io','cli')),false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('absent model setting preserves existing default without contacting a provider',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'xi-model-default-'));
 try{
  const child=spawn(process.execPath,['--input-type=module','-e',`globalThis.fetch=async()=>{throw Error('TEST_NO_NETWORK');};const {localRuntimeStatus}=await import(${JSON.stringify(new URL('../bin/xi-local-agent.mjs',import.meta.url).href)});console.log(JSON.stringify(await localRuntimeStatus()));`],{cwd:root,env:Object.fromEntries(Object.entries(process.env).filter(([key])=>key!=='OLLAMA_HOST'))});
  let out='';for await(const chunk of child.stdout)out+=chunk;
  const result=JSON.parse(out);assert.equal(result.ollama_endpoint,'http://127.0.0.1:11434');assert.equal(result.ollama_state,'UNREACHABLE');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

// The model may emit an actual native absolute path even when asked for a relative one.
// A denied read cannot be credited as a fulfilled one-shot task.
for(const scenario of ['exact-absolute','relative','outside','drive-relative','alternate-stream','case-alias','junction'])test(`native workspace read ${scenario}`,async()=>{
 if(process.platform!=='win32')return;
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'xi-workspace-read-'));
 const real=path.join(root,'README.md');fs.writeFileSync(real,'# Exact heading\nmore\n');
 const outside=path.join(path.dirname(root),path.basename(root)+'-outside');fs.mkdirSync(outside);fs.writeFileSync(path.join(outside,'README.md'),'# Outside\n');
 let candidate=real;let requests=0;let observed=null;
 if(scenario==='relative')candidate='README.md';
 if(scenario==='alternate-stream')candidate='README.md:foreign';
 if(scenario==='outside')candidate=path.join(outside,'README.md');
 if(scenario==='drive-relative')candidate=path.parse(real).root.slice(0,2)+'README.md';
 if(scenario==='case-alias')candidate=path.join(root,'readme.md');
 if(scenario==='junction'){fs.symlinkSync(outside,path.join(root,'junction'),'junction');candidate=path.join(root,'junction','README.md');}
 const server=http.createServer(async(req,res)=>{let raw='';for await(const chunk of req)raw+=chunk;const msg=JSON.parse(raw);requests++;res.setHeader('content-type','application/json');
   if(requests===1)res.end(JSON.stringify({message:{role:'assistant',content:'',tool_calls:[{function:{name:'read_workspace_text_file',arguments:{path:candidate,line:1,limit:1}}}]}}));
   else{observed=JSON.parse(msg.messages.at(-1).content);res.end(JSON.stringify({message:{role:'assistant',content:['exact-absolute','relative'].includes(scenario)?'# Exact heading':'Unable to read the file.'}}));}
 });
 try{
  const result=await invoke(root,await listen(server),false,'Use read_workspace_text_file, read README.md line 1 limit 1.');
  assert.equal(requests,2);
  if(['exact-absolute','relative'].includes(scenario)){assert.equal(result.value.status,'PASS_LOCAL');assert.equal(observed.content,'# Exact heading');assert.equal(observed.context_bytes,15);}
  else{assert.equal(observed.state,'BLOCKED');assert.notEqual(result.code,0);assert.equal(result.value.status,'BLOCKED');assert.match(result.value.first_red,/LOCAL_MODEL_READ_REFUSED/);}
 }finally{await stop(server);fs.rmSync(root,{recursive:true,force:true});fs.rmSync(outside,{recursive:true,force:true});}
});

test('explicitly requested read cannot PASS_LOCAL with no tool completion',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'xi-no-workspace-read-'));
 const server=http.createServer((req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({message:{role:'assistant',content:'# Invented heading'}}));});
 try{const result=await invoke(root,await listen(server),false,'Use the read_workspace_text_file tool to read README.md.');assert.notEqual(result.code,0);assert.equal(result.value.status,'BLOCKED');assert.equal(result.value.first_red,'LOCAL_MODEL_READ_NOT_COMPLETED');}
 finally{await stop(server);fs.rmSync(root,{recursive:true,force:true});}
});
