// Staged for brand-owned YMS IG Apps Script. No trigger creation, token, or customer data.
const YMS_IG_ACTIVITY_STATE='YMS_IG_ACTIVITY_STATE_V1';
const YMS_IG_OPS_RELAY_URL='https://script.google.com/macros/s/AKfycbwt3vcpLw525192w-tPdXORya-ztI0LvFe1P-Fbiv888vUEfbuEzsAvi_EXFccOmEEb/exec';
const YMS_IG_ACTIVITY_MAX_AGE=5*60*1000;
const ymsIgActivityCommon=/^(?:(?:你好|您好|哈囉|嗨)[，,！!。\s]*)?(?:請問|想請問|想問)?\s*(?:這個|這件|這款|這雙)?\s*(?:還有貨(?:嗎)?|有貨(?:嗎)?|有現貨(?:嗎)?|還能預購(?:嗎)?|可以預購(?:嗎)?|可以訂購(?:嗎)?|還能下單(?:嗎)?|什麼時候到貨|什麼時候出貨|什麼時候補貨|有其他顏色(?:嗎)?|有其他尺寸(?:嗎)?|有其他款式(?:嗎)?|謝謝|收到|好的|沒問題)[？?！!。\s]*$/u;
function ymsIgActivityExcerpt(row){
 if(row.attachment||row.story||row.images?.length||typeof row.text!=='string')return '';
 const value=row.text.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/gu,' ').trim();
 return value&&Array.from(value).length<=80&&ymsIgActivityCommon.test(value)?value:'';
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
 const start=Math.max(state.floor,state.watermark-90000,now-YMS_IG_ACTIVITY_MAX_AGE);
 const seen=Object.fromEntries(Object.entries(state.seen||{}).filter(([,time])=>time>=now-15*60*1000));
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
