import test from 'node:test';
import assert from 'node:assert/strict';
import {reopenAuthorizedHeadlessStructuredRecord,FRAMEWORK_READER_SCHEMA} from '../src/dataforge/authorized-record-read-client.mjs';
import {openInstalledAuthorizedHeadlessReader} from '../src/dataforge/installed-headless-reader.mjs';
const matterRef='matter:disposable-account-1',recordRef='ws:contact:disposable-1';
const base={
  ok:true,schema:'xiio.sam_law.binder-fact-receiving/v1',
  state:'FRESH_OWNER_RECORD_MATCHED',matterRef,recordRef,
  versionRef:'version:sha256:'+'b'.repeat(64),
  recordGeneration:'generation:sha256:'+'b'.repeat(64),
  sourceLineageRef:'lineage:sha256:'+'c'.repeat(64),
  payloadDigest:'sha256:'+'a'.repeat(64),readContextRef:'read:disposable',
  binsRefs:[],payload:{private:'DO_NOT_EXPOSE'},
  authority_granted:false,provider_effect:false,writes:0,
};
const wrap=row=>({schema:FRAMEWORK_READER_SCHEMA,reopenSelected:async()=>row});
const run=reader=>reopenAuthorizedHeadlessStructuredRecord({matterRef,recordRef,reader});
test('missing installed Framework headless binding refuses before touching source',async()=>{
  await assert.rejects(openInstalledAuthorizedHeadlessReader({}),/HEADLESS_SESSION_BINDING_UNBOUND/);
  await assert.rejects(run(null),/HEADLESS_SESSION_BINDING_UNBOUND/);
});
test('request has no caller-supplied token, tenant, session or Ward grant',async()=>{
  let passed;
  const result=await run({schema:FRAMEWORK_READER_SCHEMA,reopenSelected:async x=>{passed=x;return base;}});
  assert.deepEqual(Object.keys(passed).sort(),['matterRef','operation','recordRef','requireFreshSession','schema'].sort());
  assert.equal(passed.requireFreshSession,true);
  assert.equal(result.payload,undefined);
  assert.equal(JSON.stringify(result).includes('DO_NOT_EXPOSE'),false);
  assert.equal(result.bins_custody_qualified,false);
  assert.equal(result.fresh_session_qualified,false);
  assert.equal(result.account_isolation_qualified,false);
});
test('foreign matter, wrong version, digest, and false authority claims refuse',async()=>{
  for(const change of [
    {matterRef:'matter:foreign'},{recordRef:'ws:foreign'},
    {payloadDigest:'bad'},{versionRef:'wrong'},
    {state:'ERROR'},{authority_granted:true},{provider_effect:true},{writes:1},
  ]) await assert.rejects(run(wrap({...base,...change})),/HEADLESS_RECORD_READBACK_MISMATCH/);
});
test('request rejects arbitrary matter/record selectors',async()=>{
  await assert.rejects(reopenAuthorizedHeadlessStructuredRecord({matterRef:'tenant:disposable',recordRef,reader:wrap(base)}),/STRUCTURED_RECORD_EXACT_TARGET_REQUIRED/);
  await assert.rejects(reopenAuthorizedHeadlessStructuredRecord({matterRef,recordRef:'foreign',reader:wrap(base)}),/STRUCTURED_RECORD_EXACT_TARGET_REQUIRED/);
});
test('typed refusals retained, arbitrary provider secrets not printed',async()=>{
  await assert.rejects(run({schema:FRAMEWORK_READER_SCHEMA,reopenSelected:async()=>{throw new Error('REQUEST_SCOPE_GRANT_UNVERIFIED');}}),/REQUEST_SCOPE_GRANT_UNVERIFIED/);
  await assert.rejects(run({schema:FRAMEWORK_READER_SCHEMA,reopenSelected:async()=>{throw new Error('secret session value');}}),/HEADLESS_RECORD_READ_REFUSED/);
});
