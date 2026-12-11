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
self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let payload;
    try { payload = event.data?.json(); } catch { return; }
    const reminder = parseYmsReminder(payload);
    if (reminder) {
      const {title, ...options} = reminder;
      await self.registration.showNotification(title, {...options, renotify:false});
    }
  })());
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const target = new URL('./', self.registration.scope).href;
    const tabs = await self.clients.matchAll({type:'window', includeUncontrolled:true});
    const existing = tabs.find((tab) => tab.url === target || new URL(tab.url).pathname === new URL('preview-v2.html', target).pathname);
    if (existing) await existing.focus();
    else await self.clients.openWindow(target);
  })());
});
