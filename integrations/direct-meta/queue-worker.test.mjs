import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker from './worker.mjs';

const origin='https://fixtures.example.test';
const stepTimeout=4000;
const config=(db,override={})=>({
 YMS_QUEUE:{prepare(sql){return bind(sql,[]);},async batch(stmts){return stmts.map(s=>s.read());}},
 YMS_WEB_ORIGIN:origin,GOOGLE_CLIENT_ID:'fixture-app',YMS_ALLOWED_EMAILS:'owner@example.test,brand@example.test,team@example.test',
 YMS_CONNECT_OWNER:'brand@example.test',DIRECT_POSTS_ENABLED:'true',YMS_ASSET_HOST:'fixtures.example.test',THREADS_ACCOUNT_ID:'1',THREADS_ACCESS_TOKEN:'fake-token',
 ...override
});
let db;
function bind(sql,args){
 return {bind(...values){return bind(sql,values);},read(){
  const p=db.prepare(sql);
  return /^\s*(select|with)/i.test(sql)?{results:p.all(...args)}:{meta:{changes:p.run(...args).changes}};
 },async all(){return this.read();},async run(){return this.read();},async first(){return this.read().results[0]||null;}};
}
const request=(path,who,body)=>new Request(origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,Authorization:'Bearer '+who.repeat(30)},body:body===undefined?undefined:JSON.stringify(body)});
const migration=()=>db.exec(readFileSync(new URL('./queue-edit-migration.sql',import.meta.url),'utf8'));
function newDb(){
 db=new DatabaseSync(':memory:');db.exec(readFileSync(new URL('./schema.sql',import.meta.url),'utf8'));
 return db;
}
function setupAuth(t,provider){
 const original=globalThis.fetch;
 t.after(()=>{globalThis.fetch=original;db?.close();});
 globalThis.fetch=async (url,opts)=>{
  const target=new URL(url);
  if(target.hostname==='oauth2.googleapis.com')return Response.json({aud:'fixture-app',expires_in:60});
  if(target.hostname==='openidconnect.googleapis.com'){
   const who={o:'owner',b:'brand',t:'team'}[opts.headers.Authorization.slice(7,8)]||'foreign';
   return Response.json({email:who+'@example.test',email_verified:true});
  }
  if(target.hostname==='graph.threads.net'&&provider)return provider(target,opts);
  assert.fail('Unexpected outbound fetch: '+target.hostname);
 };
}
function schedule(env){
 let task;
 return worker.scheduled({},env,{waitUntil(p){task=p;}}).then(()=>task);
}
const next=(id,minutes=60)=>({id,at:Date.now()+minutes*60000,networks:['threads'],caption:{threads:'Synthetic original'},media:[]});
test('full HTTP staging works on pre-migration table; versioned mutation hidden until both switches', {timeout:12000},async t=>{
 setupAuth(t);const db=newDb(),env=config(db);
 const original=next('fixture-first-job');
 assert.equal((await worker.fetch(request('/jobs','o',original),env)).status,202);
 const path='/jobs/'+original.id;
 assert.equal((await worker.fetch(request(path+'/edit','o',{revision:0}),env)).status,404);
 migration();env.YMS_QUEUE_EDIT_SCHEMA_READY='true';
 assert.equal((await worker.fetch(request(path+'/edit','o',{revision:0}),env)).status,404);
 env.YMS_QUEUE_EDIT_ENABLED='true';
 const mine=await (await worker.fetch(request('/jobs','o'),env)).json();
 assert.equal(mine.jobs[0].editable.revision,0);
 assert.equal((await (await worker.fetch(request('/jobs','t'),env)).json()).jobs[0].editable,undefined);
 assert.equal((await worker.fetch(request('/jobs','x'),env)).status,403);
 const changed=await worker.fetch(request(path+'/edit','o',{revision:0,at:original.at+3600000,captions:{threads:'Synthetic update'}}),env);
 assert.equal(changed.status,200);
 assert.equal((await changed.json()).id,original.id);
 assert.equal((await worker.fetch(request(path+'/cancel','b',{revision:1,confirmed:true}),env)).status,404);
 assert.equal(db.prepare('SELECT count(*) AS size FROM post_jobs').get().size,1);
 assert.equal(db.prepare('SELECT phase FROM post_platforms').get().phase,'queued');
 assert.equal((await (await worker.fetch(request('/jobs','o'),env)).json()).jobs[0].editable.revision,1);
 await schedule(env);
});
test('real dispatcher route claims first mock create before awaiting it; HTTP edits are locked and cancel is not supported', {timeout:12000},async t=>{
 let requestStarted,unlock;
 const entered=new Promise(resolve=>{requestStarted=resolve;});
 const resume=new Promise(resolve=>{unlock=resolve;});
 let creates=0;
 setupAuth(t,async (url,opts)=>{
  if(opts.method==='GET')return Response.json({status:'FINISHED'});
  assert.ok(url.pathname.endsWith('/threads')); // no publish request is due
  creates++;requestStarted();
  await resume;return Response.json({id:'12345'});
 });
 const db=newDb();migration();
 const env=config(db,{YMS_QUEUE_EDIT_SCHEMA_READY:'true',YMS_QUEUE_EDIT_ENABLED:'true'});
 const original=next('fictional-lease-job',5);
 assert.equal((await worker.fetch(request('/jobs','o',original),env)).status,202);
 const pending=schedule(env);
 t.after(()=>unlock());
 try{
  let timer;
  try{await Promise.race([entered,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('mock dispatcher did not claim')),stepTimeout);})]);}
  finally{clearTimeout(timer);}
  assert.equal(db.prepare('SELECT phase FROM post_platforms').get().phase,'materializing');
  const path='/jobs/'+original.id;
  assert.equal((await worker.fetch(request(path+'/edit','b',{revision:0,at:original.at+3600000,captions:{threads:'Not accepted'}}),env)).status,409);
  assert.equal((await worker.fetch(request(path+'/cancel','o',{revision:0,confirmed:true}),env)).status,404);
  env.YMS_QUEUE_EDIT_ENABLED='false';
  assert.equal((await worker.fetch(request(path+'/cancel','o',{revision:0,confirmed:true}),env)).status,404);
 }finally{unlock();await pending;}
 assert.equal(creates,1);assert.equal(db.prepare('SELECT phase FROM post_platforms').get().phase,'ready');
});
