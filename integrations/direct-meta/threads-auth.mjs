import {recordAuthOutcome,providerResult} from './auth-diagnostics.mjs';
const ROOT='https://graph.threads.net';
const providerID=/^\d{1,32}$/;
const AUTHORIZE='https://www.threads.com/oauth/authorize';
export const THREADS_SCOPES=['threads_basic','threads_content_publish'];
const hex=v=>Array.from(new Uint8Array(v),x=>x.toString(16).padStart(2,'0')).join('');
const unhex=s=>Uint8Array.from(s.match(/../g)||[],c=>parseInt(c,16));
const enc=new TextEncoder();
const ro={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'};
function failure(code,status){return Response.json({error:code},{status,headers:ro});}
function config(env){
 if(env.THREADS_OAUTH_SETUP!=='true'||env.YMS_OAUTH_SAFE_TELEMETRY!=='true'||!env.YMS_QUEUE||!/^\d+$/.test(env.THREADS_APP_ID||'')||!env.THREADS_APP_SECRET||
    (env.YMS_OAUTH_VAULT_KEY||'').length<43||!/^[-.\w]{1,30}$/.test(env.THREADS_USERNAME||'')||
    (env.THREADS_ACCOUNT_ID&&!providerID.test(env.THREADS_ACCOUNT_ID)))return null;
 let redirect;try{redirect=new URL(env.THREADS_OAUTH_REDIRECT);}catch{return null;}
 return redirect.protocol==='https:'&&redirect.pathname==='/oauth/threads/callback'&&!redirect.search&&!redirect.hash?redirect:null;
}
async function key(env){
 const raw=await crypto.subtle.digest('SHA-256',enc.encode(env.YMS_OAUTH_VAULT_KEY));
 return crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);
}
async function encrypt(env,token,account){
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const msg=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode('threads:'+account)},await key(env),enc.encode(token));
 return {iv:hex(iv),cipher:hex(msg)};
}
export async function loadThreadsCredential(env){
 if(!config(env))return null;
 const row=await env.YMS_QUEUE.prepare('SELECT * FROM meta_credentials WHERE network=?').bind('threads').first();
 if(!row||!providerID.test(row.provider_id)||(env.THREADS_ACCOUNT_ID&&row.provider_id!==env.THREADS_ACCOUNT_ID)||row.expires_ms<Date.now()+60000)return null;
 try{
  const token=new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:unhex(row.iv),additionalData:enc.encode('threads:'+row.provider_id)},await key(env),unhex(row.cipher)));
  return {token,id:row.provider_id,expiresMs:row.expires_ms};
 }catch{return null;}
}
export function authorizeURL(appId,redirect,state){
 const url=new URL(AUTHORIZE);
 url.search=new URLSearchParams({client_id:appId,redirect_uri:redirect,response_type:'code',scope:THREADS_SCOPES.join(','),state});
 return url.href;
}
export function canConnectThreads(env,actor){
 return Boolean(actor&&env.YMS_CONNECT_OWNER&&actor===env.YMS_CONNECT_OWNER.toLowerCase()&&config(env));
}
export async function startThreads(env,actor){
 if(!canConnectThreads(env,actor))return failure('setup_not_authorized',403);
 const redirect=config(env);
 const nonce=hex(crypto.getRandomValues(new Uint8Array(32)));
 const now=Date.now();
 await env.YMS_QUEUE.batch([
  env.YMS_QUEUE.prepare('DELETE FROM meta_oauth_states WHERE expires_ms<?').bind(now),
  env.YMS_QUEUE.prepare('INSERT INTO meta_oauth_states VALUES(?,?,?)').bind(nonce,'threads',now+10*60000)
 ]);
 return Response.json({authorizationUrl:authorizeURL(env.THREADS_APP_ID,redirect.href,nonce)},{headers:ro});
}
async function graphJson(url,opts={}){
 const response=await fetch(url,{...opts,redirect:'manual',signal:AbortSignal.timeout(12000)});
 return providerResult(response);
}
async function exchange(env,redirect,code,onStage){
 onStage('code_exchange');
 const short=await graphJson(ROOT+'/oauth/access_token',{method:'POST',body:new URLSearchParams({
  client_id:env.THREADS_APP_ID,client_secret:env.THREADS_APP_SECRET,grant_type:'authorization_code',redirect_uri:redirect,code
 })});
 const id=String(short?.user_id||'');
 if(!short?.access_token||!providerID.test(id)||(env.THREADS_ACCOUNT_ID&&id!==env.THREADS_ACCOUNT_ID))throw Error('account_mismatch');
 onStage('long_exchange');
 const u=new URL(ROOT+'/access_token');
 u.search=new URLSearchParams({grant_type:'th_exchange_token',client_secret:env.THREADS_APP_SECRET,access_token:short.access_token});
 const long=await graphJson(u);
 if(typeof long.access_token!=='string'||!Number.isFinite(long.expires_in)||long.expires_in<3600)throw Error('long_lived_token_unconfirmed');
 onStage('profile_match');
 const who=await graphJson(ROOT+'/v1.0/me?fields=id%2Cusername',{headers:{Authorization:'Bearer '+long.access_token}});
 if(String(who.id)!==id||who.username?.toLowerCase()!==env.THREADS_USERNAME.toLowerCase())throw Error('account_mismatch');
 return {token:long.access_token,id,expires:Date.now()+long.expires_in*1000};
}
export async function threadsCallback(url,env){
 const redirect=config(env);
 if(!redirect||url.origin!==redirect.origin||url.pathname!==redirect.pathname)return failure('setup_unavailable',503);
 const state=url.searchParams.get('state')||'';
 if(!/^[a-f0-9]{64}$/.test(state))return failure('expired_authorization',400);
 const known=await env.YMS_QUEUE.prepare('DELETE FROM meta_oauth_states WHERE nonce=? AND network=? AND expires_ms>? RETURNING nonce').bind(state,'threads',Date.now()).first();
 if(!known)return failure('expired_authorization',400);
 const code=url.searchParams.get('code')||'';
 if(url.searchParams.has('error')||!code||code.length>4096){await recordAuthOutcome(env,'threads','provider_declined',{code:Number(url.searchParams.get('error_code'))});return failure('authorization_declined',403);}
 let stage='code_exchange';
 try{
   const t=await exchange(env,redirect.href,code,s=>{stage=s;});
   stage='storage';
   const encrypted=await encrypt(env,t.token,t.id);
   const saved=await env.YMS_QUEUE.prepare('INSERT INTO meta_credentials VALUES(?,?,?,?,?) ON CONFLICT(network) DO UPDATE SET expires_ms=excluded.expires_ms,iv=excluded.iv,cipher=excluded.cipher WHERE meta_credentials.provider_id=excluded.provider_id')
    .bind('threads',t.id,t.expires,encrypted.iv,encrypted.cipher).run();
   if(saved.meta.changes!==1)throw Error('account_mismatch');
   await recordAuthOutcome(env,'threads','connected');
   return new Response('Threads 授權已收到。可關閉此頁；發文功能仍須通過測試。',{headers:{...ro,'Content-Type':'text/plain; charset=utf-8'}});
 }catch(e){await recordAuthOutcome(env,'threads',stage,e);return Response.json({error:'threads_connection_unverified',stage},{status:502,headers:ro});}
}
