'use strict';
// Test-only HTTP transport relocation. Production binds port 3109 unchanged.
// This preload is used exclusively by the disposable install-status test child.
const target=process.env.XIIO_TEST_STATUS_ORIGIN;
if(typeof target!=='string'||!/^http:\/\/127\.0\.0\.1:\d+$/.test(target)){
  throw new Error('TEST_STATUS_ORIGIN_INVALID');
}
const redirected=new URL('/v1/status',target).href;
const nativeFetch=globalThis.fetch;
globalThis.fetch=(input,init)=>{
  const source=typeof input==='string'?input:input?.url;
  if(source==='http://127.0.0.1:3109/v1/status'){
    // Preserve production's redirect refusal and host-level HTTP response.
    if(init?.redirect!=='error')throw new Error('TEST_STATUS_REDIRECT_POLICY_NOT_ERROR');
    return nativeFetch(redirected,init);
  }
  return nativeFetch(input,init);
};
