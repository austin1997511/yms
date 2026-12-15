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
test('consent is advertised only to the owner, after callback logs are verified to omit OAuth codes',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original});let email='brand@example.org';
 globalThis.fetch=async url=>new URL(url).hostname==='oauth2.googleapis.com'
  ?Response.json({aud:'app-id',expires_in:'60'}):Response.json({email,email_verified:true});
 const env={YMS_WEB_ORIGIN:origin,GOOGLE_CLIENT_ID:'app-id',YMS_ALLOWED_EMAILS:'brand@example.org,team@example.org',YMS_CONNECT_OWNER:'brand@example.org',YMS_QUEUE:{prepare:()=>({bind:()=>({first:async()=>null})})},THREADS_USERNAME:'example.shop',THREADS_OAUTH_SETUP:'true',THREADS_APP_ID:'123',THREADS_ACCOUNT_ID:'111',THREADS_APP_SECRET:'testing',YMS_OAUTH_VAULT_KEY:'t'.repeat(44),THREADS_OAUTH_REDIRECT:'https://queue.example.org/oauth/threads/callback'};
 const opts={headers:{Origin:origin,Authorization:'Bearer '+'T'.repeat(30)}};
 const status=async()=>await (await worker.fetch(endpoint('/status',opts),env)).json();
 assert.equal((await status()).canConnectThreads,false);
 env.YMS_OAUTH_SAFE_TELEMETRY='true';
 assert.equal((await status()).canConnectThreads,true);
 email='team@example.org';
 assert.equal((await status()).canConnectThreads,false);
 const attempt=await worker.fetch(endpoint('/oauth/threads/start',{...opts,method:'POST'}),env);
 assert.equal(attempt.status,403);
});
test('callback storage failure returns a safe error without passing the exception or authorization code to logs',async()=>{
 const env={THREADS_USERNAME:'example.shop',THREADS_OAUTH_SETUP:'true',YMS_OAUTH_SAFE_TELEMETRY:'true',THREADS_APP_ID:'1',THREADS_APP_SECRET:'testing',YMS_OAUTH_VAULT_KEY:'t'.repeat(44),THREADS_OAUTH_REDIRECT:'https://queue.example.org/oauth/threads/callback',YMS_QUEUE:{prepare(){throw Error('mock D1 failure')}}};
 const r=await worker.fetch(endpoint('/oauth/threads/callback?state='+'a'.repeat(64)+'&code=do-not-echo'),env);
 assert.equal(r.status,503);assert.deepEqual(await r.json(),{error:'authorization_temporarily_unavailable'});
 assert.equal(r.headers.get('referrer-policy'),'no-referrer');
});
test('shared schedule list exposes per-platform state without internal media, account or bearer data',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original});
 globalThis.fetch=async url=>new URL(url).hostname==='oauth2.googleapis.com'
  ?Response.json({aud:'app-id',expires_in:'60'}):Response.json({email:'staff@example.org',email_verified:true});
 const job={at:Date.now()+60000,networks:['threads'],caption:{threads:'caption'},media:[{url:'https://test.example.org/media/secret?sig=not-visible'}]};
 const db={prepare(sql){return{bind(){return{
  async all(){assert.ok(sql.includes('LIMIT 80'));return{results:[{id:'test-id-123456',payload:JSON.stringify(job),network:'threads',value:JSON.stringify({phase:'queued',container:'internal'})}]}},
  async first(){assert.ok(sql.includes('SELECT actor'));return{actor:'other@example.org'}}
 }}}}};
 const env={YMS_WEB_ORIGIN:origin,GOOGLE_CLIENT_ID:'app-id',YMS_ALLOWED_EMAILS:'staff@example.org',YMS_QUEUE:db};
 const opts={headers:{Origin:origin,Authorization:'Bearer '+'T'.repeat(30)}};
 const list=await (await worker.fetch(endpoint('/jobs',opts),env)).json();
 assert.equal(list.status,'listed');
 assert.equal(list.jobs[0].caption,'caption');assert.equal(list.jobs[0].platforms.threads.phase,'queued');
 assert.equal(JSON.stringify(list).includes('secret'),false);assert.equal(JSON.stringify(list).includes('internal'),false);
 const receipt=await worker.fetch(endpoint('/jobs/test-id-123456',opts),env);
 assert.equal(receipt.status,404);
});
test('Google verification never follows redirects and works on Workers without fetch_redirect_error',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original});let requests=0;
 globalThis.fetch=async (_url,opts)=>{requests++;assert.equal(opts.redirect,'manual');return new Response(null,{status:302,headers:{Location:'https://untrusted.invalid/'}});};
 const opts={headers:{Origin:origin,Authorization:'Bearer '+'T'.repeat(30)}};
 const res=await worker.fetch(endpoint('/status',opts),{YMS_WEB_ORIGIN:origin,GOOGLE_CLIENT_ID:'app-id'});
 assert.equal(res.status,403);assert.equal(requests,1);
});
test('brand preflight uses only read-only official limits and never enables publishing or returns tokens',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original});let seller='brand@example.org',paths=[];
 globalThis.fetch=async(url,opts)=>{const u=new URL(url);
  if(u.hostname==='oauth2.googleapis.com')return Response.json({aud:'app-id',expires_in:'60'});
  if(u.hostname==='openidconnect.googleapis.com')return Response.json({email:seller,email_verified:true});
  const path=u.pathname;paths.push(path);assert.equal(opts.method,'GET');assert.equal(opts.redirect,'manual');
  return Response.json({data:[{quota_usage:0}]});
 };
 const env={YMS_WEB_ORIGIN:origin,GOOGLE_CLIENT_ID:'app-id',YMS_ALLOWED_EMAILS:'brand@example.org,staff@example.org',YMS_CONNECT_OWNER:'brand@example.org',IG_ACCOUNT_ID:'123',IG_ACCESS_TOKEN:'synthetic-ig-credential',IG_LOGIN_TYPE:'facebook',IG_GRAPH_VERSION:'v27.0',THREADS_ACCOUNT_ID:'456',THREADS_ACCESS_TOKEN:'synthetic-threads-credential'};
 const opts={headers:{Origin:origin,Authorization:'Bearer '+'T'.repeat(30)}};
 const r=await worker.fetch(endpoint('/preflight',opts),env);assert.equal(r.status,200);
 assert.deepEqual(await r.json(),{instagram:{state:'verified'},threads:{state:'verified'},publicationEnabled:false});
 assert.deepEqual(paths.sort(),['/v1.0/me/threads_publishing_limit','/v27.0/123/content_publishing_limit']);
 seller='staff@example.org';assert.equal((await worker.fetch(endpoint('/preflight',opts),env)).status,403);assert.equal(paths.length,2);
});
test('disabled publishing runs the one-time preflight with provider GET only',async t=>{
 const saved=globalThis.fetch;t.after(()=>{globalThis.fetch=saved});
 let invoked=[],written=[],won=true;
 globalThis.fetch=async(u,options)=>{assert.equal(options.method,'GET');invoked.push(new URL(u).pathname);return Response.json({data:[{}]})};
 const env={IG_ACCOUNT_ID:'1234',IG_ACCESS_TOKEN:'synthetic-insta',IG_GRAPH_VERSION:'v27.0',IG_LOGIN_TYPE:'facebook',THREADS_ACCOUNT_ID:'12345',THREADS_ACCESS_TOKEN:'synthetic-threads',
   YMS_QUEUE:{prepare(sql){return{bind(...args){return{async run(){if(sql.includes('INSERT OR IGNORE')){const ok=won;won=false;return{meta:{changes:ok?1:0}}}if(sql.includes('UPDATE meta_launch_preflight')){written.push(args);return{meta:{changes:1}}}throw Error('unexpected write')}}}}}}};
 const {default:w}=await import('./worker.mjs');
 for(let i=0;i<2;i++){let promise;await w.scheduled(null,env,{waitUntil(p){promise=p}});await promise;}
 assert.deepEqual(invoked.sort(),['/v1.0/me/threads_publishing_limit','/v27.0/1234/content_publishing_limit']);
 assert.deepEqual(written,[['verified','verified']]);
});
test('team OAuth start permission is off by default and limited to explicitly approved accounts',async()=>{
 const {mayStartConsent}=await import('./auth-diagnostics.mjs');
 const env={YMS_CONNECT_OWNER:'brand@example.test',YMS_ALLOWED_EMAILS:'brand@example.test, staff1@example.test, staff2@example.test'};
 assert.equal(mayStartConsent(env,'brand@example.test'),true);
 assert.equal(mayStartConsent(env,'staff1@example.test'),false);
 env.YMS_TEAM_META_REAUTH='true';
 for(const id of ['brand@example.test','staff1@example.test','staff2@example.test'])assert.equal(mayStartConsent(env,id),true);
 for(const id of ['other@example.test','staff1@example.test.evil.invalid',''])assert.equal(mayStartConsent(env,id),false);
});
