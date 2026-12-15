const LIMIT=12*1024*1024;
const PLATFORM=['instagram','threads'];
const ID=/^[-\w]{10,80}$/;
const MEDIA_ID=/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function stop(message){throw Error(message);}
async function toJpeg(file,signal){
 if(signal.aborted)throw signal.reason;
 const bitmap=await createImageBitmap(file,{imageOrientation:'from-image'});
 try{
  if(signal.aborted)throw signal.reason;
  if(bitmap.width*bitmap.height>25000000)stop('圖片解析度太高，請先縮小後再試。');
  const canvas=document.createElement('canvas');
  canvas.width=bitmap.width;canvas.height=bitmap.height;
  const ctx=canvas.getContext('2d',{alpha:false});
  ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0);
  return await new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error('無法轉換 JPG。')),'image/jpeg',.94));
 }finally{bitmap.close();}
}
async function inspectMP4(file){
 const b=new Uint8Array(await file.slice(0,256).arrayBuffer());
 const four=i=>String.fromCharCode(...b.slice(i,i+4));
 if(b.length<16||four(4)!=='ftyp'||four(8)==='qt  ')return false;
 const head=new DataView(b.buffer).getUint32(0);
 if(head<16||head>file.size||head%4)return false;
 const brands=[four(8)];
 for(let i=16;i+4<=Math.min(head,b.length);i+=4)brands.push(four(i));
 return brands.some(x=>/^(?:isom|iso[2-9]|mp4[12]|avc1|M4[VP] |dash|MSNV)$/.test(x));
}
function matches(d,s){
 return d?.at===s.at&&d?.caption===s.caption&&d?.networks?.length===s.networks.length&&d.networks.every((n,i)=>n===s.networks[i])&&
  d?.files?.length===s.files.length&&d.files.every((f,i)=>f===s.files[i]);
}
function inspectDraft(d,now){
 if(!Array.isArray(d?.files)||d.files.length>10)stop('照片與影片合計最多 10 個。');
 const n=d.networks;
 if(!Array.isArray(n)||!n.length||n.some(x=>!PLATFORM.includes(x))||n.length!==new Set(n).size)stop('請選擇要發布的平台。');
 if(!Number.isSafeInteger(d.at)||d.at<=now||d.at-now>30*86400000)stop('請選擇 30 天內的未來排程時間。');
 if(n.includes('instagram')&&!d.files.length)stop('Instagram 貼文需要照片或影片。');
 if(typeof d.caption!=='string'||Array.from(d.caption).length>(n.includes('threads')?500:2200)||!d.files.length&&!d.caption.trim())stop('請確認文案內容與平台字數限制。');
 if(d.files.some(f=>!(f instanceof Blob)||f.size===0))stop('有素材無法讀取。');
 if(d.files.some(f=>f.type==='video/quicktime'||/\.mov$/i.test(f.name||'')))stop('直連不支援 MOV，請先轉成 MP4；未移除任何素材。');
 if(d.files.some(f=>!['image/jpeg','image/png','video/mp4'].includes(f.type)))stop('請使用 JPG、PNG 或 MP4。');
 if(d.files.reduce((sum,f)=>sum+f.size,0)>LIMIT)stop('照片與影片合計不得超過 12 MiB。');
 return {...d,networks:[...n],files:[...d.files]};
}
function readJob(job,s,id){
 if(job?.id!==id||Date.parse(job.scheduledAt)!==s.at||!Array.isArray(job.networks)||job.networks.length!==s.networks.length||job.networks.some((n,i)=>n!==s.networks[i]))return null;
 const states={};
 for(const net of s.networks){
  const state=job.platforms?.[net],phase=state?.phase;
  if(typeof phase!=='string'||!/^[a-z_]{2,30}$/.test(phase))return null;
  states[net]={phase:phase==='published'&&!/^\d+$/.test(state.postId||'')?'needs_review':phase,postId:phase==='published'&&/^\d+$/.test(state.postId||'')?state.postId:null};
 }
 const values=Object.values(states);
 const status=values.every(x=>x.phase==='published')?'published':values.some(x=>x.phase==='needs_review'||x.phase==='rejected'||x.phase==='published')?'needs_review':'queued';
 return {status,id,scheduledAt:job.scheduledAt,platforms:states};
}
export function createDirectPostAdapter({stagingEnabled=false,workerOrigin,getGoogleSession,getDraft,fetchImpl=fetch,now=Date.now,uuid=()=>crypto.randomUUID(),convertImage=toJpeg,report=()=>{}}){
 let active=null,last=null,receiptContext=null;
 const cancel=()=>active?.abort();
 function needSession(){
  const s=getGoogleSession();
  if(!s?.token||!(s.expiresAt>now()))stop('Google 授權已到期。');
  return s;
 }
 function configure(){
  if(stagingEnabled!==true)stop('直連排程尚未開放。');
  const u=new URL(workerOrigin);
  if(u.protocol!=='https:'||u.origin!==workerOrigin||!u.hostname.endsWith('.workers.dev'))stop('直連設定無效。');
 }
 async function readReceipt(){
  if(!last||!receiptContext||active)return {status:active?'busy':'unavailable'};
  const {id,epoch,draft}=receiptContext;
  let session;try{configure();session=needSession();}catch{return {status:'unavailable'};}
  const ctrl=active=new AbortController();
  const current=()=>{const x=getGoogleSession();return !ctrl.signal.aborted&&x?.epoch===epoch&&x?.token===session.token&&x.expiresAt>now()&&matches(getDraft(),draft);};
  try{
   if(!current())return {status:'unavailable'};
   const r=await fetchImpl(workerOrigin+'/jobs/'+encodeURIComponent(id),{headers:{Authorization:'Bearer '+session.token},credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.any([ctrl.signal,AbortSignal.timeout(6000)])});
   if(!r.ok||!current())return {status:'unavailable'};
   const next=readJob(await r.json(),draft,id);
   if(!next||!current())return {status:'unavailable'};
   return last=next;
  }catch{return {status:'unavailable'};}
  finally{if(active===ctrl)active=null;}
 }
 return {cancel,readReceipt,async submit(event){
  // Must be wired to the user-triggered submit event from an explicitly selected direct route.
  if(event?.isTrusted!==true||event.type!=='submit')return {status:'blocked'};
  if(active)return {status:'busy'};
  if(last)return {status:'already_attempted'}; // A second click never repackages or resends an attempted job.
  let s,session;
  try{configure();session=needSession();s=inspectDraft(getDraft(),now());}catch(e){return {status:'blocked',message:e.message};}
  const abort=active=new AbortController();
  let id='',attempted=false;
  const current=()=>{
   const latest=getGoogleSession();
   return !abort.signal.aborted&&latest?.token===session.token&&latest.epoch===session.epoch&&latest.expiresAt>now()&&matches(getDraft(),s);
  };
  const api=async(path,opts={},ms=15000)=>{
   if(!current())stop('已停止，草稿或登入帳號有變更。');
   const r=await fetchImpl(workerOrigin+path,{...opts,headers:{...opts.headers,Authorization:'Bearer '+session.token},credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',cache:'no-store',signal:AbortSignal.any([abort.signal,AbortSignal.timeout(ms)])});
   if(!current())stop('已停止，草稿或登入帳號有變更。');
   const body=await r.json();
   if(!current())stop('已停止，草稿或登入帳號有變更。');
   return {r,body};
  };
  try{
   const ready=await api('/status');
   if(!ready.r.ok||ready.body.configured!==true||s.networks.some(n=>ready.body[n]!==true))stop('選擇的平台尚未開通直連或需要重新授權，尚未送出。');
   report('preparing');
   const blobs=[];
   for(const f of s.files){
    if(!current())stop('已停止，草稿或登入帳號有變更。');
    if(f.type==='video/mp4'&&!await inspectMP4(f))stop('影片不是支援的 MP4 容器，請轉檔後再試。');
    if(f.type==='image/jpeg'){
      const a=new Uint8Array(await f.slice(0,3).arrayBuffer());
      if(a[0]!==255||a[1]!==216||a[2]!==255)stop('有 JPG 格式不正確，尚未送出。');
    }
    const next=f.type==='image/png'?await convertImage(f,abort.signal):f;
    if(!(next instanceof Blob)||next.size===0||next.type!==(f.type==='video/mp4'?'video/mp4':'image/jpeg'))stop('素材準備失敗，尚未送出。');
    blobs.push(next);
   }
   if(blobs.reduce((sum,f)=>sum+f.size,0)>LIMIT)stop('轉檔後素材合計超過 12 MiB，尚未送出。');
   const media=[];
   for(const b of blobs){
    const result=await api('/assets',{method:'POST',body:b,headers:{'Content-Type':b.type}},60000);
    const a=result.body;
    if(result.r.status!==201||!MEDIA_ID.test(a.assetId||'')||a.mime!==b.type||a.bytes!==b.size||media.some(x=>x.assetId===a.assetId))stop('素材上傳未確認，尚未送出排程。');
    media.push({assetId:a.assetId});
   }
   if(!current())stop('已停止，草稿或登入帳號有變更。');
   id=uuid();
   if(!ID.test(id))stop('無法建立排程編號。');
   report('submitting');
   if(!current())stop('已停止，草稿或登入帳號有變更。');
   const body=JSON.stringify({id,at:s.at,networks:s.networks,caption:Object.fromEntries(s.networks.map(n=>[n,s.caption])),media});
   attempted=true;
   receiptContext={id,epoch:session.epoch,draft:s};
   const response=await api('/jobs',{method:'POST',body,headers:{'Content-Type':'application/json'}});
   // Only the 202 contract is normal acknowledgement; it does not prove publication.
   const receipt=response.r.status===202&&response.body.status==='queued'&&readJob(response.body.job,s,id);
   if(receipt)return last=receipt;
   if([400,403,413].includes(response.r.status)&&typeof response.body.error==='string')return last={status:'rejected',id,message:'直連未接受這筆排程，請檢查設定或素材。'};
   throw Error('result_unconfirmed');
  }catch(e){
   if(!attempted)return {status:'blocked',message:abort.signal.aborted?'已停止，尚未送出排程。':e.message};
   if(current())try{
    const follow=await api('/jobs/'+encodeURIComponent(id),{},6000);
    const receipt=follow.r.ok&&readJob(follow.body,s,id);
    if(receipt)return last=receipt;
   }catch{}
   return last={status:'unknown',id,message:'排程未確認，請核對這筆編號。未重新送出。'};
  }finally{if(active===abort)active=null;}
 }};
}
