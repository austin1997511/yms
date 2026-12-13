// Synthetic Apps Script boundary test; no network, Drive, or customer records.
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const script=fs.readFileSync(path.join(__dirname,'../../integrations/YmsAI.gs'),'utf8');
const order='20261213000001', first='memberfixture01',second='memberfixture02',owner='yeemianselect@gmail.com',token='test-signed-in-google-token';
function fixture(){
 let manual={version:1,links:{}},auto=[],candidateRows=[[first,'Same name'],[second,'Same name']],writes=0,locked=false,allowed=true,share='private',status='已確認',validSession=true;
 const fakeResult=data=>({getResponseCode:()=>200,getContentText:()=>JSON.stringify(data)});
 const readProps={getProperty:key=>({ALLOWED_EMAILS:owner,YMS_MEMBER_REVIEW_BOOK:'memberbook-fixture-001',YMS_MEMBER_REVIEW_FILE:'owner-file-fixture-0001',YMS_ORDERS_FILE:'orders-file-fixture-001'})[key]};
 const ctx=vm.createContext({
  PropertiesService:{getScriptProperties:()=>readProps},
  LockService:{getScriptLock:()=>({tryLock:()=>!locked&&(locked=true),hasLock:()=>locked,releaseLock:()=>{locked=false;}})},
  ContentService:{MimeType:{JSON:'json'},createTextOutput:body=>({setMimeType:()=>JSON.parse(body)})},
  DriveApp:{Access:{PRIVATE:'private'},getFileById:id=>{
   const file=(data)=>({getBlob:()=>({getDataAsString:()=>JSON.stringify(data())})});
   if(id==='orders-file-fixture-001')return file(()=>({orders:[{id:order,orderStatus:status}]}));
   assert.equal(id,'owner-file-fixture-0001');
   return {...file(()=>manual),getSharingAccess:()=>share,getOwner:()=>({getEmail:()=>owner}),getEditors:()=>[],getViewers:()=>[],
    setContent:text=>{assert(locked);writes++;manual=JSON.parse(text);}};
  }},
  UrlFetchApp:{fetch:(url,opts)=>{
   if(url.startsWith('https://oauth2.googleapis.com/tokeninfo'))return fakeResult({aud:validSession?'552897521549-i37g8m59g91jt9j9hr048pjmauvt68h4.apps.googleusercontent.com':'different-audience',expires_in:120});
   assert.equal(opts.headers.Authorization,'Bearer '+token);
   if(url.startsWith('https://openidconnect.googleapis.com'))return fakeResult({email:owner,email_verified:true});
   assert.equal(opts.followRedirects,false);
   if(!allowed)return {getResponseCode:()=>403};
   const range=decodeURIComponent(url).split('/values/')[1].split('?')[0];
   if(range==="'訂單會員對應'!A:B")return fakeResult({values:[['訂單號碼','顧客 ID'],...auto]});
   assert.ok(["'會員主檔'!A:B","'會員主檔'!A1:B1"].includes(range));
   return fakeResult({values:[['顧客 ID','全名'],...candidateRows]});
  }}
 });
 vm.runInContext(script,ctx);
 const run=(action,values={})=>ctx.doPost({postData:{contents:JSON.stringify({googleToken:token,action,...values})}});
 return {run,writes:()=>writes,setAuto:v=>{auto=v;},closeAccess:()=>{allowed=false;},share:()=>{share='anyone';},badSession:()=>{validSession=false;},
  cancel:()=>{status='已取消';},duplicateMember:()=>{candidateRows.push([second,'Changed']);}};
}
const save='orderMemberReviewConfirm', list='orderMemberReviewLinks', ok={orderId:order,memberId:second,confirm:true};
test('manual confirmation requires explicit consent and stores only confirmed IDs',()=>{
 const f=fixture();assert.equal(f.run(save,{...ok,confirm:false}).code,'INPUT');assert.equal(f.writes(),0);
 f.setAuto([[order,first],[order,second]]);
 assert.deepEqual(f.run(save,ok),{ok:true,orderId:order,memberId:second});
 assert.deepEqual(f.run(list),{ok:true,links:[[order,second]]});
 assert.equal(f.run(save,ok).ok,true);assert.equal(f.writes(),1);
 assert.equal(f.run(save,{...ok,memberId:first}).code,'CONFLICT');assert.equal(f.writes(),1);
});
test('stale/cancelled order, ambiguous candidate, unique contradictory auto match do not write',()=>{
 let f=fixture();assert.equal(f.run(save,{...ok,orderId:'20261213000002'}).code,'STALE');
 f.cancel();assert.equal(f.run(save,ok).code,'STALE');assert.equal(f.writes(),0);
 f=fixture();f.duplicateMember();assert.equal(f.run(save,ok).code,'STALE');assert.equal(f.writes(),0);
 f=fixture();f.setAuto([[order,first]]);assert.equal(f.run(save,ok).code,'CONFLICT');assert.equal(f.writes(),0);
 f.setAuto([[order,second]]);assert.equal(f.run(save,ok).automatic,true);assert.equal(f.writes(),0);
});
test('wrong OAuth audience, lost Sheet access, shared storage all fail closed',()=>{
 let f=fixture();f.badSession();assert.equal(f.run(save,ok).ok,false);assert.equal(f.writes(),0);
 f=fixture();f.closeAccess();assert.equal(f.run(list).code,'AUTH');assert.equal(f.run(save,ok).code,'AUTH');assert.equal(f.writes(),0);
 f=fixture();f.share();assert.equal(f.run(list).code,'CONFIG');assert.equal(f.run(save,ok).code,'CONFIG');assert.equal(f.writes(),0);
});
