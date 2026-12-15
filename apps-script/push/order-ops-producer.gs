// Order producer adapter. No Gmail searches, forwards, stored email, or user-supplied destinations.
const ymsOpsOrderMaxAgeMs=20*60*1000;
const ymsOpsOrderMaxFanout=8;
function ymsOpsOrderActivation(properties){
  if(properties.getProperty('YMS_OPERATIONS_PUSH_ENABLED')!=='true')return null;
  const activation=properties.getProperty('YMS_OPERATIONS_PUSH_ACTIVATED_AT');
  const flag=typeof activation==='string'&&/^\d{13}$/.test(activation)?Number(activation):NaN;
  const trusted=['shopline.com']; // Sender verified by the existing collector; do not permit overrides.
  return Number.isSafeInteger(flag)?{activation:flag,trusted}:null;
}
function ymsOpsOrderAuthenticated(message,trusted){
  if(typeof message?.getHeader!=='function')return false;
  try{
    const raw=message.getHeader('Authentication-Results');
    if(typeof raw!=='string'||raw.length>8192||!raw.trim())return false;
    // Only the receiver's own result; ignore nested/forwarded ARC results and any foreign authserv.
    const value=raw.replace(/\r?\n[ \t]+/g,' ').trim();
    if(/[\r\n]/.test(value)||!/^mx\.google\.com(?:\s+1)?\s*;/i.test(value))return false;
    const parts=value.split(';').slice(1).map(x=>x.trim());
    if(parts.some(part=>/^mx\.google\.com\b/i.test(part)))return false;
    const dmarc=parts.filter(part=>/^dmarc=pass\b/i.test(part));
    const actualFrom=String(message.getFrom?.()||'').match(/@([a-z0-9.-]+)>?\s*$/i)?.[1]?.toLowerCase();
    if(dmarc.length!==1||!trusted.includes(actualFrom))return false;
    const dmarcFrom=dmarc[0].match(/\bheader\.from="?([a-z0-9.-]+)"?(?=\s|$)/i)?.[1]?.toLowerCase();
    if(dmarcFrom!==actualFrom)return false;
    return parts.some(part=>{
      if(!/^dkim=pass\b/i.test(part))return false;
      const domainD=part.match(/\bheader\.d="?([a-z0-9.-]+)"?(?=\s|$)/i)?.[1]?.toLowerCase();
      const domainI=part.match(/\bheader\.i="?[^\s"@]*@([a-z0-9.-]+)"?(?=\s|$)/i)?.[1]?.toLowerCase();
      const actual=domainD||domainI;
      return trusted.includes(actual)&&(!domainD||!domainI||domainD===domainI);
    });
  }catch(_){return false;}
}
function ymsOpsOrderNewCandidate(event,row,at,settings,now){
  if(!settings||event?.kind!=='new'||!row||!row.dateFromNew||row.dateAt!==at||
    !Number.isSafeInteger(row.createdAt)||row.createdAt<settings.activation||
    row.createdAt<now-ymsOpsOrderMaxAgeMs||row.createdAt>at+30000||
    !Number.isSafeInteger(at)||at<settings.activation||at>now+30000||
    now-at>ymsOpsOrderMaxAgeMs||!/^\d{10,25}$/.test(event.id||''))return null;
  const order={};
  // Existing parser isolates the merchant's actual product-title field (not variant or notes) and literal NT$ amounts.
  // Even when authenticated, show only product title shape, bounded positive item quantity and TWD total.
  const items=row.itemsAt===at&&Array.isArray(row.items)?row.items:[];
  const first=typeof items[0]?.name==='string'?items[0].name.normalize('NFKC').trim():'';
  if(first&&Array.from(first).length<=40&&!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]|(?:https?:|www\.|@|(?:\d[ .()+-]*){7,}|密碼|驗證碼|信用卡|OTP|password)/iu.test(first))order.item=first;
  if(items.length&&items.every(item=>Number.isSafeInteger(item.quantity)&&item.quantity>0&&item.quantity<=999)){
    const qty=items.reduce((sum,item)=>sum+item.quantity,0);if(qty<=999)order.qty=qty;
  }
  if(row.totalAt===at&&Number.isSafeInteger(row.total)&&row.total>=0&&row.total<=9999999)order.totalTwd=row.total;
  return {sourceId:event.id,occurredAt:row.createdAt,order};
}
function ymsOpsOrderAfterScan(candidates,rows){
  return [...candidates.values()].filter(e=>rows.get(e.sourceId)?.statuses?.orderStatus?.value!=='已取消').slice(0,ymsOpsOrderMaxFanout);
}
function ymsOpsOrderBody(candidate,timestamp){
  return JSON.stringify({version:1,timestamp,type:'order',sourceId:candidate.sourceId,occurredAt:candidate.occurredAt,order:candidate.order});
}
function ymsOpsOrderSend(candidate,properties,now=Date.now()){
  if(!ymsOpsOrderActivation(properties)||now-candidate.occurredAt>ymsOpsOrderMaxAgeMs)return false;
  const key=properties.getProperty('YMS_ORDER_PUSH_SHARED_KEY');
  if(typeof key!=='string'||key.length<32)return false;
  const target=properties.getProperty('YMS_ORDER_PUSH_RECEIVER');
  if(target!=='https://script.google.com/macros/s/AKfycbwt3vcpLw525192w-tPdXORya-ztI0LvFe1P-Fbiv888vUEfbuEzsAvi_EXFccOmEEb/exec')return false;
  const body=ymsOpsOrderBody(candidate,now),signature=Utilities.computeHmacSha256Signature(body,key,Utilities.Charset.UTF_8).map(x=>(x&255).toString(16).padStart(2,'0')).join('');
  try{
    let response=UrlFetchApp.fetch(target,{method:'post',contentType:'application/json',payload:JSON.stringify({action:'operational-event',body,signature}),followRedirects:false,muteHttpExceptions:true});
    if([302,303].includes(response.getResponseCode())){
      const headers=response.getHeaders(),redirect=String(headers.Location||headers.location||'');
      if(!/^https:\/\/script\.googleusercontent\.com\/macros\/echo\?[A-Za-z0-9_.~!%&=+@/?-]{1,4096}$/.test(redirect))return false;
      response=UrlFetchApp.fetch(redirect,{method:'get',followRedirects:false,muteHttpExceptions:true});
    }
    return response.getResponseCode()===200&&JSON.parse(response.getContentText())?.ok===true;
  }catch(_){return false;}
}
