import {mountPrivateMail} from './dashboard.mjs';
/*
 * Integration adapter. Production is deliberately not wired: an approved dedicated configuration
 * must be injected by the application, and account must refer to an authenticated server session.
 */
function mailConfigReady(config){
  try{
    const target=new URL(config?.endpoint);
    return config?.enabled===true&&target.protocol==='https:'&&target.pathname==='/v1/mail'&&
      !target.username&&!target.password&&!target.search&&!target.hash&&
      !!config.clientId&&!!config.expectedSubject;
  }catch{return false}
}
const mailNav=Object.freeze({label:'Mail',route:'mail',href:'#mail',after:'calendar',
  iconPath:'M3 6h18v12H3zM3 7l9 6 9-6'});
export function mailSidebarEntry(config,account){
  return mailConfigReady(config)&&account?.emailVerified===true&&
    account.email==='yeemianselect@gmail.com'&&account.subject===config.expectedSubject?mailNav:null;
}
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
    if(!mailSidebarEntry(config,account)){
      const configReady=mailConfigReady(config);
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
