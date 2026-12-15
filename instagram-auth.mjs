import {recordAuthOutcome,providerResult} from './auth-diagnostics.mjs';
// OAuth for Instagram Login only; DM and Facebook Login Page credentials are never used.
const AUTHORIZE='https://www.instagram.com/oauth/authorize';
const ROOT='https://graph.instagram.com';
const FB='https://graph.facebook.com';
const FB_AUTHORIZE='https://www.facebook.com/dialog/oauth';
const FB_SCOPES=['instagram_basic','instagram_content_publish'];
// Meta Unified Login makes this permission mandatory; enabled only after the owner approves it.
const FB_UNIFIED_MESSAGING='instagram_manage_messages';
export const INSTAGRAM_SCOPES=['instagram_business_basic','instagram_business_content_publish'];
const ID=/^\d{1,32}$/;
const SAFE_HEADERS={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'};
const enc=new TextEncoder();
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
const bytes=s=>Uint8Array.from(s.match(/../g)||[],v=>parseInt(v,16));
const fail=(error,code)=>Response.json({error},{status:code,headers:SAFE_HEADERS});
function config(env){
 if(env.IG_OAUTH_SETUP!=='true'||env.YMS_OAUTH_SAFE_TELEMETRY!=='true'||!env.YMS_QUEUE||
    !ID.test(env.IG_APP_ID||'')||!env.IG_APP_SECRET||!/^v\d+\.\d+$/.test(env.IG_GRAPH_VERSION||'')||
    (env.YMS_OAUTH_VAULT_KEY||'').length<43||!/^[-.\w]{1,30}$/.test(env.IG_USERNAME||'')||
    (env.IG_ACCOUNT_ID&&!ID.test(env.IG_ACCOUNT_ID))||
    (env.IG_UNIFIED_CONFIG_ID&&(!ID.test(env.IG_UNIFIED_CONFIG_ID)||!ID.test(env.IG_ACCOUNT_ID||''))))return null;
 try{const u=new URL(env.IG_OAUTH_REDIRECT);return u.protocol==='https:'&&!u.username&&!u.password&&u.pathname==='/oauth/instagram/callback'&&!u.search&&!u.hash?u:null}catch{return null}
}
async function key(env){
 const raw=await crypto.subtle.digest('SHA-256',enc.encode(env.YMS_OAUTH_VAULT_KEY));
 return crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);
}
export function instagramAuthorizeURL(app,redirect,state){
 const u=new URL(AUTHORIZE);
 u.search=new URLSearchParams({client_id:app,redirect_uri:redirect,scope:INSTAGRAM_SCOPES.join(','),response_type:'code',state,enable_fb_login:'0'});
 return u.href;
}
export function unifiedAuthorizeURL(app,configId,redirect,state){
 const u=new URL(FB_AUTHORIZE);
 u.search=new URLSearchParams({client_id:app,config_id:configId,display:'popup',override_default_response_type:'true',redirect_uri:redirect,response_type:'code',state,prompt:'login'});
 return u.href;
}
export function canConnectInstagram(env,user){
 return Boolean(user&&env.YMS_CONNECT_OWNER&&user===env.YMS_CONNECT_OWNER.toLowerCase()&&config(env));
}
export async function startInstagram(env,user){
 if(!canConnectInstagram(env,user))return fail('setup_not_authorized',403);
 const state=hex(crypto.getRandomValues(new Uint8Array(32))),now=Date.now();
 await env.YMS_QUEUE.batch([
  env.YMS_QUEUE.prepare('DELETE FROM meta_oauth_states WHERE expires_ms<?').bind(now),
  env.YMS_QUEUE.prepare('INSERT INTO meta_oauth_states VALUES(?,?,?)').bind(state,'instagram',now+600000)
 ]);
 const redirect=config(env).href;
 const authorizationUrl=env.IG_UNIFIED_CONFIG_ID?unifiedAuthorizeURL(env.IG_APP_ID,env.IG_UNIFIED_CONFIG_ID,redirect,state):instagramAuthorizeURL(env.IG_APP_ID,redirect,state);
 return Response.json({authorizationUrl},{headers:SAFE_HEADERS});
}
async function providerJSON(url,opts={}){
 const res=await fetch(url,{...opts,redirect:'manual',signal:AbortSignal.timeout(12000)});
 return providerResult(res);
}
async function exchangeUnified(env,redirect,code,onStage){
 onStage('code_exchange');
 const root=FB+'/'+env.IG_GRAPH_VERSION;
 const tokenURL=new URL(root+'/oauth/access_token');
 tokenURL.search=new URLSearchParams({client_id:env.IG_APP_ID,client_secret:env.IG_APP_SECRET,redirect_uri:redirect,code});
 const result=await providerJSON(tokenURL);
 if(typeof result.access_token!=='string'||!result.access_token)return null;
 onStage('token_debug');
 const allowed=[...FB_SCOPES,'public_profile'];
 if(env.IG_ALLOW_REQUIRED_MESSAGE_SCOPE==='true')allowed.push(FB_UNIFIED_MESSAGING);
 async function checked(token){
  const debug=new URL(root+'/debug_token');debug.searchParams.set('input_token',token);
  const {data:d}=await providerJSON(debug,{headers:{Authorization:'Bearer '+env.IG_APP_ID+'|'+env.IG_APP_SECRET}});
  if(d?.is_valid!==true||d?.error){onStage('token_invalid');throw Object.assign(new Error('token_invalid'),{code:d?.error?.code,subcode:d?.error?.error_subcode??d?.error?.subcode});}
  if(String(d.app_id)!==env.IG_APP_ID){onStage('token_app');return null;}
  if(!Array.isArray(d.scopes)||!FB_SCOPES.every(p=>d.scopes.includes(p))){onStage('token_missing_scope');return null;}
  if(d.scopes.some(p=>!allowed.includes(p))){onStage('token_extra_scope');return null;}
  return d;
 }
 let token=result.access_token,d=await checked(token);
 if(!d)return null;
 if(d.expires_at===0&&['SYSTEM_USER','SYSTEM USER'].includes(d.type)){
  onStage('long_exchange');
  const refresh=new URL(root+'/oauth/access_token');
  refresh.search=new URLSearchParams({grant_type:'fb_exchange_token',client_id:env.IG_APP_ID,client_secret:env.IG_APP_SECRET,set_token_expires_in_60_days:'true',fb_exchange_token:token});
  const refreshed=await providerJSON(refresh);
  if(typeof refreshed.access_token!=='string'||!refreshed.access_token)return null;
  token=refreshed.access_token;onStage('token_debug');d=await checked(token);
  if(!d)return null;
 }
 const now=Date.now(), tokenExpiry=Number(d.expires_at)*1000, dataExpiry=Number(d.data_access_expires_at)*1000;
 const expiry=Number.isSafeInteger(dataExpiry)&&dataExpiry>0?Math.min(tokenExpiry,dataExpiry):tokenExpiry;
 if(!Number.isSafeInteger(tokenExpiry)||tokenExpiry>now+65*86400000||!Number.isSafeInteger(expiry)||expiry<now+3600000){onStage('token_expiry');return null;}
 onStage('profile_match');
 const who=await providerJSON(root+'/'+env.IG_ACCOUNT_ID+'?fields=id%2Cusername',{headers:{Authorization:'Bearer '+token}});
 if(String(who.id)!==env.IG_ACCOUNT_ID||who.username?.toLowerCase()!==env.IG_USERNAME.toLowerCase())return null;
 return {token,id:env.IG_ACCOUNT_ID,expiry};
}
async function saveCredential(env,{token,id,expiry}){
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode('instagram:'+id)},await key(env),enc.encode(token));
 const saved=await env.YMS_QUEUE.prepare('INSERT INTO meta_credentials VALUES(?,?,?,?,?) ON CONFLICT(network) DO UPDATE SET expires_ms=excluded.expires_ms,iv=excluded.iv,cipher=excluded.cipher WHERE meta_credentials.provider_id=excluded.provider_id')
  .bind('instagram',id,expiry,hex(iv),hex(cipher)).run();
 if(saved.meta.changes!==1)throw Error('account_mismatch');
}
const success=()=>new Response('Instagram 授權已收到。可關閉此頁；發文功能仍須通過測試。',{headers:{...SAFE_HEADERS,'Content-Type':'text/plain; charset=utf-8'}});
export async function loadInstagramCredential(env){
 if(!config(env))return null;
 const row=await env.YMS_QUEUE.prepare('SELECT * FROM meta_credentials WHERE network=?').bind('instagram').first();
 if(!row||!ID.test(row.provider_id)||(env.IG_ACCOUNT_ID&&row.provider_id!==env.IG_ACCOUNT_ID)||row.expires_ms<Date.now()+60000)return null;
 try{
  const data=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(row.iv),additionalData:enc.encode('instagram:'+row.provider_id)},await key(env),bytes(row.cipher));
  return {id:row.provider_id,token:new TextDecoder().decode(data),expiresMs:row.expires_ms};
 }catch{return null}
}
export async function instagramCallback(url,env){
 const redirect=config(env);
 if(!redirect||url.origin!==redirect.origin||url.pathname!==redirect.pathname)return fail('setup_unavailable',503);
 const nonce=url.searchParams.get('state')||'';
 if(!/^[a-f0-9]{64}$/.test(nonce))return fail('expired_authorization',400);
 const known=await env.YMS_QUEUE.prepare('DELETE FROM meta_oauth_states WHERE nonce=? AND network=? AND expires_ms>? RETURNING nonce').bind(nonce,'instagram',Date.now()).first();
 if(!known)return fail('expired_authorization',400);
 const code=url.searchParams.get('code')||'';
 if(url.searchParams.has('error')||!code||code.length>4096){await recordAuthOutcome(env,'instagram','provider_declined',{code:Number(url.searchParams.get('error_code'))});return fail('authorization_declined',403);}
 let stage='code_exchange';
 try{
  if(env.IG_UNIFIED_CONFIG_ID){
   const record=await exchangeUnified(env,redirect.href,code,s=>{stage=s;});
   if(!record)throw Error('unified_auth_unconfirmed');
   stage='storage';
   await saveCredential(env,record);
   await recordAuthOutcome(env,'instagram','connected');return success();
  }
  const r=await providerJSON('https://api.instagram.com/oauth/access_token',{method:'POST',body:new URLSearchParams({
   client_id:env.IG_APP_ID,client_secret:env.IG_APP_SECRET,grant_type:'authorization_code',redirect_uri:redirect.href,code
  })});
  const short=r.data?.[0]||r,shortId=String(short.user_id||'');
  if(typeof short.access_token!=='string'||!ID.test(shortId))throw Error('invalid_receipt');
  if(short.permissions){
   const actual=(Array.isArray(short.permissions)?short.permissions:String(short.permissions).split(',')).slice().sort().join(',');
   if(actual!==INSTAGRAM_SCOPES.join(','))throw Error('unsupported_scope');
  }
  stage='long_exchange';
  const u=new URL(ROOT+'/access_token');
  u.search=new URLSearchParams({grant_type:'ig_exchange_token',client_secret:env.IG_APP_SECRET,access_token:short.access_token});
  const long=await providerJSON(u);
  if(typeof long.access_token!=='string'||!Number.isFinite(long.expires_in)||long.expires_in<3600)throw Error('token_unconfirmed');
  stage='profile_match';
  const who=await providerJSON(ROOT+'/'+env.IG_GRAPH_VERSION+'/me?fields=id%2Cuser_id%2Cusername',{headers:{Authorization:'Bearer '+long.access_token}});
  const id=String(who.user_id||who.id||'');
  if(!ID.test(id)||id!==shortId||(env.IG_ACCOUNT_ID&&id!==env.IG_ACCOUNT_ID)||who.username?.toLowerCase()!==env.IG_USERNAME.toLowerCase())throw Error('account_mismatch');
  stage='storage';
  await saveCredential(env,{token:long.access_token,id,expiry:Date.now()+long.expires_in*1000});
  await recordAuthOutcome(env,'instagram','connected');return success();
 }catch(e){await recordAuthOutcome(env,'instagram',stage,e);return Response.json({error:'instagram_connection_unverified',stage},{status:502,headers:SAFE_HEADERS});}
}
