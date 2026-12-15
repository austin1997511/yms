
import {createDirectPostAdapter} from './submit-ui.mjs';
import assert from 'node:assert/strict';
let d,s,calls,mode,job,lastBody,assetIndex;const now=Date.now();
const origin='https://stage.example.workers.dev',evt={type:'submit',isTrusted:true},id='01234567-aaaa-bbbb-cccc-123456789000';
const photo=new Blob([Uint8Array.of(255,216,255,1)],{type:'image/jpeg'});
const png=new Blob([Uint8Array.of(137,80,78,71)],{type:'image/png'});
const video=new Blob([Uint8Array.of(0,0,0,20), 'ftypisom',Uint8Array.of(0,0,0,0),'mp42'],{type:'video/mp4'});
const mkJob=(phase='queued',postId=null)=>({id,scheduledAt:new Date(d.at).toISOString(),networks:d.networks,platforms:Object.fromEntries(d.networks.map(x=>[x,{phase,postId}]))});
function setup(files=[png,video],options={}){
 d={at:now+3600000,caption:'  發文🕷️\n保留空格 ',networks:['instagram','threads'],files};s={token:'in-memory-fake-google',epoch:7,expiresAt:now+7200000};calls=[];mode='normal';job=null;lastBody=null;assetIndex=0;
 return createDirectPostAdapter({stagingEnabled:true,workerOrigin:origin,getGoogleSession:()=>s,getDraft:()=>d,uuid:()=>id,convertImage:async()=>photo,now:()=>now,fetchImpl:async(url,opt)=>{
   const p=new URL(url).pathname;calls.push([p,opt]);
   if(p==='/status'){if(mode==='changed')d.caption='edited';return Response.json({configured:true,instagram:true,threads:mode!=='missing'});}
   if(p==='/assets'){
    const b=opt.body;const assetId='01234567-aaaa-bbbb-cccc-'+String(++assetIndex).padStart(12,'0');
    return Response.json({assetId,mime:b.type,bytes:b.size},{status:201});
   }
   if(p==='/jobs'){
    lastBody=JSON.parse(opt.body);job=mkJob();
    if(mode==='post-draft-change'){d.caption='changed';throw Error('lost');}
    if(mode==='lost'||mode==='missing_receipt')throw Error('lost');
    return Response.json({status:'queued',job},{status:202});
   }
   if(p==='/jobs/'+id)return mode==='missing_receipt'?new Response('',{status:404}):Response.json(job);
   throw Error('unexpected '+p);
 },...options});
}
let a=setup();assert.equal((await a.submit({type:'submit',isTrusted:false})).status,'blocked');assert(!calls.length);
a=setup([], {stagingEnabled:false});assert.equal((await a.submit(evt)).status,'blocked');assert(!calls.length);
a=setup(Array(11).fill(photo));assert.equal((await a.submit(evt)).status,'blocked');assert(!calls.length);
a=setup([new Blob([new Uint8Array(12*1024*1024+1)],{type:'video/mp4'})]);assert.equal((await a.submit(evt)).status,'blocked');assert(!calls.length);
const mov=new Blob(['ftypqt  '],{type:'video/quicktime'});a=setup([photo,mov]);assert.match((await a.submit(evt)).message,/MOV/);assert(!calls.length);assert.equal(d.files[1],mov);
a=setup([new Blob([Uint8Array.of(0,0,0,20),'ftypqt  ',Uint8Array.of(0,0,0,0),'mp42'],{type:'video/mp4'})]);assert.match((await a.submit(evt)).message,/MP4 容器/);assert.equal(calls.length,1);
a=setup();mode='missing';assert.equal((await a.submit(evt)).status,'blocked');assert.deepEqual(calls.map(x=>x[0]),['/status']);
a=setup();mode='changed';assert.equal((await a.submit(evt)).status,'blocked');assert.equal(calls.length,1);
a=setup(Array.from({length:10},(_,i)=>i%2?video:png));const q=await a.submit(evt);assert.equal(q.status,'queued');assert.equal(lastBody.caption.threads,d.caption);assert.equal(lastBody.caption.instagram,d.caption);
assert.deepEqual(calls.filter(([p])=>p==='/assets').map(([,o])=>o.body.type),Array.from({length:10},(_,i)=>i%2?'video/mp4':'image/jpeg'));
assert.deepEqual(lastBody.media.map(x=>Number(x.assetId.slice(-2))),Array.from({length:10},(_,i)=>i+1));
assert(calls.every(([,o])=>o.credentials==='omit'&&o.redirect==='error'&&o.headers.Authorization==='Bearer '+s.token));
job=mkJob('published');assert.equal((await a.readReceipt()).status,'needs_review');
job=mkJob('published','123');assert.equal((await a.readReceipt()).status,'published');assert.equal((await a.submit(evt)).status,'already_attempted');
a=setup();mode='lost';assert.equal((await a.submit(evt)).status,'queued');assert.equal(calls.filter(([p])=>p.startsWith('/jobs/')).length,1);
a=setup();mode='missing_receipt';assert.equal((await a.submit(evt)).status,'unknown');assert.equal((await a.submit(evt)).status,'already_attempted');assert.equal(calls.filter(([p])=>p==='/jobs').length,1);
a=setup();mode='post-draft-change';assert.equal((await a.submit(evt)).status,'unknown');assert.equal(calls.filter(([p])=>p.startsWith('/jobs/')).length,0);
console.log('PASS 16 mock cases: staged flag, trusted submit, caps, MOV, signature, platform readiness, draft invalidation before and after POST, exact ordered 10 mixed assets, unmodified caption, no cookie/redirect, queued vs published proof, receipt recovery, unknown deduplication.');

