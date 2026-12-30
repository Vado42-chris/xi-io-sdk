#!/usr/bin/env node
import assert from 'node:assert/strict';
import {
  validateUniversalArtifact,executeUniversalPrimitiveOperation,resolveUniversalContextualTools,
  describeUniversalContextualTools,compileUniversalToolProjection,
  extractUniversalTemplateRig,compileUniversalProjection,reverseUniversalProjectionReadback
} from '../src/flatpack/universal-primitive.mjs';

const ops=['SELECT','INSPECT','MOVE','RESIZE','TRANSFORM','DUPLICATE','DELETE'];
const primitive=(identity,semantic_type)=>({identity,semantic_type,coordinates:{value:identity,axis:['x','y','z'],scale:'5s',plane:'plane:one',direction:'forward',orientation:'screen',projection:'article'},relationships:[],operations:ops,provenance:{source:'fixture'},authority:{visibility:'PUBLIC',effect_ceiling:'READ_ONLY'},state:'CURRENT',version:'1',projection:['article','microsite'],geometry:{x:0,y:0,width:100,height:40},content:{text:identity},style:{}});
const doc={
 schema:'xiio.flatpack/v1',
 artifact:{artifact_ref:'artifact:one',version_ref:'version:one@1',template_ref:'template:one'},
 shared_flatplane:{plane_ref:'plane:one',scale:'5s',domain_ref:'domain:one',patch_refs:['patch:a','patch:b']},
 parametric_domain:{domain_ref:'domain:one',axes:['x','y','z','order']},
 continuity_constraints:{adjacency:[['patch:a','patch:b']],constraint_continuity:['position'],stable_primitive_refs:true},
 local_control_patches:[
  {patch_ref:'patch:a',plane_ref:'plane:one',domain_window:{x:[0,.5],y:[0,1]},primitive_refs:['p:headline']},
  {patch_ref:'patch:b',plane_ref:'plane:one',domain_window:{x:[.5,1],y:[0,1]},primitive_refs:['p:image']}
 ],
 seam_equivalence:[{seam_ref:'seam:a-b',left_patch_ref:'patch:a',right_patch_ref:'patch:b',shared_boundary:{axis:'x',value:.5},state:'PASS'}],
 primitives:[primitive('p:headline','heading'),primitive('p:image','image')],
 extrusions:[{extrusion_ref:'x:image',patch_ref:'patch:b',primitive_ref:'p:image',z_depth:1,orientation:'screen',direction:'positive'}],
 projection_recipes:[
  {projection_ref:'projection:microsite',kind:'microsite',artifact_ref:'artifact:one',primitive_refs:['p:headline','p:image']},
  {projection_ref:'projection:hex',kind:'hex',artifact_ref:'artifact:one',primitive_refs:['p:headline','p:image']}
 ],
 lineage:{source_generation:'fixture:g1',parent_version_ref:null,digest:'fixture'},
 authority:{visibility:'PUBLIC',effect_ceiling:'READ_ONLY'},receipts:[],
 metadata:{article_ref:'article:one',template_defaults:{density:'comfortable'},responsive_rules:{narrow:'stack',wide:'columns'},
  contextual_tools:[
    {tool_ref:'tool:text',name:'Typography',owner:'SDK',category:'Create & edit',description:'Edit the selected text directly on the same addressable primitive used by AI.',outcome:'Change words and typographic scale without forking the artifact.',admitted:true,public_safe:true,when_semantic_types:['heading'],operations:['TRANSFORM'],controls:[{control_ref:'control:text',label:'Text',kind:'textarea',binding:'content.text'},{control_ref:'control:font-size',label:'Size',kind:'number',binding:'style.fontSize'}],article:{title:'Typography',summary:'Direct text editing on one shared primitive.',tags:['text','wysiwyg']},publisher:{slug:'typography',route:'/tools/typography/',cta_label:'Explore typography',service_category:'Create & edit'}},
    {tool_ref:'tool:fake',owner:'UNKNOWN',admitted:false,when_semantic_types:[],operations:['EXECUTE']}
  ],
  contextual_settings:[{setting_ref:'setting:density',owner:'ARTICLES',admitted:true,value:'comfortable'}]}
};
assert.equal(validateUniversalArtifact(doc).ok,true);
// Same string-reference relationship rule as the canonical flatpack validator.
const related=structuredClone(doc);related.primitives[0].relationships=['p:image'];
assert.equal(validateUniversalArtifact(related).ok,true);
assert.deepEqual(extractUniversalTemplateRig(related).primitive_graph[0].relationships,['p:image']);
const unresolved=structuredClone(related);unresolved.primitives[0].relationships.push('p:unknown');
assert.equal(validateUniversalArtifact(unresolved).first_red,'PRIMITIVE_IDENTITY');
assert.throws(()=>extractUniversalTemplateRig(unresolved),/SOURCE_INVALID:PRIMITIVE_IDENTITY/);
assert.throws(()=>compileUniversalProjection(unresolved,'projection:microsite'),/SOURCE_INVALID:PRIMITIVE_IDENTITY/);
const missingRelationships=structuredClone(related);delete missingRelationships.primitives[0].relationships;
assert.equal(validateUniversalArtifact(missingRelationships).first_red,'PRIMITIVE_IDENTITY');
const normalizedCollision=structuredClone(related);
normalizedCollision.primitives.push({...structuredClone(related.primitives[0]),identity:' p:headline '});
assert.equal(validateUniversalArtifact(normalizedCollision).first_red,'PRIMITIVE_IDENTITY');
assert.equal(normalizedCollision.primitives.at(-1).identity,' p:headline ');
// Do not invent deduplication or typed-edge semantics absent from that contract.
const repeated=structuredClone(related);repeated.primitives[0].relationships.push('p:image');
assert.equal(validateUniversalArtifact(repeated).ok,true);
assert.deepEqual(extractUniversalTemplateRig(repeated).primitive_graph[0].relationships,['p:image','p:image']);
assert.deepEqual(compileUniversalProjection(repeated,'projection:microsite').blocks[0].relationship_refs,['p:image','p:image']);
const unknownPrimitive=structuredClone(related);unknownPrimitive.primitives[0].state='UNKNOWN';
const unknownProjection=compileUniversalProjection(unknownPrimitive,'projection:microsite');
assert.equal(unknownProjection.blocks[0].state,'UNKNOWN');
assert.equal(reverseUniversalProjectionReadback(unknownPrimitive,unknownProjection).ok,true);
const omittedUnknown=structuredClone(unknownProjection);delete omittedUnknown.blocks[0].state;
assert.equal(reverseUniversalProjectionReadback(unknownPrimitive,omittedUnknown).first_red,'PROJECTION_BLOCK_CONTENT');
const unknownSeam=structuredClone(related);unknownSeam.seam_equivalence[0].state='UNKNOWN';
assert.equal(validateUniversalArtifact(unknownSeam).first_red,'SEAM_CONTINUITY');
assert.equal(unknownSeam.seam_equivalence[0].state,'UNKNOWN');
const human=executeUniversalPrimitiveOperation(doc,{operation_ref:'op:h1',actor:{kind:'human',ref:'person:owner'},primitive_ref:'p:headline',operation:'TRANSFORM',args:{path:'content.text',value:'Human edit'}});
const ai=executeUniversalPrimitiveOperation(human.artifact,{operation_ref:'op:a1',actor:{kind:'ai',ref:'agent:ibal'},primitive_ref:'p:headline',operation:'TRANSFORM',args:{path:'style.font_size',value:48}});
assert.equal(human.receipt.primitive_ref,ai.receipt.primitive_ref);
assert.equal(human.receipt.bins_digest_state,'PENDING_BINS_CUSTODY');
assert.equal(human.receipt.before_digest_ref,null);
assert.equal(ai.receipt.after_digest_ref,null);
const created=executeUniversalPrimitiveOperation(ai.artifact,{operation_ref:'op:h:create',actor:{kind:'human',ref:'person:owner'},operation:'CREATE',args:{patch_ref:'patch:a',projection_refs:['projection:microsite','projection:hex'],primitive:primitive('p:new','paragraph')}});
assert.ok(created.artifact.primitives.some(x=>x.identity==='p:new'));
const duplicated=executeUniversalPrimitiveOperation(created.artifact,{operation_ref:'op:a:duplicate',actor:{kind:'ai',ref:'agent:ibal'},primitive_ref:'p:new',operation:'DUPLICATE',args:{new_identity:'p:new-copy'}});
assert.ok(duplicated.artifact.primitives.some(x=>x.identity==='p:new-copy'));
const ordered=executeUniversalPrimitiveOperation(duplicated.artifact,{operation_ref:'op:h:order',actor:{kind:'human',ref:'person:owner'},primitive_ref:'p:new-copy',operation:'TRANSFORM',args:{path:'metadata.order',value:7}});
assert.equal(ordered.artifact.primitives.find(x=>x.identity==='p:new-copy').metadata.order,7);
assert.equal(ordered.artifact.primitives.find(x=>x.identity==='p:new-copy').extrusion_z,undefined);
const deleted=executeUniversalPrimitiveOperation(ordered.artifact,{operation_ref:'op:a:delete',actor:{kind:'ai',ref:'agent:ibal'},primitive_ref:'p:new-copy',operation:'DELETE'});
assert.equal(deleted.artifact.primitives.some(x=>x.identity==='p:new-copy'),false);
const z2=resolveUniversalContextualTools(deleted.artifact,['p:headline']);
assert.deepEqual(z2.tools.map(x=>x.tool_ref),['tool:text']);
assert.equal(z2.tools[0].name,'Typography');
assert.equal(z2.tools[0].description.startsWith('Edit the selected text'),true);
assert.equal(z2.tools[0].controls[0].binding,'content.text');
const described=describeUniversalContextualTools(deleted.artifact,['p:headline']);
assert.equal(described.schema,'xiio.sdk.contextual-tool-description/v1');
assert.equal(described.tools[0].publisher.service_category,'Create & edit');
const toolProjection=compileUniversalToolProjection(deleted.artifact,'tool:text','microsite');
assert.equal(toolProjection.schema,'xiio.sdk.publisher-tool-projection/v1');
assert.equal(toolProjection.tool.tool_ref,'tool:text');
assert.equal(toolProjection.tool.article.title,'Typography');
assert.equal(toolProjection.effect_ceiling,0);
const rig=extractUniversalTemplateRig(deleted.artifact);
assert.equal(rig.primitive_graph.length,3);
assert.equal(rig.slots.length,2);
assert.equal(rig.projection_recipes.length,2);
const projection=compileUniversalProjection(deleted.artifact,'projection:microsite');
assert.ok(projection.primitive_refs.includes('p:new'));
assert.equal(reverseUniversalProjectionReadback(deleted.artifact,projection).same_source_ids,true);
assert.equal(projection.lineage.source_generation,'fixture:g1');
const sourceBeforeReadback=structuredClone(deleted.artifact),projectionBeforeReadback=structuredClone(projection);
const readbackHostiles=[
 ['empty claimed denominator',p=>{p.primitive_refs=[];p.blocks=[];}],
 ['omitted primitive',p=>{p.primitive_refs.pop();p.blocks.pop();}],
 ['duplicate primitive',p=>p.primitive_refs.push(p.primitive_refs[0])],
 ['unknown primitive',p=>p.primitive_refs.push('p:unknown')],
 ['missing refs',p=>{delete p.primitive_refs;}],
 ['missing blocks',p=>{delete p.blocks;}],
 ['omitted block',p=>p.blocks.pop()],
 ['duplicate block',p=>p.blocks.push(structuredClone(p.blocks[0]))],
 ['unknown block',p=>{p.blocks[0].primitive_ref='p:unknown';}],
 ['unknown recipe',p=>{p.projection_ref='projection:unknown';}],
 ['wrong kind',p=>{p.projection_kind='hex';}],
 ['wrong schema',p=>{p.schema='xiio.sdk.publisher-tool-projection/v1';}],
 ['wrong artifact',p=>{p.artifact_ref='artifact:other';}],
 ['wrong template',p=>{p.template_rig_ref='template:other';}],
 ['wrong Article route',p=>{p.article_ref='article:other';}],
 ['forged effect ceiling',p=>{p.effect_ceiling=100;}],
 ['forged Bins custody',p=>{p.lineage.bins_digest_state='VERIFIED';}],
 ['missing lineage',p=>{delete p.lineage;}],
 ['stale version',p=>{p.lineage.version_ref='version:one@0';}],
 ['stale generation',p=>{p.lineage.source_generation='fixture:g0';}],
 ['missing generation',p=>{delete p.lineage.source_generation;}],
 ['stale source digest',p=>{p.lineage.source_digest_ref='stale';}],
 ['missing source digest',p=>{delete p.lineage.source_digest_ref;}],
 ['source version advanced',()=>{},s=>{s.artifact.version_ref='version:one@2';}],
 ['source generation advanced',()=>{},s=>{s.lineage.source_generation='fixture:g2';}],
 ['source digest advanced',()=>{},s=>{s.lineage.digest='fixture:g2';}],
 ['source identity collision',()=>{},s=>s.primitives.push(structuredClone(s.primitives[0]))],
 ['source unknown relationship target',()=>{},s=>{s.primitives[0].relationships=['p:unknown'];}],
 ['source missing relationships',()=>{},s=>{delete s.primitives[0].relationships;}],
 ['source normalized identity collision',()=>{},s=>s.primitives.push({...structuredClone(s.primitives[0]),identity:' p:headline '})],
 ['ambiguous recipe',()=>{},s=>s.projection_recipes.push(structuredClone(s.projection_recipes[0]))],
 ['private source',()=>{},s=>{s.authority.visibility='PRIVATE';}],
 ['private selected primitive',()=>{},s=>{s.primitives[0].authority.visibility='PRIVATE';}]
];
for(const [name,changeProjection,changeSource=()=>{}] of readbackHostiles){
 const p=structuredClone(projection),s=structuredClone(deleted.artifact);
 changeProjection(p);changeSource(s);
 const result=reverseUniversalProjectionReadback(s,p);
 assert.equal(result.ok,false,name);assert.equal(result.same_source_ids,false,name);
 assert.ok(result.first_red,name);assert.equal(result.effect_ceiling,0,name);
 assert.equal(result.version_ref,p.lineage?.version_ref??null,name);
}
const reordered=structuredClone(projection);reordered.primitive_refs.reverse();reordered.blocks.reverse();
assert.equal(reverseUniversalProjectionReadback(deleted.artifact,reordered).ok,true);

const tamperedContent=structuredClone(projection);
tamperedContent.blocks[0].content={text:'UNAUTHORIZED_PUBLIC_CHANGE'};
assert.equal(reverseUniversalProjectionReadback(deleted.artifact,tamperedContent).first_red,'PROJECTION_BLOCK_CONTENT');
const tamperedGeometry=structuredClone(projection);
tamperedGeometry.blocks[0].geometry.width=999;
assert.equal(reverseUniversalProjectionReadback(deleted.artifact,tamperedGeometry).first_red,'PROJECTION_BLOCK_CONTENT');
const injected=structuredClone(projection);
injected.blocks[0].private_graph=['private:edge'];
assert.equal(reverseUniversalProjectionReadback(deleted.artifact,injected).first_red,'PROJECTION_BLOCK_CONTENT');
const missingField=structuredClone(projection);
delete missingField.blocks[0].semantic_type;
assert.equal(reverseUniversalProjectionReadback(deleted.artifact,missingField).first_red,'PROJECTION_BLOCK_CONTENT');
const reorderedKeys=structuredClone(projection);
reorderedKeys.blocks[0]=Object.fromEntries(Object.entries(reorderedKeys.blocks[0]).reverse());
assert.equal(reverseUniversalProjectionReadback(deleted.artifact,reorderedKeys).ok,true);

// In-process sparse arrays must not masquerade as equal public projection bytes.
const sparseSource=structuredClone(deleted.artifact);
sparseSource.primitives[0].content={rows:[['a','b'],['c','d']]};
const sparseProjection=compileUniversalProjection(sparseSource,'projection:microsite');
assert.equal(reverseUniversalProjectionReadback(sparseSource,sparseProjection).ok,true);
const sparseTamper=structuredClone(sparseProjection);
delete sparseTamper.blocks[0].content.rows[0][0];
assert.equal(reverseUniversalProjectionReadback(sparseSource,sparseTamper).first_red,'PROJECTION_BLOCK_CONTENT');
const sparseRefs=structuredClone(sparseProjection);
delete sparseRefs.primitive_refs[0];
assert.equal(reverseUniversalProjectionReadback(sparseSource,sparseRefs).first_red,'PROJECTION_PRIMITIVE_REFS');
const subset=structuredClone(deleted.artifact);
subset.projection_recipes[0].primitive_refs=['p:headline'];
subset.primitives.find(p=>p.identity==='p:image').authority.visibility='PRIVATE';
subset.primitives[0].relationships=['p:image'];
const subsetProjection=compileUniversalProjection(subset,'projection:microsite');
assert.equal(reverseUniversalProjectionReadback(subset,subsetProjection).ok,true);
assert.equal(JSON.stringify(subsetProjection).includes('p:image'),false);
assert.deepEqual(extractUniversalTemplateRig(subset).primitive_graph[0].relationships,['p:image']);
const expandedSubset=structuredClone(subsetProjection);
expandedSubset.primitive_refs.push('p:new');expandedSubset.blocks.push(projection.blocks.find(b=>b.primitive_ref==='p:new'));
assert.equal(reverseUniversalProjectionReadback(subset,expandedSubset).ok,false);
const empty=structuredClone(deleted.artifact);empty.projection_recipes[0].primitive_refs=[];
assert.equal(reverseUniversalProjectionReadback(empty,compileUniversalProjection(empty,'projection:microsite')).ok,true);
assert.equal(reverseUniversalProjectionReadback(deleted.artifact,compileUniversalProjection(deleted.artifact,'projection:hex')).ok,true);
const pendingDigest=structuredClone(deleted.artifact);pendingDigest.lineage.digest=null;
const pendingProjection=compileUniversalProjection(pendingDigest,'projection:microsite');
assert.equal(reverseUniversalProjectionReadback(pendingDigest,pendingProjection).ok,true);
assert.equal(pendingProjection.lineage.bins_digest_state,'PENDING_BINS_CUSTODY');
assert.deepEqual(deleted.artifact,sourceBeforeReadback);assert.deepEqual(projection,projectionBeforeReadback);
const privateArtifact=structuredClone(deleted.artifact);privateArtifact.authority.visibility='PRIVATE';
assert.throws(()=>compileUniversalProjection(privateArtifact,'projection:microsite'),/VISIBILITY_NOT_PUBLIC/);
const privateNode=structuredClone(deleted.artifact);privateNode.primitives[0].authority.visibility='PRIVATE';
assert.throws(()=>compileUniversalProjection(privateNode,'projection:microsite'),/PRIMITIVE_VISIBILITY_NOT_PUBLIC/);
assert.throws(()=>executeUniversalPrimitiveOperation(doc,{operation_ref:'op:bad',actor:{kind:'ai',ref:'agent:ibal'},primitive_ref:'p:headline',operation:'TRANSFORM',args:{path:'identity',value:'fork'}}),/TRANSFORM_PATH_NOT_ADMITTED/);

const triad=structuredClone(deleted.artifact);
assert.equal(triad.primitives.length,3);
triad.primitives[0].relationships=[triad.primitives[1].identity,triad.primitives[2].identity];
triad.primitives[1].relationships=[triad.primitives[0].identity];
triad.primitives[2].relationships=[triad.primitives[0].identity];
triad.projection_recipes.push({...triad.projection_recipes[0],projection_ref:'projection:studio',kind:'studio'});
const sourceOps=triad.primitives.map(p=>({id:p.identity,ops:[...p.operations],rels:[...p.relationships],state:p.state}));
const triViews=['projection:microsite','projection:hex','projection:studio']
  .map(ref=>compileUniversalProjection(triad,ref));
const triRig=extractUniversalTemplateRig(triad);
assert.equal(triRig.primitive_graph.reduce((n,p)=>n+p.relationships.length,0),4);
let directionalChecks=0;
for(let i=0;i<3;i++)for(let j=0;j<3;j++)if(i!==j){
  assert.deepEqual(triViews[i].primitive_refs,triViews[j].primitive_refs);
  assert.deepEqual(triViews[i].blocks.map(b=>({id:b.primitive_ref,rels:b.relationship_refs,state:b.state})),triViews[j].blocks.map(b=>({id:b.primitive_ref,rels:b.relationship_refs,state:b.state})));
  assert.equal(reverseUniversalProjectionReadback(triad,triViews[i]).ok,true);
  assert.equal(reverseUniversalProjectionReadback(triad,triViews[j]).ok,true);
  assert.deepEqual(triRig.primitive_graph.map(x=>x.primitive_ref),triad.primitives.map(x=>x.identity));
  directionalChecks++;
}
assert.equal(directionalChecks,6);
const droppedRelationship=structuredClone(triViews[0]);droppedRelationship.blocks[0].relationship_refs=[];
assert.equal(reverseUniversalProjectionReadback(triad,droppedRelationship).first_red,'PROJECTION_BLOCK_CONTENT');
const contradictoryRelationship=structuredClone(triViews[0]);contradictoryRelationship.blocks[1].relationship_refs=[triad.primitives[2].identity];
assert.equal(reverseUniversalProjectionReadback(triad,contradictoryRelationship).first_red,'PROJECTION_BLOCK_CONTENT');
const duplicateSource=structuredClone(triad);duplicateSource.primitives[0].relationships.push(triad.primitives[1].identity);
const duplicateView=compileUniversalProjection(duplicateSource,'projection:microsite');
assert.deepEqual(duplicateView.blocks[0].relationship_refs,[triad.primitives[1].identity,triad.primitives[2].identity,triad.primitives[1].identity]);
const collapsedDuplicate=structuredClone(duplicateView);collapsedDuplicate.blocks[0].relationship_refs.pop();
assert.equal(reverseUniversalProjectionReadback(duplicateSource,collapsedDuplicate).first_red,'PROJECTION_BLOCK_CONTENT');
assert.deepEqual(triad.primitives.map(p=>({id:p.identity,ops:[...p.operations],rels:[...p.relationships],state:p.state})),sourceOps);

// Source-only draft preimage and occurrence regressions for the existing #168 gate.
const draftGuardDenominator=(()=>{
let pass=0,fail=0;
function test(label,fn){try{fn();console.log('PASS',label);pass++}catch(e){console.log('FAIL',label,e.message);fail++}}
for(const g of ['g1','g6','g91']){
 const a='artifact:'+g,p='plane:'+g,v='rev:'+g,x='node:'+g+':code',y='node:'+g+':sibling',r='recipe:'+g;
 const s={schema:'xiio.flatpack/v1',artifact:{artifact_ref:a,version_ref:v,template_ref:'template:'+g},shared_flatplane:{plane_ref:p,scale:'5s',patch_refs:['patch:'+g]},local_control_patches:[{patch_ref:'patch:'+g,plane_ref:p,primitive_refs:[x,y]}],primitives:[x,y].map(identity=>({identity,semantic_type:'code',relationships:[],operations:['TRANSFORM','SELECT'],authority:{visibility:'PUBLIC',effect_ceiling:'READ_ONLY'},state:'CURRENT',content:{text:'original:'+identity},geometry:{x:0,y:0},style:{}})),projection_recipes:[{projection_ref:r,artifact_ref:a,kind:'microsite',primitive_refs:[x,y]}],lineage:{source_generation:g,digest:'synthetic:'+g},authority:{visibility:'PUBLIC',effect_ceiling:'READ_ONLY'},receipts:[]};
 assert.equal(validateUniversalArtifact(s).ok,true);
 const original=JSON.stringify(s),command=(extra={})=>({operation_ref:'op:'+g,actor:{kind:'human',ref:'fixture-human:'+g},primitive_ref:x,operation:'TRANSFORM',args:{path:'content.text',value:'changed:'+g},...extra}),exact=()=>command({expected_generation:g,expected_revision:v});
 const first=()=>executeUniversalPrimitiveOperation(s,exact());
 const reject=(src,c,regex)=>{const b=JSON.stringify(src);assert.throws(()=>executeUniversalPrimitiveOperation(src,c),regex);assert.equal(JSON.stringify(src),b)};
 test(g+' exact draft binding',()=>{const z=first();assert.equal(z.receipt.operation_ref,'op:'+g);assert.equal(z.receipt.source_generation,g);assert.equal(z.receipt.source_version_ref,v);assert.equal(z.receipt.preimage_binding_state,'DRAFT_COORDINATES_MATCH')});
 test(g+' legacy edit stays unbound',()=>{const z=executeUniversalPrimitiveOperation(s,command());assert.equal(z.receipt.preimage_binding_state,'DRAFT_COORDINATES_UNBOUND');assert.equal(z.receipt.effect_ceiling,0)});
 test(g+' duplicate same/different payload refused',()=>{const z=first();reject(z.artifact,exact(),/OPERATION_REF_ALREADY_USED/);reject(z.artifact,{...exact(),args:{path:'content.text',value:'different'}},/OPERATION_REF_ALREADY_USED/)});
 test(g+' padded historical alias refused',()=>{const z=first();const next=JSON.parse(JSON.stringify(z.artifact));next.receipts[0].operation_ref=' '+exact().operation_ref+' ';reject(next,exact(),/OPERATION_REF_ALREADY_USED/)});
 test(g+' missing ref refused',()=>{const c=exact();delete c.operation_ref;reject(s,c,/OPERATION_REF_REQUIRED/)});
 test(g+' whitespace ref refused',()=>reject(s,{...exact(),operation_ref:'   '},/OPERATION_REF_REQUIRED/));
 test(g+' object ref refused',()=>reject(s,{...exact(),operation_ref:{id:g}},/OPERATION_REF_REQUIRED/));
 test(g+' stale generation refused',()=>reject(s,{...exact(),expected_generation:'old:'+g},/PRIMITIVE_DRAFT_PREIMAGE_MISMATCH/));
 test(g+' stale version refused',()=>reject(s,{...exact(),expected_revision:'old:'+v},/PRIMITIVE_DRAFT_PREIMAGE_MISMATCH/));
 test(g+' partial explicit coordinates refused',()=>{const c=exact();delete c.expected_revision;reject(s,c,/PRIMITIVE_DRAFT_PREIMAGE_MISMATCH/)});
 test(g+' missing source generation refused',()=>{const z=structuredClone(s);delete z.lineage.source_generation;reject(z,exact(),/PRIMITIVE_DRAFT_PREIMAGE_MISMATCH/)});
 test(g+' sibling has own operation',()=>{const z=first();const q=executeUniversalPrimitiveOperation(z.artifact,{...exact(),operation_ref:'op:sibling:'+g,primitive_ref:y});assert.equal(q.artifact.receipts.length,2);assert.equal(q.artifact.primitives[0].content.text,'changed:'+g);assert.equal(q.artifact.primitives[1].content.text,'changed:'+g)});
 test(g+' no auth or custody',()=>{const z=first();assert.equal(z.receipt.effect_ceiling,0);assert.equal(z.receipt.bins_digest_state,'PENDING_BINS_CUSTODY');assert.equal(z.receipt.before_digest_ref,null);assert.equal(z.receipt.after_digest_ref,null);assert.deepEqual(z.artifact.authority,s.authority)});
 test(g+' unchanged source object',()=>{first();assert.equal(JSON.stringify(s),original)});
 test(g+' serialized artifact projection fresh readback',()=>{const z=first();const reopened=JSON.parse(JSON.stringify(z.artifact));const proj=JSON.parse(JSON.stringify(compileUniversalProjection(reopened,r)));assert.equal(reverseUniversalProjectionReadback(reopened,proj).ok,true);assert.equal(reopened.primitives.length,2);assert.equal(reopened.receipts.length,1)});
}
assert.equal(pass+fail,45);
assert.equal(fail,0,'PRIMITIVE_DRAFT_GUARD_REGRESSION');
return pass+fail;
})();

console.log(JSON.stringify({schema:'xiio.sdk.universal-primitive-executor-check/v1',state:'PASS',shared_plane:'5s',human_ai_same_ids:true,template_rig:true,contextual_z2:true,self_describing_tools:true,tool_publisher_projection:true,publisher_projection:true,public_relationship_refs:true,explicit_unknown_state:true,reverse_readback_same_ids:true,reverse_readback_recipe_lineage_hostiles:readbackHostiles.length,draft_guard_denominator:draftGuardDenominator,public_subset_preserved:true,visibility_before_render:true,unadmitted_tools_hidden:true,editor_ops:'CREATE_DUPLICATE_ORDER_DELETE',z_not_order:true,bins_digest_authority:'PENDING_BINS_CUSTODY',browser_safe:true,effects:0}));

