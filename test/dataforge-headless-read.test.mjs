import test from 'node:test';
import assert from 'node:assert/strict';
import {reopenAuthorizedHeadlessStructuredRecord,FRAMEWORK_READER_SCHEMA} from '../src/dataforge/authorized-record-read-client.mjs';
import {openInstalledAuthorizedHeadlessReader,resolveHeadlessReaderBinding,parseDataForgeReopenArgs,runDataForgeReopen} from '../src/dataforge/installed-headless-reader.mjs';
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

test('owner-selected binding coordinates admit canonical native paths, not drive-relative or network paths',()=>{
  const g='a'.repeat(40);
  const select=(receipt,platform)=>resolveHeadlessReaderBinding({
    XIIO_HEADLESS_DATAFORGE_BINDING_RECEIPT:receipt,
    XIIO_HEADLESS_DATAFORGE_GENERATION:g,
  },platform);
  assert.deepEqual(select('/var/lib/xiio/binding.json','linux'),{receipt:'/var/lib/xiio/binding.json',generation:g});
  const windows=String.raw`F:\xi-io\installer\binding.json`;
  assert.deepEqual(select(windows,'win32'),{receipt:windows,generation:g});
  for(const value of [String.raw`F:binding.json`,String.raw`\binding.json`,String.raw`\\server\share\binding.json`,String.raw`F:\one\..\binding.json`,'/tmp/binding.json','F:/binding.json','F:\\',String.raw`F:\xi-io\NUL.json`,String.raw`F:\xi-io\binding.json.`,String.raw`F:\xi-io\COM1\binding.json`,String.raw`F:\xi-io\bad?name.json`]){
    assert.throws(()=>select(value,'win32'),/HEADLESS_SESSION_BINDING_UNBOUND/);
  }
  for(const value of ['relative.json','/tmp/../binding.json','/tmp/binding.json\n','/tmp/binding/','/']){
    assert.throws(()=>select(value,'linux'),/HEADLESS_SESSION_BINDING_UNBOUND/);
  }
});
test('Windows owner coordinates cannot reach the generic Installer importer',async()=>{
  const prior=Object.getOwnPropertyDescriptor(process,'platform');
  Object.defineProperty(process,'platform',{...prior,value:'win32'});
  try{
    await assert.rejects(openInstalledAuthorizedHeadlessReader({}),{code:'HEADLESS_SESSION_BINDING_UNBOUND'});
    const env={XIIO_HEADLESS_DATAFORGE_BINDING_RECEIPT:String.raw`F:\xi-io-fixture\binding.json`,
      XIIO_HEADLESS_DATAFORGE_GENERATION:'a'.repeat(40)};
    assert.deepEqual(resolveHeadlessReaderBinding(env),{receipt:env.XIIO_HEADLESS_DATAFORGE_BINDING_RECEIPT,generation:env.XIIO_HEADLESS_DATAFORGE_GENERATION});
    await assert.rejects(openInstalledAuthorizedHeadlessReader(env),{code:'HEADLESS_SESSION_NATIVE_INSTALLER_REQUIRED'});
  }finally{Object.defineProperty(process,'platform',prior);}
});
test('a namespace prefix alone is not an exact record or matter identity',async()=>{
  let reads=0;
  const reader={schema:FRAMEWORK_READER_SCHEMA,reopenSelected:async()=>{reads++;return base;}};
  await assert.rejects(reopenAuthorizedHeadlessStructuredRecord({matterRef:'matter:',recordRef,reader}),/STRUCTURED_RECORD_EXACT_TARGET_REQUIRED/);
  await assert.rejects(reopenAuthorizedHeadlessStructuredRecord({matterRef,recordRef:'ws:',reader}),/STRUCTURED_RECORD_EXACT_TARGET_REQUIRED/);
  assert.equal(reads,0);
});
test('CLI selector validation runs before the installed owner factory, including repeats and extra flags',async()=>{
  const args=['dataforge','reopen','--matter',matterRef,'--record',recordRef];
  assert.deepEqual(parseDataForgeReopenArgs(args),{matterRef,recordRef});
  assert.deepEqual(parseDataForgeReopenArgs(['dataforge','reopen','--record='+recordRef,'--matter='+matterRef]),{matterRef,recordRef});
  let opens=0,reads=0;
  const openReader=async()=>{opens++;return {schema:FRAMEWORK_READER_SCHEMA,reopenSelected:async()=>{reads++;return base;}};};
  for(const invalid of [
    [...args,'--matter','matter:other'],[...args,'--record='+recordRef],
    [...args,'--tenant','tenant:other'],[...args,'--token','not-a-real-token'],
    ['dataforge','reopen','--matter','matter:','--record',recordRef],
    ['dataforge','reopen','--matter',matterRef,'--record','ws:'],
    ['dataforge','reopen','--matter',matterRef],
  ]){
    const result=await runDataForgeReopen(invalid,{openReader});
    assert.equal(result.state,'BLOCKED');
    assert.equal(result.first_red,'STRUCTURED_RECORD_EXACT_TARGET_REQUIRED');
    assert.equal(result.writes,0);
  }
  assert.equal(opens,0);
  const valid=await runDataForgeReopen(args,{openReader});
  assert.equal(opens,1);assert.equal(reads,1);
  assert.equal(valid.state,'PARTIAL');
  assert.equal(valid.recordRef,recordRef);
  assert.equal(valid.payload,undefined);
  assert.equal(valid.account_isolation_qualified,false);
  assert.equal(valid.provider_effect,false);
});
test('valid request with unavailable real installed binding stays blocked',async()=>{
  const result=await runDataForgeReopen(['dataforge','reopen','--matter',matterRef,'--record',recordRef],{
    openReader:()=>openInstalledAuthorizedHeadlessReader({}),
  });
  assert.equal(result.state,'BLOCKED');
  assert.equal(result.first_red,'HEADLESS_SESSION_BINDING_UNBOUND');
  assert.equal(result.writes,0);
});

const pinnedSelection={matterRef,recordRef,versionRef:base.versionRef,recordGeneration:base.recordGeneration,
  sourceLineageRef:base.sourceLineageRef,payloadDigest:base.payloadDigest};
test('selected version, generation, lineage and digest are an indivisible exact read target',async()=>{
  let calls=0;
  const reader={schema:FRAMEWORK_READER_SCHEMA,reopenSelected:async request=>{
    calls++;
    for(const [key,value] of Object.entries(pinnedSelection))assert.equal(request[key],value);
    assert.equal(request.requireFreshSession,true);
    assert.equal(request.tenantRef,undefined);
    assert.equal(request.token,undefined);
    return base;
  }};
  const result=await reopenAuthorizedHeadlessStructuredRecord({...pinnedSelection,reader});
  assert.equal(result.exact_version_matched,true);
  assert.equal(result.fresh_session_qualified,false);
  assert.equal(result.account_isolation_qualified,false);
  assert.equal(result.provider_effect,false);
  assert.equal(calls,1);
  for(const key of ['versionRef','recordGeneration','sourceLineageRef','payloadDigest']){
    const omitted={...pinnedSelection};delete omitted[key];
    await assert.rejects(reopenAuthorizedHeadlessStructuredRecord({...omitted,reader}),/STRUCTURED_RECORD_VERSION_TARGET_INCOMPLETE/);
  }
  assert.equal(calls,1);
});
test('all syntactically valid different-version readbacks refuse when pinned',async()=>{
  const mismatches={
    versionRef:'version:sha256:'+'d'.repeat(64),
    recordGeneration:'generation:sha256:'+'d'.repeat(64),
    sourceLineageRef:'lineage:sha256:'+'d'.repeat(64),
    payloadDigest:'sha256:'+'d'.repeat(64),
  };
  for(const [key,value] of Object.entries(mismatches)){
    const reader=wrap({...base,[key]:value});
    await assert.rejects(reopenAuthorizedHeadlessStructuredRecord({...pinnedSelection,reader}),/HEADLESS_RECORD_VERSION_MISMATCH/);
  }
  const latest=await run(wrap({...base,...mismatches}));
  assert.equal(latest.exact_version_matched,false);
  assert.equal(latest.state,'READBACK_OBSERVED_NOT_GATE_QUALIFIED');
});
test('CLI accepts complete exact version flags, refuses partial flags before opening the owner',async()=>{
  const prefix=['dataforge','reopen','--matter',matterRef,'--record',recordRef];
  const four=['--version-ref',base.versionRef,'--record-generation',base.recordGeneration,
    '--source-lineage-ref',base.sourceLineageRef,'--payload-digest',base.payloadDigest];
  let opens=0;
  const openReader=async()=>{opens++;return wrap(base);};
  for(let end=2;end<four.length;end+=2){
    const result=await runDataForgeReopen([...prefix,...four.slice(0,end)],{openReader});
    assert.equal(result.first_red,'STRUCTURED_RECORD_VERSION_TARGET_INCOMPLETE');
  }
  assert.equal(opens,0);
  const result=await runDataForgeReopen([...prefix,...four],{openReader});
  assert.equal(result.state,'PARTIAL');
  assert.equal(result.exact_version_matched,true);
  assert.equal(opens,1);
  const selector=await runDataForgeReopen(prefix,{openReader});
  assert.equal(selector.exact_version_matched,false);
});

test('non-string digest cannot be coerced into a verified record observation',async()=>{
  let coercions=0;
  const digest={toString(){coercions++;return base.payloadDigest;}};
  await assert.rejects(run(wrap({...base,payloadDigest:digest})),/HEADLESS_RECORD_READBACK_MISMATCH/);
  assert.equal(coercions,0);
});
