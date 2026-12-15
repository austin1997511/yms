const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');
const args=process.argv.slice(2);
const source=fs.readFileSync(args[0]||'patched.gs','utf8');
const team=['brand','teammate-a','teammate-b'];
const hashes=['da6b1a744473e33dafbe57e7df989ee24b75c89ee60867281d41cbc3b1e0364a','e3274ed7374be523a2baa8a04e214b6d215da5af7f87f8b677bd179b245cc72d','2d9a3c92a7b5bf300347eaca927664818447c809c4a0843870c1e3a28e38dcd3'];
function fixture(){
  const properties=new Map(); const sends=[]; let audience;
  const response=(value,code=200)=>({getContentText:()=>JSON.stringify(value),getResponseCode:()=>code});
  const ctx=vm.createContext({
    Date,Buffer,
    YmsPushCrypto:{
      digest:b=>{const key=Buffer.from(b).toString().split('@')[0],i=team.indexOf(key);return i<0?crypto.createHash('sha256').update(Buffer.from(b)).digest():Buffer.from(hashes[i],'hex')},
      derive:()=>Buffer.from([1]),publicKey:()=>Uint8Array.from([4,...Array(64).fill(0)])
    },
    ContentService:{MimeType:{JSON:'json'},createTextOutput:text=>({setMimeType:()=>text})},
    UrlFetchApp:{fetchAll:(req)=>{
      const token=req[1].headers.Authorization.slice(7),id=[...team,'other','invalid','wrong-app'].indexOf(token);
      return [response({aud:token==='wrong-app'?'different':audience,expires_in:1200,sub:String(id+1)}),response({sub:String(id+1),email:token+'@example.test',email_verified:token!=='invalid'})];
    }},
    Utilities:{
      newBlob:s=>({getBytes:()=>[...Buffer.from(s)]}),
      base64EncodeWebSafe:b=>Buffer.from(b).toString('base64url'),
      base64DecodeWebSafe:s=>[...Buffer.from(s,'base64url')],
      formatDate:(_d,_tz,pattern)=>pattern==='HH'?'09':'2026-12-15'
    },
    LockService:{getScriptLock:()=>({tryLock:()=>true,hasLock:()=>true,releaseLock(){}})},
    PropertiesService:{getScriptProperties:()=>({getProperties:()=>Object.fromEntries(properties),getProperty:k=>properties.get(k),setProperty:(k,v)=>properties.set(k,v),deleteProperty:k=>properties.delete(k)})},
    capture:(data,msg)=>{sends.push({data,msg});return 204}
  });
  vm.runInContext(source.replace(/const PUSH_OWNER='[^']+'/,"const PUSH_OWNER='brand@example.test'")+'\nsendYmsPush=capture;\nreadDailyYms=()=>({kind:"yms-daily-v1",date:"2026-12-15",events:2,todos:3});',ctx);
  audience=vm.runInContext('PUSH_CLIENT',ctx);
  properties.set('yms-push-key','AQ');
  const sub=id=>({endpoint:'https://fcm.googleapis.com/device-'+id,keys:{p256dh:Buffer.from([4,...Array(64).fill(0)]).toString('base64url'),auth:Buffer.alloc(16).toString('base64url')}});
  const call=(token,action,subscription)=>JSON.parse(ctx.doPost({postData:{contents:JSON.stringify({token,action,subscription})}}));
  const registrySize=()=>[...properties.keys()].filter(key=>key.startsWith('yms-sub-')).length;
  return {ctx,properties,sends,sub,call,registrySize};
}
test('only the three eligible identities can enable and manage their own devices',()=>{
 const {sub,call,registrySize,sends}=fixture();
 for(let i=0;i<team.length;i++){
   const token=team[i],device=sub(i);
   assert.equal(call(token,'key').deviceOwnership,true);
   assert.equal(call(token,'status',device).state,'inactive');
   assert.equal(registrySize(),i);
   assert.equal(call(token,'register',device).ok,true);
   assert.equal(call(token,'status',device).state,'enabled');
 }
 for(const token of ['other','invalid','wrong-app','']){
  assert.equal(call(token,'key').ok,false);
  assert.equal(call(token,'register',sub(0)).ok,false);
 }
 assert.equal(registrySize(),3);assert.equal(sends.length,0);
});
test('shared browser keeps ownership separate; stopping never affects another account/device',()=>{
 const {sub,call,sends,registrySize}=fixture();
 const a=sub(0),b=sub(1);
 assert.equal(call(team[0],'register',a).ok,true);
 assert.equal(call(team[1],'register',b).ok,true);
 assert.equal(call(team[1],'status',a).state,'unavailable');
 for(const action of ['register','disable','test'])assert.equal(call(team[1],action,a).ok,false);
 assert.equal(call(team[0],'status',a).state,'enabled');
 assert.equal(call(team[1],'test',b).ok,true);
 assert.equal(sends.length,1);assert.equal(sends[0].data.endpoint,b.endpoint);
 assert.equal(call(team[0],'disable',a).ok,true);
 assert.equal(call(team[0],'status',a).state,'inactive');
 assert.equal(call(team[1],'status',b).state,'enabled');
 assert.equal(registrySize(),1);
});
test('legacy registered devices remain brand-owned; daily sends counts only once while opted in',()=>{
 const {ctx,properties,sub,call,sends}=fixture();
 const a=sub(0),b=sub(1);
 properties.set(ctx.subId(a.endpoint),JSON.stringify({...a,lastDate:'',tested:0}));
 assert.equal(call(team[0],'status',a).state,'enabled');
 assert.equal(call(team[1],'status',a).state,'unavailable');
 assert.equal(call(team[1],'register',b).ok,true);
 ctx.dispatchDailyYms();ctx.dispatchDailyYms();
 assert.equal(sends.length,2);
 assert.deepEqual(JSON.parse(JSON.stringify(sends[0].msg)),{kind:'yms-daily-v1',date:'2026-12-15',events:2,todos:3});
});
