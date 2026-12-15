import publisher from './publisher.cjs';
import {readCapped} from './assets.mjs';

export const CLAIM_SQL=`UPDATE post_platforms SET revision=?,phase=?,value=?
  WHERE job_id=? AND network=? AND revision=? AND phase='queued'
    AND EXISTS(SELECT 1 FROM post_jobs WHERE id=? AND edit_revision=? AND cancelled_ms IS NULL)`;
export const EDIT_SQL=`UPDATE post_jobs SET scheduled_ms=?,payload=?,edit_revision=edit_revision+1,cancelled_ms=?
  WHERE id=? AND edit_revision=? AND cancelled_ms IS NULL AND (actor=? OR ?=1) AND scheduled_ms>?
  AND EXISTS(SELECT 1 FROM post_platforms WHERE job_id=post_jobs.id)
  AND NOT EXISTS(SELECT 1 FROM post_platforms WHERE job_id=post_jobs.id AND phase<>'queued')`;
export const queueSchemaReady=env=>env.YMS_QUEUE_EDIT_SCHEMA_READY==='true';
export const queueEditable=env=>queueSchemaReady(env)&&env.YMS_QUEUE_EDIT_ENABLED==='true';
function isBrand(env,actor){return !!env.YMS_CONNECT_OWNER&&actor===env.YMS_CONNECT_OWNER.trim().toLowerCase();}
function canManage(env,actor,owner){return actor===owner||isBrand(env,actor);}
export function queuedControl(env,actor,record,now=Date.now()){
 if(!queueEditable(env)||!canManage(env,actor,record.actor)||record.cancelled||record.at<=now||
    !Number.isSafeInteger(record.revision)||!record.networks?.length||
    !record.networks.every(n=>record.platforms?.[n]?.phase==='queued'))return {};
 return {editable:{revision:record.revision,captions:Object.fromEntries(record.networks.map(n=>[n,record.captions?.[n]||'']))}};
}
function validateExistingMedia(job,host){
 for(const asset of job.media){
  const url=new URL(asset.url);
  if(url.host!==host||!/^\/media\/[-\w]{10,100}$/.test(url.pathname)||
      !/^\d{10}$/.test(url.searchParams.get('expires')||'')||
      Number(url.searchParams.get('expires'))*1000<job.at+60*60000)throw Error('media_expiry');
 }
}
export async function editQueuedJob(request,env,actor,id,action){
 const out=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'no-store'}});
 if(!queueEditable(env)||!env.YMS_QUEUE)return out({error:'queue_edit_not_available'},404);
 let body;
 try{body=JSON.parse(new TextDecoder().decode(await readCapped(request.body,16000)));}catch{return out({error:'invalid_body'},400);}
 const version=body?.revision;
 if(!Number.isSafeInteger(version)||version<0)return out({error:'invalid_body'},400);
 if(action==='cancel'&&body.confirmed!==true)return out({error:'confirm_cancellation'},400);
 const db=env.YMS_QUEUE,row=await db.prepare('SELECT actor,payload,edit_revision,cancelled_ms FROM post_jobs WHERE id=?').bind(id).first();
 if(!row||!canManage(env,actor,row.actor))return out({error:'job_not_found'},404);
 if(row.cancelled_ms!==null||row.edit_revision!==version)return out({error:'queue_changed'},409);
 const current=JSON.parse(row.payload),now=Date.now(),cancel=action==='cancel';
 const captions=body?.captions;
 let next;
 if(cancel){
  // Keep the receipt and platform list, but discard cancelled draft text and media links.
  next={id,at:current.at,networks:current.networks};
 }else{
  if(!captions||typeof captions!=='object'||Array.isArray(captions)||
     Object.keys(captions).length!==current.networks.length||
     current.networks.some(n=>typeof captions[n]!=='string'))return out({error:'invalid_captions'},400);
  next={...current,at:body.at,caption:Object.fromEntries(current.networks.map(n=>[n,captions[n]]))};
  try{publisher.validateJob(next,now,env.YMS_ASSET_HOST);}catch{return out({error:'invalid_content_or_time'},400);}
  // Keep existing prepared assets; don't upload, add provider operations, or extend signed URLs here.
  try{validateExistingMedia(next,env.YMS_ASSET_HOST);}catch{return out({error:'media_expiry'},400);}
 }
 const mutation=await db.prepare(EDIT_SQL).bind(next.at,JSON.stringify(next),cancel?now:null,id,version,actor,isBrand(env,actor)?1:0,now).run();
 if(mutation.meta.changes!==1)return out({error:'queue_changed'},409);
 return out({status:cancel?'cancelled':'updated',id,revision:version+1,scheduledAt:new Date(next.at).toISOString()});
}
