/* Browser receiver. Not active until the authenticated scheduler is deployed. */
'use strict';
const safeCount = (x) => Number.isSafeInteger(x) && x >= 0 && x <= 999 ? x : 0;
const allowedDate = /^\d{4}-\d{2}-\d{2}$/;
function parseYmsReminder(payload) {
  if (!payload || payload.kind !== 'yms-daily-v1' || typeof payload.date !== 'string' ||
      !allowedDate.test(payload.date)) return null;
  if (payload.test === true) return {title:'YMS 測試通知',body:'背景提醒已成功送達。',tag:'yms-push-test'};
  const events = safeCount(payload.events), todos = safeCount(payload.todos);
  if (!events && !todos) return null;
  const body = [
    events ? '今日 ' + events + ' 項行程' : '',
    todos ? '還有 ' + todos + ' 項待辦' : '',
  ].filter(Boolean).join('、');
  return {title:'YMS 今日提醒',body: body + '。點開 Dashboard 查看。', tag: 'yms-daily-' + payload.date};
}

// Operational events use an exact schema and an opaque deduplication key.
// No routes, HTML, account identifiers or contact information are put in notification.data.
const ymsActivityRoutes=Object.freeze({order:'#orders',ig:'#ig-inbox',analytics:'#analytics'});
const ymsActivityTitles=Object.freeze({order:'YMS 新訂單',ig:'YMS Instagram 新私訊',analytics:'YMS 每日分析已更新'});
const ymsCount=(value,max=1000000000)=>Number.isSafeInteger(value)&&value>=0&&value<=max?value:null;
const ymsFormat=new Intl.NumberFormat('zh-TW');
function ymsSafePreview(value,limit){
  if(typeof value!=='string'||value.length>1500)return '';
  const text=value.normalize('NFKC').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/gu,' ').trim();
  // Additional guardrails, not a substitute for server-side data minimization.
  if(!text||/(?:https?:\/\/|www\.|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\d[ ().-]*){7,}|密碼|驗證碼|信用卡|OTP|password)/iu.test(text))return '';
  const chars=[...text];
  return chars.length>limit?chars.slice(0,limit-1).join('')+'…':text;
}
function parseYmsActivity(payload){
  if(!payload||payload.kind!=='yms-activity-v1'||typeof payload.type!=='string'||!Object.hasOwn(ymsActivityRoutes,payload.type)
    ||typeof payload.id!=='string'||!/^[-_A-Za-z0-9]{16,64}$/.test(payload.id))return null;
  const {type}=payload;
  let body='';
  if(type==='order'){
    const o=payload.order, item=ymsSafePreview(o?.item,40), qty=ymsCount(o?.qty,999), total=ymsCount(o?.totalTwd,9999999);
    body=[item||'',qty>0?qty+' 件':'',total!==null?'NT$'+ymsFormat.format(total):''].filter(Boolean).join('・')||'收到一筆新訂單。';
  }else if(type==='ig'){
    body=ymsSafePreview(payload.excerpt,80)||'收到一則新私訊。';
  }else{
    const a=payload.analytics;
    const date=typeof a?.date==='string'&&allowedDate.test(a.date)?a.date:'';
    const ig=ymsCount(a?.igViews),threads=ymsCount(a?.threadsViews);
    const metrics=[ig!==null?'IG 瀏覽 '+ymsFormat.format(ig):'',threads!==null?'Threads 瀏覽 '+ymsFormat.format(threads):''].filter(Boolean).join('・');
    body=date&&metrics?date+'｜'+metrics:date?date+' 的分析已更新。':'最新一批分析已更新。';
  }
  return {title:ymsActivityTitles[type],body,tag:'yms-'+type+'-'+payload.id,data:{type}};
}

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let payload;
    try { payload = event.data?.json(); } catch { return; }
    const reminder = parseYmsReminder(payload) || parseYmsActivity(payload);
    if (reminder) {
      const {title, ...options} = reminder;
      await self.registration.showNotification(title, {...options, renotify:false});
    }
  })());
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const base = new URL('./', self.registration.scope);
    const type = event.notification.data?.type;
    const destination = new URL(Object.hasOwn(ymsActivityRoutes,type)?ymsActivityRoutes[type]:'./',base);
    const tabs = await self.clients.matchAll({type:'window', includeUncontrolled:true});
    const existing = tabs.find(({url}) => {
      const path=new URL(url);
      return path.origin===base.origin&&(path.pathname===base.pathname||path.pathname===new URL('preview-v2.html',base).pathname);
    });
    if(existing&&(!destination.hash||new URL(existing.url).hash===destination.hash)){
      await existing.focus();
      return;
    }
    if(existing&&destination.hash){
      try{
        const routed=await existing.navigate(destination.href);
        if(routed){await routed.focus();return;}
      }catch{}
    }
    await self.clients.openWindow(destination.href);
  })());
});
