import {mountPrivateMail} from './dashboard.mjs';
/*
 * Integration adapter. Production is deliberately not wired: an approved dedicated configuration
 * must be injected by the application, and account must refer to an authenticated server session.
 */
export function bindMailRoute({root, config, verifiedAccount, renderOther}){
  let dispose=null;
  function stop(){
    dispose?.();
    dispose=null;
  }
  function sync(){
    stop();
    if(location.hash!=='#mail'){
      renderOther();
      return;
    }
    const account=verifiedAccount?.();
    let configReady=false;
    try{
      const target=new URL(config?.endpoint);
      configReady=config?.enabled===true&&target.protocol==='https:'&&target.pathname==='/v1/mail'&&
        !target.username&&!target.password&&!target.search&&!target.hash&&
        !!config.clientId&&!!config.expectedSubject;
    }catch{}
    if(!configReady||account?.emailVerified!==true||
      account.email!=='yeemianselect@gmail.com'||account.subject!==config.expectedSubject){
      const notice=document.createElement('p');
      notice.textContent=configReady?'Email 僅供品牌 Gmail 帳號使用。':'Email 尚未啟用。';
      root.replaceChildren(notice);
      return;
    }
    dispose=mountPrivateMail(root,{endpoint:config.endpoint,clientId:config.clientId,
      expectedSubject:config.expectedSubject,verifiedAccount});
  }
  addEventListener('hashchange',sync);
  sync();
  return {sync,stop(){removeEventListener('hashchange',sync);stop();}};
}
