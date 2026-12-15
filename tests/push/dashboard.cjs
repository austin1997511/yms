const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const src=fs.readFileSync(process.argv[2]||'preview-v2.html','utf8');
const start=src.indexOf('function ymsPushDialog()');
const end=src.indexOf('\nymsPushButton?.addEventListener',start);
assert.ok(start>=0 && end>start);
async function setup(opts){
 const els={};
 for(const id of ['enable','test','disable','status']) els[id]={disabled:false,textContent:''};
 const d={open:false,querySelector:(q)=>els[q.match(/data-push-(\w+)/)[1]],setAttribute(){},showModal(){this.open=true}};
 const sub={};let subscribes=0;const calls=[];
 const reg={active:{scriptURL:'yms-sw'},pushManager:{getSubscription:async()=>opts.existing?sub:null,subscribe:async()=>{subscribes++;return sub}}};
 const ctx=vm.createContext({
   ymsPushPage:true,isSecureContext:true,window:{PushManager(){},Notification:{permission:'granted'}},
   navigator:{serviceWorker:{getRegistration:async()=>reg}},location:{href:'https://site.example/yms/'},
   document:{getElementById:()=>d},
   Date,ymsPushScript:'yms-sw',ymsKeyBytes:()=>new Uint8Array(65),
   liveMode:true,liveReady:true,liveToken:'selected-account',liveLoginEpoch:1,liveTokenExpiry:Date.now()+60000,
   ymsPushCall:async(action,token,device)=>{
     calls.push({action,token,device});
     if(action==='key')return {deviceOwnership:!!opts.newService,publicKey:'mock'};
     if(action==='status')return {state:opts.state};
     return {ok:true};
   }
 });
 vm.runInContext(src.slice(start,end)+'\nymsPushDialog();',ctx);
 await new Promise(resolve=>setImmediate(resolve));
 return {els,calls,ctx,subscribes:()=>subscribes};
}
test('device is not subscribed or registered before explicit consent',async()=>{
  const t=await setup({newService:true,existing:false});
  assert.equal(t.subscribes(),0);assert.deepEqual(t.calls.map(x=>x.action),['key']);
  assert.equal(t.els.enable.disabled,false);assert.equal(t.els.disable.disabled,true);
  await t.els.enable.onclick();assert.equal(t.subscribes(),1);
  assert.deepEqual(t.calls.map(x=>x.action),['key','register']);
  await t.els.disable.onclick();assert.equal(t.els.test.disabled,true);assert.equal(t.els.enable.disabled,false);
  assert.deepEqual(t.calls.map(x=>x.action),['key','register','disable']);
});
test('existing registration needs authoritative account-specific status',async()=>{
 const foreign=await setup({newService:true,existing:true,state:'unavailable'});
 assert.deepEqual(foreign.calls.map(x=>x.action),['key','status']);
 for(const type of ['enable','test','disable']){
  assert.equal(foreign.els[type].disabled,true);await foreign.els[type].onclick();
 }
 assert.deepEqual(foreign.calls.map(x=>x.action),['key','status']);
 const mine=await setup({newService:true,existing:true,state:'enabled'});
 assert.equal(mine.els.test.disabled,false);
 mine.ctx.liveLoginEpoch++;
 await mine.els.test.onclick();
 assert.deepEqual(mine.calls.map(x=>x.action),['key','status']);
});
test('old Apps Script deployment fails closed',async()=>{
 const t=await setup({newService:false,existing:true});
 assert.deepEqual(t.calls.map(x=>x.action),['key']);
 assert.equal(t.els.enable.disabled,true);assert.equal(t.els.test.disabled,true);assert.equal(t.els.disable.disabled,true);
});
