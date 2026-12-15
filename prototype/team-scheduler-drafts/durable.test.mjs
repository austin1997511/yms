import assert from 'node:assert/strict';
import {handler,SQL} from './durable.mjs';
const draft='draft_00000000000000000000',asset='media_00000000000000000000',op=n=>'operation_000000000000000'+n;
const origin='https://dashboard.example',cid='fixture.apps.googleusercontent.com';
let row=null;
const logs=new Map();
const media=new Map(), chunks=new Map();
const getKey=(d,m)=>d+'/'+m;
const db={
 prepare(sql){return {bind(...v){return {
   sql,v,
   async first(){return sql===SQL.one?row:sql===SQL.operation?logs.get(v[1]):media.get(getKey(...v))},
   async all(){return {results:sql===SQL.list?[row].filter(Boolean):(chunks.get(getKey(...v))??[])}},
   async run(){
      if(sql===SQL.insert&&!row){const [id,payload,updated_by,updated_at,operation,fingerprint]=v;row={id,payload,updated_by,updated_at,operation,fingerprint,revision:1};logs.set(operation,row);}
      if(sql===SQL.update&&row&&row.revision===v[6]&&row.operation!==v[7]){const [payload,updated_by,updated_at,operation,fingerprint]=v;row={...row,payload,updated_by,updated_at,operation,fingerprint,revision:row.revision+1};logs.set(operation,row);}
   }
 }}}},
 async batch(rows){for(const {sql,v} of rows){
   if(sql===SQL.createAsset){const [draft,id,mime,bytes,fingerprint]=v;media.set(getKey(draft,id),{mime,bytes,fingerprint})}
   if(sql===SQL.chunk){const k=getKey(...v), parts=chunks.get(k)??[];parts[v[2]]={bytes:v[3]};chunks.set(k,parts)}
 }}
};
const users={owner:'owner@example.test',first:'a@example.test',second:'b@example.test',fourth:'c@example.test'};
const allowed=Object.values(users).slice(0,3);
const fetcher=async (url,opts)=>{const u=new URL(url),token=u.searchParams.get('access_token')??opts.headers.Authorization.slice(7),label=token.slice(0,token.indexOf('-'));return Response.json(u.hostname==='oauth2.googleapis.com'?{aud:label==='bad'?'wrong-client':cid,expires_in:label==='expired'?0:300}:{sub:'subject-'+label,email:users[label]??users.owner,email_verified:label!=='unverified'});};
const app=handler({fetcher,now:()=>42}), env={YMS_DRAFTS_ENABLED:'1',YMS_DRAFTS:db,YMS_DRAFT_ORIGIN:origin,YMS_DRAFT_ALLOWED_EMAILS:JSON.stringify(allowed),YMS_GOOGLE_CLIENT_ID:cid};
const call=(route,method='GET',user='owner',body,params={})=>app(new Request('https://worker.example/team-drafts'+route,{method,body,headers:{Origin:origin,Authorization:'Bearer '+user+'-00000000000000000000000',...params}}),env);
const request=(value,n,user='owner')=>call('/'+draft,'PUT',user,JSON.stringify(value),{'Content-Type':'application/json','Idempotency-Key':op(n)});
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
console.log('PASS route auth, media retry/visibility, draft retry/revision and no recovery upload');
