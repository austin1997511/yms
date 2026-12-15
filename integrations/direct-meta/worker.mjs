import publisher from './publisher.cjs';
import {readCapped, uploadAsset, viewAsset, prepareAssets} from './assets.mjs';
import {threadsCallback, startThreads, loadThreadsCredential, canConnectThreads} from './threads-auth.mjs';
import {instagramCallback, startInstagram, loadInstagramCredential, canConnectInstagram} from './instagram-auth.mjs';
import {CLAIM_SQL,queueSchemaReady,queueEditable,queuedControl,editQueuedJob} from './queued-jobs.mjs';
const {advanceMetaPost,newState,validateJob}=publisher;
const ID=/^[-\w]{10,80}$/;
const MEDIA_PATH=/^\d+$/;
const TERMINAL=new Set(['published','rejected','needs_review']);
const MAX_BODY=40*1024;
function json(value,status=200){return Response.json(value,{status,headers:{'Cache-Control':'no-store'}});}
async function actor(request,env,rejected=()=>{}){
 const header=request.headers.get('authorization')||'';
 const match=header.match(/^Bearer ([A-Za-z0-9._~+-]{25,4096})$/);
 if(!match){rejected('missing_bearer');return null;}
 const info=new URL('https://oauth2.googleapis.com/tokeninfo');
 info.searchParams.set('access_token',match[1]);
 const checked=await fetch(info,{method:'GET',redirect:'manual',signal:AbortSignal.timeout(6000)});
 if(!checked.ok){rejected('google_tokeninfo_rejected');return null;}
 const claims=await checked.json();
 const audience=claims.aud||claims.audience, expires=Number(claims.expires_in);
 if(!env.GOOGLE_CLIENT_ID||audience!==env.GOOGLE_CLIENT_ID){rejected('google_audience_mismatch');return null;}
 if(!Number.isFinite(expires)||expires<=0){rejected('google_session_expired');return null;}
 const profile=await fetch('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:header},redirect:'manual',signal:AbortSignal.timeout(6000)});
 if(!profile.ok){rejected('google_profile_rejected');return null;}
 const p=await profile.json(),mail=String(p.email||'').toLowerCase();
 const allowed=(env.YMS_ALLOWED_EMAILS||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);
 if(p.email_verified!==true||!allowed.includes(mail)){rejected('google_profile_not_allowed');return null;}
 return mail;
}
async function publishingCredentials(env,networks){
 if(networks.includes('threads')&&!env.THREADS_ACCESS_TOKEN){
  const t=await loadThreadsCredential(env);if(t)env={...env,THREADS_ACCESS_TOKEN:t.token,THREADS_ACCOUNT_ID:t.id};
 }
 if(networks.includes('instagram')&&!env.IG_ACCESS_TOKEN){
  const t=await loadInstagramCredential(env);if(t)env={...env,IG_ACCESS_TOKEN:t.token,IG_ACCOUNT_ID:t.id,IG_LOGIN_TYPE:env.IG_UNIFIED_CONFIG_ID?'facebook':'instagram'};
 }
 return env;
}
function storage(env){
 return {
  async read(id){
   const [job,platforms]=await env.YMS_QUEUE.batch([
     env.YMS_QUEUE.prepare('SELECT payload'+(queueSchemaReady(env)?',edit_revision':'')+' FROM post_jobs WHERE id=?').bind(id),
     env.YMS_QUEUE.prepare('SELECT network,value FROM post_platforms WHERE job_id=?').bind(id)
   ]);
   const row=job.results[0];if(!row)return null;
   return {...JSON.parse(row.payload),editRevision:row.edit_revision??0,platforms:Object.fromEntries(platforms.results.map(x=>[x.network,JSON.parse(x.value)]))};
  },
  async lease(id,platform,version,editRevision,value){
   if(!queueSchemaReady(env))return this.cas(id,platform,version,value);
   const r=await env.YMS_QUEUE.prepare(CLAIM_SQL)
      .bind(value.version,value.phase,JSON.stringify(value),id,platform,version,id,editRevision).run();
   return r.meta.changes===1;
  },
  async cas(id,platform,version,value){
   const r=await env.YMS_QUEUE.prepare('UPDATE post_platforms SET revision=?,phase=?,value=? WHERE job_id=? AND network=? AND revision=?')
      .bind(value.version,value.phase,JSON.stringify(value),id,platform,version).run();
   return r.meta.changes===1;
  }
 };
}
function status(job){
 return {id:job.id,scheduledAt:new Date(job.at).toISOString(),networks:job.networks,platforms:Object.fromEntries(
   Object.entries(job.platforms).map(([k,s])=>[k,{phase:s.phase,postId:s.postId||null,reason:s.reason||null}]))};
}
async function listJobs(env,actorEmail){
 const n=Date.now();
 const rows=await env.YMS_QUEUE.prepare(`SELECT j.*,p.network,p.value
  FROM (SELECT id,payload,scheduled_ms,actor${queueEditable(env)?',edit_revision,cancelled_ms':''} FROM post_jobs WHERE scheduled_ms BETWEEN ? AND ?
   ORDER BY ABS(scheduled_ms-?) LIMIT 80) j
  JOIN post_platforms p ON p.job_id=j.id ORDER BY j.scheduled_ms DESC,p.network`)
  .bind(n-35*86400000,n+35*86400000,n).all();
 const jobs=new Map();
 for(const row of rows.results){
  if(!jobs.has(row.id)){
   const j=JSON.parse(row.payload);
   jobs.set(row.id,{id:row.id,at:j.at,networks:j.networks,platforms:{},caption:j.caption?.[j.networks[0]]||'',captions:j.caption,actor:row.actor,revision:row.edit_revision,cancelled:row.cancelled_ms!==null&&row.cancelled_ms!==undefined});
  }
  jobs.get(row.id).platforms[row.network]=JSON.parse(row.value);
 }
 return json({status:'listed',jobs:[...jobs.values()].map(j=>({...status(j),caption:j.caption,...queuedControl(env,actorEmail,j)}))});
}
function targetConfig(env,network){
 const ig=network==='instagram';
 const id=ig?env.IG_ACCOUNT_ID:env.THREADS_ACCOUNT_ID;
 const token=ig?env.IG_ACCESS_TOKEN:env.THREADS_ACCESS_TOKEN;
 const version=ig?env.IG_GRAPH_VERSION:'v1.0';
 if(!MEDIA_PATH.test(id||'')||!token||!/^v\d+\.\d+$/.test(version||''))return null;
 const host=ig?(env.IG_LOGIN_TYPE==='facebook'?'graph.facebook.com':'graph.instagram.com'):'graph.threads.net';
 return {id,token,host,version};
}
async function authorizePreflight(env,mail){
 if(!env.YMS_CONNECT_OWNER||mail!==env.YMS_CONNECT_OWNER.toLowerCase())return json({error:'setup_not_authorized'},403);
 return json({...await checkPublishingLimits(env),publicationEnabled:env.DIRECT_POSTS_ENABLED==='true'});
}
async function checkPublishingLimits(env){
 env=await publishingCredentials(env,['instagram','threads']);
 const check=async network=>{
  const target=targetConfig(env,network);
  if(!target)return {state:'not_connected'};
  const path=network==='instagram'?target.id+'/content_publishing_limit':'me/threads_publishing_limit';
  try{
   const u='https://'+target.host+'/'+target.version+'/'+path;
   const response=await fetch(u,{method:'GET',redirect:'manual',headers:{Authorization:'Bearer '+target.token},signal:AbortSignal.timeout(8000)});
   if(!response.ok)return {state:response.status===401||response.status===403?'provider_denied':'provider_unavailable'};
   const body=await response.json();return {state:Array.isArray(body.data)&&body.data.length&&!body.error?'verified':'provider_unconfirmed'};
  }catch{return {state:'provider_unavailable'};}
 };
 const [instagram,threads]=await Promise.all([check('instagram'),check('threads')]);
 return {instagram,threads};
}
// One bounded, read-only probe on the regular clock before publishing is ever switched on.
async function checkBeforeEnable(env){
 const now=Date.now(),db=env.YMS_QUEUE;
 const r=await db.prepare("INSERT OR IGNORE INTO meta_launch_preflight VALUES ('direct-launch-v1',?,'checking','checking')").bind(now).run();
 if(r.meta.changes!==1)return;
 const {instagram,threads}=await checkPublishingLimits(env);
 await db.prepare("UPDATE meta_launch_preflight SET instagram=?, threads=? WHERE name='direct-launch-v1'").bind(instagram.state,threads.state).run();
}
async function provider(env,network,p){
 const target=targetConfig(env,network);
 if(!target)throw Error('not_configured');
 if(p.verb==='GET'&&!MEDIA_PATH.test(p.path))throw Error('invalid_media_id');
 if(p.verb==='POST'&&!['media','media_publish','threads','threads_publish'].includes(p.path))throw Error('unsupported_action');
 const url=new URL('https://'+target.host+'/'+target.version+'/'+(p.verb==='GET'?p.path:target.id+'/'+p.path));
 const params=new URLSearchParams(p.params);
 if(p.verb==='GET')url.search=params;
 const res=await fetch(url,{method:p.verb,redirect:'manual',headers:{Authorization:'Bearer '+target.token},body:p.verb==='POST'?params:undefined,signal:AbortSignal.timeout(25000)});
 if(!res.ok)throw Error('provider_rejected');
 return res.json();
}
async function enqueue(request,env,mail){
 if(!env.YMS_QUEUE||env.DIRECT_POSTS_ENABLED!=='true')return json({error:'direct_not_enabled'},503);
 if(Number(request.headers.get('content-length')||0)>MAX_BODY)return json({error:'body_too_large'},413);
 let raw;try{raw=new TextDecoder().decode(await readCapped(request.body,MAX_BODY));}catch{return json({error:'body_too_large'},413);}
 let body;try{body=JSON.parse(raw);}catch{return json({error:'invalid_body'},400);}
 // Construct approved payload only. Account IDs/tokens cannot be supplied by callers.
 const job={id:body?.id,at:body?.at,networks:body?.networks,caption:body?.caption,media:[]};
 if(!ID.test(job.id||'')||!Number.isSafeInteger(job.at)||job.at<=Date.now()||job.at-Date.now()>30*86400000)return json({error:'請選擇有效的排程時間。'},400);
 let prepared;
 try{prepared=await prepareAssets(env,mail,body.media,job.at);job.media=prepared.media;validateJob(job,Date.now(),env.YMS_ASSET_HOST);}catch(e){return json({error:e.message},400);}
 if(job.networks.some(n=>!targetConfig(env,n)))return json({error:'publishing_authorization_missing'},503);
 const payload=JSON.stringify(job);
 const payloadHash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(payload))),x=>x.toString(16).padStart(2,'0')).join('');
 const exists=await env.YMS_QUEUE.prepare('SELECT payload_hash,actor FROM post_jobs WHERE id=?').bind(job.id).first();
 if(exists&&(exists.payload_hash!==payloadHash||exists.actor!==mail))return json({error:'duplicate_request_conflict'},409);
 if(!exists)try{
  await env.YMS_QUEUE.batch([
   env.YMS_QUEUE.prepare('INSERT INTO post_jobs (id,actor,scheduled_ms,created_ms,payload,payload_hash) VALUES (?,?,?,?,?,?)').bind(job.id,mail,job.at,Date.now(),payload,payloadHash),
   ...job.networks.map(n=>env.YMS_QUEUE.prepare('INSERT INTO post_platforms VALUES (?,?,?,?,?)').bind(job.id,n,0,'queued',JSON.stringify(newState()))),
   ...prepared.extend
  ]);
 }catch(_){
  const race=await env.YMS_QUEUE.prepare('SELECT payload_hash,actor FROM post_jobs WHERE id=?').bind(job.id).first();
  if(!race||race.payload_hash!==payloadHash||race.actor!==mail)return json({error:'enqueue_conflict'},409);
 }
 return json({status:'queued',job:status(await storage(env).read(job.id))},202);
}
export default {
 async fetch(request,env){
   const url=new URL(request.url);
   if(request.method==='GET'&&['/oauth/threads/callback','/oauth/instagram/callback'].includes(url.pathname)){
    // Never allow a callback storage/provider exception into Cloudflare error telemetry:
    // callback URLs can contain one-time authorization codes.
    try{return await (url.pathname.startsWith('/oauth/threads/')?threadsCallback(url,env):instagramCallback(url,env));}
    catch{return Response.json({error:'authorization_temporarily_unavailable'},{status:503,headers:{'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'}});}
   }
   if(url.pathname.startsWith('/media/')){
    try{return await viewAsset(request,env,url,url.pathname.slice(7));}
    catch{return json({error:'media_temporarily_unavailable'},503);}
   }
   const origin=request.headers.get('origin');
   if(!env.YMS_WEB_ORIGIN||origin!==env.YMS_WEB_ORIGIN)return json({error:'origin_not_allowed'},403);
   const headers={'Access-Control-Allow-Origin':origin,'Vary':'Origin','Access-Control-Allow-Headers':'authorization,content-type','Access-Control-Allow-Methods':'GET,POST,OPTIONS'};
   if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
   let result,authIssue='auth_check_failed';
   const path=url.pathname,diagnoseStatus=path==='/status'&&request.method==='GET'&&!url.search;
   try {
    const user=await actor(request,env,issue=>{authIssue=issue;});
    if(diagnoseStatus){
     if(!user)console.warn('yms-meta-status:'+authIssue);
     else console.log('yms-meta-status:identity_ok '+(canConnectInstagram(env,user)?'ig_setup_ready':'ig_setup_not_ready')+' '+(canConnectThreads(env,user)?'threads_setup_ready':'threads_setup_not_ready'));
    }
    if(user&&(path==='/status'||(path==='/jobs'&&request.method==='POST')))env=await publishingCredentials(env,['threads','instagram']);
    if(!user)result=json({error:'not_authorized'},403);
    else if(request.method==='GET'&&path==='/status')result=json({configured:env.DIRECT_POSTS_ENABLED==='true'&&Boolean(env.YMS_QUEUE),instagram:!!targetConfig(env,'instagram'),threads:!!targetConfig(env,'threads'),canConnectThreads:canConnectThreads(env,user),canConnectInstagram:canConnectInstagram(env,user)});
    else if(request.method==='GET'&&path==='/preflight')result=await authorizePreflight(env,user);
    else if(request.method==='POST'&&path==='/oauth/threads/start')result=await startThreads(env,user);
    else if(request.method==='POST'&&path==='/oauth/instagram/start')result=await startInstagram(env,user);
    else if(request.method==='POST'&&path==='/assets')result=await uploadAsset(request,env,user);
    else if(request.method==='POST'&&path==='/jobs')result=await enqueue(request,env,user);
    else if(request.method==='GET'&&path==='/jobs')result=env.YMS_QUEUE?await listJobs(env,user):json({error:'queue_unavailable'},503);
    else if(request.method==='POST'&&/^\/jobs\/[-\w]{10,80}\/(edit|cancel)$/.test(path)){
     const [, ,id,action]=path.split('/');
     result=await editQueuedJob(request,env,user,id,action);
    }
    else if(request.method==='GET'&&path.startsWith('/jobs/')&&ID.test(path.slice(6))){
     if(!env.YMS_QUEUE)result=json({error:'queue_unavailable'},503);
     else {const id=path.slice(6);const row=await env.YMS_QUEUE.prepare('SELECT actor FROM post_jobs WHERE id=?').bind(id).first();const job=row?.actor===user?await storage(env).read(id):null;result=job?json(status(job)):json({error:'job_not_found'},404);}
    }else result=json({error:'not_found'},404);
   }catch{if(diagnoseStatus)console.warn('yms-meta-status:service_unavailable');result=json({error:'service_unavailable'},503);}
   for(const [key,value] of Object.entries(headers))result.headers.set(key,value);
   return result;
 },
 async scheduled(_,env,ctx){
  if(!env.YMS_QUEUE)return;
  if(env.DIRECT_POSTS_ENABLED!=='true'){
   // The checks never enqueue a job, upload an asset, or call a provider POST.
   ctx.waitUntil(checkBeforeEnable(env).catch(()=>{}));
   return;
  }
  ctx.waitUntil((async()=>{
    const due=await env.YMS_QUEUE.prepare('SELECT j.id,p.network FROM post_jobs j JOIN post_platforms p ON p.job_id=j.id WHERE j.scheduled_ms <= ? AND p.phase NOT IN (?,?,?) ORDER BY j.scheduled_ms LIMIT 12')
      .bind(Date.now()+25*60000,...TERMINAL).all();
    env=await publishingCredentials(env,due.results.map(r=>r.network));
    const store=storage(env),call=(network,params)=>provider(env,network,params);
    // Stay inside the Free invocation query cap: do not run two large carousels in a single tick.
    let budget=10;
    for(const {id,network} of due.results.slice(0,4)){
      while(budget>0){budget--;if(await advanceMetaPost({store,call},id,network)!=='progress')break;}
      if(!budget)break;
    }
    if(new Date().getUTCMinutes()===0)await env.YMS_QUEUE.prepare('DELETE FROM draft_assets WHERE id IN (SELECT id FROM draft_assets WHERE expires_ms<? LIMIT 100)').bind(Date.now()).run();
  })());
 }
};
