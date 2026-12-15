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
  YMS_QUEUE:{prepare(sql){return{bind(...args){return{async first(){if(sql.startsWith('SELECT'))return row;if(!known)return null;known=false;return{nonce}},async run(){row=Object.fromEntries(['network','provider_id','expires_ms','iv','cipher'].map((k,i)=>[k,args[i]]));return{meta:{changes:1}}}}}}}}};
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
