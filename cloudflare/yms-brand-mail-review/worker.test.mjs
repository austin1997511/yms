import assert from 'node:assert/strict';
import {test} from 'node:test';
import worker, {createFixtureHandler} from './worker.mjs';
const now = 1780000000, origin = 'https://portal.example.test', audience = 'fixture.apps.googleusercontent.com';
const members = [1,2,3].map(i => ({sub:'fixture'+i,email:'yms-fixture'+i+'@gmail.com'}));
const claims = {...members[0],iss:'https://accounts.google.com',aud:audience,exp:now+3600,iat:now,email_verified:true};
const alg = {name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'};
const key = await crypto.subtle.generateKey(alg,true,['sign','verify']);
const jwk = {...await crypto.subtle.exportKey('jwk',key.publicKey),alg:'RS256',kid:'trusted',use:'sig'};
const encode = (v) => Buffer.from(v).toString('base64url');
async function token(p={},h={}) {
  const body = encode(JSON.stringify({alg:'RS256',kid:'trusted',...h}))+'.'+encode(JSON.stringify({...claims,...p}));
  return body+'.'+encode(await crypto.subtle.sign(alg,key.privateKey,new TextEncoder().encode(body)));
}
const good = await token();
function fixture({config={},keys=[jwk],backend}={}) {
  const calls=[], keyCalls=[];
  const handler=createFixtureHandler({enabled:true,origin,audience,members,...config},{
    backend:async (event) => {calls.push(event); return backend ? backend(event) : {ok:true,data:[]};},
    fetchKeys:async (url,opts) => {keyCalls.push({url,opts}); return Response.json({keys});},
    clock:()=>now,
  });
  return {handler,calls,keyCalls};
}
function request({auth=good,originHeader=origin,method='POST',path='/v1/brand-mail',payload={action:'list',params:{}},headers={}}={}) {
  return new Request('https://worker.example.test'+path,{method,headers:{...(auth ? {Authorization:'Bearer '+auth} : {}),...(originHeader ? {Origin:originHeader} : {}),'Content-Type':'application/json',...headers}, ...(method==='POST' ? {body:typeof payload==='string' ? payload : JSON.stringify(payload)} : {})});
}
test('export remains off even with enabled env; no CORS there', async () => {
  const r = await worker.fetch(request(), {ENABLED:'true'});
  assert.equal(r.status,404); assert.equal(r.headers.get('Access-Control-Allow-Origin'),null);
});
test('all three pinned Gmail identities get identical approved dispatch permissions with no credentials',async () => {
  const f=fixture();
  for (const m of members) {
    const auth=await token(m);
    for(const [action,params] of Object.entries({list:{},open:{id:'one'},read:{id:'one'},unread:{id:'one'},trash:{id:'one'},prepareReply:{id:'one',body:'fixture'},confirmReply:{confirmation:'receipt.fixture'}})) {
      const r=await f.handler(request({auth,payload:{action,params}}));
      assert.equal(r.status,200);
      assert.deepEqual(f.calls.at(-1),{actor:{sub:m.sub},action,params});
      assert.equal(r.headers.get('Cache-Control'),'private, no-store');
      assert.equal(r.headers.get('Access-Control-Allow-Origin'),origin);
      assert.equal(r.headers.get('Access-Control-Allow-Credentials'),null);
    }
  }
  assert.equal(f.calls.length,21);
  assert.ok(f.keyCalls.every(x=>x.url==='https://www.googleapis.com/oauth2/v3/certs' && x.opts.redirect==='error' && !x.opts.headers));
});
test('only one exact HTTPS origin, path, and restricted preflight',async () => {
  const f=fixture();
  for(const o of [null,'null',origin+'.evil.test','http://portal.example.test',origin+'/','https://other.example.test',origin+', https://other.example.test']) {
    const r=await f.handler(request({originHeader:o}));
    assert.equal(r.status,403); assert.equal(r.headers.get('Access-Control-Allow-Origin'),null);
  }
  assert.equal((await f.handler(request({path:'/v1/brand-mail?x=1'}))).status,404);
  assert.equal((await f.handler(request({method:'GET'}))).status,405);
  const headers={'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'Authorization, Content-Type'};
  assert.equal((await f.handler(request({method:'OPTIONS',auth:null,headers}))).status,204);
  assert.equal((await f.handler(request({method:'OPTIONS',auth:null,headers:{...headers,'Access-Control-Request-Headers':'Cookie'}}))).status,403);
  assert.equal(f.keyCalls.length,0); assert.equal(f.calls.length,0);
});
test('reject credential, claim, key, and signature faults without touching mailbox',async () => {
  const f=fixture();
  for(const p of [{aud:'other'}, {aud:[audience]}, {azp:'other'}, {iss:'https://not-google.test'}, {exp:now},{exp:String(now+3600)},{iat:now+31},{exp:now+3701},{nbf:now+1},{sub:'unknown'},{email:members[1].email},{email_verified:'true'},{email_verified:false},{email:'fixture@elsewhere.test'}]) {
    assert.equal((await f.handler(request({auth:await token(p)}))).status,401,JSON.stringify(p));
  }
  for(const h of [{alg:'none'},{kid:'unknown'},{jku:'https://not-google.test'}]) assert.equal((await f.handler(request({auth:await token({},h)}))).status,401);
  const [a,b,c]=good.split('.');
  for(const auth of [null,'notJWT',a+'.'+b+'.'+(c[0]==='A'?'B':'A')+c.slice(1)]) assert.equal((await f.handler(request({auth}))).status,401);
  assert.equal(f.calls.length,0);
  for(const keys of [[],[jwk,jwk],[{...jwk,use:'enc'}]]) {
    const r=fixture({keys}); assert.equal((await r.handler(request())).status,401); assert.equal(r.calls.length,0);
  }
});
test('fails closed on invalid setup, non-distinct identities, or disabled handler',async () => {
  for(const config of [{enabled:false},{enabled:'true'},{origin:'http://portal.example.test'},{members:members.slice(1)},{members:[...members, members[0]]},{members:[members[0],members[0],members[2]]},{members:[members[0],{...members[1],email:members[0].email},members[2]]}]) {
    const f=fixture({config});
    assert.equal((await f.handler(request())).status,404); assert.equal(f.keyCalls.length,0);
  }
});
test('reject deleted/unsound operations, mixed authority, and over-limit input',async () => {
  const f=fixture();
  for(const payload of [
    {action:'delete',params:{id:'one'}},{action:'permanentDelete',params:{id:'one'}},
    {action:'reply',params:{id:'one',body:'fixture'}},{action:'constructor',params:{}},
    {action:'trash',params:{id:'one',userId:'someone'}},
    {action:'prepareReply',params:{id:'one',body:'fixture',to:'other@example.test'}},
    {action:'confirmReply',params:{confirmation:'receipt.fixture',body:'changed'}},
    {action:'confirmReply',params:{confirmation:'receipt.fixture',confirmed:true}},
    {action:'trash',params:{id:'../two'}},{action:'read',params:{id:'one'},actor:'someone'},
    {action:'list',params:null},{action:'list',params:{mailbox:'someone'}},
    '{"action":"list","params":{"__proto__":{}}}', 'x'.repeat(33000),
  ]) assert.equal((await f.handler(request({payload}))).status,400);
  assert.equal((await f.handler(request({headers:{'Content-Type':'text/plain'}}))).status,415);
  assert.equal(f.calls.length,0);
});
test('cross-actor confirmation mock, changed revision, and one-time receipt checks',async () => {
  const receipts=new Map(); let revision=1, sends=0;
  const f=fixture({backend: ({actor,action,params}) => {
    if(action==='prepareReply') {
      const confirmation='fixture.'+revision;
      receipts.set(confirmation,{sub:actor.sub,revision});
      return {ok:true,data:{confirmation,from:'fixture@example.test',to:'customer@example.test'}};
    }
    const receipt=receipts.get(params.confirmation);
    if (!receipt || receipt.sub!==actor.sub || receipt.revision!==revision) return {code:'stale'};
    receipts.delete(params.confirmation); sends++; return {ok:true};
  }});
  const other=await token(members[1]), prepare={action:'prepareReply',params:{id:'one',body:'fixture'}};
  const confirm=(revision,auth=good) => f.handler(request({auth,payload:{action:'confirmReply',params:{confirmation:'fixture.'+revision}}}));
  assert.equal((await f.handler(request({payload:prepare}))).status,200);
  assert.equal((await confirm(1,other)).status,409);
  revision++;
  assert.equal((await confirm(1)).status,409);
  assert.equal((await f.handler(request({payload:prepare}))).status,200);
  const submitted=await Promise.all([confirm(2),confirm(2)]);
  assert.deepEqual(submitted.map(x=>x.status).sort(),[200,409]); assert.equal(sends,1);
});
test('backend errors are redacted and never cached',async () => {
  const f=fixture({backend:()=>{throw new Error('synthetic sensitive value')}});
  const r=await f.handler(request());
  assert.equal(r.status,503); assert.equal(r.headers.get('Cache-Control'),'private, no-store');
  assert.deepEqual(await r.json(),{ok:false,error:'mail_unavailable'});
});
