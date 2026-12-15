import test from 'node:test';
import assert from 'node:assert/strict';
import {instagramAuthorizeURL,instagramCallback,loadInstagramCredential} from './instagram-auth.mjs';
const redirect='https://test.example.org/oauth/instagram/callback';
const nonce='a'.repeat(64);
test('Instagram consent is restricted to login and publishing, with no message scopes',()=>{
 const u=new URL(instagramAuthorizeURL('123',redirect,nonce));
 assert.equal(u.origin,'https://www.instagram.com');assert.equal(u.searchParams.get('redirect_uri'),redirect);
 assert.equal(u.searchParams.get('scope'),'instagram_business_basic,instagram_business_content_publish');
});
test('valid one-use exchange verifies profile and preserves the complete Meta ID without storing plaintext',async t=>{
 const f=globalThis.fetch;t.after(()=>{globalThis.fetch=f});
 let calls=0,known=true,row;
 const env={IG_OAUTH_SETUP:'true',YMS_OAUTH_SAFE_TELEMETRY:'true',IG_APP_ID:'1',IG_APP_SECRET:'test',IG_GRAPH_VERSION:'v27.0',IG_USERNAME:'test.shop',IG_OAUTH_REDIRECT:redirect,YMS_OAUTH_VAULT_KEY:'k'.repeat(48),
  YMS_QUEUE:{prepare(sql){return{bind(...args){return{async first(){if(sql.startsWith('SELECT'))return row;if(!known)return null;known=false;return{nonce}},async run(){if(sql.includes('INSERT INTO meta_credentials'))row=Object.fromEntries(['network','provider_id','expires_ms','iv','cipher'].map((k,i)=>[k,args[i]]));return{meta:{changes:1}}}}}}}}};
 globalThis.fetch=async(url,opts)=>{const u=new URL(url);calls++;
  if(u.hostname==='api.instagram.com'){assert.equal(opts.body.get('code'),'test-only');return new Response('{"access_token":"short-test","user_id":123456789012345678}')}
  if(u.pathname==='/access_token')return Response.json({access_token:'encrypted-test-token',expires_in:10000});
  return Response.json({username:'test.shop',user_id:'123456789012345678'});
 };
 const u=new URL(redirect+'?code=test-only&state='+nonce);
 assert.equal((await instagramCallback(u,env)).status,200);
 assert.equal(row.provider_id,'123456789012345678');assert.equal(row.cipher.includes('encrypted-test-token'),false);
 assert.equal((await loadInstagramCredential(env)).token,'encrypted-test-token');
 assert.equal((await instagramCallback(u,env)).status,400);assert.equal(calls,3);
});
test('Unified Login URL matches the official minimal standalone configuration shape',async()=>{
 const {unifiedAuthorizeURL}=await import('./instagram-auth.mjs');
 const {validateConsent}=await import('./connect-ui.mjs');
 const callback='https://yms-meta-publish.yeemianselect.workers.dev/oauth/instagram/callback';
 const exact=unifiedAuthorizeURL('2267010113846857','1114753304918083',callback,nonce);
 assert.ok(validateConsent('instagram',exact));
 assert.equal(validateConsent('instagram',exact.replace('1114753304918083','2802204526840252')),null);
 assert.equal(validateConsent('instagram',exact+'&scope=ads_read'),null);
});
test('Unified exchange refuses a token with extra scopes before saving',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original});
 let writes=0,reads=0;
 const env={IG_OAUTH_SETUP:'true',YMS_OAUTH_SAFE_TELEMETRY:'true',IG_APP_ID:'1',IG_APP_SECRET:'test',IG_GRAPH_VERSION:'v27.0',IG_USERNAME:'test.shop',IG_ACCOUNT_ID:'1239',IG_UNIFIED_CONFIG_ID:'125',IG_OAUTH_REDIRECT:redirect,YMS_OAUTH_VAULT_KEY:'k'.repeat(48),
  YMS_QUEUE:{prepare(sql){return{bind(){return{first:async()=>({nonce}),run:async()=>{if(sql.includes('INSERT INTO meta_credentials'))writes++;return {meta:{changes:1}}}}}}}}};
 globalThis.fetch=async(url)=>{
  reads++;
  const u=new URL(url);assert.equal(u.hostname,'graph.facebook.com');
  if(u.pathname.endsWith('/oauth/access_token'))return Response.json({access_token:'no-real-token'});
  return Response.json({data:{is_valid:true,app_id:'1',scopes:['instagram_basic','instagram_content_publish','ads_read'],expires_at:Math.floor(Date.now()/1000)+36000}});
 };
 assert.equal((await instagramCallback(new URL(redirect+'?code=t&state='+nonce),env)).status,502);
 assert.equal(writes,0);assert.equal(reads,2);
});
test('Unified validation distinguishes nested provider error, missing permission, expiry and wrong app, and saves only a pinned matching brand',async t=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original});
 let writes=0,meta={};
 const env={IG_OAUTH_SETUP:'true',YMS_OAUTH_SAFE_TELEMETRY:'true',IG_APP_ID:'1',IG_APP_SECRET:'test',IG_GRAPH_VERSION:'v27.0',IG_USERNAME:'test.shop',IG_ACCOUNT_ID:'1239',IG_UNIFIED_CONFIG_ID:'125',IG_OAUTH_REDIRECT:redirect,YMS_OAUTH_VAULT_KEY:'k'.repeat(48),
  YMS_QUEUE:{prepare(sql){return{bind(...args){return{first:async()=>({nonce}),run:async()=>{if(sql.includes('INSERT INTO meta_credentials'))writes++;if(sql.includes('meta_consent_audit'))meta=args;return {meta:{changes:1}}}}}}}}};
 const good={is_valid:true,app_id:'1',scopes:['instagram_basic','instagram_content_publish'],expires_at:Math.floor(Date.now()/1000)+36000};
 let sample,username='test.shop';
 globalThis.fetch=async(url)=>{
  const u=new URL(url);
  if(u.pathname.endsWith('/oauth/access_token'))return Response.json({access_token:'no-real-token'});
  if(u.pathname.endsWith('/debug_token'))return Response.json({data:sample});
  return Response.json({id:'1239',username});
 };
 for(const [next,stage,numeric] of [
   [{is_valid:false,error:{code:190,subcode:463}},'token_invalid',[190,463]],
   [{...good,app_id:'2'},'token_app',[0,0]],
   [{...good,scopes:['instagram_basic']},'token_missing_scope',[0,0]],
   [{...good,scopes:[...good.scopes,'ads_read']},'token_extra_scope',[0,0]],
   [{...good,expires_at:0},'token_expiry',[0,0]],
   [{...good,data_access_expires_at:Math.floor(Date.now()/1000)+200},'token_expiry',[0,0]]
 ]){
  sample=next;
  const res=await instagramCallback(new URL(redirect+'?code=t&state='+nonce),env);
  assert.equal(res.status,502);assert.equal((await res.json()).stage,stage);assert.deepEqual(meta.slice(3),numeric);
 }
 sample={...good,scopes:[...good.scopes,'instagram_manage_messages']};
 let res=await instagramCallback(new URL(redirect+'?code=t&state='+nonce),env);
 assert.equal((await res.json()).stage,'token_extra_scope');
 env.IG_ALLOW_REQUIRED_MESSAGE_SCOPE='true';
 sample={...good,scopes:[...good.scopes,'instagram_manage_messages','ads_read']};
 res=await instagramCallback(new URL(redirect+'?code=t&state='+nonce),env);
 assert.equal((await res.json()).stage,'token_extra_scope');
 sample={...good,scopes:[...good.scopes,'instagram_manage_messages']};username='another.shop';
 assert.equal((await instagramCallback(new URL(redirect+'?code=t&state='+nonce),env)).status,502);assert.equal(meta[2],'profile_match');
 assert.equal(writes,0);
 username='test.shop';
 assert.equal((await instagramCallback(new URL(redirect+'?code=t&state='+nonce),env)).status,200);
 assert.equal(writes,1);
});
