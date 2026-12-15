// Staged for brand-owned YMS IG Apps Script. No trigger creation, token, or customer data.
const YMS_IG_ACTIVITY_STATE='YMS_IG_ACTIVITY_STATE_V1';
const YMS_IG_OPS_RELAY_URL='https://script.google.com/macros/s/AKfycbwt3vcpLw525192w-tPdXORya-ztI0LvFe1P-Fbiv888vUEfbuEzsAvi_EXFccOmEEb/exec';
const YMS_IG_ACTIVITY_MAX_AGE=11*60*1000;
// Allow ordinary storefront questions and status checks, not arbitrary private chatter.
const ymsIgActivityTopics=/商品|款式|顏色|尺寸|尺碼|材質|穿搭|聯名|外套|上衣|衣服|拖鞋|包包|吊飾|這款|這件|這雙|這個|現貨|缺貨|有貨|補貨|預購|下單|訂購|訂單|退貨|換貨|到貨|出貨|物流|配送|運費|售價|價格|庫存|^好的[。！!]*$|^收到[。！!]*$|^謝謝[。！!]*$/u;
const ymsIgActivitySensitive=/[@＠#＃<>]|https?\b|www\s*\.|[a-z][a-z0-9+.-]*\s*:\s*[/\\]+|(?:[\p{L}\p{N}-]+\.)+(?:[a-z]{2,24})(?:\b|\/)|(?:\p{Nd}[\s+()().,_.·－—-]*){5,}|[零〇一二三四五六七八九]{6,}|\\u[\da-f]{4}|姓名|全名|名字|收件人|收貨人|聯絡人|聯繫人|我叫|我是|敝姓|電話|手機|郵遞區號|郵政編碼|地址|住址|門牌|[縣市區鄉鎮村里][\p{L}]{1,7}(?:大道|路|街|巷|弄)|信箱|電子郵件|電子信箱|驗證碼|驗證代碼|認證碼|安全碼|登入碼|一次性密碼|密碼|帳戶|帳號|卡號|銀行|匯款|轉帳|入帳|付款|支付|信用卡|身[分份]證|護照|訂單號|訂單編號|訂單尾碼|訂單(?:是|為|[:：])\s*[a-z0-9]|發票號|貨運單號|包裹單號|取件碼|物流單號|追蹤碼|\b(?:otp|pin|passcode|password|iban|cvv|cvc|email|tracking number)\b/iu;
function ymsIgActivityExcerpt(row){
 if(row.attachment||row.attachments?.length||row.story||row.images?.length||typeof row.text!=='string')return '';
 // Zero-width/bidi controls are treated as suspicious, not silently stripped.
 if(/[\p{Cf}]/u.test(row.text))return '';
 const clean=row.text.replace(/[\p{Cc}\s]+/gu,' ').trim();
 const canonical=clean.normalize('NFKC');
 if(!canonical||canonical.length>4000||!ymsIgActivityTopics.test(canonical)||ymsIgActivitySensitive.test(canonical))return '';
 const chars=Array.from(clean);
 return chars.length>80?chars.slice(0,79).join('')+'…':clean;
}
function ymsIgActivityEnvelope(row,now,sign){
 const body=JSON.stringify({version:1,timestamp:now,type:'ig',sourceId:row.id,occurredAt:row.time,excerpt:ymsIgActivityExcerpt(row)});
 return {action:'operational-event',body,signature:sign(body)};
}
function ymsIgActivityPollCore({state,now,clock,list,read,relay,digest}){
 // On activation establish a watermark without reading Graph or emitting any backlog.
 if(!state||!Number.isSafeInteger(state.floor)||!Number.isSafeInteger(state.watermark))return {
  state:{floor:now,watermark:now,seen:{},threads:{}},posted:0,primed:true,complete:true
 };
 const start=Math.max(state.floor,state.watermark-YMS_IG_ACTIVITY_MAX_AGE,now-YMS_IG_ACTIVITY_MAX_AGE);
 const seen=Object.fromEntries(Object.entries(state.seen||{}).filter(([,time])=>time>=now-20*60*1000));
 const threads=Object.fromEntries(Object.entries(state.threads||{}).filter(([,time])=>time>=now-15*60*1000));
 const next={floor:state.floor,watermark:state.watermark,seen,threads};
 let items;try{items=list();}catch{return {state:next,posted:0,complete:false};}
 if(!Array.isArray(items)||items.length>20)return {state:next,posted:0,complete:false};
 let complete=true,reads=0,posted=0;
 const candidates=items.flatMap(item=>{
  const updated=Date.parse(item?.updated);return typeof item?.id==='string'&&igId(item.id)&&Number.isFinite(updated)&&updated>start&&updated<=now+30000?[[item,updated]]:[];
 }).sort((a,b)=>a[1]-b[1]);
 for(const [item,updated] of candidates){
  const threadKey=digest(item.id);
  if((threads[threadKey]||0)>=updated)continue;
  if(reads>=8||posted>=12||clock()-now>42000){complete=false;break;}
  reads++;
  let conversation;try{conversation=read(item.id);}catch{complete=false;continue;}
  if(conversation?.id!==item.id||!Array.isArray(conversation.messages)){complete=false;continue;}
  const rows=conversation.messages.slice().sort((a,b)=>a.time-b.time);
  let clean=true;
  for(const row of rows){
   if(row.mine!==false||typeof row.id!=='string'||!igId(row.id)||!Number.isSafeInteger(row.time)||row.time<=start||row.time>now+30000)continue;
   const key=digest(row.id);
   if(seen[key])continue;
   if(posted>=12||clock()-now>42000){clean=false;break;}
   if(row.time<clock()-YMS_IG_ACTIVITY_MAX_AGE)continue;
   try{if(relay(row,clock())!==true)throw Error('relay_unconfirmed');seen[key]=row.time;posted++;}
   catch{clean=false;break;}
  }
  if(clean)threads[threadKey]=updated;else complete=false;
 }
 if(complete)next.watermark=now;
 // ScriptProperties stores time and short hashes only, no message text or provider IDs.
 next.seen=Object.fromEntries(Object.entries(seen).sort((a,b)=>b[1]-a[1]).slice(0,112));
 next.threads=complete?{}:Object.fromEntries(Object.entries(threads).sort((a,b)=>b[1]-a[1]).slice(0,48));
 return {state:next,posted,complete};
}
function ymsIgActivityHex(bytes){return Array.from(bytes,b=>(b&255).toString(16).padStart(2,'0')).join('');}
function ymsIgActivityRelay(endpoint,secret,row,now){
 const packet=ymsIgActivityEnvelope(row,now,body=>ymsIgActivityHex(Utilities.computeHmacSha256Signature(body,secret,Utilities.Charset.UTF_8)));
 const result=UrlFetchApp.fetch(endpoint,{method:'post',contentType:'application/json',payload:JSON.stringify(packet),followRedirects:false,muteHttpExceptions:true});
 let status=result.getResponseCode(),payload=result;
 if(status===302||status===303){
  const headers=result.getAllHeaders(),redirect=headers.Location||headers.location;
  // ContentService returns a one-use HTTPS output URL; GET with no body or credentials only.
  if(typeof redirect!=='string'||!/^https:\/\/script\.googleusercontent\.com\/macros\/echo\?[A-Za-z0-9%_=&.+-]+$/.test(redirect))return false;
  payload=UrlFetchApp.fetch(redirect,{method:'get',followRedirects:false,muteHttpExceptions:true});status=payload.getResponseCode();
 }
 return status===200&&JSON.parse(payload.getContentText())?.ok===true;
}
function ymsPollNewInstagramActivity(){
 const p=PropertiesService.getScriptProperties();
 if(p.getProperty('YMS_IG_ACTIVITY_ENABLED')!=='1')return {state:'disabled'};
 const endpoint=YMS_IG_OPS_RELAY_URL,secret=p.getProperty('YMS_IG_OPS_RELAY_HMAC');
 if(typeof secret!=='string'||secret.length<32)return {state:'unconfigured'};
 let owned=Utilities.getUuid(),prior;
 const lock=LockService.getScriptLock();
 if(!lock.tryLock(250))return {state:'busy'};
 try{
  try{prior=JSON.parse(p.getProperty(YMS_IG_ACTIVITY_STATE)||'null');}catch{return {state:'bad_checkpoint'};}
  if(prior?.lease?.until>Date.now())return {state:'busy'};
  p.setProperty(YMS_IG_ACTIVITY_STATE,JSON.stringify({...prior,lease:{id:owned,until:Date.now()+180000}}));
 }finally{lock.releaseLock();}
 let output;
 try{
  const now=Date.now();let config=null;
  const init=()=>{if(!config){config=igCfg();igAccount(config);}return config;};
  output=ymsIgActivityPollCore({state:prior,now,clock:Date.now,
   list:()=>igList(init(),null,true,false).items,
   read:id=>igRead(init(),id,false),
   relay:(row,at)=>ymsIgActivityRelay(endpoint,secret,row,at),
   digest:id=>ymsIgActivityHex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,id,Utilities.Charset.UTF_8)).slice(0,24)
  });
 }catch{/* Preserve checkpoint; do not log raw inbox/provider errors. */}
 if(lock.tryLock(1500)){
  try{const checkpoint=JSON.parse(p.getProperty(YMS_IG_ACTIVITY_STATE)||'null');
   if(checkpoint?.lease?.id===owned)p.setProperty(YMS_IG_ACTIVITY_STATE,JSON.stringify(output?.state??prior??{}));
  }finally{lock.releaseLock();}
 }
 return {state:!output?'unavailable':output.primed?'primed':output.complete?'complete':'partial',posted:output?.posted||0};
}
