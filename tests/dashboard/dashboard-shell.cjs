const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../..');
const artifact = process.env.YMS_LAYOUT_HTML || path.join(root, 'preview-v2.html');
const baseline = process.env.YMS_LAYOUT_BASELINE === '1';
const routes = [[0,'overview','總覽'],[1,'daily-picks','每日選品'],[2,'scheduler','發文排程'],[3,'calendar','日曆'],[4,'orders','訂單管理'],[5,'stock','商品'],[7,'analytics','營運分析'],[8,'sales-review','成交回顧'],[9,'ads','廣告管理']];
const origin = 'https://fixture.yms.test';
const launch = () => chromium.launch(process.env.YMS_CHROMIUM ? {executablePath:process.env.YMS_CHROMIUM} : {});
async function offlinePage(browser, width, theme, reducedMotion) {
  const context = await browser.newContext({viewport:{width,height:850}, isMobile:width<=760, hasTouch:width<=760, reducedMotion, serviceWorkers:'block'});
  const page = await context.newPage();
  await page.addInitScript(value => localStorage.setItem('yms-preview-theme-mode',value),theme);
  const html = await readFile(artifact,'utf8');
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin===origin && url.pathname==='/preview-v2.html') return route.fulfill({contentType:'text/html',body:html});
    if (url.hostname==='accounts.google.com') return route.fulfill({contentType:'application/javascript',body:''});
    return route.fulfill({status:404,body:''});
  });
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  return {context,page,errors};
}
test('responsive public-shell fixture: representative pages, light and dark', {timeout:90000}, async t => {
  const browser=await launch();
  t.after(()=>browser.close());
  const measurements=[];
  for(const width of [320,390,768,1024,1440]) for(const theme of ['light','dark']){
    const {context,page,errors}=await offlinePage(browser,width,theme,'reduce');
    try {
      for(const [index,route,title] of routes){
        await page.goto(origin+'/preview-v2.html#'+route,{waitUntil:'domcontentloaded'});
        // Stock lives under the selection navigation tab in this dashboard.
        const activeTab = index === 5 ? 1 : index;
        await page.locator('#nav [data-page="'+activeTab+'"][aria-current="page"]').waitFor({state:'attached',timeout:7000});
        await page.waitForFunction(expected=>document.querySelector('#crumb').textContent==='工作空間 / '+expected,title,{timeout:7000});
        await page.waitForFunction(()=>document.querySelector('#main').children.length>0);
        const result=await page.evaluate(()=>{
          const button=document.querySelector('#menu'),side=document.querySelector('#side'), main=document.querySelector('#main');
          const css=getComputedStyle(document.body);
          const lum=hex=>{
            const value=hex.trim().slice(1);
            const rgb=(value.length===3?[...value].map(x=>x+x):value.match(/../g)).map(x=>parseInt(x,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
            return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];
          };
          const color=lum(css.getPropertyValue('--muted'));
          const contrast=Math.min(...['--bg','--side','--card'].map(prop=>{
            const background=lum(css.getPropertyValue(prop));
            return (Math.max(color,background)+.05)/(Math.min(color,background)+.05);
          }));
          return {layout:document.documentElement.clientWidth, xOverflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,
            mainWidth:Math.round(main.getBoundingClientRect().width), menuVisible:getComputedStyle(button).display!=='none',
            contrast, inert:side.inert, motion:getComputedStyle(side).transitionDuration === '0s'};
        });
        assert.equal(result.layout,width);
        assert.equal(result.menuVisible,width<=760);
        assert.equal(result.motion,true);
        assert.ok(result.mainWidth>0);
        if(!baseline){
          assert.equal(result.inert,width<=760);
          assert.ok(result.contrast>=4.5, width+'/'+theme+'/'+route+': '+result.contrast);
        }
        measurements.push({width,theme,route,...result});
      }
      assert.deepEqual(errors,[],theme+'/'+width);
    } finally { await context.close(); }
  }
  const report={
    checked:measurements.length,
    routeErrors:0,
    minimumContrast: Object.fromEntries(['light','dark'].map(theme=>[theme,+Math.min(...measurements.filter(x=>x.theme===theme).map(x=>x.contrast)).toFixed(2)])),
    viewportOverflow:measurements.filter(x=>x.xOverflow>1).map(x=>[x.width,x.theme,x.route,x.xOverflow]),
    visibleShellWidths:Object.fromEntries([320,390,768,1024,1440].map(width=>[width,measurements.find(x=>x.width===width&&x.route==='overview').mainWidth])),
  };
  t.diagnostic(JSON.stringify(report));
});
test('phone keyboard disclosure / skip link, normal motion, and resize reset', {timeout:35000}, async t=>{
  const browser=await launch();
  t.after(()=>browser.close());
  const {page,context,errors}=await offlinePage(browser,390,'light','no-preference');
  t.after(()=>context.close());
  await page.goto(origin+'/preview-v2.html#overview',{waitUntil:'domcontentloaded'});
  const side=page.locator('#side'), menu=page.locator('#menu');
  assert.notEqual(await side.evaluate(el=>getComputedStyle(el).transitionDuration),'0s');
  const initial=[];
  for(let n=0;n<4;n++){
    await page.keyboard.press('Tab');
    initial.push(await page.evaluate(()=>({id:document.activeElement.id, sidebar:document.querySelector('#side').contains(document.activeElement)})));
  }
  t.diagnostic('Initial Tab sequence: '+JSON.stringify(initial));
  if(baseline)return;
  assert.equal(initial[0].id,'skipToWorkspace');
  assert.equal(initial[1].id,'menu');
  assert.ok(initial.every(el=>!el.sidebar));
  await page.locator('#skipToWorkspace').focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'main');
  assert.equal(new URL(page.url()).hash,'#overview');
  await menu.focus();
  await page.keyboard.press('Enter');
  assert.equal(await menu.getAttribute('aria-expanded'),'true');
  assert.equal(await side.evaluate(el=>el.inert),false);
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.page),'0');
  await page.keyboard.press('Escape');
  assert.equal(await menu.getAttribute('aria-expanded'),'false');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'menu');
  assert.equal(await side.evaluate(el=>el.inert),true);

  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.page),'1');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'main');
  assert.equal(new URL(page.url()).hash,'#daily-picks');
  assert.equal(await side.evaluate(el=>el.inert),true);

  await menu.focus();
  await page.keyboard.press('Enter');
  await page.setViewportSize({width:1024,height:850});
  await page.waitForFunction(()=>!document.querySelector('#side').inert&&!document.querySelector('#side').classList.contains('open'));
  await page.setViewportSize({width:390,height:850});
  await page.waitForFunction(()=>document.querySelector('#side').inert);
  assert.deepEqual(errors,[]);
});

test('standalone analytics automatically pairs reciprocal, verified same-product posts without losing history',async()=>{
  const {standaloneAnalyticsSnapshot}=await import('../../scripts/build-analytics-snapshot.mjs');
  const headers=['商品','IG 發布','Threads 發布','IG 瀏覽','Threads 瀏覽','IG 按讚','Threads 按讚','分析'];
  const legacy=['已核對舊配對','12/25','12/26','3','4','1','1','原註'];
  const reports=[[...Array(11).fill(null),headers,legacy],[['weekly']],[['monthly']]];
  const meta={path:'/products/test-item',title:'商品甲'};
  const stamp=(platform,id,comparisonProduct,metrics={})=>({id,url:platform==='ig'?'https://www.instagram.com/reel/'+id+'/':'https://www.threads.com/@yeemian.select/post/'+id,comparisonProduct,...metrics});
  const build=(a,b)=>standaloneAnalyticsSnapshot(JSON.stringify({schema:1,trend:{instagram:{},threads:{}},stories:null,reports,instagramPosts:a,threadsPosts:b}));
  const ig=stamp('ig','ig1',meta,{views:0,likes:null});
  const thread=stamp('th','th1',meta,{views:12,likes:2});
  const a={'20261231':{items:[ig]}},b={'20270102':{items:[thread]}};
  const result=build(a,b);
  assert.deepEqual(result.reports[0][12].slice(0,7),['商品甲','12/31','1/2','0','12','—','2']);
  assert.deepEqual(result.reports[0][13],legacy);
  assert.deepEqual(result.reports.slice(1),reports.slice(1));
  assert.equal(result.instagramPosts['20261231'].items[0].views,0);
  assert.equal(build(a,{'20270102':{items:[stamp('th','bad2',{...meta,path:'/categories/test-item'})]}}).reports[0].length,13);
  assert.equal(build(a,{'20270102':{items:[stamp('th','bad3',{...meta,path:'/products/test-item?utm=1'})]}}).reports[0].length,13);
  assert.equal(build(a,{'20270102':{items:[stamp('th','bad4',{...meta,title:'同款不同未確認商品名'})]}}).reports[0].length,13);
  assert.equal(build(a,{'20270102':{items:[thread,stamp('th','multi',meta)]}}).reports[0].length,13);
  assert.equal(build(a,{'20270109':{items:[thread]}}).reports[0].length,13);
  assert.equal(build(a,{'20261232':{items:[thread]}}).reports[0].length,13);
  assert.equal(build({'20261225':{items:[ig]}},{'20261226':{items:[thread]}}).reports[0].length,13);
  assert.equal(build(a,{'20270102':{items:[{...thread,url:'https://www.threads.com/@other/post/out/'}]}}).reports[0].length,13);
});
