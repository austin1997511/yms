// Staged private Worker route. Not imported by production.
const MAX=12*1024*1024, CHUNK=512*1024, DAY=86400000;
const ids=/^[a-zA-Z0-9_-]{22,80}$/;
const mimeTypes=new Set(['image/jpeg','image/png','video/mp4','video/quicktime']);
const jsonHeaders={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Vary':'Origin','Referrer-Policy':'no-referrer'};
export const SQL={
  insert:'INSERT INTO scheduler_drafts(id,revision,payload,created_by,updated_by,updated_at,operation,fingerprint) VALUES(?,1,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING',
  update:'UPDATE scheduler_drafts SET revision=revision+1,payload=?,updated_by=?,updated_at=?,operation=?,fingerprint=? WHERE id=? AND revision=? AND operation<>?',
  one:'SELECT * FROM scheduler_drafts WHERE id=?',
  health:"SELECT 1 AS ready FROM (SELECT COUNT(*) AS tables FROM sqlite_schema WHERE type='table' AND name IN ('scheduler_drafts','scheduler_draft_media','scheduler_draft_chunks','scheduler_draft_operations')) WHERE tables=4",
  operation:'SELECT draft_id AS id,revision,payload,updated_by,updated_at,fingerprint,operation FROM scheduler_draft_operations WHERE draft_id=? AND operation=?',
  list:'SELECT id,revision,updated_by,updated_at FROM scheduler_drafts ORDER BY updated_at DESC,id DESC LIMIT 100',
  asset:'SELECT mime,bytes,fingerprint FROM scheduler_draft_media WHERE draft_id=? AND id=?',
  createAsset:'INSERT INTO scheduler_draft_media(draft_id,id,mime,bytes,fingerprint,created_at,uploaded_by) VALUES(?,?,?,?,?,?,?) ON CONFLICT(draft_id,id) DO NOTHING',
  release:'DELETE FROM scheduler_draft_media WHERE draft_id=? AND id=? AND COALESCE((SELECT revision FROM scheduler_drafts WHERE id=?),0)=? AND NOT EXISTS(SELECT 1 FROM scheduler_drafts d,json_each(d.payload,\'$.mediaIds\') j WHERE d.id=? AND j.value=?)',
  releaseForReplacement:'DELETE FROM scheduler_draft_media WHERE draft_id=? AND id=? AND COALESCE((SELECT revision FROM scheduler_drafts WHERE id=?),0)=? AND NOT EXISTS(SELECT 1 FROM scheduler_drafts d,json_each(d.payload,\'$.mediaIds\') j WHERE d.id=? AND j.value=?) AND NOT EXISTS(SELECT 1 FROM scheduler_draft_media WHERE draft_id=? AND id=?)',
  replaceAsset:'INSERT INTO scheduler_draft_media(draft_id,id,mime,bytes,fingerprint,created_at,uploaded_by) SELECT ?,?,?,?,?,?,? WHERE COALESCE((SELECT revision FROM scheduler_drafts WHERE id=?),0)=? AND NOT EXISTS(SELECT 1 FROM scheduler_draft_media WHERE draft_id=? AND id=?) ON CONFLICT(draft_id,id) DO NOTHING',
  trimOrphans:'DELETE FROM scheduler_draft_media WHERE rowid IN(SELECT m.rowid FROM scheduler_draft_media m WHERE m.created_at<? AND NOT EXISTS(SELECT 1 FROM scheduler_drafts d,json_each(d.payload,\'$.mediaIds\') j WHERE d.id=m.draft_id AND j.value=m.id) ORDER BY m.created_at LIMIT 100)',
  trimOperations:'DELETE FROM scheduler_draft_operations WHERE rowid IN(SELECT o.rowid FROM scheduler_draft_operations o WHERE (o.updated_at<? OR EXISTS(SELECT 1 FROM scheduler_drafts d WHERE d.id=o.draft_id AND d.revision-o.revision>100)) AND NOT EXISTS(SELECT 1 FROM scheduler_drafts d WHERE d.id=o.draft_id AND d.operation=o.operation) ORDER BY o.updated_at LIMIT 300)',
  chunk:'INSERT INTO scheduler_draft_chunks(draft_id,id,seq,bytes) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM scheduler_draft_media WHERE draft_id=? AND id=? AND fingerprint=?) ON CONFLICT(draft_id,id,seq) DO NOTHING',
  bytes:'SELECT bytes FROM scheduler_draft_chunks WHERE draft_id=? AND id=? ORDER BY seq',
};
const bytesOf=s=>new TextEncoder().encode(s);
async function digest(bytes){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('')}
function fail(status,code){throw Object.assign(Error(code),{status,code})}
async function bounded(request,limit){
  if(Number(request.headers.get('content-length'))>limit)fail(413,'too_large');
  if(!request.body)return new Uint8Array(0);
  const reader=request.body.getReader(), parts=[];let size=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit){await reader.cancel();fail(413,'too_large')}parts.push(value);}}
  finally{reader.releaseLock()}
  const out=new Uint8Array(size);let offset=0;for(const p of parts){out.set(p,offset);offset+=p.length}return out;
}
function validated(p){
  if(!p||typeof p.caption!=='string'||[...p.caption].length>2200||!Array.isArray(p.channels)||p.channels.length<1||p.channels.length>2||new Set(p.channels).size!==p.channels.length||p.channels.some(c=>!['Instagram','Threads'].includes(c))||typeof p.date!=='string'||!/^([0-9]{4}-[0-9]{2}-[0-9]{2})?$/.test(p.date)||typeof p.time!=='string'||!/^(?:([01][0-9]|2[0-3]):[0-5][0-9])?$/.test(p.time)||!Array.isArray(p.mediaIds)||p.mediaIds.length>10||new Set(p.mediaIds).size!==p.mediaIds.length||p.mediaIds.some(id=>typeof id!=='string'||!ids.test(id)))fail(400,'invalid_draft');
  return {caption:p.caption,channels:p.channels,date:p.date,time:p.time,mediaIds:p.mediaIds};
}
function mediaSignature(bytes,mime){
  const has=(a,i=0)=>a.every((v,j)=>bytes[i+j]===v);
  return mime==='image/png'?has([137,80,78,71,13,10,26,10]):mime==='image/jpeg'?has([255,216,255]):(mime==='video/mp4'||mime==='video/quicktime')&&bytes.length>=16&&has([102,116,121,112],4);
}
export async function checkIdentity(request,env,fetcher=fetch){
  let allowed;try{allowed=JSON.parse(env.YMS_DRAFT_ALLOWED_EMAILS)}catch{fail(503,'drafts_not_configured')}
  if(!Array.isArray(allowed)||allowed.length!==3||new Set(allowed).size!==3||allowed.some(e=>typeof e!=='string'||e!==e.toLowerCase().trim()||!e.includes('@'))||typeof env.YMS_GOOGLE_CLIENT_ID!=='string'||!env.YMS_GOOGLE_CLIENT_ID.endsWith('.apps.googleusercontent.com'))fail(503,'drafts_not_configured');
  const token=request.headers.get('Authorization')?.match(/^Bearer ([^\s]{20,4096})$/i)?.[1];
  if(!token)fail(401,'authentication_required');
  const opts={cache:'no-store',signal:AbortSignal.timeout(5000),redirect:'manual'};
  const [a,b]=await Promise.all([fetcher('https://oauth2.googleapis.com/tokeninfo?access_token='+encodeURIComponent(token),opts),fetcher('https://openidconnect.googleapis.com/v1/userinfo',{...opts,headers:{Authorization:'Bearer '+token}})]);
  if(!a.ok||!b.ok)fail(401,'authentication_required');
  const [meta,profile]=await Promise.all([a.json(),b.json()]);
  const audience=meta.aud??meta.audience, expires=Number(meta.expires_in);
  if(audience!==env.YMS_GOOGLE_CLIENT_ID||!Number.isFinite(expires)||expires<=0||typeof profile.sub!=='string'||!profile.sub||profile.email_verified!==true||!allowed.includes(profile.email?.toLowerCase())||(typeof meta.sub==='string'&&meta.sub!==profile.sub))fail(403,'account_not_authorized');
  return {sub:profile.sub};
}
export function handler({fetcher=fetch,now=Date.now}={}){
  return async function(request,env){
    let origin;
    const response=(body,status=200,headers={})=>new Response(body,{status,headers:{...jsonHeaders,...(origin?{'Access-Control-Allow-Origin':origin}:{}),...headers}});
    const json=(value,status=200)=>response(JSON.stringify(value),status,{'Content-Type':'application/json'});
    try{
      const pathname=new URL(request.url).pathname;
      const health=pathname==='/team-drafts/health';
      const draftsEnabled=env.YMS_DRAFTS_ENABLED==='1';
      if((!draftsEnabled&&!(health&&env.YMS_DRAFTS_HEALTH_ENABLED==='1'))||!env.YMS_DRAFTS||!env.YMS_DRAFT_ORIGIN?.startsWith('https://'))fail(503,'drafts_not_configured');
      const supplied=request.headers.get('Origin');
      if(supplied!==env.YMS_DRAFT_ORIGIN)fail(403,'origin_not_authorized');
      origin=supplied;
      if(request.method==='OPTIONS')return response(null,204,{'Access-Control-Allow-Methods':'GET,PUT,DELETE,OPTIONS','Access-Control-Allow-Headers':'Authorization,Content-Type,Idempotency-Key,If-Match,X-Replace-Media-Id'});
      const {sub}=await checkIdentity(request,env,fetcher);
      const db=env.YMS_DRAFTS,p=(sql,...vals)=>db.prepare(sql).bind(...vals);
      if(health){
        if(request.method!=='GET')fail(405,'unsupported_method');
        const check=await p(SQL.health).first();
        if(check?.ready!==1)fail(503,'draft_schema_missing');
        return json({ready:true,draftsEnabled,cleanupEnabled:draftsEnabled&&env.YMS_DRAFTS_CLEANUP_ENABLED==='1'});
      }
      const parts=pathname.split('/').filter(Boolean);
      if(parts[0]!=='team-drafts'||parts.length>4||(parts[1]&&!ids.test(parts[1])))fail(404,'not_found');
      const [,id,kind,mediaId]=parts;
      if(!id&&request.method==='GET')return json((await p(SQL.list).all()).results);
      if(kind==='media'&&ids.test(mediaId??'')){
        const asset=await p(SQL.asset,id,mediaId).first();
        if(request.method==='GET'){
          if(!asset)fail(404,'not_found');
          const rows=(await p(SQL.bytes,id,mediaId).all()).results;
          const chunks=rows.map(c=>new Uint8Array(c.bytes));
          if(chunks.reduce((sum,c)=>sum+c.length,0)!==asset.bytes)fail(503,'media_unavailable');
          return response(new Blob(chunks),200,{'Content-Type':asset.mime,'Content-Disposition':'attachment','Content-Length':String(asset.bytes)});
        }
        const replace=request.headers.get('X-Replace-Media-Id');
        const tagged=request.headers.get('If-Match')?.match(/^"(0|[1-9][0-9]{0,14})"$/)?.[1];
        const expected=tagged===undefined?null:Number(tagged);
        const release=old=>p(SQL.release,id,old,id,expected,id,old);
        if(request.method==='DELETE'){
          if(expected===null)fail(400,'expected_revision_required');
          const current=await p(SQL.one,id).first();if((current?.revision??0)!==expected)fail(409,'revision_conflict');
          const checked=await db.batch([release(mediaId),p(SQL.one,id),p(SQL.asset,id,mediaId)]);
          if((checked[1].results[0]?.revision??0)!==expected)fail(409,'revision_conflict');
          if(checked[2].results.length)fail(409,'draft_media_in_use');
          return response(null,204);
        }
        if(request.method!=='PUT')fail(405,'unsupported_method');
        if(replace!==null&&(!ids.test(replace)||replace===mediaId||expected===null))fail(400,'invalid_replacement');
        const mime=request.headers.get('Content-Type');
        if(!mimeTypes.has(mime))fail(415,'unsupported_media');
        const bytes=await bounded(request,MAX);
        if(!mediaSignature(bytes,mime))fail(415,'invalid_media');
        const hash=await digest(bytes);
        if(asset)return asset.mime===mime&&asset.fingerprint===hash?json({id:mediaId}):json({code:'media_id_conflict'},409);
        const values=[id,mediaId,mime,bytes.length,hash,now(),sub];
        const statements=replace===null?[p(SQL.createAsset,...values)]:[
          p(SQL.releaseForReplacement,id,replace,id,expected,id,replace,id,mediaId),
          p(SQL.replaceAsset,...values,id,expected,id,replace)
        ];
        for(let i=0;i<bytes.length;i+=CHUNK)statements.push(p(SQL.chunk,id,mediaId,i/CHUNK,bytes.slice(i,i+CHUNK).buffer,id,mediaId,hash));
        await db.batch(statements);
        const persisted=await p(SQL.asset,id,mediaId).first();
        if(!persisted&&replace!==null)fail(409,'revision_conflict_or_media_in_use');
        if(persisted?.fingerprint!==hash||persisted?.mime!==mime)fail(409,'media_id_conflict');
        return json({id:mediaId},201);
      }
      if(kind||!id)fail(404,'not_found');
      const project=row=>({id:row.id,revision:row.revision,...JSON.parse(row.payload),updatedBy:row.updated_by,updatedAt:row.updated_at});
      if(request.method==='GET'){
        const row=await p(SQL.one,id).first();if(!row)fail(404,'not_found');return json(project(row));
      }
      if(request.method!=='PUT')fail(405,'unsupported_method');
      if(request.headers.get('Content-Type')!=='application/json')fail(415,'unsupported_payload');
      let input;try{input=JSON.parse(new TextDecoder().decode(await bounded(request,32768)))}catch(error){if(error?.status)throw error;fail(400,'invalid_payload')}
      const rev=input?.expectedRevision, operation=request.headers.get('Idempotency-Key');
      if(!Number.isSafeInteger(rev)||rev<0||!ids.test(operation??''))fail(400,'invalid_revision_or_operation');
      if(rev===0&&input.source!=='new-team-draft')fail(400,'new_team_draft_required');
      const payload=JSON.stringify(validated(input)), hash=await digest(bytesOf(JSON.stringify([sub,rev,payload])));
      const prior=await p(SQL.operation,id,operation).first();
      if(prior){if(prior.fingerprint!==hash)fail(409,'operation_conflict');return json(project(prior));}
      try{
        if(rev===0)await p(SQL.insert,id,payload,sub,sub,now(),operation,hash).run();
        else await p(SQL.update,payload,sub,now(),operation,hash,id,rev,operation).run();
      }catch(error){
        if(!(await p(SQL.operation,id,operation).first()))throw error;
      }
      const saved=await p(SQL.operation,id,operation).first();
      if(saved?.operation!==operation)fail(409,'revision_conflict');
      if(saved.fingerprint!==hash)fail(409,'operation_conflict');
      return json(project(saved),rev===0?201:200);
    }catch(error){
      const message=String(error?.message??'');
      const known=message.includes('draft_media_budget')?'draft_media_budget':message.includes('draft_media_unavailable')?'draft_media_unavailable':message.includes('draft_team_quota')?'draft_team_quota':message.includes('draft_media_in_use')?'draft_media_in_use':null;
      return json({code:error?.code??known??'draft_store_unavailable'},error?.status??(known?409:503));
    }
  };
}

export async function cleanupTeamDrafts(env,now=Date.now){
  if(env.YMS_DRAFTS_ENABLED!=='1'||env.YMS_DRAFTS_CLEANUP_ENABLED!=='1'||!env.YMS_DRAFTS)return;
  const time=now(),db=env.YMS_DRAFTS;
  // Indexed and bounded; both predicates run atomically with the delete mutations.
  await db.batch([db.prepare(SQL.trimOrphans).bind(time-DAY),db.prepare(SQL.trimOperations).bind(time-7*DAY)]);
}
