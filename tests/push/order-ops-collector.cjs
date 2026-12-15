const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),crypto=require('node:crypto');
const patch=require('../../apps-script/push/apply-order-collector.cjs');
const now=1780000000000,when=now-1000,orderId='20260528000001234',secret='synthetic-order-push-signing-key-0000000000000';
const goodAuth='mx.google.com; dkim=pass header.i=@shopline.com header.s=synthetic; dmarc=pass (p=REJECT) header.from=shopline.com';
const shim=`function ymsOrderSnapshotIncrement(snapshot,now,gmail){
 const rows=new Map(snapshot.orders.map(r=>[r.id,r])),caughtUp=true,sweep=false;
 const end=now,threadCount=1,active=[];
 const orderFixtures=gmail.pending;
 const pending=[], scanned=new Set();
 pending.push(...orderFixtures);
 const seen=new Map();
 for(const {id,at,event,msg} of pending){
  if(!rows.has(event.id))rows.set(event.id,{statuses:{}});
  const transfer=event.kind==='transfer';
  ymsMergeOrder(rows.get(event.id),event,at,transfer?'':msg.getBody(),transfer?'':msg.getPlainBody());
  seen.set(id,at);
 }
 return {snapshot:{orders:active,updatedAt:new Date(end).toISOString()},
  stats:{mode:'incremental',cursor:new Date(end).toISOString(),caughtUp,sweep,threads:threadCount,notices:pending.length,orders:active.length}};
}
function syncYmsOrders(){
 const lock=LockService.getUserLock();lock.waitLock(10000);
 try{
  const id=PropertiesService.getScriptProperties().getProperty('YMS_ORDERS_FILE');
  const file=DriveApp.getFileById(id);
  const snapshot=JSON.parse(file.getBlob().getDataAsString());
  const next=ymsOrderSnapshotIncrement(snapshot,Date.now(),GmailApp);
  file.setContent(JSON.stringify(next.snapshot));
  console.info(JSON.stringify({event:'yms-order-sync',...next.stats}));
 }finally{lock.releaseLock();}
}`;
function fixture(opts={}){
 let calls=[],trace=[], headers=0;
 const props=new Map(Object.entries({YMS_OPERATIONS_PUSH_ENABLED:opts.enabled??'true',YMS_OPERATIONS_PUSH_ACTIVATED_AT:String(opts.activated??now-60000),YMS_ORDER_PUSH_SHARED_KEY:secret,
  YMS_ORDERS_FILE:'fixture-only',YMS_ORDER_PUSH_RECEIVER:'https://script.google.com/macros/s/AKfycbwt3vcpLw525192w-tPdXORya-ztI0LvFe1P-Fbiv888vUEfbuEzsAvi_EXFccOmEEb/exec'}));
 const item=(kind='new',at=when,auth=goodAuth)=>({id:'fake-mail-'+kind,at,event:{kind,id:orderId},msg:{
  getHeader:()=>{headers++;return auth;},getFrom:()=> 'Shopline <orders@shopline.com>',getBody:()=>'',getPlainBody:()=>''}});
 const known=opts.known?[{id:orderId,statuses:{}}]:[];
 const ctx=vm.createContext({
  Date:class extends Date{static now(){return now;}},
  LockService:{getUserLock:()=>({waitLock:()=>trace.push('lock'),releaseLock:()=>trace.push('unlock')})},
  DriveApp:{getFileById:()=>({getBlob:()=>({getDataAsString:()=>JSON.stringify({orders:known})}),
   setContent:()=>{trace.push('commit');if(opts.failCommit)throw Error('mock commit failure');}})},
  PropertiesService:{getScriptProperties:()=>({getProperty:k=>props.get(k)})},
  GmailApp:{pending:opts.pending?.(item)||[item()]},
  console:{info:()=>{}},
  ymsMergeOrder:(r,evt,at)=>{
   if(evt.kind==='cancel'){r.statuses.orderStatus={value:'已取消'};return;}
   if(evt.kind!=='new')return;
   Object.assign(r,{dateFromNew:true,createdAt:opts.created??at,dateAt:at,totalAt:at,total:3290,itemsAt:at,
    items:[{name:opts.label??'蜘蛛人外套',quantity:2,variant:'private fixture note'}]});
  },
  Utilities:{Charset:{UTF_8:'UTF-8'},computeHmacSha256Signature:(body,key)=>Array.from(crypto.createHmac('sha256',key).update(body).digest())},
  UrlFetchApp:{fetch:(url,params)=>{calls.push({url,params});trace.push('post');
    if(opts.redirect&&calls.length===1)return {getResponseCode:()=>302,getHeaders:()=>({Location:opts.redirect})};
    return {getResponseCode:()=>200,getContentText:()=>JSON.stringify({ok:true})};}}
 });
 vm.runInContext(patch(shim),ctx);
 return {run:()=>ctx.syncYmsOrders(),calls,trace,getHeaders:()=>headers};
}
test('post-commit integration emits signed UTF-8 envelope after lock release and only allowed fields',()=>{
 const f=fixture();f.run();assert.deepEqual(f.trace,['lock','commit','unlock','post']);
 const body=JSON.parse(f.calls[0].params.payload);
 assert.equal(body.action,'operational-event');
 assert.equal(body.signature,crypto.createHmac('sha256',secret).update(body.body).digest('hex'));
 assert.deepEqual(JSON.parse(body.body),{version:1,timestamp:now,type:'order',sourceId:orderId,occurredAt:when,order:{item:'蜘蛛人外套',qty:2,totalTwd:3290}});
});
test('flag off, backfill, missing auth or previous order preserve commit and do not send',()=>{
 for(const opts of [{enabled:'false'},{known:true},{activated:now},{created:now-21*60e3},
  {pending:x=>[x('status')]},{pending:x=>[x('new',when,'foreign.example; dkim=pass header.i=@shopline.com; dmarc=pass header.from=shopline.com')]},
  {pending:x=>[x('new',when,goodAuth.replace('dkim=pass','dkim=fail'))]},
  {pending:x=>[x('new',when,goodAuth.replace('dmarc=pass','dmarc=fail'))]},
  {pending:x=>[x('new',when,goodAuth.replace('header.i=@shopline.com','header.i=@example.test'))]}]){
    const f=fixture(opts);f.run();assert.deepEqual(f.trace,['lock','commit','unlock']);assert.equal(f.calls.length,0);
 }
 assert.equal(fixture({enabled:'false'}).getHeaders(),0);
});
test('commit failure, duplicate creation and immediate cancel are correctly fenced',()=>{
 let f=fixture({failCommit:true});assert.throws(f.run,/mock commit/);assert.equal(f.calls.length,0);assert.equal(f.trace.at(-1),'unlock');
 f=fixture({pending:x=>[x(),x()]});f.run();assert.equal(f.calls.length,1);
 f=fixture({pending:x=>[x(),x('cancel',now-500)]});f.run();assert.equal(f.calls.length,0);
});
test('only Google response redirect receives a second unauthenticated GET, and PII-like product name stays out',()=>{
 let f=fixture({label:'buyer@example.test',redirect:'https://script.googleusercontent.com/macros/echo?user_content_key=fixture'});f.run();
 assert.equal(f.calls.length,2);assert.equal(f.calls[1].params.method,'get');assert.equal(f.calls[1].params.payload,undefined);
 assert.equal(JSON.parse(JSON.parse(f.calls[0].params.payload).body).order.item,undefined);
 f=fixture({redirect:'https://example.test/macros/echo?key=fixture'});f.run();assert.equal(f.calls.length,1);
});
test('unexpected collector source rejects without modification',()=>assert.throws(()=>patch(shim.replace('const pending=[], scanned=new Set()','const changed=[]')),/Expected one collector anchor/));
