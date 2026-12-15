// Not wired to the live dashboard. No credentials are stored in the browser.
const ownerEmail='yeemianselect@gmail.com';
const gmailScope='openid email https://www.googleapis.com/auth/gmail.modify';
function element(tag,text,className){
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  if(className)node.className=className;
  return node;
}
function button(text,handler){
  const node=element('button',text);node.type='button';node.addEventListener('click',handler);return node;
}
const dateFormat=new Intl.DateTimeFormat('zh-TW',{dateStyle:'short',timeStyle:'short',timeZone:'Asia/Taipei'});
export function mountPrivateMail(root,{endpoint,clientId,expectedSubject,verifiedAccount}){
  // verifiedAccount() must come from the current dashboard security session, not an input or URL.
  let token='',expiry=0,live=true,controller=new AbortController();
  let filter=false,rows=[],next='',active=null,busy=false,draft='',epoch=0;
  const hash=value=>typeof value==='string'?value:'';
  const isBrand=()=>{const account=verifiedAccount?.();
    return account?.emailVerified===true&&account.email===ownerEmail&&expectedSubject&&hash(account.subject)===expectedSubject;};
  const guard=()=>live&&isBrand();
  const wrapper=element('section',undefined,'yms-mail');
  const messages=element('div',undefined,'yms-mail-reader');
  const list=element('div',undefined,'yms-mail-list');
  const listPane=element('div',undefined,'yms-mail-list-pane');
  const status=element('p','','yms-mail-status');status.setAttribute('role','status');
  const panel=element('div',undefined,'yms-mail-panel');
  const title=element('h2','Email');
  const controls=element('div',undefined,'yms-mail-controls');
  const main=element('div',undefined,'yms-mail-content');
  const fallback=button('開啟 Gmail',()=>window.open('https://mail.google.com/mail/u/?authuser='+encodeURIComponent(ownerEmail),'_blank','noopener,noreferrer'));
  const connect=button('授權品牌 Gmail',authorize);
  const unread=button('未讀',async()=>{if(!await usable())return;filter=!filter;unread.setAttribute('aria-pressed',String(filter));await load(false)});
  unread.setAttribute('aria-pressed','false');
  const refresh=button('重新整理',()=>load(false));
  const more=button('載入更多',()=>load(true));more.hidden=true;
  controls.append(connect,unread,refresh,fallback);listPane.append(list,more);
  main.append(listPane,messages);panel.append(title,controls,status,main);
  wrapper.append(panel);root.replaceChildren(wrapper);
  function setStatus(value){if(live)status.textContent=value;}
  function setVisibility(){
    const authorized=guard()&&token&&Date.now()<expiry;
    connect.hidden=!guard()||!!authorized;
    unread.disabled=!authorized||busy;
    refresh.disabled=!authorized||busy;
    more.disabled=!authorized||busy;
    for(const row of list.querySelectorAll('button'))row.disabled=!authorized||busy;
    wrapper.classList.toggle('has-active',!!active);
  }
  function stop(){
    live=false;epoch++;controller.abort();token='';expiry=0;draft='';active=null;rows=[];next='';root.replaceChildren();
  }
  async function usable(){
    if(!live)return false;
    if(!guard()){stop();return false}
    if(!token||Date.now()>=expiry){
      controller.abort();controller=new AbortController();epoch++;
      token='';expiry=0;draft='';active=null;rows=[];next='';more.hidden=true;renderList();renderThread();
      setVisibility();setStatus('請先授權品牌 Gmail。');return false;
    }
    return true;
  }
  function authorize(){
    if(!guard()){stop();return}
    const oauth=globalThis.google?.accounts?.oauth2;
    if(!oauth||!clientId||!endpoint){setStatus('Gmail 授權尚未開放。');return}
    const ownEpoch=++epoch;
    try{
      const client=oauth.initTokenClient({client_id:clientId,scope:gmailScope,
        login_hint:ownerEmail,include_granted_scopes:false,
        callback:result=>{
          if(!guard()||ownEpoch!==epoch)return;
          if(result.error||!result.access_token){setStatus('Gmail 授權未完成。');return}
          token=result.access_token;expiry=Date.now()+Math.max(0,Number(result.expires_in||0)-30)*1000;
          setVisibility();void load(false);
        },
        error_callback:()=>{if(guard()&&ownEpoch===epoch)setStatus('Gmail 授權視窗未完成。')}
      });
      client.requestAccessToken({prompt:'consent'});
    }catch{setStatus('無法開啟 Google 授權。')}
  }
  async function api(action,data={}){
    if(!await usable())throw Error('login');
    const ownEpoch=epoch,current=token;
    const response=await fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+current,'Content-Type':'application/json'},
      body:JSON.stringify({action,...data}),cache:'no-store',credentials:'omit',signal:controller.signal,redirect:'error'});
    const payload=await response.json();
    if(ownEpoch!==epoch||current!==token||!guard()){if(live&&!guard())stop();throw Error('session_changed')}
    if(!response.ok)throw Error(payload.error||'provider_error');
    return payload;
  }
  function showError(error,sending=false){
    if(!live)return;
    if(['brand_only','login','consent'].includes(error.message)){
      token='';expiry=0;draft='';active=null;rows=[];next='';more.hidden=true;renderList();renderThread();
      setStatus(error.message==='brand_only'?'只接受品牌 Gmail 帳號的授權。':'請重新授權品牌 Gmail。');
      return;
    }
    if(error.message==='session_changed')return;
    if(error.message==='thread_changed')setStatus('對話已有更新。請重新開啟此對話並確認收件人後再送出。');
    else if(error.message==='retry_later')setStatus('Gmail 目前要求稍後再試。');
    else if(sending)setStatus('未能確認 Gmail 是否已送出。請先到「寄件備份」核對，避免重寄。回覆內容仍保留。');
    else setStatus('Gmail 未完成這次操作，請稍後再試。');
  }
  async function perform(task,sending=false){
    if(busy||!await usable())return;
    busy=true;setVisibility();renderThread();
    try{await task()}
    catch(error){showError(error,sending)}
    finally{busy=false;if(live){if(!guard())stop();else{setVisibility();renderThread()}}}
  }
  function renderList(){
    list.replaceChildren();
    if(!rows.length){list.append(element('p',filter?'沒有未讀信件':'沒有信件'));return}
    for(const item of rows){
      const itemButton=button(undefined,()=>openThread(item.id));itemButton.className='yms-mail-row';
      itemButton.setAttribute('aria-current',active?.id===item.id?'true':'false');
      itemButton.append(element('strong',item.subject||'（無主旨）'),element('span',item.from),element('small',item.snippet));
      if(item.unread){itemButton.classList.add('is-unread');itemButton.setAttribute('aria-label','未讀：'+(item.subject||'（無主旨）'))}
      list.append(itemButton);
    }
  }
  async function load(append=false){
    await perform(async()=>{
      setStatus('正在載入 Gmail…');
      const page=await api('list',{unread:filter,pageToken:append?next:''});
      rows=append?[...new Map([...rows,...page.threads].map(row=>[row.id,row])).values()]:page.threads;
      next=page.next;more.hidden=!next;renderList();setStatus('');
    });
  }
  async function openThread(thread){
    if(thread!==active?.id&&draft.trim()&&!confirm('要捨棄還未送出的回覆嗎？'))return;
    await perform(async()=>{
      setStatus('正在載入對話…');
      const output=await api('open',{thread});
      if(active?.id!==output.id)draft='';
      active=output;renderList();setStatus('');
    });
  }
  function renderThread(){
    messages.replaceChildren();
    if(!active){messages.append(element('p','選擇一封郵件查看。'));return}
    const current=active;
    const toolbar=element('div',undefined,'yms-mail-controls');
    const back=button('返回收件匣',()=>{if(draft.trim()&&!confirm('要捨棄還未送出的回覆嗎？'))return;draft='';active=null;renderList();renderThread();setVisibility()});
    const mark=button(current.unread?'標為已讀':'標為未讀',()=>perform(async()=>{
      const action=current.unread?'read':'unread';
      await api(action,{thread:current.id,confirm:true});
      active={...current,unread:action==='unread'};
      rows=rows.map(row=>row.id===current.id?{...row,unread:active.unread}:row).filter(row=>!filter||row.unread);
      renderList();setStatus(active.unread?'已標為未讀':'已標為已讀');
    }));
    const trash=button('移到垃圾桶',()=>{
      if(!confirm('要將這串郵件移到 Gmail 垃圾桶嗎？這不是永久刪除。'))return;
      void perform(async()=>{
        await api('trash',{thread:current.id,confirm:true});
        rows=rows.filter(row=>row.id!==current.id);draft='';active=null;renderList();setStatus('已移到 Gmail 垃圾桶');
      });
    });
    for(const control of [back,mark,trash])control.disabled=busy;
    toolbar.append(back,mark,trash);messages.append(toolbar);
    for(const item of current.messages){
      const article=element('article',undefined,'yms-mail-message');
      const text=item.text||'這封信沒有可在這裡安全顯示的純文字。可到 Gmail 查看原信。';
      article.append(element('h3',item.subject||'（無主旨）'),element('div',item.from),element('small',item.date?dateFormat.format(item.date):''),
        element('p',text,'yms-mail-message-text'));
      if(item.attachment)article.append(element('small','附件請到 Gmail 查看。'));
      messages.append(article);
    }
    if(!current.reply)return;
    const label=element('label','回覆給 '+current.reply.to);
    const composer=element('textarea');
    composer.value=draft;composer.rows=5;composer.maxLength=12000;composer.disabled=busy;
    label.append(composer);
    const send=button('確認送出回覆',()=>{
      const text=draft;
      if(!text.trim()||!confirm('確定把這則回覆寄給 '+current.reply.to+'？'))return;
      void perform(async()=>{
        const result=await api('reply',{thread:current.id,message:current.reply.message,text,confirm:true});
        if(!result.ok)throw Error('send_unknown');
        draft='';setStatus('Gmail 已確認回覆送出');
        try{active=await api('open',{thread:current.id})}catch{/* Keep the confirmed send even if the refreshed view failed. */}
      },true);
    });
    send.disabled=busy||!draft.trim();
    composer.addEventListener('input',()=>{draft=composer.value;send.disabled=!draft.trim()});
    messages.append(label,send);
  }
  if(!guard()){root.replaceChildren(element('p','此頁面僅供品牌 Gmail 帳號使用。'));return stop}
  setStatus('請先授權品牌 Gmail。');setVisibility();renderThread();return stop;
}
