export const MAX_MEDIA=12*1024*1024;
const CHUNK=768*1024;
const ASSET_ID=/^[a-f0-9-]{36}$/;
const TYPES=new Set(['image/jpeg','video/mp4']);
const te=new TextEncoder();
const hex=(v)=>Array.from(new Uint8Array(v),b=>b.toString(16).padStart(2,'0')).join('');
async function mediaKey(env){
 if(typeof env.YMS_MEDIA_SIGNING_KEY!=='string'||env.YMS_MEDIA_SIGNING_KEY.length<40)throw Error('asset_service_unavailable');
 return crypto.subtle.importKey('raw',te.encode(env.YMS_MEDIA_SIGNING_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
function hmacPayload(id,expiry){return te.encode('yms-asset:v1:'+id+':'+expiry);}
function validMagic(type,data){
 return type==='image/jpeg'?data[0]===0xff&&data[1]===0xd8&&data[2]===0xff:
  type==='video/mp4'&&data.length>=12&&String.fromCharCode(...data.slice(4,8))==='ftyp';
}
function failure(code,status=400){return Response.json({error:code},{status,headers:{'Cache-Control':'no-store'}});}
export async function readCapped(body,limit){
 if(!body)return new Uint8Array(0);
 const reader=body.getReader(),pieces=[];
 let len=0;
 try{
  for(let r=await reader.read();!r.done;r=await reader.read()){
   len+=r.value.byteLength;if(len>limit){await reader.cancel();throw Error('body_too_large');}pieces.push(r.value);
  }
 }finally{reader.releaseLock();}
 const data=new Uint8Array(len);let at=0;
 for(const piece of pieces){data.set(piece,at);at+=piece.length;}
 return data;
}
export async function uploadAsset(request,env,actor){
 if(!env.YMS_QUEUE||env.DIRECT_POSTS_ENABLED!=='true')return failure('direct_not_enabled',503);
 await mediaKey(env);
 const type=request.headers.get('content-type')||'';
 if(!TYPES.has(type))return failure('invalid_media_type');
 // Reject oversized uploads before allocating data when Content-Length is available.
 if(Number(request.headers.get('content-length')||0)>MAX_MEDIA)return failure('body_too_large',413);
 let bytes;try{bytes=await readCapped(request.body,MAX_MEDIA);}catch{return failure('body_too_large',413);}
 if(!validMagic(type,bytes))return failure('invalid_media_signature');
 const n=Date.now(),db=env.YMS_QUEUE;
 const usage=await db.prepare('SELECT coalesce(sum(bytes),0) AS bytes FROM draft_assets WHERE actor=? AND expires_ms>?').bind(actor,n).first();
 if(usage.bytes+bytes.byteLength>120*1024*1024)return failure('draft_capacity_exceeded',429);
 const id=crypto.randomUUID(),statements=[
  db.prepare('INSERT INTO draft_assets VALUES(?,?,?,?,?,?)').bind(id,actor,type,bytes.byteLength,n,n+2*60*60000)
 ];
 for(let i=0;i<bytes.byteLength;i+=CHUNK)statements.push(db.prepare('INSERT INTO draft_asset_chunks VALUES(?,?,?)').bind(id,i/CHUNK,bytes.slice(i,i+CHUNK).buffer));
 await db.batch(statements);
 return Response.json({assetId:id,kind:type==='image/jpeg'?'image':'video',mime:type,bytes:bytes.length},{status:201,headers:{'Cache-Control':'no-store'}});
}
export async function prepareAssets(env,owner,items,at){
 if(!Array.isArray(items)||items.length>10||items.some(x=>typeof x?.assetId!=='string'||!ASSET_ID.test(x.assetId)))throw Error('無法確認素材。');
 if(!items.length)return {media:[],extend:[]};
 if(new Set(items.map(x=>x.assetId)).size!==items.length)throw Error('同一份素材不能重複加入。');
 const key=await mediaKey(env),now=Date.now(),expires=at+24*60*60000,expiry=Math.floor(expires/1000),db=env.YMS_QUEUE;
 const dbRows=await db.batch(items.map(({assetId})=>db.prepare('SELECT id, content_type, bytes FROM draft_assets WHERE id=? AND actor=? AND expires_ms>?').bind(assetId,owner,now)));
 if(dbRows.some(batch=>batch.results.length!==1))throw Error('有素材逾期或不屬於目前帳號。');
 const rows=dbRows.map(b=>b.results[0]);
 if(rows.reduce((n,x)=>n+x.bytes,0)>MAX_MEDIA)throw Error('素材合計超過 12 MB。');
 const media=await Promise.all(rows.map(async r=>{
  const sig=hex(await crypto.subtle.sign('HMAC',key,hmacPayload(r.id,expiry)));
  return {kind:r.content_type==='image/jpeg'?'image':'video',mime:r.content_type,url:'https://'+env.YMS_ASSET_HOST+'/media/'+r.id+'?expires='+expiry+'&sig='+sig};
 }));
 return {media,extend:rows.map(r=>db.prepare('UPDATE draft_assets SET expires_ms=max(expires_ms,?) WHERE id=? AND actor=?').bind(expires,r.id,owner))};
}
export function readRange(header,size){
 if(!header)return {start:0,end:size-1,partial:false};
 const m=header.match(/^bytes=(\d*)-(\d*)$/);
 if(!m||!m[1]&&!m[2])return null;
 const start=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]));
 const end=m[1]&&m[2]?Math.min(size-1,Number(m[2])):size-1;
 return Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&start<=end&&start<size?{start,end,partial:true}:null;
}
export async function viewAsset(request,env,url,id){
 if(!['GET','HEAD'].includes(request.method)||!env.YMS_QUEUE||!ASSET_ID.test(id)||url.hostname!==env.YMS_ASSET_HOST)return failure('not_found',404);
 const sig=url.searchParams.get('sig')||'',expires=url.searchParams.get('expires')||'';
 if(!/^[a-f0-9]{64}$/.test(sig)||!/^\d{10}$/.test(expires)||Number(expires)*1000<=Date.now())return failure('not_found',404);
 let verified=false;
 try {
  const key=await mediaKey(env);
  verified=await crypto.subtle.verify('HMAC',key,Uint8Array.from(sig.match(/../g),x=>parseInt(x,16)),hmacPayload(id,expires));
 }catch{}
 if(!verified)return failure('not_found',404);
 const db=env.YMS_QUEUE,asset=await db.prepare('SELECT content_type,bytes FROM draft_assets WHERE id=? AND expires_ms>?').bind(id,Date.now()).first();
 if(!asset)return failure('not_found',404);
 const r=readRange(request.headers.get('range'),asset.bytes);
 if(!r)return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+asset.bytes,'Cache-Control':'no-store'}});
 const headers={'Content-Type':asset.content_type,'Content-Length':String(r.end-r.start+1),'Accept-Ranges':'bytes','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex'};
 if(r.partial)headers['Content-Range']='bytes '+r.start+'-'+r.end+'/'+asset.bytes;
 if(request.method==='HEAD')return new Response(null,{status:r.partial?206:200,headers});
 let cursor=r.start;
 const stream=new ReadableStream({async pull(out){
  try {
   if(cursor>r.end){out.close();return;}
   const i=Math.floor(cursor/CHUNK);
   const row=await db.prepare('SELECT data FROM draft_asset_chunks WHERE asset_id=? AND chunk_index=?').bind(id,i).first();
   const data=new Uint8Array(row?.data||0);
   const offset=cursor%CHUNK,take=Math.min(data.length-offset,r.end-cursor+1);
   if(take<1)throw Error('asset_unavailable');
   out.enqueue(data.subarray(offset,offset+take));cursor+=take;
  }catch(e){out.error(e);}
 }});
 return new Response(stream,{status:r.partial?206:200,headers});
}
