import { parse } from 'node:path';
const CLIENT=/^[a-z][a-z0-9-]{1,40}$/;
const SCOPE=/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,4}$/;
const same=(a,b)=>a.client_id===b.client_id&&a.launch_url===b.launch_url&&
 a.display_name===b.display_name&&(a.surface??'native')==='native'&&
 JSON.stringify(a.scopes)===JSON.stringify(b.scopes);
export function composeNativeProductRegistration(descriptor,{clientId,displayName,launchOrigin,workspaceScope,discoveryFile,issuerOrigin,privateIssuerPort}){
 if(descriptor?.schema!=='xiio.framework.identity-runtime-descriptor/v1'||
    descriptor.public_origin!==issuerOrigin||descriptor.listen?.port!==privateIssuerPort||
    !Array.isArray(descriptor.products)||!Array.isArray(descriptor.device_session_clients??[]))
   throw Error('ISSUER_DESCRIPTOR_DOES_NOT_MATCH_RUNTIME_BINDING');
 if(!CLIENT.test(clientId)||clientId==='xiio-device-setup'||!SCOPE.test(workspaceScope)||
    typeof displayName!=='string'||!displayName.trim()||displayName.length>64||
    typeof discoveryFile!=='string'||!parse(discoveryFile).root)throw Error('PRODUCT_DECLARATION_INVALID');
 const launch=new URL(launchOrigin);
 if(!['http:','https:'].includes(launch.protocol)||launch.origin!==launchOrigin||
    !['localhost','127.0.0.1'].includes(launch.hostname)||!launch.port||
    launch.port===String(privateIssuerPort))throw Error('PRODUCT_CALLBACK_NOT_BOUND_TO_LOCAL_APP');
 const entry={client_id:clientId,display_name:displayName,launch_url:launch.origin+'/',surface:'native',scopes:[workspaceScope]};
 // The native SDK owns the fixed /session/callback route. Two product IDs
 // on the same app origin would contend for that same handler.
 for(const other of descriptor.products){
   if(other?.client_id===clientId||other?.surface==='web'||typeof other?.launch_url!=='string')continue;
   if(new URL(other.launch_url).origin===launch.origin)throw Error('PRODUCT_CALLBACK_ORIGIN_COLLISION');
 }
 const hits=descriptor.products.filter(p=>p?.client_id===clientId);
 if(hits.length>1||(hits.length===1&&!same(hits[0],entry)))throw Error('PRODUCT_REGISTRATION_CONFLICT');
 // Sign-in alone adds no Ward-approved device-session audience or permissions.
 return {descriptor:{...descriptor,products:hits.length?[...descriptor.products]:[...descriptor.products,entry]},
         binding:{clientId,workspaceScope,discoveryFile,issuerOrigin,privateIssuerPort,launchOrigin}};
}
