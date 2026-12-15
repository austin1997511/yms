// Candidate module: mount only on an isolated, explicitly staged dashboard.
const endpoint='https://yms-meta-publish.yeemianselect.workers.dev';
const fbOrigin='https://www.facebook.com';
const fbKeys='client_id,config_id,display,override_default_response_type,prompt,redirect_uri,response_type,state';
const rules={
 instagram:{label:'Instagram',can:'canConnectInstagram',origin:'https://www.instagram.com',keys:'client_id,enable_fb_login,redirect_uri,response_type,scope,state',scopes:'instagram_business_basic,instagram_business_content_publish'},
 threads:{label:'Threads',can:'canConnectThreads',origin:'https://www.threads.com',keys:'client_id,redirect_uri,response_type,scope,state',scopes:'threads_basic,threads_content_publish'},
};
export function validateConsent(network,input){
 const r=rules[network];if(!r)return null;
 try{
  const u=new URL(input),p=u.searchParams;
  if(network==='instagram'&&u.origin===fbOrigin){
   return !u.username&&!u.password&&!u.hash&&u.pathname==='/dialog/oauth'&&Array.from(p.keys()).sort().join(',')===fbKeys&&
    p.get('client_id')==='2267010113846857'&&p.get('config_id')==='1114753304918083'&&p.get('response_type')==='code'&&
    p.get('display')==='popup'&&p.get('prompt')==='login'&&p.get('override_default_response_type')==='true'&&
    /^[a-f0-9]{64}$/.test(p.get('state')||'')&&p.get('redirect_uri')===endpoint+'/oauth/instagram/callback'?u.href:null;
  }
  if(u.origin!==r.origin||u.pathname!=='/oauth/authorize'||u.username||u.password||u.hash||
    Array.from(p.keys()).sort().join(',')!==r.keys||!/^\d+$/.test(p.get('client_id')||'')||
    p.get('response_type')!=='code'||p.get('scope')?.split(',').sort().join(',')!==r.scopes||
    !/^[a-f0-9]{64}$/.test(p.get('state')||'')||
    p.get('redirect_uri')!==endpoint+'/oauth/'+network+'/callback'||
    (network==='instagram'&&p.get('enable_fb_login')!=='0'))return null;
  return u.href;
 }catch{return null}
}
export function mountConsent({slot,stagingEnabled=false,getGoogleSession,fetchImpl=fetch,activate=label=>confirm('前往 '+label+' 授權？這不會送出或排程貼文。'),
 openConsent=url=>{const a=document.createElement('a');a.href=url;a.rel='noreferrer';a.referrerPolicy='no-referrer';document.body.append(a);a.click();a.remove()}}){
 if(stagingEnabled!==true||!slot?.isConnected)return ()=>{};
 const session=getGoogleSession();
 if(!session?.token||!(session.expiresAt>Date.now()))return ()=>{};
 const ctrl=new AbortController();
 const current=()=>{const s=getGoogleSession();return !ctrl.signal.aborted&&slot.isConnected&&s?.token===session.token&&s?.epoch===session.epoch&&s?.expiresAt>Date.now()};
 const request=async(path,method)=>{
  if(!current())throw Error();
  const r=await fetchImpl(endpoint+path,{method,headers:{Authorization:'Bearer '+session.token},credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.any([ctrl.signal,AbortSignal.timeout(10000)])});
  if(!r.ok||!current())throw Error();
  return r.json()
 };
 const nodes=[];
 void request('/status','GET').then(status=>{
  if(!current())return;
  for(const [network,r] of Object.entries(rules)){
   if(status[r.can]!==true)continue;
   const label=document.createElement('span');label.setAttribute('role','status');
   label.textContent=r.label+(status[network]===true?' 已連接':' 尚未連接')+(status.configured===true?'':'・尚未開放送出');
   nodes.push(label);slot.append(label);if(status[network]===true)continue;
   const button=document.createElement('button');button.type='button';button.className='pill';button.textContent='連接 '+r.label;
   button.addEventListener('click',async()=>{
    if(button.disabled||!current()||!activate(r.label))return;
    button.disabled=true;label.textContent='正在開啟 '+r.label+' 授權…';
    try{
     const result=await request('/oauth/'+network+'/start','POST');
     if(!current())return;
     const url=validateConsent(network,result.authorizationUrl);if(!url)throw Error();
     openConsent(url);
    }catch{if(current()){label.textContent='暫時無法開啟 '+r.label+' 授權。';button.disabled=false}}
   },{signal:ctrl.signal});
   nodes.push(button);slot.append(button);
  }
 }).catch(()=>{});
 return ()=>{ctrl.abort();nodes.forEach(n=>n.remove())}
}
