// Extracted from the incumbent native product session owner; product policy and persistence stay outside this SDK primitive.
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';

export const IDENTITY_CONTRACT_VERSION='xiio.identity-contract/v1';
export const DISCOVERY_SCHEMA='xiio.framework.capability-endpoint/v1';
export const DISCOVERY_CAPABILITY='framework.identity.first_party';
export const DISCOVERY_FILE_NAME='framework.identity.first_party.v1.json';
export const PRODUCT_SESSION_SCHEMA='xiio.framework.product-session/v1';
const RESERVED_PORTS=new Set([3000,5201,8796,8799,11434]);
const REF=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/;
const PROOF=/^xiio_a_[A-Za-z0-9_-]{43}$/;
const BEARER=/^xiio_s_[A-Za-z0-9_-]{43}$/;
const HANDLE=/^[A-Za-z0-9_-]{43}$/;
const CHALLENGE=/^[A-Za-z0-9_-]{43}$/;
const VERIFIER=/^[A-Za-z0-9_-]{43,128}$/;
const CLIENT=/^[a-z][a-z0-9-]{1,40}$/;
const SCOPE=/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,4}$/;
const SAFE_RETURN=/^\/(?!\/)[A-Za-z0-9\-._~/%?=&]{0,255}$/;
const ref=v=>typeof v==='string'&&REF.test(v);
const ms=v=>typeof v==='string'?Date.parse(v):NaN;
const fail=code=>{throw new Error(code)};
const rand=()=>randomBytes(32).toString('base64url');
const sha=v=>createHash('sha256').update(v).digest('hex');
const s256=v=>createHash('sha256').update(v).digest('base64url');
const closed=Object.freeze({authority_granted:false,provider_effect:false});

function cookieValue(header,name){
 if(typeof header!=='string')return null;
 let found=null;
 for(const part of header.split(';')){const i=part.indexOf('=');if(i<0)continue;
  if(part.slice(0,i).trim()===name){if(found!==null)return null;found=part.slice(i+1).trim()}}
 return found;
}
function handleFromProof(proof,SESSION_COOKIE,NATIVE_SESSION_SCHEME){
 const fromCookie=cookieValue(proof?.cookie,SESSION_COOKIE);
 const auth=typeof proof?.authorization==='string'?proof.authorization.trim():'';
 const m=auth?auth.split(' '):null;
 if(auth&&(m.length!==2||m[0]!==NATIVE_SESSION_SCHEME||!HANDLE.test(m[1])))return null;
 const fromHeader=m?m[1]:null;
 if(fromCookie&&fromHeader&&fromCookie!==fromHeader)return null;
 return fromHeader||fromCookie;
}
function canonical(v){
 if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';
 if(v&&typeof v==='object')return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
 return JSON.stringify(v);
}

/** Validate a discovery document for this product. Returns the frozen binding or throws a code. */
/** The issuer binding the document host stores and checks for a native handoff.
 * ABSENT: no binding at all. INVALID: present but not a usable origin + 64-hex instance. */
export function issuerBindingFor(binding){
 if(!binding||typeof binding!=='object')fail('ISSUER_BINDING_ABSENT');
 if(typeof binding.issuer!=='string'||typeof binding.instance!=='string'||!/^[a-f0-9]{64}$/.test(binding.instance))fail('ISSUER_BINDING_INVALID');
 let origin;try{origin=new URL(binding.issuer)}catch{fail('ISSUER_BINDING_INVALID')}
 if(origin.origin!==binding.issuer||origin.username||origin.password)fail('ISSUER_BINDING_INVALID');
 return Object.freeze({issuer_origin:binding.issuer,issuer_instance:binding.instance,
  redemption_route:binding.issuer+'/v1/product/session/issue'});
}

export function parseDiscovery(doc,{clientId,workspaceScope}){
 if(!doc||typeof doc!=='object'||Array.isArray(doc))fail('IDENTITY_DISCOVERY_INVALID');
 if(doc.schema!==DISCOVERY_SCHEMA||doc.capability!==DISCOVERY_CAPABILITY)fail('IDENTITY_DISCOVERY_SCHEMA_INVALID');
 if(doc.contract_version!==IDENTITY_CONTRACT_VERSION)fail('IDENTITY_CONTRACT_VERSION_UNSUPPORTED');
 if(!['dev','test','live'].includes(doc.environment))fail('IDENTITY_DISCOVERY_ENVIRONMENT_INVALID');
 let issuer;try{issuer=new URL(doc.issuer_origin)}catch{fail('IDENTITY_ISSUER_ORIGIN_INVALID')}
 const loopback=issuer.protocol==='http:'&&issuer.hostname==='localhost';
 if((issuer.protocol!=='https:'&&!loopback)||issuer.origin!==doc.issuer_origin||issuer.username||issuer.password)
  fail('IDENTITY_ISSUER_ORIGIN_INVALID');
 if(loopback&&(!issuer.port||RESERVED_PORTS.has(Number(issuer.port))))fail('IDENTITY_ISSUER_PORT_RESERVED');
 const products=Array.isArray(doc.products)?doc.products.filter(p=>p?.client_id===clientId):[];
 if(products.length!==1)fail('IDENTITY_PRODUCT_NOT_REGISTERED');
 const p=products[0],resource=issuer.origin+'/products/'+clientId+'/';
 if(p.resource!==resource||p.redirect_uri!==resource+'session/callback')fail('IDENTITY_PRODUCT_REGISTRATION_MISMATCH');
 if(!Array.isArray(p.scopes)||!p.scopes.includes(workspaceScope))fail('IDENTITY_WORKSPACE_SCOPE_NOT_REGISTERED');
 const routes=doc.routes||{};
 for(const [k,want] of [['product_session_issue','/v1/product/session/issue'],['product_session_validate','/v1/product/session/validate'],
  ['ward_admission','/v1/ward/admission'],['product_sign_in','/products/{client_id}/session/authorize']])
  if(routes[k]!==want)fail('IDENTITY_DISCOVERY_ROUTE_MISMATCH');
 return Object.freeze({issuer:issuer.origin,environment:doc.environment,resource,loopback,
  instance:sha(canonical({pid:doc.pid,started_at:doc.started_at,issuer:issuer.origin}))});
}

export function createNativeProductSessionOwner({
 clientId,workspaceScope,discoveryFile,issuerOrigin,privateIssuerPort,
 fetchImpl=globalThis.fetch,clock=()=>Date.now(),txTtlMs=600_000,discoveryTtlMs=10_000,handoffTtlMs=120_000,
 secureCookies=true,maxSessions=1024,
}={}){
 if(!CLIENT.test(String(clientId)))fail('XIIO_PRODUCT_IDENTITY_CLIENT_ID_INVALID');
 if(!SCOPE.test(String(workspaceScope)))fail('XIIO_PRODUCT_IDENTITY_WORKSPACE_SCOPE_INVALID');
 if(typeof fetchImpl!=='function')fail('XIIO_PRODUCT_IDENTITY_FETCH_UNBOUND');
 if(!Number.isInteger(maxSessions)||maxSessions<1)fail('XIIO_PRODUCT_IDENTITY_SESSION_CAPACITY_INVALID');
 const origin=new URL(issuerOrigin);
 if(origin.origin!==issuerOrigin||origin.protocol!=='https:'||
    !Number.isSafeInteger(privateIssuerPort)||privateIssuerPort<1024||privateIssuerPort>65535||
    RESERVED_PORTS.has(privateIssuerPort))fail('XIIO_PRIVATE_ISSUER_BINDING_REQUIRED');
 const privateOrigin='http://127.0.0.1:'+privateIssuerPort;
 const TX_COOKIE='xiio_'+clientId+'_auth_tx',SESSION_COOKIE='xiio_'+clientId+'_session';
 const NATIVE_SESSION_SCHEME='XIIO-'+clientId+'-Session';
 const txs=new Map(),sessions=new Map(),handoffs=new Map();
 function dropSession(key){sessions.delete(key);}
 let cached=null;

 async function discover({fresh=false}={}){
  const now=clock();
  if(!fresh&&cached&&now-cached.at<discoveryTtlMs)return cached.binding;
  cached=null;
  if(typeof discoveryFile!=='string'||!path.isAbsolute(discoveryFile))fail('IDENTITY_DISCOVERY_UNBOUND');
  let st;try{st=fs.lstatSync(discoveryFile)}catch{fail('IDENTITY_SERVER_NOT_DISCOVERED')}
  if(!st.isFile()||st.isSymbolicLink())fail('IDENTITY_DISCOVERY_NOT_REGULAR_FILE');
  if((st.mode&0o077)!==0||(typeof process.getuid==='function'&&st.uid!==process.getuid()))fail('IDENTITY_DISCOVERY_PERMISSIONS_UNSAFE');
  if(st.size>65536)fail('IDENTITY_DISCOVERY_INVALID');
  let doc;try{doc=JSON.parse(fs.readFileSync(discoveryFile,'utf8'))}catch{fail('IDENTITY_DISCOVERY_INVALID')}
  const binding=parseDiscovery(doc,{clientId,workspaceScope});
  if(binding.issuer!==issuerOrigin)fail('XIIO_ISSUER_BINDING_MISMATCH');
  // Liveness + identity of the instance: the well-known document must be this exact file.
  let live;
  try{
   const r=await fetchImpl(binding.issuer+'/.well-known/xiio-identity',{method:'GET',redirect:'error',signal:AbortSignal.timeout(4000),headers:{accept:'application/json'}});
   if(r.status!==200)fail('x');live=await r.json();
  }catch{fail('IDENTITY_SERVER_UNREACHABLE')}
  if(canonical(live)!==canonical(doc))fail('IDENTITY_DISCOVERY_STALE');
  let privateLive;
  try{
   const r=await fetchImpl(privateOrigin+'/.well-known/xiio-identity',{method:'GET',redirect:'error',
    signal:AbortSignal.timeout(4000),headers:{host:origin.host,accept:'application/json'}});
   if(r.status!==200)fail('x');privateLive=await r.json();
  }catch{fail('XIIO_PRIVATE_ISSUER_UNAVAILABLE')}
  if(canonical(privateLive)!==canonical(doc))fail('XIIO_PRIVATE_ISSUER_MISMATCH');
  cached={at:now,binding};
  return binding;
 }
 async function call(binding,route,body,bearer){
  let r;
  try{r=await fetchImpl(privateOrigin+route,{method:'POST',redirect:'error',
   signal:AbortSignal.timeout(4000),headers:{'content-type':'application/json',accept:'application/json',...(bearer?{authorization:'Bearer '+bearer}:{})},
   body:JSON.stringify(body)})}catch{cached=null;return {status:503,body:null}}
  let out=null;try{out=await r.json()}catch{}
  return {status:r.status,body:out};
 }
 async function validate(binding,bearer){
  const r=await call(binding,'/v1/product/session/validate',{client_id:clientId},bearer);
  const v=r.body;
  if(r.status!==200||v?.schema!==PRODUCT_SESSION_SCHEMA||v.state!=='AUTHENTICATED'||v.client_id!==clientId||v.resource!==binding.resource||
     v.principal_kind!=='human'||!ref(v.principal_ref)||!ref(v.session_ref)||!ref(v.device_ref)||!ref(v.workspace_ref)||!ref(v.tenant_id)||
     !ref(v.generation)||!ref(v.evidence_ref)||v.authority_granted!==false||!(ms(v.expires_at)>clock())||'bearer' in v)return null;
  return v;
 }
 // A product bearer this host redeemed but will never hand out (burned, expired or failed handoff,
 // evicted handle) is ended at the identity server, so no orphaned ACTIVE product session is left.
 // Best effort and fail-closed either way: the bearer is already forgotten locally; nothing is logged.
 async function revokeHeld(bearer,issuer){
  if(typeof bearer!=='string'||!BEARER.test(bearer))return;
  let binding;try{binding=await discover()}catch{return}
  if(issuer&&issuer!==binding.issuer)return;
  await call(binding,'/v1/product/session/revoke',{client_id:clientId},bearer);
 }
 // Graceful shutdown: end every bearer this host still holds (collected sessions and uncollected
 // handoffs), best effort inside a short deadline. Forgets them locally first; never throws, never hangs,
 // reports counts only (no bearer, handle or ref leaves this function).
 async function releaseHeld({deadlineMs=1500}={}){
  if(!Number.isInteger(deadlineMs)||deadlineMs<50||deadlineMs>10000)fail('XIIO_PRODUCT_IDENTITY_RELEASE_DEADLINE_INVALID');
  const held=[...sessions.values(),...txs.values()].filter(v=>v?.bearer);
  sessions.clear();txs.clear();handoffs.clear();
  let timer;const late=new Promise(r=>{timer=setTimeout(()=>r('DEADLINE'),deadlineMs)});
  const done=Promise.allSettled(held.map(v=>revokeHeld(v.bearer,v.issuer))).then(()=>'RELEASED');
  const state=await Promise.race([done,late]);clearTimeout(timer);
  return Object.freeze({state,held:held.length,...closed});
 }
 async function remember(handle,entry){
  if(typeof entry?.expires_at!=='string'||!(ms(entry.expires_at)>clock()))fail('XIIO_PRODUCT_IDENTITY_SESSION_EXPIRY_REQUIRED');
  const evicted=[];
  if(sessions.size>=maxSessions)for(const [k,v] of sessions){dropSession(k);evicted.push(v);if(sessions.size<maxSessions)break}
  const key=sha(handle);
  sessions.set(key,entry);
  for(const v of evicted)await revokeHeld(v.bearer,v.issuer);
 }
 const secureFor=binding=>secureCookies===null?!binding.loopback:secureCookies===true;
 function sessionOf(proof,binding){
  const h=handleFromProof(proof,SESSION_COOKIE,NATIVE_SESSION_SCHEME);
  if(!h||!HANDLE.test(h))return null;
  const key=sha(h),s=sessions.get(key);
  if(!s||s.instance!==binding.instance||s.issuer!==binding.issuer){if(s)dropSession(key);return null}
  if(!(ms(s.expires_at)>clock())){dropSession(key);return null}
  return {key,...s};
 }

 return Object.freeze({
  contract:IDENTITY_CONTRACT_VERSION, releaseHeld,
  /** Report binding state truthfully; never claims a session. */
  async describeBinding(){
   try{const b=await discover({fresh:true});return Object.freeze({state:'BOUND',issuer_origin:b.issuer,environment:b.environment,client_id:clientId,...closed})}
   catch(e){return Object.freeze({state:'UNBOUND',error:String(e?.message||'IDENTITY_SERVER_NOT_DISCOVERED'),client_id:clientId,...closed})}
  },

  async beginBrowserAuthentication({returnTo='/',intent='sign_in',handoff=null}={}){
   const binding=await discover({fresh:true});
   // confirm_matter_owner (IBA-38): the identity server always asks for the passkey again (no silent reuse).
   if(intent!=='sign_in')fail('XIIO_PRODUCT_IDENTITY_INTENT_INVALID');
   if(handoff!==null&&(typeof handoff!=='object'||!CHALLENGE.test(String(handoff.challenge))||!HANDLE.test(String(handoff.state))))
    fail('XIIO_PRODUCT_IDENTITY_HANDOFF_INVALID');
   if(handoff&&handoffs.has(sha(handoff.state)))fail('XIIO_PRODUCT_IDENTITY_HANDOFF_REUSED');
   const back=typeof returnTo==='string'&&SAFE_RETURN.test(returnTo)?returnTo:'/';
   const tx=rand(),state=rand(),now=clock();
   const expired=[];
   for(const [k,v] of txs)if(v.expires<=now){txs.delete(k);if(v.handoff)handoffs.delete(v.handoff.state);if(v.bearer)expired.push(v)}
   for(const v of expired)await revokeHeld(v.bearer,v.issuer);
   if(txs.size>=256)fail('XIIO_PRODUCT_IDENTITY_TX_CAPACITY');
   txs.set(sha(tx),{state:sha(state),returnTo:back,expires:now+txTtlMs,phase:'PENDING',instance:binding.instance,issuer:binding.issuer,
    ...(handoff?{handoff:{challenge:handoff.challenge,state:sha(handoff.state)}}:{})});
   if(handoff)handoffs.set(sha(handoff.state),sha(tx));
   // The identity server returns to <launch_url><return_to>&xiio_session_proof=...; return_to
   // targets this host's callback and carries the CSRF state bound to the HttpOnly tx cookie.
   const u=new URL(binding.issuer+'/products/'+clientId+'/session/authorize');
   u.searchParams.set('return_to','/session/callback?s='+state);
   u.searchParams.set('intent',intent);
   const issuer_binding=issuerBindingFor(binding);
   // The native window opens the system browser at browser_authorization_url; the
   // document host checks it against issuer_binding and decides whether the route is approved.
   return Object.freeze({authorization_url:u.toString(),
    ...(handoff?{issuer_binding,browser_authorization_url:u.toString()}:{}),
    set_cookie:TX_COOKIE+'='+tx+'; Path=/session; Max-Age='+Math.floor(txTtlMs/1000)+'; HttpOnly; SameSite=Lax'+(secureFor(binding)?'; Secure':''),
    ...closed});
  },

  async acceptBrowserAuthenticationCallback({request,url}={}){
   const binding=await discover();
   const tx=cookieValue(request?.headers?.get?.('cookie'),TX_COOKIE);
   const key=tx&&HANDLE.test(tx)?sha(tx):null;
   const t=key&&txs.get(key);
   if(!t||t.phase!=='PENDING'||t.expires<=clock()||t.instance!==binding.instance)fail('XIIO_PRODUCT_IDENTITY_TX_NOT_CURRENT');
   if(url?.searchParams?.getAll('s')?.length!==1||url?.searchParams?.getAll('xiio_session_proof')?.length>1){txs.delete(key);fail('XIIO_PRODUCT_IDENTITY_CALLBACK_INVALID')}
   const state=url?.searchParams?.get('s'),proof=url?.searchParams?.get('xiio_session_proof');
   if(typeof state!=='string'||!HANDLE.test(state)||sha(state)!==t.state){txs.delete(key);fail('XIIO_PRODUCT_IDENTITY_STATE_MISMATCH')}
   // IBA-38: the identity server refused this sign-in and says so (no proof). Terminal and fail-closed: the
   // transaction can only end as REFUSED (never issue); the waiting window learns it on its next collection.
   const refused=url?.searchParams?.get('xiio_sign_in_refused');
   if(refused!==null&&refused!==undefined){
    if(proof!==null&&proof!==undefined){txs.delete(key);fail('XIIO_PRODUCT_IDENTITY_PROOF_INVALID')}
    const code=refused==='ACCOUNT_NOT_THIS_COMPUTERS'?'SIGN_IN_ACCOUNT_NOT_THIS_COMPUTERS':'SIGN_IN_REFUSED';
    if(!t.handoff){txs.delete(key);fail('XIIO_PRODUCT_IDENTITY_'+code)}
    t.phase='REFUSED';t.refusal=code;t.expires=Math.min(t.expires,clock()+handoffTtlMs);
    return Object.freeze({return_to:t.returnTo,handoff:true,refused:code,...closed});
   }
   if(typeof proof!=='string'||!PROOF.test(proof)){txs.delete(key);fail('XIIO_PRODUCT_IDENTITY_PROOF_INVALID')}
   t.phase='REDEEMING';
   const r=await call(binding,'/v1/product/session/issue',{client_id:clientId,proof});
   const i=r.body;
   if(r.status!==200||i?.schema!==PRODUCT_SESSION_SCHEMA||i.state!=='ISSUED'||i.client_id!==clientId||i.resource!==binding.resource||
      typeof i.bearer!=='string'||!BEARER.test(i.bearer)){txs.delete(key);fail('XIIO_PRODUCT_IDENTITY_PROOF_REFUSED')}
   const v=await validate(binding,i.bearer);
   if(!v||v.session_ref!==i.session_ref||v.principal_ref!==i.principal_ref){txs.delete(key);await revokeHeld(i.bearer,binding.issuer);fail('XIIO_PRODUCT_IDENTITY_SESSION_UNVERIFIED')}
   t.phase='REDEEMED';t.bearer=i.bearer;t.validated=v;
   // A native handoff is collected by the window, not by this browser: short, single use.
   if(t.handoff){t.expires=Math.min(t.expires,clock()+handoffTtlMs);return Object.freeze({return_to:t.returnTo,handoff:true,...closed})}
   return Object.freeze({return_to:t.returnTo,...closed});
  },

  async exchangeBrowserSession({request,allowedOrigin}={}){
   const refuse=(status,error,state='DENIED')=>Response.json({ok:false,state,error,...closed},{status});
   let binding;try{binding=await discover()}catch(e){return refuse(503,String(e?.message),'UNAVAILABLE')}
   if(!(request instanceof Request)||request.method!=='POST')return refuse(400,'SESSION_EXCHANGE_REQUEST_INVALID');
   if(typeof allowedOrigin!=='string'||request.headers.get('origin')!==allowedOrigin)return refuse(403,'SESSION_EXCHANGE_ORIGIN_REFUSED');
   let body={};try{const t=await request.clone().text();body=t?JSON.parse(t):{}}catch{return refuse(400,'SESSION_EXCHANGE_REQUEST_INVALID')}
   if(!body||typeof body!=='object'||Array.isArray(body))return refuse(400,'SESSION_EXCHANGE_REQUEST_INVALID');
   if('handoff_state' in body||'handoff_verifier' in body){
    const st=body.handoff_state,ver=body.handoff_verifier;
    if(Object.keys(body).length!==2||typeof st!=='string'||!HANDLE.test(st)||typeof ver!=='string'||!VERIFIER.test(ver))
     return refuse(400,'HANDOFF_REQUEST_INVALID');
    const hk=sha(st),key=handoffs.get(hk),t=key&&txs.get(key);
    const forget=()=>{handoffs.delete(hk);if(key)txs.delete(key)};
    // Burned: forgotten here AND the redeemed bearer (if any) ended at the identity server.
    const burn=async()=>{forget();if(t?.bearer)await revokeHeld(t.bearer,t.issuer)};
    if(!t||!t.handoff||t.handoff.state!==hk){await burn();return refuse(401,'HANDOFF_NOT_CURRENT')}
    if(t.expires<=clock()){await burn();return refuse(401,'HANDOFF_EXPIRED')}
    if(t.instance!==binding.instance){await burn();return refuse(401,'HANDOFF_NOT_CURRENT')}
    if(s256(ver)!==t.handoff.challenge){await burn();return refuse(401,'HANDOFF_VERIFIER_MISMATCH')}
    if(t.phase==='REFUSED'){forget();return refuse(403,t.refusal,'REFUSED')}
    if(t.phase!=='REDEEMED')return Response.json({ok:false,state:'PENDING',...closed},{status:202});
    forget();
    const v2=await validate(binding,t.bearer);
    if(!v2||v2.session_ref!==t.validated?.session_ref||v2.principal_ref!==t.validated?.principal_ref){await revokeHeld(t.bearer,t.issuer);return refuse(401,'SESSION_NOT_CURRENT')}
    const handle=rand();
    await remember(handle,{bearer:t.bearer,instance:binding.instance,issuer:binding.issuer,session_ref:v2.session_ref,principal_ref:v2.principal_ref,expires_at:v2.expires_at});
    return Response.json({state:'AUTHENTICATED',sessionRef:v2.session_ref,principalRef:v2.principal_ref,deviceRef:v2.device_ref,
     workspaceRef:v2.workspace_ref,generation:v2.generation,expiresAt:v2.expires_at,sessionHandle:handle,
     sessionScheme:NATIVE_SESSION_SCHEME,...closed},{status:200});
   }
   const cookie=request.headers.get('cookie');
   const tx=cookieValue(cookie,TX_COOKIE),key=tx&&HANDLE.test(tx)?sha(tx):null,t=key&&txs.get(key);
   let v,bearer;
   if(t&&t.phase==='REDEEMED'&&t.expires>clock()&&t.instance===binding.instance){
    txs.delete(key);if(t.handoff)return refuse(401,'NATIVE_HANDOFF_REQUIRED');bearer=t.bearer;v=await validate(binding,bearer);
    if(!v){await revokeHeld(bearer,t.issuer);return refuse(401,'SESSION_NOT_CURRENT')}
    const handle=rand();
    await remember(handle,{bearer,instance:binding.instance,issuer:binding.issuer,session_ref:v.session_ref,principal_ref:v.principal_ref,expires_at:v.expires_at});
    const maxAge=Math.max(1,Math.floor((ms(v.expires_at)-clock())/1000));
    return Response.json({state:'AUTHENTICATED',sessionRef:v.session_ref,principalRef:v.principal_ref,deviceRef:v.device_ref,
     workspaceRef:v.workspace_ref,generation:v.generation,expiresAt:v.expires_at},
     {status:200,headers:{'set-cookie':SESSION_COOKIE+'='+handle+'; Path=/; Max-Age='+maxAge+'; HttpOnly; SameSite=Strict'+(secureFor(binding)?'; Secure':'')}});
   }
   const s=sessionOf({cookie,authorization:request.headers.get('authorization')},binding);
   if(!s)return refuse(401,'SESSION_PROOF_REQUIRED');
   v=await validate(binding,s.bearer);
   if(!v){dropSession(s.key);return refuse(401,'SESSION_NOT_CURRENT')}
   return Response.json({state:'AUTHENTICATED',sessionRef:v.session_ref,principalRef:v.principal_ref,deviceRef:v.device_ref,
    workspaceRef:v.workspace_ref,generation:v.generation,expiresAt:v.expires_at},{status:200});
  },

  async observeBrowserSession({request_proof}={}){
   let binding;try{binding=await discover()}catch(e){return Object.freeze({state:'UNAVAILABLE',error:String(e?.message),...closed})}
   const s=sessionOf(request_proof,binding);
   if(!s)return Object.freeze({state:'DENIED',...closed});
   const v=await validate(binding,s.bearer);
   if(!v||v.session_ref!==s.session_ref||v.principal_ref!==s.principal_ref){dropSession(s.key);return Object.freeze({state:'DENIED',...closed})}
   return Object.freeze({state:'AUTHENTICATED',principal_ref:v.principal_ref,session_ref:v.session_ref,device_ref:v.device_ref,
    tenant_ref:v.tenant_id,generation:v.generation,evidence_ref:v.evidence_ref,expires_at:v.expires_at,...closed});
  },

 });
}
