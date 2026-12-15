const allowed=new Set(['provider_declined','code_exchange','token_debug','token_invalid','token_app','token_missing_scope','token_extra_scope','token_expiry','long_exchange','profile_match','storage','connected','not_started']);
const number=value=>typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=99999999?value:0;
export async function recordAuthOutcome(env,platform,stage,error){
 if(!['instagram','threads'].includes(platform)||!allowed.has(stage)||!env.YMS_QUEUE)return;
 try{await env.YMS_QUEUE.prepare('INSERT INTO meta_consent_audit VALUES (?,?,?,?,?) ON CONFLICT(network) DO UPDATE SET checked_ms=excluded.checked_ms,stage=excluded.stage,provider_code=excluded.provider_code,provider_subcode=excluded.provider_subcode').bind(platform,Date.now(),stage,number(error?.code),number(error?.subcode)).run()}catch{}
}
export async function providerResult(res){
 if(res.ok)return JSON.parse(await res.text(), (k,v,ctx)=>{
  if((k==='id'||k==='user_id')&&typeof v==='number'){
   if(/^\d{1,32}$/.test(ctx?.source||''))return ctx.source;
   return Number.isSafeInteger(v)?String(v):null;
  }
  return v;
 });
 const failure=new Error('provider_denied');
 try{const e=(await res.json())?.error;failure.code=number(e?.code);failure.subcode=number(e?.error_subcode)}catch{}
 throw failure;
}

// Caller already passed the verified Google audience/email gate in worker.mjs.
export function mayStartConsent(env,actor){
 if(!actor||!env.YMS_CONNECT_OWNER)return false;
 if(actor===env.YMS_CONNECT_OWNER.toLowerCase())return true;
 return env.YMS_TEAM_META_REAUTH==='true'&&(env.YMS_ALLOWED_EMAILS||'').split(',').map(x=>x.trim().toLowerCase()).includes(actor);
}
