import worker from './worker.mjs';
import assert from 'node:assert/strict';
import {handler,SQL,cleanupTeamDrafts} from './durable.mjs';
const draft='draft_00000000000000000000',asset='media_00000000000000000000',op=n=>'operation_000000000000000'+n;
const origin='https://dashboard.example',cid='fixture.apps.googleusercontent.com';
let row=null;
const logs=new Map();
const media=new Map(), chunks=new Map();
const getKey=(d,m)=>d+'/'+m;
let batchCount=0,schemaReady=true;
const db={
 prepare(sql){return {bind(...v){return {
   sql,v,
   async first(){return sql===SQL.health?(schemaReady?{ready:1}:null):sql===SQL.one?row:sql===SQL.operation?logs.get(v[1]):media.get(getKey(...v))},
   async all(){return {results:sql===SQL.list?[row].filter(Boolean):(chunks.get(getKey(...v))??[])}},
   async run(){
      if(sql===SQL.insert&&!row){const [id,payload,created_by,updated_by,updated_at,operation,fingerprint]=v;row={id,payload,created_by,updated_by,updated_at,operation,fingerprint,revision:1};logs.set(operation,row);}
      if(sql===SQL.update&&row&&row.revision===v[6]&&row.operation!==v[7]){const [payload,updated_by,updated_at,operation,fingerprint]=v;row={...row,payload,updated_by,updated_at,operation,fingerprint,revision:row.revision+1};logs.set(operation,row);}
   }
 }}}},
 async batch(rows){batchCount++; const results=[];for(const {sql,v} of rows){
   const get=()=>media.get(getKey(...v)),isReferenced=id=>JSON.parse(row?.payload??'{}').mediaIds?.includes(id);
   let answer=[];
   if(sql===SQL.one&&row)answer=[row];
   if(sql===SQL.asset&&get())answer=[get()];
   if(sql===SQL.release||sql===SQL.releaseForReplacement){
    const [d,id,,expected,,,,replacement]=v;
    if((row?.revision??0)===expected&&!isReferenced(id)&&(!replacement||!media.has(getKey(d,replacement)))){media.delete(getKey(d,id));chunks.delete(getKey(d,id));}
   }
   if(sql===SQL.createAsset||sql===SQL.replaceAsset){const [draft,id,mime,bytes,fingerprint,,,d,expected,,replacement]=v;
    if(sql===SQL.createAsset||((row?.revision??0)===expected&&!media.has(getKey(d,replacement))))media.set(getKey(draft,id),{mime,bytes,fingerprint});
   }
   if(sql===SQL.chunk&&get()){const k=getKey(...v), parts=chunks.get(k)??[];parts[v[2]]={bytes:v[3]};chunks.set(k,parts)}
   results.push({results:answer});
 }return results;}
};
const users={owner:'owner@example.test',first:'a@example.test',second:'b@example.test',fourth:'c@example.test'};
const allowed=Object.values(users).slice(0,3);
const googleRequests=[];
const fetcher=async (url,opts)=>{assert.equal(opts.redirect,'manual');googleRequests.push(url);const u=new URL(url),token=u.searchParams.get('access_token')??opts.headers.Authorization.slice(7),label=token.slice(0,token.indexOf('-'));if(label==='redirect')return new Response('',{status:302,headers:{Location:'https://redirect.invalid/never'}});return Response.json(u.hostname==='oauth2.googleapis.com'?{aud:label==='bad'?'wrong-client':cid,expires_in:label==='expired'?0:300}:{sub:'subject-'+label,email:users[label]??users.owner,email_verified:label!=='unverified'});};
const app=handler({fetcher,now:()=>42}), env={YMS_DRAFTS_ENABLED:'1',YMS_DRAFTS:db,YMS_DRAFT_ORIGIN:origin,YMS_DRAFT_ALLOWED_EMAILS:JSON.stringify(allowed),YMS_GOOGLE_CLIENT_ID:cid};
const call=(route,method='GET',user='owner',body,params={})=>app(new Request('https://worker.example/team-drafts'+route,{method,body,headers:{Origin:origin,Authorization:'Bearer '+user+'-00000000000000000000000',...params}}),env);
const request=(value,n,user='owner')=>call('/'+draft,'PUT',user,JSON.stringify(value),{'Content-Type':'application/json','Idempotency-Key':op(n)});
const activeHealth=await call('/health','GET','owner');
assert.deepEqual(await activeHealth.json(),{ready:true,draftsEnabled:true,cleanupEnabled:false});
assert.equal(activeHealth.headers.get('Cache-Control'),'private, no-store');
const disabled={...env,YMS_DRAFTS_ENABLED:'0',YMS_DRAFTS_HEALTH_ENABLED:'1'};
const healthRequest=(user='owner')=>new Request('https://worker.example/team-drafts/health',{headers:{Origin:origin,Authorization:'Bearer '+user+'-00000000000000000000000'}});
assert.deepEqual(await(await app(healthRequest(),disabled)).json(),{ready:true,draftsEnabled:false,cleanupEnabled:false});
assert.equal((await app(healthRequest(),{...disabled,YMS_DRAFTS_HEALTH_ENABLED:''})).status,503);
assert.equal((await app(new Request('https://worker.example/team-drafts',{headers:{Origin:origin}}),disabled)).status,503);
assert.equal((await app(healthRequest('fourth'),disabled)).status,403);
schemaReady=false;assert.deepEqual(await(await app(healthRequest(),disabled)).json(),{code:'draft_schema_missing'});schemaReady=true;
assert.equal((await call('/health','GET','redirect')).status,401);
assert.ok(googleRequests.length>0);assert.ok(googleRequests.every(url=>new URL(url).hostname.endsWith('.googleapis.com')));
assert.equal((await call('','GET','fourth')).status,403);
assert.equal((await call('','GET','bad')).status,403);
assert.equal((await call('','GET','expired')).status,403);
assert.equal((await call('','GET','unverified')).status,403);
assert.equal((await call('','GET','owner',undefined,{Origin:'https://other.example'})).status,403);
const bytes=Uint8Array.from([137,80,78,71,13,10,26,10,0,255]),url='/'+draft+'/media/'+asset;
assert.equal((await call(url,'PUT','owner',bytes,{'Content-Type':'image/png'})).status,201);
assert.equal((await call(url,'PUT','owner',bytes,{'Content-Type':'image/png'})).status,200);
const blob=await call(url,'GET','first');assert.equal(blob.headers.get('Cache-Control'),'private, no-store');assert.deepEqual(new Uint8Array(await blob.arrayBuffer()),bytes);
assert.equal((await call(url,'GET','fourth')).status,403);
assert.equal((await call('/draft_other00000000000000/media/'+asset,'GET','owner')).status,404);
const newDraft={caption:'mock',channels:['Instagram'],date:'',time:'',mediaIds:[asset],source:'new-team-draft',expectedRevision:0};
assert.equal((await request({...newDraft,source:'local-recovery'},1)).status,400);
assert.equal((await request(newDraft,1)).status,201);
assert.equal((await request(newDraft,1)).status,200);
assert.equal((await request({...newDraft,caption:'wrong replay'},1)).status,409);
assert.equal((await request({...newDraft,caption:'first edit',expectedRevision:1},2,'first')).status,200);
assert.equal((await request({...newDraft,caption:'stale edit',expectedRevision:1},3,'second')).status,409);
assert.equal((await request(newDraft,1)).status,200);
assert.equal((await call('/'+draft,'GET','second')).status,200);
const spare='media_other00000000000000',spare2='media_other00000000000001';
assert.equal((await call(url,'DELETE','fourth',undefined,{'If-Match':'"2"'})).status,403);
assert.equal((await call(url,'DELETE','owner')).status,400);
assert.equal((await call(url,'DELETE','owner',undefined,{'If-Match':'"1"'})).status,409);
assert.equal((await call(url,'DELETE','owner',undefined,{'If-Match':'"2"'})).status,409);
assert.equal((await call('/'+draft+'/media/'+spare,'PUT','second',bytes,{'Content-Type':'image/png'})).status,201);
assert.equal((await call('/'+draft+'/media/'+spare2,'PUT','second',bytes,{'Content-Type':'image/png','If-Match':'"2"','X-Replace-Media-Id':spare})).status,201);
assert.equal((await call('/'+draft+'/media/'+spare,'GET','second')).status,404);
assert.equal((await call('/'+draft+'/media/'+spare2,'DELETE','second',undefined,{'If-Match':'"2"'})).status,204);
const priorBatches=batchCount;await cleanupTeamDrafts(env,()=>123);assert.equal(batchCount,priorBatches);
await cleanupTeamDrafts({...env,YMS_DRAFTS_CLEANUP_ENABLED:'1'},()=>123);assert.equal(batchCount,priorBatches+1);
console.log('PASS route auth, private media retry, stale/referenced media release denied, replacement, cleanup gate, draft idempotency and recovery gate');

let scheduledWork;
worker.scheduled({}, {}, {waitUntil(promise){scheduledWork=promise;}});
await scheduledWork;
assert.equal(typeof worker.fetch,'function');
console.log('PASS Worker default fetch/scheduled entry and gated health');
