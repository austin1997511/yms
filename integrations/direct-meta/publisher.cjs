'use strict';
// Transport and durable compare-and-set store are explicit dependencies.
// No live calls or credentials are configured in this module.
const PLATFORMS=['instagram','threads'];
const LIVE_URL_FIELDS={image:'image_url',video:'video_url'};
const TERMINAL=new Set(['published','rejected','needs_review']);
const READY=new Set(['FINISHED','READY']);
const PUBLISHED=new Set(['PUBLISHED']);
const FAILED=new Set(['ERROR','EXPIRED','FAILED']);
function validateJob(job,now,assetHost){
  if(!job||!/^[-\w]{10,80}$/.test(job.id)||!Number.isSafeInteger(job.at)||job.at<=now||job.at-now>30*86400000)
    throw Error('請選擇有效的排程時間。');
  if(!Array.isArray(job.networks)||!job.networks.length||new Set(job.networks).size!==job.networks.length||job.networks.some(n=>!PLATFORMS.includes(n)))
    throw Error('請選擇要發布的平台。');
  if(!Array.isArray(job.media)||job.media.length>10||job.networks.includes('instagram')&&!job.media.length)throw Error('Instagram 需要素材；照片與影片合計最多 10 個。');
  for(const file of job.media){
    if(!file||!Object.hasOwn(LIVE_URL_FIELDS,file.kind)||!/^https:\/\//i.test(file.url)||file.url.length>2048)throw Error('無法驗證素材網址。');
    const source=new URL(file.url);
    if(source.hostname!==assetHost||source.username||source.password||source.port||source.hash)throw Error('無法驗證素材網址。');
    if(file.kind==='video'&&file.mime!=='video/mp4'||file.kind==='image'&&file.mime!=='image/jpeg')throw Error('請先將素材轉為 JPG 或 MP4。');
  }
  for(const network of job.networks){
    const text=job.caption?.[network];
    if(typeof text!=='string'||Array.from(text).length>(network==='threads'?500:2200)||!job.media.length&&!text.trim())
      throw Error('發文內容或字數不符。');
  }
  return job;
}
function metaRequestShape(network,stage,job,state,item){
  const ig=network==='instagram',carousel=job.media.length>1;
  if(stage==='status')return {verb:'GET',path:item,params:{fields:ig?'status_code':'status'}};
  if(stage==='publish')return {verb:'POST',path:ig?'media_publish':'threads_publish',params:{creation_id:state.container}};
  const p={};
  if(stage==='parent'){
    p.media_type='CAROUSEL';p.children=state.children.join(',');
  }else if(item){
    p[LIVE_URL_FIELDS[item.kind]]=item.url;
    if(item.kind==='video')p.media_type=ig&&!carousel?'REELS':'VIDEO';
    else if(!ig)p.media_type='IMAGE';
    if(carousel)p.is_carousel_item='true';
  }else if(!ig){p.media_type='TEXT';}
  if(!carousel||stage==='parent')p[ig?'caption':'text']=job.caption[network];
  return {verb:'POST',path:ig?'media':'threads',params:p};
}
function newState(){return {version:0,phase:'queued',children:[],scan:0};}
function cleanAdapterResponse(reply,network){
  if(!reply||typeof reply!=='object')return {};
  const raw=reply.status_code??reply.status;
  return {id:typeof reply.id==='string'&&/^\d+$/.test(reply.id)?reply.id:null,status:typeof raw==='string'?raw.toUpperCase():''};
}
async function advanceMetaPost({store,call,clock=Date.now},id,network){
  if(!PLATFORMS.includes(network))throw Error('Unsupported network.');
  const job=await store.read(id);let state=job?.platforms?.[network]; if(!job||!state||TERMINAL.has(state.phase))return 'idle';
  const now=clock();
  const next=(patch,expected=state)=>store.cas(id,network,expected.version,{...expected,...patch,version:expected.version+1});
  if(state.phase==='materializing'){
    if(now-state.claimAt>2*60000)await next({phase:'needs_review',reason:'materialization_ack_unknown'});
    return 'idle';
  }
  if(state.phase==='sending'){
    if(now-state.claimAt>2*60000)await next({phase:'needs_review',reason:'publish_ack_unknown'});
    return 'idle';
  }
  if(now<job.at-25*60000||state.notBefore>now)return 'idle';
  if(now>job.at+20*60000){
    await next({phase:'rejected',reason:'scheduled_window_expired'});
    return 'idle';
  }
  // Claim before the first external request, not after its acknowledgement.
  // Edits CAS against this phase; the claim CAS also checks the job edit revision.
  const firstClaim=state.phase==='queued'&&typeof store.lease==='function';
  if(firstClaim){
    const claimed={...state,phase:'materializing',claimAt:now,version:state.version+1};
    if(!await store.lease(id,network,state.version,job.editRevision,claimed))return 'idle';
    state=claimed;
  }
  const carousel=job.media.length>1;
  async function ask(stage,item){return cleanAdapterResponse(await call(network,metaRequestShape(network,stage,job,state,item)),network);}
  try{
    if(carousel&&state.children.length<job.media.length){
      const x=await ask('item',job.media[state.children.length]);
      if(!x.id)throw Error('container_unconfirmed');
      return await next({phase:'preparing',children:[...state.children,x.id],failureCount:0})?'progress':'idle';
    }
    if(carousel&&state.scan<state.children.length){
      const check=await ask('status',state.children[state.scan]);
      if(FAILED.has(check.status)){await next({phase:'rejected',reason:'media_processing_failed'});return 'idle';}
      if(!READY.has(check.status)){await next({phase:'preparing',notBefore:now+25000});return 'idle';}
      return await next({phase:'preparing',scan:state.scan+1,failureCount:0})?'progress':'idle';
    }
    if(!state.container){
      const x=await ask(carousel?'parent':'item',job.media[0]);
      if(!x.id)throw Error('container_unconfirmed');
      return await next({phase:'waiting_media',container:x.id,failureCount:0})?'progress':'idle';
    }
    if(state.phase!=='ready'){
      const check=await ask('status',state.container);
      if(FAILED.has(check.status)){await next({phase:'rejected',reason:'media_processing_failed'});return 'idle';}
      if(PUBLISHED.has(check.status)){await next({phase:'needs_review',reason:'provider_reports_already_published'});return 'idle';}
      if(!READY.has(check.status)){await next({notBefore:now+25000});return 'idle';}
      return await next({phase:'ready',failureCount:0})?'progress':'idle';
    }
    if(now<job.at)return 'idle';
    const claim={...state,phase:'sending',claimAt:now,version:state.version+1};
    if(!await store.cas(id,network,state.version,claim))return 'idle';
    // No automatic retry after calling publish. A lost response may hide a live post.
    let reply;
    try{reply=await ask('publish');}catch(_){reply={};}
    await next(reply.id?{phase:'published',postId:reply.id,finishedAt:clock()}:{phase:'needs_review',reason:'publish_ack_unknown'},claim);
    return 'idle';
  }catch(_){
    if(firstClaim){await next({phase:'needs_review',reason:'materialization_ack_unknown'});return 'idle';}
    const count=(state.failureCount||0)+1;
    await next(count>=4?{phase:'rejected',reason:'prepare_unavailable'}:{failureCount:count,notBefore:now+30000*count});
    return 'idle';
  }
}
if(typeof module!=='undefined')module.exports={validateJob,newState,advanceMetaPost,metaRequestShape};
