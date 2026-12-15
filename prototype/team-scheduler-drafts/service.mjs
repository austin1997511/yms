// Staged, not wired to production; use the same server-verified principal as YMS.
const CAPTION_LIMIT=2200, MAX_BYTES=12*1024*1024;
const mediaTypes=new Set(['image/jpeg','image/png','video/mp4','video/quicktime']);
const idPattern=/^[A-Za-z0-9_-]{16,80}$/;
const noStore={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
function fail(status,code){throw Object.assign(Error(code),{status,code});}
function normalize(input){
  if(!input||typeof input.caption!=='string'||[...input.caption].length>CAPTION_LIMIT)fail(400,'invalid_caption');
  if(!Array.isArray(input.channels)||!input.channels.length||new Set(input.channels).size!==input.channels.length||input.channels.some(c=>!['Instagram','Threads'].includes(c)))fail(400,'invalid_channels');
  if(typeof input.date!=='string'||!/^([0-9]{4}-[0-9]{2}-[0-9]{2})?$/.test(input.date)||typeof input.time!=='string'||!/^([01][0-9]|2[0-3]):[0-5][0-9]$|^$/.test(input.time))fail(400,'invalid_schedule');
  if(!Array.isArray(input.mediaIds)||input.mediaIds.length>10||new Set(input.mediaIds).size!==input.mediaIds.length||input.mediaIds.some(id=>typeof id!=='string'||!idPattern.test(id)))fail(400,'invalid_media');
  return {caption:input.caption,channels:[...input.channels],date:input.date,time:input.time,mediaIds:[...input.mediaIds]};
}
// repo.transact MUST serialize by team + draft id (in production, DB CAS in a transaction).
// If using Cloudflare D1, implement as an UPDATE ... WHERE revision = ? and enforce
// private immutable media and team ownership with database constraints.
export function teamDraftService({allowlist,verifyYmsSession,repo,newId,now=Date.now}){
  const approved=new Set(allowlist);
  if(approved.size!==3||[...approved].some(s=>typeof s!=='string'||!s))throw Error('Exactly three verified YMS subject IDs required');
  return async function handle(request){
    try{
      const user=await verifyYmsSession(request);
      if(!user?.sub||!approved.has(user.sub))fail(403,'not_authorized');
      const method=request.method.toUpperCase();
      if(method==='GET'){
        if(request.id!==undefined&&!idPattern.test(request.id))fail(400,'invalid_id');
        return {status:200,headers:noStore,body:request.id?await repo.get(request.id)??null:await repo.list()};
      }
      if(method!=='POST'&&method!=='PUT')fail(405,'unsupported_method');
      // Auth adapter must also verify state-changing requests are from the exact YMS origin.
      if(user.mutationAuthorized!==true)fail(403,'mutation_origin_not_authorized');
      const {body}=request;
      if(method==='POST'&&body?.source!=='new-team-draft')fail(400,'new_team_draft_required'); // never submitted by local recovery/autosave
      const values=normalize(body);
      const id=method==='POST'?newId():request.id;
      if(typeof id!=='string'||!idPattern.test(id))fail(400,'invalid_id');
      if(method==='PUT'&&(!Number.isSafeInteger(body.expectedRevision)||body.expectedRevision<1))fail(400,'expected_revision_required');
      const draft=await repo.transact(id,async (stored,readMedia)=>{
        if(method==='POST'&&stored)fail(409,'draft_id_conflict');
        if(method==='PUT'&&!stored)fail(404,'not_found');
        if(method==='PUT'&&stored.revision!==body.expectedRevision)fail(409,'revision_conflict');
        const media=await Promise.all(values.mediaIds.map(mediaId=>readMedia(mediaId,id)));
        if(media.some(item=>!item||!mediaTypes.has(item.mime)||!Number.isSafeInteger(item.bytes)||item.bytes<1)||media.reduce((n,item)=>n+item.bytes,0)>MAX_BYTES)fail(400,'unavailable_or_oversize_media');
        return {id,...values,revision:(stored?.revision??0)+1,updatedAt:new Date(now()).toISOString(),updatedBy:user.sub};
      });
      return {status:method==='POST'?201:200,headers:noStore,body:draft};
    }catch(error){
      if(error?.status&&error?.code)return {status:error.status,headers:noStore,body:{code:error.code}};
      return {status:500,headers:noStore,body:{code:'draft_store_unavailable'}};
    }
  };
}
