#!/usr/bin/env node
import assert from 'node:assert/strict';
import { reduceMultiplicativeFactors, compileTransitionProofMatrix } from '../src/evaluation/transition-proof-reducer.mjs';

let falseGreen=0;
for(let i=0;i<100;i++){
  const mask=i%8;
  const values=[Boolean(mask&1),Boolean(mask&2),Boolean(mask&4)];
  const r=reduceMultiplicativeFactors([
    {id:'ZED_RUNNING',value:values[0],evidence_ref:'e1'},
    {id:'ACP_SPAWNED',value:values[1],evidence_ref:'e2'},
    {id:'ACP_SESSION_DELTA',value:values[2],evidence_ref:'e3'},
  ]);
  const expected=values.every(Boolean)?1:0;
  if(r.product!==expected) falseGreen++;
  assert.equal(r.product,expected);
  if(expected===0){
    const first=['ZED_RUNNING','ACP_SPAWNED','ACP_SESSION_DELTA'][values.findIndex(v=>!v)];
    assert.equal(r.first_zero,first);
    const firstIndex=r.rows.findIndex(x=>x.id===first);
    assert.ok(r.rows.slice(firstIndex+1).every(x=>x.state==='N_A_DOWNSTREAM'));
  }
}
assert.equal(falseGreen,0);

const transitions=['T1_LOAD','T2_SPAWN','T3_SESSION'];
const planes=['SOURCE','PROCESS','READBACK'];
const proven=transitions.map(t=>t+'::SOURCE');
const matrix=compileTransitionProofMatrix({
  transitions,proof_planes:planes,proven_cell_ids:proven,
  cells:[
    {id:'T1_LOAD::PROCESS',state:'WAIT'},
    {id:'T1_LOAD::READBACK',state:'WAIT'},
    {id:'T2_SPAWN::PROCESS',state:'WAIT'},
    {id:'T2_SPAWN::READBACK',state:'WAIT'},
    {id:'T3_SESSION::PROCESS',state:'WAIT'},
    {id:'T3_SESSION::READBACK',state:'WAIT'},
  ],
});
assert.equal(matrix.original_denominator,9);
assert.equal(matrix.proven_factor_count,3);
assert.equal(matrix.active_denominator,6);
assert.equal(matrix.false_green_count,0);
console.log('TRANSITION_PROOF_REDUCER_100S=PASS cases=100 false_green=0 matrix=9 proven=3 active=6');

let coveragePassed=0;
for(const [transitions,planes] of [
 [['release-a','reopen-a'],['source','native-os-alpha','local-provider-z','model-m12']],
 [['install-v9','launch-v9','resume-v9'],['source','native-os-beta','provider-q4','model-s7','offline']]
]){
 const ids=transitions.flatMap(t=>planes.map(p=>t+'::'+p));
 const special=ids.at(-1);
 const cells=ids.map(id=>({id,state:'PASS',evidence_ref:'fixture:'+id}));
 const compile=(last,proven=[])=>compileTransitionProofMatrix({transitions,proof_planes:planes,proven_cell_ids:proven,cells:[...cells.slice(0,-1),{id:special,...last}]});
 for(const [name,fn] of [
 ['missing N_A',()=>{const r=compile({state:'N_A_WITH_EVIDENCE'});assert.equal(r.state,'WAIT');assert.equal(r.closed_count,ids.length-1);assert.equal(r.active_denominator,1);assert.equal(r.false_green_count,1)}],
 ['blank N_A',()=>{const r=compile({state:'N_A_WITH_EVIDENCE',evidence_ref:' '});assert.equal(r.state,'WAIT');assert.equal(r.closed_count,ids.length-1)}],
 ['unknown N_A',()=>{const r=compile({state:'N_A_WITH_EVIDENCE',evidence_ref:'UNKNOWN'});assert.equal(r.state,'WAIT');assert.equal(r.closed_count,ids.length-1)}],
 ['object N_A',()=>{const r=compile({state:'N_A_WITH_EVIDENCE',evidence_ref:{ref:'fixture:unbound'}});assert.equal(r.state,'WAIT');assert.equal(r.closed_count,ids.length-1)}],
 ['missing PASS',()=>{const r=compile({state:'PASS'});assert.equal(r.state,'WAIT');assert.equal(r.closed_count,ids.length-1);assert.equal(r.active_denominator,1);assert.equal(r.false_green_count,1)}],
 ['explicit applicability evidence',()=>{const r=compile({state:'N_A_WITH_EVIDENCE',evidence_ref:'fixture:verified-applicability'});assert.equal(r.state,'PASS');assert.equal(r.closed_count,ids.length);assert.equal(r.active_denominator,0)}],
 ['required plane unknown',()=>{const r=compile({state:'UNKNOWN'});assert.equal(r.state,'WAIT');assert.equal(r.closed_count,ids.length-1);assert.equal(r.active_denominator,1)}],
 ['declared plane absent',()=>{const r=compileTransitionProofMatrix({transitions,proof_planes:planes,cells:cells.slice(0,-1)});assert.equal(r.state,'WAIT');assert.equal(r.original_denominator,ids.length);assert.equal(r.active_denominator,1)}],
 ['pre-proven supplied cell',()=>{const r=compile({state:'WAIT'},[special]);assert.equal(r.state,'PASS');assert.equal(r.closed_count,ids.length);assert.equal(r.proven_factor_count,1)}]
 ]){
 try{fn();coveragePassed++;console.log('PASS matrix',ids.length,name)}catch(e){console.error('FAIL matrix',ids.length,name,e.message);process.exitCode=1}
 }
}
console.log('PLATFORM_PROVIDER_MODEL_PROOF_FIXTURE='+coveragePassed+'/18');

function checkStatusLabels(compileTransitionProofMatrix){
 let passed=0,total=0;
 // Protocol state labels supplied as bare strings are not proof coordinates.
 const statusLabels=['DECLARED','IMPLEMENTED','APPLICABLE','QUALIFIED','CURRENT','AUTHORIZED','OBSERVED_VERIFIED','AVAILABLE','DEGRADED','BLOCKED','UNKNOWN','N_A','UNBOUND','UNRESOLVED','PENDING','NOT_PROVEN','NULL','NONE','UNVERIFIED','SUPPLIED_UNVERIFIED','NOT_VERIFIED','NOT_RUN','SKIPPED','NOT_APPLICABLE','N_A_WITH_EVIDENCE','PASS','FAIL','WAIT','PARTIAL','STALE','VERIFIED','UNAVAILABLE','REFUSED','STRUCTURAL_ONLY','CURRENT_SUPPORTED','N_A_DOWNSTREAM'];
 for(const [transitions,proof_planes] of [[['receive-x'],['os:q','provider:β','model:γ']],[['stage-y','fresh-reopen-y'],['os:z','provider:δ','model:η','offline']]]){
  const ids=transitions.flatMap(t=>proof_planes.map(p=>t+'::'+p));
  const original=ids.map(id=>({id,state:'PASS',evidence_ref:'fixture://peer/'+id}));
  const run=(label,fn)=>{total++;try{fn();passed++;}catch(e){console.error('FAIL',ids.length,label,e.message.replace(/\n/g,' '));}};
  const compile=(cells,proven_cell_ids=[])=>compileTransitionProofMatrix({transitions,proof_planes,cells,proven_cell_ids});
  const verify=(state,ref,idx)=>{const cells=original.map(c=>({...c}));Object.assign(cells[idx],{state,evidence_ref:ref});const r=compile(cells);assert.equal(r.state,'WAIT');assert.equal(r.original_denominator,ids.length);assert.equal(r.active_denominator,1);assert.equal(r.closed_count,ids.length-1);assert.equal(r.false_green_count,1);assert.equal(r.active_cells[0].id,ids[idx]);assert.equal(r.active_cells[0].state,'WAIT');};
  for(const [i,label] of ['UNVERIFIED','NOT_RUN','N_A'].entries()) {
   for(const state of ['PASS','N_A_WITH_EVIDENCE']){
    run('original 12 '+state+' '+label,()=>verify(state,label,i));
   }
  }
  for(const [i,label] of statusLabels.entries())for(const state of ['PASS','N_A_WITH_EVIDENCE'])for(const ref of [label,label.toLowerCase(),' '+label+'\t']){
   run('sentinel '+state+' '+JSON.stringify(ref),()=>verify(state,ref,i%ids.length));
  }
  for(const state of ['PASS','N_A_WITH_EVIDENCE']){
   for(const ref of ['fixture://UNVERIFIED','receipt:NOT_RUN:historical','fixture://N_A','fixture:CURRENT']){
    run('typed '+state+' '+ref,()=>{const cells=original.map(c=>({...c}));Object.assign(cells[1],{state,evidence_ref:ref});const r=compile(cells);assert.equal(r.state,'PASS');assert.equal(r.closed_count,ids.length);assert.equal(r.active_denominator,0);});
   }
  }
  run('preproven sibling cannot excuse status',()=>{const cells=original.map(c=>({...c}));Object.assign(cells[1],{state:'PASS',evidence_ref:'UNVERIFIED'});const r=compile(cells,[ids[0]]);assert.equal(r.state,'WAIT');assert.equal(r.active_denominator,1);assert.equal(r.proven_factor_count,1);});
  run('explicit preproved declared cell separate',()=>{const r=compile(original.slice(0,-1),[ids.at(-1)]);assert.equal(r.state,'PASS');assert.equal(r.active_denominator,0);assert.equal(r.proven_factor_count,1);});
 }
 console.log('STATUS_ONLY_PROOF_FIXTURE='+passed+'/'+total);
 return {passed,total};
}

const statusResult=checkStatusLabels(compileTransitionProofMatrix);
if(statusResult.passed!==statusResult.total)process.exitCode=1;
