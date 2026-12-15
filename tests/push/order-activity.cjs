const test=require('node:test');
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const source=readFileSync(require('node:path').join(__dirname,'../../apps-script/push/order-activity.gs'),'utf8');
const time=1780000000000,secret='synthetic-fixed-secret-0000000000000000000000';
function fixture(){
 const ctx=vm.createContext({Utilities:{
  computeHmacSha256Signature:(m,k)=>createHmac('sha256',k).update(m).digest(),
  base64EncodeWebSafe:a=>Buffer.from(a).toString('base64url')
 }});
 vm.runInContext(source,ctx);
 const event={source:'shopline',kind:'new-order',inserted:true,live:true,backfill:false,id:'sample-shopline-order-1',
  receivedAt:time-60e3,catalogLabelVerified:true,catalogLabel:'蜘蛛人 拉鍊外套',qty:2,total:3290,currency:'TWD',
  buyer:'fictional private customer',email:'buyer@example.test',shipping:'fictional private address',memberId:'fictional member'};
 const p=new Map([['YMS_ORDER_ACTIVITY_HMAC_KEY',secret]]),calls=[];
 const config={
  props:{getProperty:k=>p.get(k),setProperty:(k,v)=>p.set(k,v),getProperties:()=>Object.fromEntries(p),deleteProperty:k=>p.delete(k)},
  lock:{tryLock:()=>true,releaseLock(){}},now:time,subscriptions:()=>[
   {id:'old-daily-only'},{id:'order-only',orders:true},{id:'preview',orders:true,orderPreview:true}],
  send:(device,payload)=>calls.push({id:device.id,payload:JSON.parse(JSON.stringify(payload))})
 };
 return {ctx,event,calls,config,p,make:(change={})=>ctx.makeYmsOrderActivity({...event,...change},secret,time),deliver:data=>ctx.deliverYmsOrderActivity(data,config)};
}
test('only a newly committed live merchant order qualifies, never statuses, duplicates or backfill',()=>{
 const f=fixture();const valid=f.make();assert.equal(valid.id.length,43);
 assert.equal(f.make({total:33}).id,valid.id,'same order has stable delivery identity');
 for(const change of [{source:'friend-order'},{kind:'payment'},{kind:'shipping'},{kind:'stock'},{kind:'cancelled'},{inserted:false},
  {live:false},{backfill:true},{receivedAt:time-61*60000}]){
  assert.equal(f.make(change),null);
 }
 for(const v of [f.event.id,f.event.buyer,f.event.email,f.event.shipping,f.event.memberId])assert.ok(!JSON.stringify(valid).includes(v));
});
test('only opted-in devices get one push; preview fields never appear on generic devices',()=>{
 const f=fixture(),data=f.make();assert.equal(f.deliver(data).ok,true);assert.equal(f.deliver(data).duplicate,true);
 assert.deepEqual(f.calls,[
  {id:'order-only',payload:{kind:'yms-activity-v1',type:'order',id:data.id}},
  {id:'preview',payload:{kind:'yms-activity-v1',type:'order',id:data.id,order:{item:'蜘蛛人 拉鍊外套',qty:2,totalTwd:3290}}}
 ]);
});
test('clock expiry, modified envelope and altered order fields fail before any send',()=>{
 const f=fixture(),data=f.make();
 for(const invalid of [{...data,at:time-6*60000},{...data,signature:'A'.repeat(43)},{...data,order:{...data.order,totalTwd:22}},
  {...data,order:{...data.order,customer:'fictional'}}])assert.equal(f.deliver(invalid).ok,false);
 assert.deepEqual(f.calls,[]);assert.equal(f.p.size,1);
});
test('never surface raw customer text, free-text variants, implausible quantities or non-TWD totals',()=>{
 const f=fixture();
 for(const change of [{catalogLabelVerified:false},{catalogLabel:'buyer@example.test'},
  {catalogLabel:'名字 0912-345-678'},{catalogLabel:'https://example.test'},{catalogLabel:'a\nb'}]){
  assert.equal(f.make(change).order.item,undefined);
 }
 const hidden=f.make({catalogLabelVerified:false,qty:1333,currency:'EUR'});
 assert.equal(f.deliver(hidden).ok,true);
 assert.ok(f.calls.every(x=>!Object.hasOwn(x.payload,'order')));
});
test('an uncertain delivery never resends an alert and does not stop another opted-in device',()=>{
 const f=fixture();const send=f.config.send;f.config.send=(d,p)=>{if(d.id==='order-only')throw Error('mock failure');send(d,p);};
 assert.equal(f.deliver(f.make()).ok,true);assert.equal(f.deliver(f.make()).duplicate,true);
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].id,'preview');
});
