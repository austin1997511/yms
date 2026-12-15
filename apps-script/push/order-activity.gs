// Staged seam only. Never open Gmail or write order/member/Shopline records here.
const ymsOrderActivityAction='orderActivityV1';
const ymsOrderKey='YMS_ORDER_ACTIVITY_HMAC_KEY';
const ymsOrderSeen='yms-order-activity-seen-';
const ymsOrderActivityMaxAge=5*60*1000;
const ymsOrderReplayRetention=24*60*60*1000;
const ymsOrderMaxSafeEvents=800;
function ymsOrderSignature(data,secret){
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(data,secret)).replace(/=+$/,'');
}
function ymsOrderSignBody(at,id,order){
  return JSON.stringify([ymsOrderActivityAction,at,id,order?.item||null,order?.qty??null,order?.totalTwd??null]);
}
function ymsOrderSafeText(label){
  if(typeof label!=='string')return '';
  const text=label.normalize('NFKC').trim();
  if(!text||/[\r\n\u0000-\u001f\u007f]|https?:|www\.|@|(?:\d[ .()+-]*){7,}/iu.test(text))return '';
  if(/[\u202a-\u202e\u2066-\u2069]/u.test(text))return '';
  return Array.from(text).slice(0,48).join('');
}
function ymsOrderSafeDetails(order){
  const r={};
  if(!order||typeof order!=='object'||Array.isArray(order))return r;
  const label=ymsOrderSafeText(order.item);
  if(label)r.item=label;
  if(Number.isSafeInteger(order.qty)&&order.qty>=1&&order.qty<=999)r.qty=order.qty;
  if(Number.isSafeInteger(order.totalTwd)&&order.totalTwd>=0&&order.totalTwd<=10000000)r.totalTwd=order.totalTwd;
  return r;
}
// Producer: call only after the existing verified new-order pipeline successfully committed a new SHOPLINE order.
function makeYmsOrderActivity(order,secret,now=Date.now()){
  if(!order||order.source!=='shopline'||order.kind!=='new-order'||order.inserted!==true||
     order.live!==true||order.backfill!==false||typeof order.id!=='string'||!/^[-A-Za-z0-9]{6,100}$/.test(order.id)||
     !Number.isSafeInteger(order.receivedAt)||order.receivedAt<=now-60*60*1000||order.receivedAt>now+60*1000||
     typeof secret!=='string'||secret.length<32)return null;
  const id=ymsOrderSignature('shopline:create:v1:'+order.id,secret);
  const orderSummary=ymsOrderSafeDetails({
    // Optional canonical catalog title only. Do not pass notes, variants or merchant email text.
    item:order.catalogLabelVerified===true?order.catalogLabel:undefined,
    qty:order.qty,
    totalTwd:order.currency==='TWD'?order.total:undefined
  });
  return {action:ymsOrderActivityAction,at:now,id,order:orderSummary,signature:ymsOrderSignature(ymsOrderSignBody(now,id,orderSummary),secret)};
}
function ymsOrderSignaturesMatch(a,b){
  if(typeof a!=='string'||!/^[-_A-Za-z0-9]{43}$/.test(a))return false;
  let diff=0;for(let i=0;i<43;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}
// Receiver: wire only to authenticated script-to-script branch of the existing doPost, not an app-client action.
function deliverYmsOrderActivity(data,{props,lock,subscriptions,send,now=Date.now()}){
  const urlError={ok:false,error:'order_activity_unavailable'};
  const secret=props.getProperty(ymsOrderKey);
  if(typeof secret!=='string'||secret.length<32||!data||data.action!==ymsOrderActivityAction||
     !Number.isSafeInteger(data.at)||Math.abs(now-data.at)>ymsOrderActivityMaxAge||
     typeof data.id!=='string'||!/^[-_A-Za-z0-9]{43}$/.test(data.id)||
     !data.order||!['[object Object]'].includes(Object.prototype.toString.call(data.order)))return urlError;
  const order=ymsOrderSafeDetails(data.order);
  if(Object.keys(data.order).some(k=>!Object.hasOwn(order,k)||order[k]!==data.order[k])||
     !ymsOrderSignaturesMatch(data.signature,ymsOrderSignature(ymsOrderSignBody(data.at,data.id,order),secret)))return urlError;
  const key=ymsOrderSeen+data.id;
  if(!lock.tryLock(4000))return {ok:false,error:'busy'};
  let devices;
  try{
    if(props.getProperty(key))return {ok:true,duplicate:true};
    const keys=Object.entries(props.getProperties()).filter(([name])=>name.startsWith(ymsOrderSeen));
    let recent=0;
    for(const [name,value] of keys){
      if(Number(value)>now-ymsOrderReplayRetention)recent++;
      else props.deleteProperty(name);
    }
    if(recent>=ymsOrderMaxSafeEvents)return {ok:false,error:'capacity'};
    // Claim once before any request. Unknown results are not retried (avoids duplicate lock-screen alerts).
    devices=subscriptions().filter(s=>s?.orders===true);
    props.setProperty(key,String(now));
  }finally{lock.releaseLock();}
  for(const device of devices){
    const preview=device.orderPreview===true&&Object.keys(order).length>0;
    const payload={kind:'yms-activity-v1',type:'order',id:data.id,...(preview?{order}:{})};
    try{send(device,payload);}catch(_){}
  }
  return {ok:true};
}
