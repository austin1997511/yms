// OAuth for Instagram Login only; DM and Facebook Login Page credentials are never used.
const AUTHORIZE='https://www.instagram.com/oauth/authorize';
const ROOT='https://graph.instagram.com';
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
    (env.IG_ACCOUNT_ID&&!ID.test(env.IG_ACCOUNT_ID)))return null;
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
 return Response.json({authorizationUrl:instagramAuthorizeURL(env.IG_APP_ID,config(env).href,state)},{headers:SAFE_HEADERS});
}
async function providerJSON(url,opts={}){
 const res=await fetch(url,{...opts,redirect:'error',signal:AbortSignal.timeout(12000)});
 if(!res.ok)throw Error('provider_denied');
 return JSON.parse(await res.text(), (k,v,ctx)=>{
  if((k==='id'||k==='user_id')&&typeof v==='number'){
   if(/^\d{1,32}$/.test(ctx?.source||''))return ctx.source;
   return Number.isSafeInteger(v)?String(v):null;
  }
  return v;
 });
}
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
 if(url.searchParams.has('error')||!code||code.length>4096)return fail('authorization_declined',403);
 try{
  const r=await providerJSON('https://api.instagram.com/oauth/access_token',{method:'POST',body:new URLSearchParams({
   client_id:env.IG_APP_ID,client_secret:env.IG_APP_SECRET,grant_type:'authorization_code',redirect_uri:redirect.href,code
  })});
  const short=r.data?.[0]||r,shortId=String(short.user_id||'');
  if(typeof short.access_token!=='string'||!ID.test(shortId))throw Error('invalid_receipt');
  if(short.permissions){
   const actual=(Array.isArray(short.permissions)?short.permissions:String(short.permissions).split(',')).slice().sort().join(',');
   if(actual!==INSTAGRAM_SCOPES.join(','))throw Error('unsupported_scope');
  }
  const u=new URL(ROOT+'/access_token');
  u.search=new URLSearchParams({grant_type:'ig_exchange_token',client_secret:env.IG_APP_SECRET,access_token:short.access_token});
  const long=await providerJSON(u);
  if(typeof long.access_token!=='string'||!Number.isFinite(long.expires_in)||long.expires_in<3600)throw Error('token_unconfirmed');
  const who=await providerJSON(ROOT+'/'+env.IG_GRAPH_VERSION+'/me?fields=id%2Cuser_id%2Cusername',{headers:{Authorization:'Bearer '+long.access_token}});
  const id=String(who.user_id||who.id||'');
  if(!ID.test(id)||id!==shortId||(env.IG_ACCOUNT_ID&&id!==env.IG_ACCOUNT_ID)||who.username?.toLowerCase()!==env.IG_USERNAME.toLowerCase())throw Error('account_mismatch');
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode('instagram:'+id)},await key(env),enc.encode(long.access_token));
  const saved=await env.YMS_QUEUE.prepare('INSERT INTO meta_credentials VALUES(?,?,?,?,?) ON CONFLICT(network) DO UPDATE SET expires_ms=excluded.expires_ms,iv=excluded.iv,cipher=excluded.cipher WHERE meta_credentials.provider_id=excluded.provider_id')
   .bind('instagram',id,Date.now()+long.expires_in*1000,hex(iv),hex(cipher)).run();
  if(saved.meta.changes!==1)throw Error('account_mismatch');
  return new Response('Instagram 授權已收到。可關閉此頁；發文功能仍須通過測試。',{headers:{...SAFE_HEADERS,'Content-Type':'text/plain; charset=utf-8'}});
 }catch{return fail('instagram_connection_unverified',502)}
}
