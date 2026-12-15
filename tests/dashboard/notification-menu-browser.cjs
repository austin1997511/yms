const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
const origin='https://austin1997511.github.io',root=path.resolve(__dirname,'../..');

test('notification settings are visible after the real live entry normalizes its URL',async t=>{
 const [index,dashboard]=await Promise.all(['index.html','preview-v2.html'].map(file=>fs.readFile(path.join(root,file),'utf8')));
 const browser=await chromium.launch();
 t.after(()=>browser.close());
 for(const width of [1440,390]){
  const mobile=width<761,context=await browser.newContext({viewport:{width,height:850},isMobile:mobile,hasTouch:mobile,deviceScaleFactor:1,reducedMotion:'reduce',serviceWorkers:'block',
   ...(mobile?{userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1'}:{})});
  const page=await context.newPage();
  await page.addInitScript(()=>{
   if(location.origin==='https://austin1997511.github.io'&&!sessionStorage.getItem('yms.dashboard.google.v1'))sessionStorage.setItem('yms.dashboard.google.v1',JSON.stringify({
    token:'synthetic-not-a-google-token',expires:Date.now()+3600000
   }));
  });
  const providerCalls=[];
  await context.route('**/*',async route=>{
   const u=new URL(route.request().url());
   if(u.origin===origin&&u.pathname==='/yms/')return route.fulfill({contentType:'text/html',body:index});
   if(u.origin===origin&&u.pathname==='/yms/preview-v2.html')return route.fulfill({contentType:'text/html',body:dashboard});
   if(u.hostname==='sheets.googleapis.com'&&u.searchParams.get('fields')==='spreadsheetId')return route.fulfill({json:{spreadsheetId:'fixture'}});
   if(u.hostname==='openidconnect.googleapis.com'&&u.pathname==='/v1/userinfo')return route.fulfill({json:{email_verified:true,email:'fixture@example.test',sub:'fixture-subject'}});
   if(u.hostname==='script.google.com')providerCalls.push(route.request().postData());
   return route.fulfill({status:404,body:'Offline fixture'});
  });
  await page.goto(origin+'/yms/#scheduler',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>location.pathname==='/yms/'&&location.search===''&&document.querySelector('#profileButton')&&!document.body.classList.contains('live-signed-out'));
  if(mobile)await page.locator('#menu').click();
  await page.locator('#profileButton').click();
  const item=page.getByRole('button',{name:'通知設定',exact:true});await item.waitFor({state:'visible'});
  const order=await item.evaluate(el=>({afterLinks:el.previousElementSibling?.matches('nav.profile-social-links'),beforeRefresh:el.nextElementSibling?.id,spacing:parseFloat(getComputedStyle(el.previousElementSibling).marginBottom)}));
  assert.equal(order.afterLinks,true);assert.equal(order.beforeRefresh,'menuSync');assert.ok(order.spacing>=12);
  const bounds=await item.boundingBox();
  assert.ok(bounds&&bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=width+1&&bounds.y+bounds.height<=851,'notification setting is inside the viewport at '+width);
  assert.equal(providerCalls.filter(x=>x&&/subscribe|register/.test(x)).length,0);
  if(mobile){
   await item.click();
   const dialog=page.getByRole('dialog',{name:'通知設定'});await dialog.waitFor({state:'visible'});
   assert.match(await dialog.getByRole('status').textContent(),/Safari.*主畫面/);
   assert.equal(await dialog.getByRole('button',{name:'開啟本裝置通知'}).isDisabled(),true);
  }
  await context.close();
 }
});
