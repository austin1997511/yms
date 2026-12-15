// Staged backend seam only. No runtime route, production credentials, or subscription data.
const encoder=new TextEncoder();
const numberId=/^[0-9]{1,40}$/;
const messageId=/^[A-Za-z0-9_.:-]{12,512}$/;
const maxAge=5*60*1000, futureTolerance=30*1000, maxBytes=256*1024;
const forbidden=/[\p{Nd}@#:/\\]|https?|www\.|電話|手機|地址|住址|訂單|匯款|付款|帳號|驗證|密碼|信用卡|身分證|門牌|公司|email|line\s?id/i;
const safeMessage=/^(?:(?:你好|您好|哈囉|嗨)[，,！!。\s]*)?(?:請問|想請問|想問)?\s*(?:這個|這件|這款|這雙)?\s*(?:還有貨(?:嗎)?|有貨(?:嗎)?|有現貨(?:嗎)?|還能預購(?:嗎)?|可以預購(?:嗎)?|可以訂購(?:嗎)?|還能下單(?:嗎)?|什麼時候到貨|什麼時候出貨|什麼時候補貨|有其他顏色(?:嗎)?|有其他尺寸(?:嗎)?|有其他款式(?:嗎)?|謝謝|收到|好的|沒問題)[？?！!。\s]*$/u;
export function previewForDevice(text){
 if(typeof text!=='string')return null;
 const clean=text.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/gu,' ').trim();
 return clean&&Array.from(clean).length<=80&&!forbidden.test(clean)&&safeMessage.test(clean)?clean:null;
}
async function importHmac(secret){
 if(typeof secret!=='string'||secret.length<24)throw Error('unconfigured');
 return crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
function asHex(bytes){return Array.from(bytes,v=>v.toString(16).padStart(2,'0')).join('')}
export async function verifyInstagramBytes(raw,signature,appSecret){
 if(!(raw instanceof Uint8Array)||raw.byteLength>maxBytes||!/^sha256=[a-f0-9]{64}$/i.test(signature??''))return false;
 const sig=Uint8Array.from(signature.slice(7).match(/../g),p=>parseInt(p,16));
 return crypto.subtle.verify('HMAC',await importHmac(appSecret),sig,raw);
}
function fresh(time,now){return Number.isSafeInteger(time)&&time>=now-maxAge&&time<=now+futureTolerance;}
export async function instagramActivityFromRaw({raw,signature,appSecret,eventKeySecret,account,now=Date.now()}){
 if(typeof account!=='string'||!numberId.test(account)||eventKeySecret===appSecret)throw Error('unconfigured');
 if(!await verifyInstagramBytes(raw,signature,appSecret))return {verified:false,events:[]};
 let payload;try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{return {verified:false,events:[]}}
 if(payload?.object!=='instagram'||!Array.isArray(payload.entry))return {verified:true,events:[]};
 const key=await importHmac(eventKeySecret),events=[],seen=new Set();
 for(const entry of payload.entry){
  if(entry?.id!==account||!Array.isArray(entry.messaging))continue;
  for(const v of entry.messaging){
   const m=v?.message;
   if(!m||m.is_echo===true||m.is_self===true||m.is_deleted===true||
      v.recipient?.id!==account||!numberId.test(v.sender?.id??'')||v.sender.id===account||
      typeof m.mid!=='string'||!messageId.test(m.mid)||!fresh(v.timestamp,now)||
      !(typeof m.text==='string'&&m.text.trim())&&!m.attachments?.length&&!m.is_unsupported)continue;
   const opaque=asHex(new Uint8Array(await crypto.subtle.sign('HMAC',key,encoder.encode('ig\\n'+account+'\\n'+m.mid)))).slice(0,48);
   if(seen.has(opaque))continue;
   seen.add(opaque);
   events.push(Object.freeze({eventId:opaque,timestamp:v.timestamp,providerMessageId:m.mid,sender:v.sender.id,
    text:typeof m.text==='string'?m.text.slice(0,4000):'',attachment:!!(m.attachments?.length||m.is_unsupported||m.reply_to?.story)}));
  }
 }
 return {verified:true,events};
}
// Wire after authenticated durable receive, never after a UI list/read/poll request.
// claim(eventId,deviceId,expiresAt) MUST atomically create a durable per-device claim;
// it returns true once only. Do not retry ambiguous sends or keep raw text in push jobs.
export async function fanoutPersistedInstagram({event,receipt,listAuthorizedDevices,claim,send,expectedSubjects,now=Date.now()}){
 if(!event||receipt?.eventId!==event.eventId||receipt?.inserted!==true||!fresh(event.timestamp,now)||!fresh(receipt.persistedAt,now)||!/^[a-f0-9]{48}$/.test(event.eventId))return 0;
 const allow=new Set(expectedSubjects);
 if(allow.size!==3||[...allow].some(v=>typeof v!=='string'||!v))throw Error('unconfigured');
 const devices=await listAuthorizedDevices(); // Same existing validated server-side ownership map, not browser-supplied.
 let sent=0;
 for(const device of devices){
  if(device.active!==true||device.dmOptIn!==true||!allow.has(device.ownerSubject)||typeof device.id!=='string'||!/^[A-Za-z0-9_-]{16,96}$/.test(device.id))continue;
  if(!await claim(event.eventId,device.id,now+48*60*60*1000))continue;
  const excerpt=device.lockScreenPreviewOptIn===true&&!event.attachment?previewForDevice(event.text):null;
  const payload={kind:'yms-activity-v1',type:'ig',id:event.eventId,...(excerpt?{excerpt}:{})};
  try{await send(device.id,payload);sent++;}catch{/* Ambiguous delivery: keep claim; no secret, DM or exception logging. */}
 }
 return sent;
}
