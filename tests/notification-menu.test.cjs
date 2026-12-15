const assert=require('node:assert/strict'),vm=require('node:vm'),{setTimeout:wait}=require('node:timers/promises');
const fs=require('node:fs'),path=require('node:path');
const read=name=>fs.readFileSync(path.resolve(__dirname,'..',name),'utf8');
const index=read('index.html'),dashboard=read('preview-v2.html');
const entry=index.match(/<script>([\s\S]*?)<\/script>/)[1];
const marker=dashboard.indexOf('const ymsPushEndpoint');
const push=dashboard.slice(marker,dashboard.indexOf('</script>',marker));
const normalization=dashboard.slice(dashboard.indexOf('const dashboardQuery'),dashboard.indexOf('const liveConfig'));
function fixture(entryUrl,{liveToken='mock-brand',redirect=true,ios=false,installed=false,watch=false,ownedElsewhere=false,capability=true,operational=false,subscribed=false}={}){
 let url=new URL(entryUrl);
 const nav={userAgent:watch?'Apple Watch':ios?'iPhone':'Synthetic desktop',platform:ios?'iPhone':'Linux',maxTouchPoints:ios?5:0,standalone:installed};
 const calls=[],controls=new Map(),els=new Map(),button={hidden:true,addEventListener(_type,handler){this.click=handler;}};
 els.set('ymsPushButton',button);
 let setup=0,subscribe=0,d;
 for(const sel of ['[data-push-status]','[data-push-enable]','[data-push-test]','[data-push-disable]'])controls.set(sel,{disabled:false});
 const sub={toJSON:()=>({fake:true})};
 const flags={order:false,ig:false,analytics:false,preview:false};
 const fields=new Map(Object.keys(flags).map(key=>[key,{checked:false}]));
 const save={};const prefs={hidden:true,disabled:true,querySelector(sel){if(sel==='[data-push-save]')return save;return fields.get(sel.match(/"([^"]+)"/)?.[1]);}};
 controls.set('[data-push-preferences]',prefs);
 const sw='https://austin1997511.github.io/yms/yms-notification-sw.js';
 if(capability)nav.serviceWorker={async getRegistration(url){assert.match(url,/github\.io\/yms\//);return null},async register(path){setup++;assert.equal(path,sw);return {active:{scriptURL:sw},pushManager:{async getSubscription(){return ownedElsewhere||subscribed?sub:null},async subscribe(){subscribe++;return sub}}}}};
 const doc={documentElement:{style:{}},createElement(){return d={querySelector:k=>controls.get(k),setAttribute(){},showModal(){this.open=true;}}},body:{append(node){els.set(node.id,node);}},getElementById:k=>els.get(k)};
 const loc={replace(to){url=new URL(to,url)},get search(){return url.search},get hash(){return url.hash},get hostname(){return url.hostname},get origin(){return url.origin},get pathname(){return url.pathname},get href(){return url.href}};
 const context=vm.createContext({URL,URLSearchParams,AbortSignal,atob,Uint8Array,document:doc,window:capability?{PushManager:class{},Notification:{permission:'default'}}:{},navigator:nav,
  liveToken,liveTokenExpiry:Date.now()+100000,liveReady:!!liveToken,liveLoginEpoch:1,isSecureContext:true,location:loc,
  matchMedia:q=>({matches:installed&&q==='(display-mode: standalone)'}),
  history:{replaceState(_state,_empty,to){url=new URL(to,url)}},setTimeout,profileOpen(){},
  fetch:async(_url,request)=>{const input=JSON.parse(request.body);assert.equal(input.token,liveToken);calls.push(input.action);return {ok:true,async json(){
   if(input.action==='preferences')Object.assign(flags,input.preferences);
   return {ok:true,deviceOwnership:true,operationalNotifications:operational,publicKey:'A'.repeat(87),state:ownedElsewhere?'unavailable':subscribed?'enabled':'inactive',preferences:flags};
  }};}
 });
 if(redirect)vm.runInContext(entry,context);
 vm.runInContext(normalization+'\n'+push,context);
 return {button,calls,controls,prefs,fields,save,location:loc,setup:()=>setup,subscribe:()=>subscribe};
}
const root='https://austin1997511.github.io/yms/';
(async()=>{
 for(const token of ['mock-brand','mock-staff-one','mock-staff-two']){
  const f=fixture(root+'#scheduler',{liveToken:token});
  assert.equal(f.location.href,root+'#scheduler');assert.equal(f.button.hidden,false);assert.equal(f.setup(),0);
  f.button.click();await wait(0);assert.deepEqual(f.calls,['key']);assert.equal(f.setup(),1);assert.equal(f.subscribe(),0);assert.equal(f.controls.get('[data-push-enable]').disabled,false);
 }
 for(const options of [{ios:true},{watch:true,capability:false}]){
  const f=fixture(root,options);assert.equal(f.button.hidden,false);f.button.click();await wait(0);
  assert.deepEqual(f.calls,[]);assert.equal(f.setup(),0);assert.equal(f.controls.get('[data-push-enable]').disabled,true);
  assert.match(f.controls.get('[data-push-status]').textContent,options.ios?/Safari.*主畫面/:/不支援/);
 }
 const ios=fixture(root,{ios:true,installed:true});ios.button.click();await wait(0);
 assert.deepEqual(ios.calls,['key']);assert.equal(ios.subscribe(),0);await ios.controls.get('[data-push-enable]').onclick();
 assert.deepEqual(ios.calls,['key','register']);assert.equal(ios.subscribe(),1);
 const shared=fixture(root,{ownedElsewhere:true});shared.button.click();await wait(0);
 assert.deepEqual(shared.calls,['key','status']);assert.match(shared.controls.get('[data-push-status]').textContent,/原帳號/);
 assert.equal(shared.controls.get('[data-push-enable]').disabled,true);assert.equal(shared.subscribe(),0);
 const direct=fixture(root+'preview-v2.html?data=live#scheduler',{redirect:false});
 assert.equal(direct.button.hidden,false);direct.button.click();await wait(0);assert.equal(direct.setup(),1);
 const preview=fixture(root+'preview-v2.html#scheduler',{redirect:false});assert.equal(preview.button.hidden,true);
 const other=fixture('https://example.test/yms/?data=live',{redirect:false});assert.equal(other.button.hidden,true);
 const expired=fixture(root,{liveToken:''});expired.button.click();await wait(0);assert.deepEqual(expired.calls,[]);
 const pref=fixture(root,{operational:true,subscribed:true});
 pref.button.click();await wait(0);
 assert.equal(pref.prefs.hidden,false);assert.equal(pref.fields.get('preview').checked,false);
 assert.deepEqual(pref.calls,['key','status']);
 pref.fields.get('preview').checked=true;pref.fields.get('ig').checked=true;
 await pref.save.onclick();
 assert.deepEqual(pref.calls,['key','status','preferences']);
 assert.equal(pref.fields.get('preview').checked,true);
 assert.match(pref.controls.get('[data-push-status]').textContent,/已儲存/);
 const legacy=fixture(root,{subscribed:true});legacy.button.click();await wait(0);assert.equal(legacy.prefs.hidden,true);
 const notOwner=fixture(root,{operational:true,ownedElsewhere:true});notOwner.button.click();await wait(0);assert.equal(notOwner.prefs.hidden,true);
 console.log('PASS real index redirect and live URL normalization, brand plus 2 staff, no preview/foreign origin, iOS/standalone/watch, isolated owner and opt-in');
})().catch(err=>{console.error(err);process.exit(1)});
