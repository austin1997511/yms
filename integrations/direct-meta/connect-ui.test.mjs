import test from 'node:test';
import assert from 'node:assert/strict';
import {validateConsent,mountConsent} from './connect-ui.mjs';
import {instagramAuthorizeURL} from './instagram-auth.mjs';
import {authorizeURL} from './threads-auth.mjs';
const base='https://yms-meta-publish.yeemianselect.workers.dev';
test('consent uses the exact expected provider, callback and publishing-only permissions',()=>{
 for(const [network,cb] of [['instagram',instagramAuthorizeURL],['threads',authorizeURL]]){
  const url=cb('123',base+'/oauth/'+network+'/callback','f'.repeat(64));
  assert.ok(validateConsent(network,url));
  assert.equal(validateConsent(network,url+'&scope=extra'),null);
  assert.equal(validateConsent(network,url.replace('www.','other.')),null);
  assert.equal(validateConsent(network,cb('123','https://other.example/callback','f'.repeat(64))),null);
 }
});
test('no consent UI calls the worker in the default disabled state',()=>{
 let calls=0;
 mountConsent({slot:{isConnected:true},getGoogleSession:()=>{calls++;},fetchImpl:()=>{calls++;}});
 assert.equal(calls,0);
});
