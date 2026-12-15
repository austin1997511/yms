
const opsKinds=Object.freeze({order:{age:20*60000,ttl:300},ig:{age:15*60000,ttl:300},analytics:{age:24*3600000,ttl:1800}});
function opsHas(o,k){return typeof k==='string'&&Object.prototype.hasOwnProperty.call(o,k);}
function opsHex(bytes){return Array.from(bytes,b=>(b&255).toString(16).padStart(2,'0')).join('');}
function opsHash(s){return opsHex(YmsPushCrypto.digest(pb(s)));}
function opsValidTime(t){return Number.isSafeInteger(t)&&t>0;}
function opsStart(type,p){
  if(!opsHas(opsKinds,type)||p.getProperty('YMS_OPERATIONS_PUSH_ENABLED')!=='1')return 0;
  const n=Number(p.getProperty('YMS_OPERATIONS_PUSH_START_'+type.toUpperCase()));
  return opsValidTime(n)?n:0;
}
function opsOpenTypes(p){return Object.keys(opsKinds).filter(type=>opsStart(type,p)>0&&(type==='analytics'||opsKey(type,p)));}
function opsKey(type,p){
  if(!['order','ig'].includes(type))return null;
  const result=p.getProperty('YMS_'+type.toUpperCase()+'_PUSH_SHARED_KEY');
  return typeof result==='string'&&/^[-_A-Za-z0-9]{43,88}$/.test(result)?result:null;
}
function opsCheckMac(raw,mac,key){
  if(typeof mac!=='string'||!/^[a-f0-9]{64}$/.test(mac)||!key)return false;
  const expected=opsHex(Utilities.computeHmacSha256Signature(raw,key,Utilities.Charset.UTF_8));
  let diff=0;
  for(let i=0;i<64;i++)diff|=mac.charCodeAt(i)^expected.charCodeAt(i);
  return diff===0;
}
function opsText(value,limit){
  if(typeof value!=='string'||value.length>1500)return '';
  const text=value.normalize('NFKC').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/gu,' ').trim();
  if(!text||/(?:https?:\/\/|www\.|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\d[ ().-]*){7,}|密碼|驗證碼|信用卡|OTP|password)/iu.test(text))return '';
  const chars=[...text];return chars.length>limit?chars.slice(0,limit-1).join('')+'…':text;
}
function opsCount(value,max){return Number.isSafeInteger(value)&&value>=0&&value<=max?value:null;}
function opsPayload(event,id,preview){
  const type=event.type,msg={kind:'yms-activity-v1',type,id};
  if(!preview)return msg;
  if(type==='ig'){
    const excerpt=opsText(event.excerpt,80);if(excerpt)msg.excerpt=excerpt;
  }else if(type==='order'){
    const o=event.order||{},item=opsText(o.item,40),qty=opsCount(o.qty,999),totalTwd=opsCount(o.totalTwd,9999999);
    if(item||qty>0||totalTwd!==null)msg.order={...(item?{item}:{}),...(qty>0?{qty}:{}),...(totalTwd!==null?{totalTwd}:{})};
  }else{
    const a=event.analytics||{};
    if(typeof a.date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(a.date)){
      const igViews=opsCount(a.igViews,1000000000),threadsViews=opsCount(a.threadsViews,1000000000);
      if(igViews!==null&&threadsViews!==null)msg.analytics={date:a.date,igViews,threadsViews};
    }
  }
  return msg;
}
function opsDeviceOk(sub,type,occurredAt){
  const pref=readYmsDevicePrefs(sub);
  return !!sub&&pref[type]===true&&opsValidTime(sub.preferencesUpdated)&&sub.preferencesUpdated<=occurredAt
    &&typeof sub.pushAccountHash==='string'&&PUSH_TEAM.has(sub.pushAccountHash)
    &&typeof sub.owner==='string'&&/^[0-9]{1,32}$/.test(sub.owner)&&validSub(sub);
}
function opsDispatch(event,now,p){
  const type=event?.type,start=opsStart(type,p);
  if(!start||!opsValidTime(event?.occurredAt)||event.occurredAt<start||
    event.occurredAt>now+30000||now-event.occurredAt>opsKinds[type].age)return {ok:true,accepted:false};
  if(typeof event.sourceId!=='string'||!/^[-_+/.=:[\]A-Za-z0-9]{8,240}$/.test(event.sourceId))return {ok:false};
  const id=opsHash('yms-operational-v1:'+type+':'+event.sourceId),mark='yms-ops-claim-'+id;
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(3500))return {ok:false,retry:true};
  let keys;
  try{
    if(p.getProperty(mark))return {ok:true,accepted:true};
    const props=p.getProperties();
    // Metadata only, bounded. No previews or raw message/order IDs are persisted here.
    const prefix='yms-ops-claim-';
    for(const k of Object.keys(props).filter(k=>k.startsWith(prefix)&&Number(props[k])<now).slice(0,200))p.deleteProperty(k);
    if(Object.keys(props).filter(k=>k.startsWith(prefix)&&Number(props[k])>=now).length>=1400)return {ok:false,retry:true};
    keys=savedSubs().filter(key=>{try{return opsDeviceOk(JSON.parse(p.getProperty(key)||'null'),type,event.occurredAt)}catch(_){return false}}).slice(0,24);
    // Claim once before send to avoid duplicate pushes on retry after an uncertain response.
    p.setProperty(mark,String(now+(type==='analytics'?48*3600000:2*3600000)));
  }finally{lock.releaseLock();}
  for(const key of keys){
    try{
      const sub=JSON.parse(p.getProperty(key)||'null');
      if(opsStart(type,p)&&opsDeviceOk(sub,type,event.occurredAt)){
        sendYmsPush(sub,opsPayload(event,id,readYmsDevicePrefs(sub).preview),opsKinds[type].ttl);
      }
    }catch(_){}
  }
  return {ok:true,accepted:true};
}
function opsReadRelay(req,now,p){
  if(typeof req?.body!=='string'||req.body.length>2000)return {ok:false};
  let e;try{e=JSON.parse(req.body)}catch(_){return {ok:false};}
  if(e?.version!==1||!opsValidTime(e.timestamp)||Math.abs(e.timestamp-now)>90000||!opsStart(e.type,p)||!opsCheckMac(req.body,req.signature,opsKey(e.type,p)))return {ok:false};
  return opsDispatch(e,now,p);
}
const ymsDevicePrefsKeys=['order','ig','analytics','preview'];
function ymsDevicePrefs(raw){
  if(!raw||typeof raw!=='object'||!ymsDevicePrefsKeys.every(key=>Object.prototype.hasOwnProperty.call(raw,key)&&typeof raw[key]==='boolean'))return null;
  return Object.fromEntries(ymsDevicePrefsKeys.map(key=>[key,raw[key]]));
}
function readYmsDevicePrefs(sub){
  return ymsDevicePrefs(sub?.preferences)||{order:false,ig:false,analytics:false,preview:false};
}
function doPost(e){
  let lk;
  try{
    if(!e?.postData?.contents||e.postData.contents.length>8192)return pj({ok:false});
    const data=JSON.parse(e.postData.contents);
    if(data.action==='operational-event')return pj(opsReadRelay(data,Date.now(),ps()));
    const identity=pushIdentity(data.token);
    if(!identity)return pj({ok:false,error:'請用 YMS Google 帳號登入'});
    const operationalTypes=opsOpenTypes(ps());
    const operationalNotifications=operationalTypes.length>0;
    if(data.action==='key')return pj({ok:true,deviceOwnership:true,operationalNotifications,operationalTypes,publicKey:enc(YmsPushCrypto.publicKey(vKey('vapid')))});
    if(!['status','register','disable','test','preferences'].includes(data.action)||!validSub(data.subscription))return pj({ok:false,error:'瀏覽器不支援或通知資料無效'});
    const s=data.subscription,key=subId(s.endpoint),p=ps();
    lk=LockService.getScriptLock();
    if(!lk.tryLock(4000))return pj({ok:false,error:'請稍後重試'});
    const prior=JSON.parse(p.getProperty(key)||'null');
    if(prior&&(!ownsYmsPush(prior,identity)||!sameYmsDevice(prior,s))){
      if(data.action==='status')return pj({ok:true,state:'unavailable'});
      return pj({ok:false,error:'這個瀏覽器設定檔的提醒無法由目前帳號管理'});
    }
    if(data.action==='status')return pj({ok:true,state:prior?'enabled':'inactive',...(prior&&operationalNotifications?{preferences:readYmsDevicePrefs(prior)}:{})});
    if(data.action==='preferences'){
      const preferences=ymsDevicePrefs(data.preferences);
      if(!operationalNotifications||!prior||!preferences)return pj({ok:false,error:'無法更新這台裝置的通知偏好'});
      prior.owner=identity.subject;
      const existing=readYmsDevicePrefs(prior);
      if(ymsDevicePrefsKeys.some(key=>key!=='preview'&&!operationalTypes.includes(key)&&preferences[key]!==existing[key]))return pj({ok:false,error:'這項通知尚未接通'});
      prior.pushAccountHash=opsHash(identity.email);
      prior.preferences=preferences;
      prior.preferencesUpdated=Date.now();
      p.setProperty(key,JSON.stringify(prior));
      return pj({ok:true,preferences});
    }
    if(data.action==='disable'){if(prior)p.deleteProperty(key);return pj({ok:true});}
    if(data.action==='register'){
      if(!prior&&savedSubs().filter(id=>ownsYmsPush(JSON.parse(p.getProperty(id)||'null'),identity)).length>=8)return pj({ok:false,error:'設備已達上限'});
      p.setProperty(key,JSON.stringify({owner:identity.subject,endpoint:s.endpoint,keys:{p256dh:s.keys.p256dh,auth:s.keys.auth},lastDate:prior?.lastDate||'',tested:prior?.tested||0,preferences:readYmsDevicePrefs(prior),preferencesUpdated:prior?.preferencesUpdated||0,pushAccountHash:prior?.pushAccountHash||''}));
      return pj({ok:true,...(operationalNotifications?{preferences:readYmsDevicePrefs(prior)}:{})});
    }
    if(!prior||Date.now()-prior.tested<30000)return pj({ok:false,error:'請先開啟提醒，或等 30 秒再測試'});
    prior.owner=identity.subject;prior.tested=Date.now();p.setProperty(key,JSON.stringify(prior));
    const status=sendYmsPush(prior,{kind:'yms-daily-v1',date:Utilities.formatDate(new Date(),PUSH_TZ,'yyyy-MM-dd'),events:1,todos:1,test:true});
    if(status===404||status===410)p.deleteProperty(key);
    return pj({ok:status>=200&&status<300,error:'測試未送出，請重新允許通知'});
  }catch(_){return pj({ok:false,error:'背景提醒暫時無法連線'});}
  finally{if(lk?.hasLock())lk.releaseLock();}
}