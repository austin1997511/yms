import assert from 'node:assert/strict';
import test from 'node:test';
import worker from './worker.mjs';
const origin='https://yms.example.org';
const endpoint=(name,options={})=>new Request('https://queue.example.org'+name,options);
test('worker rejects an unapproved web origin and an unauthenticated approved origin',async()=>{
 const env={YMS_WEB_ORIGIN:origin};
 const bad=await worker.fetch(endpoint('/status',{headers:{Origin:'https://untrusted.example.org'}}),env);
 assert.equal(bad.status,403);assert.equal(bad.headers.has('access-control-allow-origin'),false);
 const noAuth=await worker.fetch(endpoint('/status',{headers:{Origin:origin}}),env);
 assert.equal(noAuth.status,403);assert.equal(noAuth.headers.get('access-control-allow-origin'),origin);
});
test('authorized user cannot enqueue while launch is disabled, even with credentials for both providers',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original});
 globalThis.fetch=async url=>{
  const host=new URL(url).hostname;
  if(host==='oauth2.googleapis.com')return Response.json({aud:'app-id',expires_in:'60'});
  if(host==='openidconnect.googleapis.com')return Response.json({email:'brand@example.org',email_verified:true});
  throw Error('network to a publishing provider is forbidden in this test');
 };
 const response=await worker.fetch(endpoint('/jobs',{method:'POST',headers:{Origin:origin,Authorization:'Bearer '+'T'.repeat(30)},body:'{}'}),{YMS_WEB_ORIGIN:origin,GOOGLE_CLIENT_ID:'app-id',YMS_ALLOWED_EMAILS:'brand@example.org',YMS_QUEUE:{},IG_ACCOUNT_ID:'1',IG_ACCESS_TOKEN:'mock',IG_GRAPH_VERSION:'v27.0',THREADS_ACCOUNT_ID:'2',THREADS_ACCESS_TOKEN:'mock'});
 assert.equal(response.status,503);assert.deepEqual(await response.json(),{error:'direct_not_enabled'});
});
