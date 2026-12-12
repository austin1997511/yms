const assert = require('node:assert/strict');
const test = require('node:test');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../..');
const origin = 'https://austin1997511.github.io';
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date());
const tomorrow = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
const compact = today.replaceAll('-', '');
const legacy = 'const data = ' + JSON.stringify({
  picks: [[]],
  reports: [
    [['更新日期', today], ['帳號概況'], [], ['Instagram'], [], ['Threads'], [], [], ['測試資料'], [], [], []],
    [[], [], [], [], [], []], [[], [], [], [], [], []]
  ]
}) + ';\nconst dailyTrend = ' + JSON.stringify({ instagram: { [compact]: [5, 3] }, threads: { [compact]: 2 } }) + ';\n';

async function fixture(browser, t, width, signedIn = true, avatarFixtures = false) {
  const context = await browser.newContext({
    viewport: { width, height: 850 }, isMobile: width < 761, hasTouch: width < 761,
    reducedMotion: 'reduce', serviceWorkers: 'block'
  });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const pageErrors = [], attempts = [];
  const calls = { sheets: 0, ads: 0, inbox: 0, thread: 0, gemini: 0 };
  let taskRows = [['op', 'id', 'action', 'payload', 'time'],
    ['seed-a', 'task-a', 'put', '{"title":"測試待辦","owner":"H"}', new Date().toISOString()]];
  let quota = false, adsUnavailable = false, blockAvatar = false, holdInbox = null;
  const face = 'https://fixture.cdninstagram.com/avatar.png';
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAIklEQVR4nGOcpDyNgRqAiSqmjBo0atCoQaMGjRo0ahBFAACCTQF7AtKM8AAAAABJRU5ErkJggg==', 'base64');
  page.on('pageerror', error => pageErrors.push(error.message));
  if (signedIn) await page.addInitScript(() => {
    if (!sessionStorage.getItem('yms.dashboard.google.v1')) sessionStorage.setItem('yms.dashboard.google.v1', JSON.stringify({
      token: 'fixture-not-a-google-token', expires: Date.now() + 3600000, calendarWrite: true
    }));
  });

  // Catch all network requests before opening the page. Unknown destinations
  // never leave this browser; all recognized providers are stubbed here.
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = decodeURIComponent(url.pathname);
    const json = (body, status = 200) => route.fulfill({ status, json: body });
    if (url.origin === origin) {
      if (pathname === '/yms/' && request.isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body: "<script>location.replace('./preview-v2.html?data=live&entry=dashboard'+location.hash)</script>" });
      const asset = pathname.split('/').at(-1);
      if (asset === 'index.html') return route.fulfill({ contentType: 'text/html', body: legacy });
      if (/^(preview-v2\.html|apple-touch-icon\.png|yms-[\w.-]+\.(svg|png|webp|webmanifest))$/.test(asset)) {
        try { await readFile(path.join(root, asset)); }
        catch (error) { if (error.code === 'ENOENT') return route.fulfill({ status: 404 }); throw error; }
        return route.fulfill({ path: path.join(root, asset) });
      }
      return route.fulfill({ status: 404 });
    }
    if (avatarFixtures && url.href === face) return blockAvatar ? route.abort() : route.fulfill({ contentType:'image/png', headers:{'access-control-allow-origin':'*'}, body:pixel });
    if (url.hostname === 'accounts.google.com') return route.fulfill({ contentType: 'application/javascript', body: '' });
    if (url.hostname === 'openidconnect.googleapis.com') return json({ email_verified: true, email: avatarFixtures ? 'yeemianselect@gmail.com' : 'simulated-staff@example.invalid' });
    if (url.hostname === 'www.googleapis.com' && pathname.includes('/calendar/')) {
      if (request.method() !== 'GET') attempts.push('calendar write');
      return json({ items: [{ id: 'event-a', summary: '測試行程', start: { date: today }, end: { date: tomorrow } }] });
    }
    if (url.hostname === 'sheets.googleapis.com') {
      calls.sheets++;
      if (pathname.includes('共用待辦') && request.method() === 'POST' && pathname.endsWith(':append')) {
        const rows = request.postDataJSON().values;
        assert(rows.every(row => row[1] === 'task-a' && ['done', 'reopen'].includes(row[2])));
        taskRows = taskRows.concat(rows);
        return json({ updates: { updatedRows: rows.length } });
      }
      if (pathname.endsWith(':getByDataFilter')) return json({ sheets: [{
        properties: { sheetId: 1875246453, title: '測試清單' },
        data: [{ rowData: [{ values: ['款式', '規格', '顏色', '成本', 'yms售價', '庫存數量', '總金額', '品牌'].map(stringValue => ({ effectiveValue: { stringValue } })) }] }]
      }] });
      if (request.method() !== 'GET') attempts.push('unexpected Sheets write');
      if (pathname.includes('共用待辦')) return json({ values: taskRows.slice(Number(pathname.match(/!A(\d*):E/)?.[1] || 1) - 1) });
      return json({ spreadsheetId: 'fixture', values: [[]], sheets: [] });
    }
    if (url.hostname === 'script.google.com') {
      let data = {};
      try { data = request.postDataJSON() || {}; } catch {}
      switch (data.action) {
        case 'orders': return json({ ok: true, updatedAt: new Date().toISOString(), orders: [{
          id: '123', date: today, payment: '已付款', shipping: '未發貨', total: 1000,
          items: [{ name: '測試商品', price: 500, quantity: 2 }]
        }] });
        case 'list': return json({ status: 'listed', source: 'metricool', posts: [], published: [] });
        case 'refreshAds':
          calls.ads++;
          if (adsUnavailable) return route.fulfill({ status: 502, body: 'Service unavailable' });
          return json({ ok: true, rangeVersion: 2, preset: data.preset, since: data.since, until: data.until,
            updatedAt: new Date().toISOString(), campaigns: [] });
        case 'inbox':
          calls.inbox++;
          if (holdInbox) await holdInbox;
          return json({ ok: true, items: [{ id: 'thread-a', peer: 'peer-a', name: '測試對話', unread: false, updated: new Date().toISOString(), ...(avatarFixtures?{avatar:face}:{}) }] });
        case 'thread':
          calls.thread++;
          return json({ ok: true, id: data.thread, name: '測試對話', replyUntil: Date.now() + 3600000,
            messages: [{ id: 'msg-a', mine: true, text: '測試私訊', time: new Date().toISOString() }] });
        case 'chat':
          calls.gemini++;
          if (data.dashboardContext !== undefined) {
            const context = JSON.parse(data.dashboardContext);
            assert.ok(context.訂單);
            for (const key of ['社群與官網', '廣告', '現貨', '成交回顧', '每日選品']) assert.equal(context[key], undefined);
            return json({ ok: true, reply: '模擬訂單分析', dashboardContextAccepted: true });
          }
          if (quota) return json({}, 429);
          return json({ ok: true, reply: '模擬 Gemini 回覆' });
        case 'saveHistory': case 'analyses': case 'avatars': case 'thread_media':
          return json({ ok: true, items: [] });
        default:
          attempts.push('unexpected app request: ' + (data.action || '(no action)'));
          return json({ ok: false }, 400);
      }
    }
    // No request in this harness is continued to an external host.
    return route.abort();
  });
  return { page, calls, attempts, pageErrors, failGemini: () => { quota = true; }, failAds: () => { adsUnavailable = true; },
    blockAvatar: () => { blockAvatar = true; }, pauseInbox() {
      let release;
      holdInbox = new Promise(resolve => { release = resolve; });
      return () => { holdInbox = null; release(); };
    }
  };
}

for (const width of [1440, 390]) {
  test('dashboard workflows at ' + width + 'px', { timeout: 60000 }, async t => {
    const browser = await chromium.launch({ executablePath: process.env.YMS_CHROMIUM_PATH || undefined, args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--no-proxy-server'] });
    t.after(() => browser.close());
    const { page, calls, attempts, pageErrors, failGemini, failAds } = await fixture(browser, t, width);
    await page.goto(origin + '/yms/preview-v2.html?data=live&entry=dashboard#overview');
    await page.waitForFunction(() => liveSnapshotReady && !liveBusy && igCheckedToken === liveToken);
    assert.equal(calls.inbox, 0, 'non-allowlisted account must not load IG');
    await page.waitForFunction(() => Boolean(liveAdsRanges.get(liveAdsRange)?.completeAt));
    assert.equal(calls.ads, 1, 'overview starts one background request for the active ads period');
    const shipping = page.locator('.live-ops-item').filter({ has: page.locator('[data-ops-target="ship"]') });
    await shipping.getByText('1', { exact: true }).waitFor();
    assert.equal(await shipping.locator('[data-ops-id]').count(), 0, 'shipping card never shows the order number');
    const task = page.locator('[data-live-ops-task="task-a"]');
    await task.getByRole('button', { name: '標記完成' }).click();
    await task.waitFor({ state: 'detached' });
    await page.locator('[data-overview-owner="3"]').click();
    await task.getByRole('button', { name: '移回待處理' }).click();
    await task.waitFor({ state: 'detached' });

    // Enable the fake staff session only inside this isolated fixture. The
    // real allowlist and provider authentication are not part of this stub.
    await page.evaluate(() => { igVerifiedLiveToken = liveToken; nav(); });
    for (const [hash, expected] of [
      ['overview', '.live-overview'], ['daily-picks', '#pickList'],
      ['scheduler', '#postForm'], ['calendar', '.cal-layout'], ['orders', '#previewOrderList'],
      ['/stock', '#demoStockGroups'], ['analytics', '#v2Analytics'], ['sales-review', '#salesReviewList'],
      ['ads', '#liveAdsView'], ['ig-inbox', '.ig-workspace']
    ]) {
      await page.evaluate(hash => { location.hash = hash; }, hash);
      await page.locator(expected).waitFor({ state: 'attached' });
    }
    assert.equal(calls.ads, 1, 'opening ads reuses the prefetched period');
    await page.getByRole('button', { name: /測試對話/ }).click();
    await page.getByText('測試私訊', { exact: true }).waitFor();
    assert.equal(calls.thread, 1, 'opening a prefetched conversation shares the read');
    await page.evaluate(() => { location.hash = 'overview'; });
    await page.locator('#v2AiLaunch').click();
    const input = page.locator('#v2GeminiInput');
    await input.fill('幫我想一句測試標題');await input.press('Enter');
    await page.getByText('模擬 Gemini 回覆').waitFor();
    await page.getByText(/^回覆 \d+\.\d 秒$/).waitFor();
    await page.waitForFunction(() => !geminiRequest);
    await input.fill('今天有幾筆訂單？');await input.press('Enter');
    await page.getByRole('button', { name: '載入資料', exact: true }).waitFor();
    assert.equal(calls.gemini, 1, 'a numeric question waits for consent before sending operating data');
    await page.getByRole('button', { name: '載入資料', exact: true }).click();
    await page.getByText('模擬訂單分析').waitFor();
    await page.getByText(/^含載入資料 回覆 \d+\.\d 秒$/).waitFor();
    await page.waitForFunction(() => !geminiRequest);
    failGemini();
    await input.fill('再幫我改一句測試文案');await input.press('Enter');
    await page.getByText(/配額上限/).waitFor();
    assert.equal(await input.inputValue(), '再幫我改一句測試文案');
    assert.equal(calls.gemini, 3);
    await page.getByRole('button', { name: '關閉聊天', exact: true }).click();
    failAds();
    await page.evaluate(() => {
      liveAdsRanges.get(liveAdsRange).checked = Date.now() - 3600001;
      location.hash = 'ads';
    });
    await page.locator('[data-ads-status]').getByText(/已保留此區間上次取得的資料/).waitFor();
    assert.equal(calls.ads, 2, 'a stale ads range refreshes once and keeps its last successful data on failure');
    await page.evaluate(() => { window.dispatchEvent(new Event('online')); });
    assert.equal(calls.ads, 2, 'failed ads reconnect checks use a cooldown');
    assert.deepEqual(attempts, []);
    assert.deepEqual(pageErrors, []);
  });
}

test('signed-out load does not request business data', { timeout: 25000 }, async t => {
  const browser = await chromium.launch({ executablePath: process.env.YMS_CHROMIUM_PATH || undefined, args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--no-proxy-server'] });
  t.after(() => browser.close());
  const { page, calls, pageErrors, attempts } = await fixture(browser, t, 390, false);
  await page.goto(origin + '/yms/preview-v2.html?data=live&entry=dashboard#ig-inbox');
  await page.getByRole('button', { name: '使用 Google 帳號登入' }).waitFor();
  assert.equal(await page.locator('.ig-workspace').count(), 0);
  assert.deepEqual(calls, { sheets: 0, ads: 0, inbox: 0, thread: 0, gemini: 0 });
  assert.deepEqual(attempts, []);
  assert.deepEqual(pageErrors, []);
});


test('cancelled or stalled Google popup can retry without Calendar', { timeout: 25000 }, async t => {
  const browser = await chromium.launch({ executablePath: process.env.YMS_CHROMIUM_PATH || undefined, args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--no-proxy-server'] });
  t.after(() => browser.close());
  const { page, calls, attempts, pageErrors } = await fixture(browser, t, 390, false);
  await page.clock.install();
  await page.addInitScript(() => {
    window.oauthAttempts = [];
    window.google = { accounts: { oauth2: {
      initTokenClient(config) {
        window.oauthAttempts.push(config);
        return { requestAccessToken() {} };
      },
      hasGrantedAllScopes: () => true
    } } };
  });
  await page.goto(origin + '/yms/preview-v2.html?data=live&entry=dashboard#overview');
  const login = page.getByRole('button', { name: '使用 Google 帳號登入' });
  await login.click();
  assert.match(await page.evaluate(() => oauthAttempts[0].scope), /calendar\.events/);
  await page.clock.fastForward(61000);
  await page.getByText(/未收到 Google 授權結果/).waitFor();
  const withoutCalendar = page.getByRole('button', { name: '登入，不連接日曆' });
  await withoutCalendar.click();
  await page.evaluate(() => oauthAttempts[0].callback({ access_token: 'late-token', expires_in: 3600 }));
  assert.equal(calls.sheets, 0, 'late result from old Google window must be ignored');
  const auth = await page.evaluate(() => ({ scope: oauthAttempts[1].scope, include: oauthAttempts[1].include_granted_scopes }));
  assert.doesNotMatch(auth.scope, /calendar/);
  assert.match(auth.scope, /spreadsheets/);
  assert.equal(auth.include, false);
  await page.evaluate(() => oauthAttempts[1].error_callback({ type: 'popup_closed' }));
  await page.getByText(/Google 登入視窗已關閉/).waitFor();
  await withoutCalendar.click();
  await page.evaluate(() => oauthAttempts[2].callback({ access_token: 'valid-fixture-token', expires_in: 3600 }));
  await page.locator('.live-overview').waitFor();
  assert.equal(await page.evaluate(() => Boolean(liveCalendarAccess)), false);
  assert.deepEqual(attempts, []);
  assert.deepEqual(pageErrors, []);
});


test('last usable IG avatar renders from the encrypted session while fresh requests wait', { timeout: 25000 }, async t => {
  const browser = await chromium.launch({ executablePath: process.env.YMS_CHROMIUM_PATH || undefined, args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--no-proxy-server'] });
  t.after(() => browser.close());
  const { page, calls, pageErrors, attempts, blockAvatar, pauseInbox } = await fixture(browser, t, 390, true, true);
  const url = origin + '/yms/preview-v2.html?data=live&entry=dashboard#ig-inbox';
  async function enableIg() {
    await page.waitForFunction(() => typeof igPageSession === 'function' && Boolean(igPageSession()));
  }
  await page.goto(url);
  await enableIg();
  await page.waitForFunction(() => Boolean(igInbox?.avatars.get('thread-a')?.thumb));
  let persisted = false;
  for (let i = 0; i < 30 && !persisted; i++) {
    persisted = await page.evaluate(async () => {
      const raw = sessionStorage.getItem(igCacheKey);
      if (!raw || raw.includes('data:image')) return false;
      const [iv, encrypted] = raw.split('.');
      const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: igBytes(iv) }, await igInbox.key, igBytes(encrypted));
      const data = JSON.parse(new TextDecoder().decode(bytes));
      return Boolean(data.avatars?.some(a => a.id === 'thread-a') && data.threads?.some(t => t.data.id === 'thread-a'));
    });
    if (!persisted) await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(persisted, true);
  blockAvatar();
  const previous = calls.inbox, resume = pauseInbox();
  try {
    await page.reload();
    await enableIg();
    const image = page.locator('.ig-thread[data-id="thread-a"] img');
    await image.waitFor();
    await page.waitForFunction(() => document.querySelector('.ig-thread[data-id="thread-a"] img')?.naturalWidth === 48);
    assert.match(await image.getAttribute('src'), /^data:image\/jpeg;base64,/);
    await page.waitForFunction(() => Boolean(igInbox?.pending));
    assert.equal(calls.inbox, previous + 1);
    await page.getByRole('button', { name: /測試對話/ }).click();
    await page.waitForFunction(() => document.querySelector('.ig-active-avatar img')?.naturalWidth === 48);
  } finally { resume(); }
  await page.evaluate(() => signOutLive());
  assert.equal(await page.evaluate(() => sessionStorage.getItem('yms.ig.session-snapshot.v1')), null);
  assert.equal(await page.locator('.ig-workspace').count(), 0);
  assert.deepEqual(attempts, []);
  assert.deepEqual(pageErrors, []);
});
