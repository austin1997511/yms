
const fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto'),assert=require('node:assert/strict'),test=require('node:test');
const src=fs.readFileSync(__dirname+'/ingress.js','utf8'),now=Date.parse('2026-12-16T04:30:00Z'),key='u'.repeat(48);
const sha=(txt)=>crypto.createHash('sha256').update(txt).digest();
const mac=(s,k=key)=>crypto.createHmac('sha256',k).update(s,'utf8').digest('hex');
function fixtures(){
 const data=new Map([['YMS_OPERATIONS_PUSH_ENABLED','1'],['YMS_OPERATIONS_PUSH_START_ORDER',String(now-60000)],['YMS_OPERATIONS_PUSH_START_ANALYTICS',String(now-60000)],['YMS_ORDER_PUSH_SHARED_KEY',key]]);
 const p={getProperty:k=>data.get(k),getProperties:()=>Object.fromEntries(data),setProperty:(k,v)=>data.set(k,v),deleteProperty:k=>data.delete(k)};
 const roster=new Set([sha('team-one').toString('hex')]),state={sends:[]};
 const member={owner:'1234',endpoint:'fixture',keys:{auth:'fixture',p256dh:'test'},preferences:{order:true,ig:true,analytics:true,preview:true},preferencesUpdated:now-50000,pushAccountHash:sha('team-one').toString('hex')};
 data.set('device-one',JSON.stringify(member));data.set('device-two',JSON.stringify({...member,owner:'1235',endpoint:'other',pushAccountHash:sha('removed account').toString('hex')}));
 const ctx=vm.createContext({Date:class extends Date{static now(){return now;}},pj:r=>JSON.parse(JSON.stringify(r)),ps:()=>p,YmsPushCrypto:{digest:sha,publicKey:()=>null},pb:Buffer.from,enc:()=>null,vKey:()=>null,
  PUSH_TEAM:roster,LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){},hasLock:()=>true})},
  pushIdentity:t=>t==='staff'?{email:'team-one',subject:'1234'}:t==='other'?{email:'team-other',subject:'999'}:null,subId:()=> 'device-one',
  validSub:x=>typeof x?.endpoint==='string'&&!!x.keys,ownsYmsPush:(a,b)=>a.owner===b.subject,sameYmsDevice:(a,b)=>a.endpoint===b.endpoint&&a.keys.auth===b.keys.auth,
  savedSubs:()=>[...data.keys()].filter(k=>k.startsWith('device-')),sendYmsPush:(a,b,ttl)=>state.sends.push(JSON.parse(JSON.stringify({to:a.endpoint,body:b,ttl}))),
  Utilities:{Charset:{UTF_8:'UTF-8'},computeHmacSha256Signature:(msg,key)=>Buffer.from(mac(msg,key),'hex')}});
 vm.runInContext(src,ctx);
 const event=(extra={})=>({type:'order',version:1,timestamp:now,occurredAt:now-10000,sourceId:'123456789012345',order:{item:'現貨娃娃',qty:2,totalTwd:1400,person:'do not copy'},...extra});
 const request=(payload,signature)=>ctx.doPost({postData:{contents:JSON.stringify({action:'operational-event',body:payload,signature})}});
 return {p,data,state,ctx,event,request,member};
}
test('accept exact HMAC only; no raw id or customer data persisted or in device payload',()=>{
 const x=fixtures(),body=JSON.stringify(x.event());
 assert.deepEqual(x.request(body,mac(body)),{ok:true,accepted:true});
 assert.equal(x.state.sends.length,1);assert.equal(x.state.sends[0].ttl,300);
 assert.equal(x.state.sends[0].body.id.length,64);
 assert.deepEqual(x.state.sends[0].body.order,{item:'現貨娃娃',qty:2,totalTwd:1400});
 assert.equal([...x.data.keys()].filter(y=>y.startsWith('yms-ops-claim-')).length,1);
 assert.equal(JSON.stringify(x.state.sends).includes('123456789012345'),false);
 x.request(body,mac(body));assert.equal(x.state.sends.length,1);
});
test('deny tampering, no credentials route, unpublished-type and expired stamp independently',()=>{
 const x=fixtures(),body=JSON.stringify(x.event());
 assert.deepEqual(x.request(body+' ',mac(body)),{ok:false});
 assert.deepEqual(x.request(body,'0'.repeat(64)),{ok:false});
 for(const e of [x.event({type:'analytics'}),x.event({type:'ig'}),x.event({timestamp:now-120000})]) {
  const b=JSON.stringify(e);assert.deepEqual(x.request(b,mac(b)),{ok:false});
 }
 assert.equal(x.state.sends.length,0);
});
test('activation fence, device enrollment fence, removal and lockscreen preview preference',()=>{
 const x=fixtures();
 const e=JSON.stringify(x.event({occurredAt:now-120000}));assert.deepEqual(x.request(e,mac(e)),{ok:true,accepted:false});
 x.data.set('device-one',JSON.stringify({...x.member,preferencesUpdated:now-5000}));
 const b=JSON.stringify(x.event());x.request(b,mac(b));assert.equal(x.state.sends.length,0);
 x.data.set('device-one',JSON.stringify({...x.member,preferences:{...x.member.preferences,preview:false}}));
 const a=JSON.stringify(x.event({sourceId:'123456789012346'}));x.request(a,mac(a));assert.equal(x.state.sends.length,1);
 assert.equal(x.state.sends[0].body.order,undefined);
});
test('only active source toggles are advertised, exact existing device owns changes',()=>{
 const x=fixtures(),call=(action,token='staff',preferences)=>x.ctx.doPost({postData:{contents:JSON.stringify({action,token,subscription:x.member,preferences})}});
 assert.deepEqual(call('key').operationalTypes,['order','analytics']);
 const good={order:true,ig:true,analytics:false,preview:true};
 assert.equal(call('preferences','other',good).ok,false);
 assert.equal(call('preferences','staff',good).ok,true);
 assert.equal(call('preferences','staff',{...good,ig:false}).ok,false);
});
