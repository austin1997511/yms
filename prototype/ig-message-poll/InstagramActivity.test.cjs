const assert=require('node:assert/strict'),{createHash,createHmac}=require('node:crypto'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const code=fs.readFileSync(path.join(__dirname,'InstagramActivity.gs'),'utf8');
const context=vm.createContext({igId:id=>typeof id==='string'&&/^[A-Za-z0-9_.:-]+$/.test(id)});
vm.runInContext(code,context);
const {ymsIgActivityPollCore:run,ymsIgActivityEnvelope:envelope,ymsIgActivityExcerpt:excerpt}=context;
const t=1780000000000,hash=id=>createHash('sha256').update(id).digest('hex').slice(0,24);
let now=t,sent=[],reads=0,ls=[],threads={};
function core(state,opts={}){
 return run({state,now,clock:()=>now,list:()=>ls,read:id=>{reads++;return {id,messages:threads[id]??[]};},relay:(row,at)=>{sent.push([row.id,at]);return true;},digest:hash,...opts});
}
const prime=core(null,{list(){throw Error('never query first run')}});
assert.equal(prime.primed,true);assert.equal(reads,0);assert.equal(sent.length,0);
now+=60000;
const old={id:'old-before-activation',time:t-1,mine:false,text:'收到'};
const own={id:'me-new',time:now-200,mine:true,text:'收到'};
const row={id:'new-inbound',time:now-200,mine:false,text:'請問這款還有貨嗎？'};
ls=[{id:'thread1',updated:new Date(row.time).toISOString()}];threads.thread1=[old,own,row];
const first=core(prime.state);assert.equal(first.posted,1);assert.equal(first.complete,true);assert.equal(sent[0][0],row.id);assert.equal(reads,1);
now+=60000;assert.equal(core(first.state).posted,0);assert.equal(sent.length,1);
assert.equal(excerpt({...row,text:'我的手機0912345678'}),'');assert.equal(excerpt({...row,attachment:true}),'');
const natural='嗨～想問一下剛剛限動看到的蜘蛛人黑色 M 外套還有貨嗎？如果沒有也可以換成灰色嗎？';
assert.equal(excerpt({text:natural}),natural);
const order='你好，我想問昨天訂的外套，這張訂單大概還要等多久才會出貨呢？';
assert.equal(excerpt({text:order}),order);
const long='想問這款外套的尺寸。'.repeat(13);
assert.equal(Array.from(excerpt({text:long})).length,80);
assert.match(excerpt({text:long}),/…$/);
for(const msg of [
 '請問這款外套 ０９１２－３４５－６７８ 還有貨嗎？',
 '想確認訂單，我的電子信箱是 sample@example.test',
 '這款商品的驗證碼是 0451',
 '能不能寄到台北市中正區漢口街二段？想訂購商品',
 '不是這個款式，連結 https：／／example.test',
 '想請問商品的款式，參考商店.tw',
 '我叫王小明，想問這筆訂單多久到貨。',
 '請問訂單是 ABXYZ，可以出貨了嗎？',
 '想確認匯款和退款，帳號是我上次提供的',
 '請問這款商品還有貨嗎？ <div>請聯絡我</div>',
 '想詢問這款外套的地址資訊',
 '這款貨我想買。'.repeat(16)+'最後是我的驗證碼 1234',
 '請問這個款式\\u202e 還有貨嗎？'.replace('\\u202e','\u202e'),
 '這是我的事情，晚點再說'
])assert.equal(excerpt({text:msg}),'',msg);
assert.equal(excerpt({text:natural,attachments:[{}]}),'');
assert.equal(excerpt({text:natural,story:{type:'reply'}}),'');

const secret='synthetic-secret-only-00000000000000001';
const sign=body=>createHmac('sha256',secret).update(body).digest('hex');
const packet=envelope(row,now,sign);assert.equal(packet.action,'operational-event');assert.equal(packet.signature,sign(packet.body));
assert.deepEqual(JSON.parse(packet.body),{version:1,timestamp:now,type:'ig',sourceId:row.id,occurredAt:row.time,excerpt:'請問這款還有貨嗎？'});
ls=[];threads={};
for(let i=0;i<11;i++){const id='thread-'+i, time=now-1000+i;ls.push({id,updated:new Date(time).toISOString()});threads[id]=[{id:'message-'+i,mine:false,time,text:'收到'}];}
sent=[];reads=0;
const cut=core(first.state);assert.equal(cut.posted,8);assert.equal(cut.complete,false);assert.equal(cut.state.watermark,first.state.watermark);assert.equal(reads,8);
now+=60000;
const continued=core(cut.state);assert.equal(continued.posted,3);assert.equal(continued.complete,true);assert.equal(sent.length,11);
now+=60000;
const failedRow={id:'relay-failure',mine:false,time:now,text:'收到'};ls=[{id:'thread-x',updated:new Date(now).toISOString()}];threads['thread-x']=[failedRow];
const failed=core(continued.state,{relay:()=>false});assert.equal(failed.posted,0);assert.equal(failed.complete,false);
now+=1000;assert.equal(core(failed.state).posted,1);
const late={id:'late-same-thread-and-timestamp',mine:false,time:failedRow.time,text:'收到'};threads['thread-x'].push(late);
const dup=core(failed.state);assert.equal(dup.posted,2);assert.equal(core(dup.state).posted,0);
now+=6*60000;assert.equal(core(dup.state).posted,0);
assert.equal(JSON.stringify(dup.state).includes('late-same-thread'),false);
assert.equal(JSON.stringify(dup.state).includes('收到'),false);
// Simulate a delayed five-minute trigger: a fresh eight-minute message survives,
 // while one older than the eleven-minute sender ceiling never relays.
const lateNow=t+22*60000;
now=lateNow;
const admissible={id:'admissible-delayed',mine:false,time:now-8*60000,text:natural};
const aged={id:'aged-out',mine:false,time:now-12*60000,text:natural};
const activatedBeforeBoth={floor:t,watermark:t+10*60000,seen:{},threads:{}};
ls=[{id:'late-thread',updated:new Date(admissible.time).toISOString()}];threads['late-thread']=[aged,admissible];sent=[];
assert.equal(core(activatedBeforeBoth).posted,1);
assert.deepEqual(sent.map(x=>x[0]),[admissible.id]);
console.log('PASS no-backlog prime, direction, dedupe, capped resume, relay retry, expired skip, exact HMAC packet, no raw checkpoint values');
