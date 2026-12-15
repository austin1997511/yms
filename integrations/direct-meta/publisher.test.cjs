'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {validateJob,newState,advanceMetaPost,metaRequestShape}=require('./publisher.cjs');
const when=1800000000000;
function makeJob(){return {id:'job-test-xyz-123',at:when,networks:['instagram','threads'],caption:{instagram:'IG mock',threads:'Threads mock'},media:Array.from({length:10},(_,i)=>({kind:i===0?'video':'image',mime:i===0?'video/mp4':'image/jpeg',url:'https://assets.example.com/'+i})),platforms:{instagram:newState(),threads:newState()}};}
test('allows ten mixed items but rejects unknown asset host and long Threads text',()=>{
 const job=makeJob();assert.equal(validateJob(job,when-1000,'assets.example.com'),job);
 assert.throws(()=>validateJob({...job,media:[...job.media,job.media[0]]},when-1000,'assets.example.com'));
 assert.throws(()=>validateJob({...job,media:[{...job.media[0],url:'https://assets.example.com.evil.test/clip'}]},when-1000,'assets.example.com'));
 assert.throws(()=>validateJob({...job,caption:{...job.caption,threads:'😺'.repeat(501)}},when-1000,'assets.example.com'));
});
test('orders carousel media, waits for scheduled time and does not auto-retry lost publish receipts',async()=>{
 let now=when-80000,sequence=100,read=makeJob();const calls=[];
 const store={read:async()=>structuredClone(read),cas:async(_,network,revision,next)=>{if(read.platforms[network].version!==revision)return false;read.platforms[network]=next;return true;}};
 const conn={clock:()=>now,store,call:async(network,p)=>{
   calls.push([network,p]);
   if(p.verb==='GET')return network==='threads'?{status:'FINISHED'}:{status_code:'FINISHED'};
   if(p.path.endsWith('publish')){if(network==='threads')throw Error('the HTTP response was lost');return{id:'999'};}
   return{id:String(++sequence)};
 }};
 for(const network of read.networks)for(let i=0;i<30;i++)await advanceMetaPost(conn,read.id,network);
 assert.equal(calls.filter(([,p])=>p.path.endsWith('publish')).length,0);
 for(const network of read.networks){
   const prep=calls.filter(([n,p])=>n===network&&p.verb==='POST').map(([,p])=>p.params);
   assert.equal(prep.length,11);
   assert.deepEqual(prep.slice(0,10).map(p=>p.video_url||p.image_url),read.media.map(m=>m.url));
   assert.equal(prep[10].media_type,'CAROUSEL');
   assert.equal(prep[10].children.split(',').length,10);
 }
 now=when;
 await Promise.all(Array.from({length:8},()=>Promise.all(read.networks.map(n=>advanceMetaPost(conn,read.id,n)))));
 assert.equal(calls.filter(([,p])=>p.path.endsWith('publish')).length,2);
 assert.equal(read.platforms.instagram.postId,'999');
 assert.equal(read.platforms.threads.phase,'needs_review');
 await advanceMetaPost(conn,read.id,'threads');
 assert.equal(calls.filter(([,p])=>p.path.endsWith('publish')).length,2);
});
test('a crashed publishing claim becomes manual review without another write',async()=>{
 const job=makeJob();job.platforms.instagram={version:4,phase:'sending',claimAt:when-180000};
 const conn={clock:()=>when,store:{read:async()=>job,cas:async(_,n,old,value)=>{assert.equal(old,4);job.platforms[n]=value;}},call:async()=>{throw Error('Unexpected provider request');}};
 await advanceMetaPost(conn,job.id,'instagram');
 assert.equal(job.platforms.instagram.phase,'needs_review');
});
