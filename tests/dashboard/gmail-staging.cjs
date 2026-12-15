const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {chromium}=require('playwright');
const src=join(__dirname,'../../cloudflare/yms-gmail');
const origin='https://dashboard-fixture.invalid';
const workerOrigin='https://email-fixture.invalid';
const owner={
  email:'yeemianselect@gmail.com',emailVerified:true,subject:'verified-fixture-brand'
};
const env={
  GMAIL_ORIGIN:origin,GMAIL_CLIENT_ID:'mail-fixture-client',
  GMAIL_OWNER_EMAIL:owner.email,GMAIL_OWNER_SUB:owner.subject
};
const mockToken='fixture-google-access-token';
const message={
  id:'message-1',internalDate:'1797040800000',labelIds:['INBOX','UNREAD'],
  payload:{mimeType:'multipart/alternative',headers:[
    {name:'From',value:'Fixture <customer@example.invalid>'},{name:'Subject',value:'測試來信'},
    {name:'Message-ID',value:'<message-1@example.invalid>'}
  ],parts:[
    {mimeType:'text/plain',body:{data:Buffer.from('測試正文 🕷️').toString('base64url')}},
    {mimeType:'text/html',body:{data:Buffer.from('<img src="https://pixel.invalid">').toString('base64url')}}
  ]}
};
const html='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/dashboard.css"><nav><a href="#home">Home</a><a href="#calendar">日曆</a><a href="#stock">商品</a></nav><main id="app"></main><script type="module" src="/fixture.mjs"></script>';
for(const width of [1250,390])test('standalone mocked brand Gmail route at '+width+'px',{timeout:25000},async t=>{
  const browser=await chromium.launch({executablePath:process.env.YMS_CHROMIUM_PATH||undefined,
    args:['--host-resolver-rules=MAP * ~NOTFOUND','--no-proxy-server']});
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width,height:850},isMobile:width<700,hasTouch:width<700});
  const page=await context.newPage();
  page.setDefaultTimeout(4500);
  const {createHandler}=await import('../../cloudflare/yms-gmail/worker.mjs');
  let unread=true,trashed=false,denied=false,replyCount=0;
  const calls=[],unknown=[],errors=[],dialogs=[];
  const worker=createHandler(async (input,options)=>{
    const url=new URL(input);
    if(url.hostname==='oauth2.googleapis.com')return Response.json({
      aud:env.GMAIL_CLIENT_ID,expires_in:1800,scope:'openid email https://www.googleapis.com/auth/gmail.modify'
    });
    if(url.hostname==='openidconnect.googleapis.com')return Response.json({
      email:denied?'other@example.invalid':owner.email,email_verified:true,sub:owner.subject
    });
    assert.equal(url.hostname,'gmail.googleapis.com');
    const action=url.pathname.split('/users/me/')[1];
    const json=options.body?JSON.parse(options.body):undefined;
    calls.push({action,json,method:options.method,filters:url.searchParams.getAll('labelIds')});
    if(action==='threads'){
      if(url.searchParams.has('pageToken'))return Response.json({threads:[]});
      return Response.json({threads:trashed||(!unread&&url.searchParams.getAll('labelIds').includes('UNREAD'))?[]:[{id:'thread'}],
        nextPageToken:trashed?'':'fixture-next'});
    }
    if(action==='threads/thread'){
      const data=structuredClone(message);
      data.labelIds=unread?['INBOX','UNREAD']:['INBOX'];
      return Response.json({id:'thread',messages:[data]});
    }
    if(action==='threads/thread/modify'){unread=json.addLabelIds?.includes('UNREAD')||false;return Response.json({id:'thread'})}
    if(action==='threads/thread/trash'){trashed=true;return Response.json({id:'thread'})}
    if(action==='messages/send'){
      assert.equal(json.threadId,'thread');
      const decoded=Buffer.from(json.raw,'base64url').toString();
      assert.match(decoded,/^To: customer@example.invalid$/m);
      assert.equal(Buffer.from(decoded.split('\r\n\r\n')[1],'base64').toString(),'謝謝 🕷️');
      replyCount++;
      return Response.json({id:'sent-1'});
    }
    throw Error('unexpected Gmail endpoint');
  });
  page.on('pageerror',error=>errors.push(error.message));
  page.on('dialog',dialog=>{dialogs.push(dialog.message());void dialog.accept()});
  const files=new Set(['staging-route.mjs','dashboard.mjs','dashboard.css']);
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin===origin){
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:html});
      if(url.pathname==='/fixture.mjs')return route.fulfill({contentType:'application/javascript',body:
        "import {bindMailRoute,mailSidebarEntry} from '/staging-route.mjs';"+
        "const scenario=new URLSearchParams(location.search).get('scenario');"+
        "let account="+JSON.stringify(owner)+";"+
        "if(scenario==='wrong')account={...account,subject:'other-google-id'};"+
        "const config=scenario==='off'?null:"+JSON.stringify({enabled:true,endpoint:workerOrigin+'/v1/mail',clientId:env.GMAIL_CLIENT_ID,expectedSubject:owner.subject})+";"+
        "window.google={accounts:{oauth2:{initTokenClient(options){return {requestAccessToken(){"+
        "window.mockConsentOpened=(window.mockConsentOpened||0)+1; options.callback({access_token:"+JSON.stringify(mockToken)+",expires_in:1800});}}}}}};"+
        "const integration=bindMailRoute({root:document.querySelector('#app'), config, verifiedAccount:()=>account, renderOther:()=>{document.querySelector('#app').textContent='Home';}});"+
        "function renderSidebar(){document.querySelector('[data-test-mail]')?.remove();const item=mailSidebarEntry(config,account);if(!item)return;const anchor=document.createElement('a');anchor.textContent=item.label;anchor.href=item.href;anchor.dataset.testMail='true';document.querySelector('[href=\\\"#'+item.after+'\\\"]').after(anchor);}; renderSidebar();"+
        "window.mockLogout=()=>{account=null;renderSidebar();integration.sync();};"
      });
      if(files.has(url.pathname.slice(1)))return route.fulfill({
        contentType:url.pathname.endsWith('.css')?'text/css':'application/javascript',body:readFileSync(join(src,url.pathname.slice(1)))
      });
      if(url.pathname==='/favicon.ico')return route.fulfill({status:204});
    }
    if(url.origin===workerOrigin){
      const headers={...req.headers(),origin};
      const action=await worker(new Request(req.url(),{method:req.method(),headers,body:req.postData()||undefined}),env);
      return route.fulfill({status:action.status,headers:Object.fromEntries(action.headers.entries()),body:await action.text()});
    }
    unknown.push(req.url());return route.abort();
  });
  await page.goto(origin+'/?scenario=off#mail');
  await page.getByText('Email 尚未啟用。').waitFor();
  assert.equal(await page.getByRole('link',{name:'Mail'}).count(),0);
  assert.equal(await page.getByRole('button',{name:'授權品牌 Gmail'}).count(),0);
  await page.goto(origin+'/?scenario=wrong#mail');
  await page.getByText('Email 僅供品牌 Gmail 帳號使用。').waitFor();
  assert.equal(await page.getByRole('link',{name:'Mail'}).count(),0);
  assert.equal(await page.getByRole('button',{name:'授權品牌 Gmail'}).count(),0);
  assert.deepEqual(calls,[]);
  await page.goto(origin+'/#home');
  await page.getByRole('link',{name:'Mail'}).waitFor();
  assert.deepEqual(await page.locator('nav a').allTextContents(),['Home','日曆','Mail','商品']);
  await page.getByRole('link',{name:'Mail'}).click();
  await page.getByText('請先授權品牌 Gmail。').waitFor();
  assert.equal(await page.evaluate(()=>window.mockConsentOpened||0),0);
  const auth=page.getByRole('button',{name:'授權品牌 Gmail'});
  denied=true;
  await auth.click();
  await page.getByText('只接受品牌 Gmail 帳號的授權。').waitFor();
  assert.deepEqual(calls,[]);
  denied=false;
  await auth.click();
  try{await page.getByRole('button',{name:'未讀：測試來信'}).waitFor()}
  catch(error){t.diagnostic(JSON.stringify({status:await page.locator('.yms-mail-status').textContent(),rows:await page.locator('.yms-mail-row').evaluateAll(items=>items.map(el=>({label:el.getAttribute('aria-label'),text:el.textContent}))),calls,errors,unknown,consents:await page.evaluate(()=>window.mockConsentOpened)}));throw error}
  await page.getByRole('button',{name:'載入更多'}).click();
  await page.getByRole('button',{name:'載入更多'}).waitFor({state:'hidden'});
  await page.getByRole('button',{name:'未讀',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.yms-mail-controls [aria-pressed=true]')?.textContent==='未讀');
  await page.getByRole('button',{name:'未讀：測試來信'}).click();
  await page.getByText('測試正文 🕷️').waitFor();
  assert.ok(calls.every(record=>record.method==='GET'),'opening must not mark read or modify Gmail');
  assert.ok(calls.some(record=>record.action==='threads'&&record.filters.includes('UNREAD')));
  await page.getByRole('button',{name:'標為已讀'}).click();
  await page.getByText('已標為已讀',{exact:true}).waitFor();
  await page.getByRole('button',{name:'標為未讀'}).click();
  await page.getByText('已標為未讀',{exact:true}).waitFor();
  const reply=page.getByRole('textbox',{name:'回覆給 customer@example.invalid'});
  await reply.fill('謝謝 🕷️');
  await page.getByRole('button',{name:'確認送出回覆'}).click();
  await page.getByText('Gmail 已確認回覆送出').waitFor();
  assert.equal(replyCount,1);
  assert.ok(dialogs.some(message=>message.includes('customer@example.invalid')));
  assert.equal(await reply.inputValue(),'');
  await page.getByRole('button',{name:'移到垃圾桶'}).click();
  await page.getByText('已移到 Gmail 垃圾桶').waitFor();
  assert.equal(trashed,true);
  assert.ok(dialogs.some(message=>message.includes('不是永久刪除')));
  await page.evaluate(()=>window.mockLogout());
  await page.getByText('Email 僅供品牌 Gmail 帳號使用。').waitFor();
  assert.equal(await page.locator('.yms-mail').count(),0);
  assert.equal(await page.getByRole('link',{name:'Mail'}).count(),0);
  assert.deepEqual(unknown,[]);
  assert.deepEqual(errors,[]);
});
