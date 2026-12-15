'use strict';
const fs=require('node:fs'),vm=require('node:vm'),test=require('node:test'),assert=require('node:assert/strict');
const code=fs.readFileSync(__dirname+'/../../yms-notification-sw.js','utf8');
const root='https://example.test/yms/',key='ABCDEFGHijklmnop1234';
function setup(tabs=[]){
 const handlers={}, notices=[],bound=[];
 const env={URL,Intl,self:{registration:{scope:root,async showNotification(title,options){notices.push({title,...options});}},
  clients:{async matchAll(){return tabs;},async openWindow(url){bound.push(url);}},
  addEventListener(name,f){handlers[name]=f;}}};
 vm.runInNewContext(code,env);
 const push=async payload=>{let p;handlers.push({data:{json:()=>payload},waitUntil:a=>p=a});await p;return notices.at(-1);};
 const click=async data=>{let p;handlers.notificationclick({notification:{close(){},data},waitUntil:a=>p=a});await p;};
 return {push,click,notices,bound};
}
const event=(type,other={})=>({kind:'yms-activity-v1',type,id:key,...other});
test('daily and test messages are unchanged',async()=>{
 const a=setup();assert.match((await a.push({kind:'yms-daily-v1',date:'2026-12-15',events:2,todos:1})).body,/今日 2 項行程、還有 1 項待辦/);
 assert.equal((await a.push({kind:'yms-daily-v1',date:'2026-12-15',test:true})).tag,'yms-push-test');
});
test('order preview contains only allowed fields, no contact or full order ID',async()=>{
 const a=setup();const n=await a.push(event('order',{order:{item:'官方聯名帽T',qty:2,totalTwd:1980,email:'fixture@example.test',fullOrder:'123456789012345'}}));
 assert.equal(n.body,'官方聯名帽T・2 件・NT$1,980');assert.equal(Object.keys(n.data).join(),'type');assert.equal(n.data.type,'order');
 await a.click(n.data);assert.deepEqual(a.bound,[root+'#orders']);
});
test('generic when backend omits a preview and suspicious values do not render',async()=>{
 const a=setup();for(const s of [undefined,'電話 0912345678','用 test@example.test 聯絡','驗證碼 123456','https://example.test/a'])assert.equal((await a.push(event('ig',{excerpt:s}))).body,'收到一則新私訊。');
 assert.equal((await a.push(event('ig',{excerpt:'請問黑色還有嗎？ 🙂'}))).body,'請問黑色還有嗎? 🙂');
 assert.equal([...(await a.push(event('ig',{excerpt:'😀'.repeat(95)}))).body].length,80);
});
test('analytics counts preserve zero and omit invalid numbers without inventing them',async()=>{
 const a=setup();assert.equal((await a.push(event('analytics',{analytics:{date:'2026-12-15',igViews:0,threadsViews:11328}}))).body,'2026-12-15｜IG 瀏覽 0・Threads 瀏覽 11,328');
 assert.equal((await a.push(event('analytics',{analytics:{date:'2026-12-15',igViews:-1,threadsViews:'9900'}}))).body,'2026-12-15 的分析已更新。');
});
test('hostile kinds, ids, payload URLs and object prototype are rejected or ignored',async()=>{
 const a=setup();
 await a.push(event('toString'));await a.push(event('ig',{id:'<not-valid>'}));assert.equal(a.notices.length,0);
 const n=await a.push(event('ig',{route:'https://evil.test/a',excerpt:'Hello'}));
 await a.click(n.data);assert.deepEqual(a.bound,[root+'#ig-inbox']);
});
test('route opens only YMS; reuses a same-site signed tab where possible',async()=>{
 const trace=[];
 const a=setup([{url:'https://elsewhere.test/yms/'},{url:root+'#overview',async navigate(url){trace.push(url);return{async focus(){trace.push('focus');}};}}]);
 await a.click({type:'analytics',path:'https://elsewhere.test/'});assert.deepEqual(trace,[root+'#analytics','focus']);assert.deepEqual(a.bound,[]);
});
