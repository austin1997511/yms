import test from 'node:test';
import assert from 'node:assert/strict';
import {readRange,readCapped,viewAsset} from './assets.mjs';
import {authorizeURL,threadsCallback} from './threads-auth.mjs';
test('video byte range is bounded; invalid and multiple ranges are rejected',()=>{
 assert.deepEqual(readRange('bytes=12-999',20),{start:12,end:19,partial:true});
 assert.deepEqual(readRange('bytes=-5',20),{start:15,end:19,partial:true});
 assert.equal(readRange('bytes=25-',20),null);
 assert.equal(readRange('bytes=0-4,6-8',20),null);
});
test('enforces raw request byte cap even without Content-Length',async()=>{
 const body=new Response('12345').body;
 await assert.rejects(()=>readCapped(body,4),/body_too_large/);
});
test('media requests with invalid signatures do not access storage',async()=>{
 const asset='/media/00000000-0000-0000-0000-000000000000';
 const u=new URL('https://media.example.org'+asset+'?expires='+Math.floor(Date.now()/1000+3600)+'&sig='+'0'.repeat(64));
 let dbReads=0;
 const env={YMS_ASSET_HOST:'media.example.org',YMS_MEDIA_SIGNING_KEY:'A'.repeat(50),YMS_QUEUE:{prepare(){dbReads++;}}};
 const response=await viewAsset(new Request(u),env,u,asset.split('/').pop());
 assert.equal(response.status,404);assert.equal(dbReads,0);
});
test('Threads authorization only asks for approved publishing scopes and uses the exact state and callback',()=>{
 const callback='https://queue.example.org/oauth/threads/callback',state='a'.repeat(64);
 const auth=new URL(authorizeURL('1',callback,state));
 assert.equal(auth.origin,'https://www.threads.com');
 assert.equal(auth.searchParams.get('scope'),'threads_basic,threads_content_publish');
 assert.equal(auth.searchParams.get('redirect_uri'),callback);
 assert.equal(auth.searchParams.get('state'),state);
});
test('an unsolicited Threads authorization cannot exchange a code',async()=>{
 const redirect='https://queue.example.org/oauth/threads/callback';
 const config={THREADS_USERNAME:'example.shop',THREADS_OAUTH_SETUP:'true',YMS_OAUTH_SAFE_TELEMETRY:'true',THREADS_OAUTH_REDIRECT:redirect,THREADS_APP_ID:'12',THREADS_ACCOUNT_ID:'34',THREADS_APP_SECRET:'placeholder',YMS_OAUTH_VAULT_KEY:'X'.repeat(48),YMS_QUEUE:{}};
 const response=await threadsCallback(new URL(redirect+'?state=malformed&code=untrusted'),config);
 assert.equal(response.status,400);assert.deepEqual(await response.json(),{error:'expired_authorization'});
});
