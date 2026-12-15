import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {EDIT_SQL,CLAIM_SQL,queueSchemaReady,editQueuedJob,queuedControl} from './queued-jobs.mjs';
import publisher from './publisher.cjs';

const now=Date.now(),id='fictional-test-job',brand='brand@example.test',owner='submitter@example.test',other='colleague@example.test';
function fixture(){
 const db=new DatabaseSync(':memory:');
 db.exec(readFileSync(new URL('./schema.sql',import.meta.url),'utf8'));
 db.exec(readFileSync(new URL('./queue-edit-migration.sql',import.meta.url),'utf8'));
 const payload={id,at:now+3600000,networks:['threads'],caption:{threads:'fictional draft'},media:[]};
 db.prepare('INSERT INTO post_jobs(id,actor,scheduled_ms,created_ms,payload,payload_hash) VALUES(?,?,?,?,?,?)').run(id,owner,payload.at,now,JSON.stringify(payload),'original-submit-key');
 db.prepare('INSERT INTO post_platforms VALUES(?,?,?,?,?)').run(id,'threads',0,'queued',JSON.stringify(publisher.newState()));
 const env={YMS_QUEUE_EDIT_SCHEMA_READY:'true',YMS_QUEUE_EDIT_ENABLED:'true',YMS_CONNECT_OWNER:brand,YMS_ASSET_HOST:'assets.example.test',
  YMS_QUEUE:{prepare(sql){return {bind(...args){const statement=db.prepare(sql);return {first:async()=>statement.get(...args),run:async()=>({meta:{changes:statement.run(...args).changes}})};}};}}};
 const call=(actor,action,body)=>editQueuedJob(new Request('https://queue.example.test/',{method:'POST',body:JSON.stringify(body)}),env,actor,id,action);
 const current=()=>db.prepare('SELECT * FROM post_jobs').get(),platform=()=>db.prepare('SELECT * FROM post_platforms WHERE network=\'threads\'').get();
 const claim=(revision=0)=>db.prepare(CLAIM_SQL).run(1,'materializing',JSON.stringify({phase:'materializing',version:1}),id,'threads',0,id,revision).changes;
 return {db,env,payload,call,current,platform,claim};
}
const edit={revision:0,at:now+7200000,captions:{threads:'updated fictional draft'}};
test('only original submitter and explicitly configured brand owner may update the same receipt',async()=>{
 const f=fixture();
 assert.equal(queuedControl(f.env,other,{actor:owner}).editable,undefined);
 assert.equal((await f.call(other,'edit',edit)).status,404);
 assert.equal(f.current().edit_revision,0);
 const result=await f.call(brand,'edit',edit);
 assert.equal(result.status,200);
 assert.deepEqual(await result.json(),{status:'updated',id,revision:1,scheduledAt:new Date(edit.at).toISOString()});
 assert.equal(f.current().payload_hash,'original-submit-key');
 assert.equal(JSON.parse(f.current().payload).caption.threads,edit.captions.threads);
 assert.equal((await f.call(owner,'edit',edit)).status,409);
});
test('atomic guard: edit wins against stale first lease; scheduler lease then blocks edits and cancel',async()=>{
 const f=fixture();
 assert.equal((await f.call(owner,'edit',edit)).status,200);
 assert.equal(f.claim(0),0);
 assert.equal(f.claim(1),1);
 assert.equal((await f.call(owner,'edit',{...edit,revision:1})).status,409);
 assert.equal((await f.call(owner,'cancel',{revision:1,confirmed:true})).status,409);
 assert.equal(f.current().cancelled_ms,null);
});
test('cancellation requires confirmation; persists same receipt, strips draft, and terminates platform',async()=>{
 const f=fixture();
 f.db.prepare('INSERT INTO post_platforms VALUES(?,?,?,?,?)').run(id,'instagram',0,'queued',JSON.stringify(publisher.newState()));
 assert.equal((await f.call(owner,'cancel',{revision:0})).status,400);
 assert.equal(f.platform().phase,'queued');
 const out=await f.call(owner,'cancel',{revision:0,confirmed:true});
 assert.equal(out.status,200);assert.equal((await out.json()).status,'cancelled');
 assert.deepEqual(JSON.parse(f.current().payload),{id,at:f.payload.at,networks:f.payload.networks});
 assert.deepEqual(f.db.prepare('SELECT phase FROM post_platforms ORDER BY network').all().map(x=>x.phase),['rejected','rejected']);
 assert.equal(JSON.parse(f.platform().value).reason,'cancelled_by_operator');assert.equal(f.claim(0),0);
});
test('unconfirmed first container cannot be retried and never permits edits',async()=>{
 const f=fixture();let providerCalls=0;
 const store={async read(){return {...JSON.parse(f.current().payload),editRevision:f.current().edit_revision,platforms:{threads:JSON.parse(f.platform().value)}};},
  async lease(_,__,___,revision,value){return f.db.prepare(CLAIM_SQL).run(value.version,value.phase,JSON.stringify(value),id,'threads',0,id,revision).changes===1;},
  async cas(_,__,before,value){return f.db.prepare('UPDATE post_platforms SET phase=?,value=?,revision=? WHERE revision=?').run(value.phase,JSON.stringify(value),value.version,before).changes===1;}
 };
 const deps={store,clock:()=>f.payload.at-1000,call:async()=>{providerCalls++;throw Error('fictional transport interruption')}};
 await publisher.advanceMetaPost(deps,id,'threads');await publisher.advanceMetaPost(deps,id,'threads');
 assert.equal(providerCalls,1);assert.equal(f.platform().phase,'needs_review');
 assert.equal((await f.call(owner,'edit',edit)).status,409);
});
test('invalid time and changed or expired material are not accepted',async()=>{
 const f=fixture();
 assert.equal((await f.call(owner,'edit',{...edit,at:now-1})).status,400);
 const expires=Math.floor((now+2*3600000)/1000);
 const payload={...f.payload,media:[{kind:'image',mime:'image/jpeg',url:'https://assets.example.test/media/fictional-mock-asset?expires='+expires}]};
 f.db.prepare('UPDATE post_jobs SET payload=?').run(JSON.stringify(payload));
 assert.equal((await (await f.call(owner,'edit',edit)).json()).error,'media_expiry');
 assert.equal(f.current().edit_revision,0);
});

test('rollback switches off editing independently of database-ready lease',async()=>{
 const f=fixture();f.env.YMS_QUEUE_EDIT_ENABLED='false';
 assert.equal(queueSchemaReady(f.env),true);
 assert.equal((await f.call(owner,'edit',edit)).status,404);
 assert.equal(f.claim(0),1);
});
