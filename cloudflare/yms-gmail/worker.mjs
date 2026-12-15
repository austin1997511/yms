// Staging module. No mailbox credentials are stored here.
const gmailBase = 'https://gmail.googleapis.com/gmail/v1/users/me/';
const modifyScope = 'https://www.googleapis.com/auth/gmail.modify';
const meta = ['From','To','Reply-To','Subject','Message-ID','References'];
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const authToken = /^Bearer ([A-Za-z0-9._~-]{16,2048})$/;
class Problem extends Error {
  constructor(status, code) { super(code); this.status=status; this.code=code; }
}
const statusError=(status,code)=>new Problem(status,code);
function header(message,name) {
  const values=(message.payload?.headers||[]).filter(h=>h.name?.toLowerCase()===name.toLowerCase());
  if(!values.length)return '';
  if(values.length!==1)return '\n';
  return String(values[0].value||'');
}
function address(value){
  if(typeof value!=='string'||/[\x00-\x1f\x7f]/.test(value))return '';
  let match=value.trim().match(/^(?:[^<>,;]*<([A-Za-z0-9.!#$%&'*+\/=?^_\x60{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)>|([A-Za-z0-9.!#$%&'*+\/=?^_\x60{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+))$/);
  const mailbox=match?.[1]||match?.[2]||'';
  return mailbox.length<=254?mailbox:'';
}
function messageId(value) {
  const v=String(value).trim();
  return /^<[A-Za-z0-9.!#$%&'*+\/=?^_\x60{|}~-]+@[A-Za-z0-9.:[\]-]+>$/.test(v)&&v.length<300?v:'';
}
function bytes64(bytes) {
  let out='';
  for(let i=0;i<bytes.length;i+=2048)out+=String.fromCharCode(...bytes.subarray(i,i+2048));
  return btoa(out);
}
const encode = value => bytes64(new TextEncoder().encode(value));
const url64 = value => encode(value).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/g,'');
function decode(data) {
  if(typeof data!=='string'||data.length>512000)return '';
  try{return new TextDecoder().decode(Uint8Array.from(atob(data.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0)))}catch{return ''}
}
function bodyText(part) {
  if(!part||part.filename)return '';
  if(part.mimeType==='text/plain')return decode(part.body?.data);
  // Prefer the local text representation; never fetch remote HTML/assets.
  if(part.mimeType==='multipart/alternative'){
    for(const next of part.parts||[]){const found=bodyText(next);if(found)return found}
    return '';
  }
  if(!part.mimeType?.startsWith('multipart/'))return '';
  return (part.parts||[]).map(bodyText).filter(Boolean).join('\n\n').slice(0,300000);
}
const headerSafe = value => String(value||'').replace(/[\x00-\x1f\x7f]/g,' ').slice(0,500);
function ordered(thread) {
  return [...(thread.messages||[])].sort((a,b)=>Number(a.internalDate)-Number(b.internalDate));
}
function receiveAddress(message,owner){
  const from=address(header(message,'From'));
  if(!from||from.toLowerCase()===owner)return '';
  const declared=header(message,'Reply-To');
  const chosen=declared?address(declared):from;
  return chosen&&chosen.toLowerCase()!==owner?chosen:'';
}
function getLatestIncoming(messages, owner){
  return [...messages].reverse().find(message=>receiveAddress(message,owner)&&messageId(header(message,'Message-ID')));
}
function encodeSubject(value) {
  // Break encoded words at UTF-8 character boundaries to keep RFC message headers line-safe.
  if(/^[\x20-\x7e]{1,60}$/.test(value))return value;
  let working='',words=[];
  for(const c of value){
    if(new TextEncoder().encode(working+c).length>36){
      words.push('=?UTF-8?B?'+encode(working)+'?='); working='';
    }
    working+=c;
  }
  if(working)words.push('=?UTF-8?B?'+encode(working)+'?=');
  return words.join('\r\n ');
}
async function sendLocal(rawRoute, request, env, fetchUrl) {
  if(!env.GMAIL_ORIGIN||!env.GMAIL_CLIENT_ID||!env.GMAIL_OWNER_EMAIL||!env.GMAIL_OWNER_SUB||
      env.GMAIL_OWNER_EMAIL.toLowerCase()!=='yeemianselect@gmail.com')throw statusError(503,'not_configured');
  if(request.headers.get('Origin')!==env.GMAIL_ORIGIN)throw statusError(403,'origin');
  if(rawRoute!=='/v1/mail'||request.method!=='POST')throw statusError(404,'not_found');
  const token=request.headers.get('Authorization')?.match(authToken)?.[1];
  if(!token)throw statusError(401,'login');
  // Validate token audience and approved scope before any Gmail request.
  const tokenInfo = new URL('https://oauth2.googleapis.com/tokeninfo');
  tokenInfo.searchParams.set('access_token',token);
  const inspect = await fetchUrl(tokenInfo,{cache:'no-store',redirect:'error'});
  if(!inspect.ok)throw statusError(401,'login');
  const claims=await inspect.json();
  const scopes=String(claims.scope||'').split(/\s+/);
  if((claims.aud||claims.audience||claims.issued_to)!==env.GMAIL_CLIENT_ID||!scopes.includes(modifyScope)||
      !Number.isFinite(Number(claims.expires_in))||Number(claims.expires_in)<1)
    throw statusError(403,'consent');
  const identity=await fetchUrl('https://openidconnect.googleapis.com/v1/userinfo',{
    headers:{Authorization:'Bearer '+token},cache:'no-store',redirect:'error'
  });
  if(!identity.ok)throw statusError(401,'login');
  const account=await identity.json(),owner=env.GMAIL_OWNER_EMAIL.toLowerCase();
  if(account.email_verified!==true||account.email?.toLowerCase()!==owner||
      account.sub!==env.GMAIL_OWNER_SUB)throw statusError(403,'brand_only');
  if(claims.sub&&claims.sub!==account.sub)throw statusError(403,'brand_only');
  const length=Number(request.headers.get('Content-Length')||0);
  if(length>32000)throw statusError(413,'too_large');
  if(!request.headers.get('Content-Type')?.startsWith('application/json'))throw statusError(415,'json_only');
  const reader=request.body?.getReader();
  if(!reader)throw statusError(400,'invalid');
  const decoder=new TextDecoder();
  let total=0,raw='';
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      total+=value.byteLength;
      if(total>32000){await reader.cancel();throw statusError(413,'too_large')}
      raw+=decoder.decode(value,{stream:true});
    }
    raw+=decoder.decode();
  }finally{reader.releaseLock()}
  let input;
  try{input=JSON.parse(raw)}catch{throw statusError(400,'invalid')}
  const action=input?.action;
  if(!['list','open','read','unread','trash','reply'].includes(action))throw statusError(400,'invalid');
  const thread=input.thread;
  if(action!=='list'&&(typeof thread!=='string'||!idPattern.test(thread)))throw statusError(400,'invalid');
  const mutating=!['list','open'].includes(action);
  if(mutating&&input.confirm!==true)throw statusError(400,'confirmation_required');
  async function gmail(path,body) {
    const response=await fetchUrl(gmailBase+path,{
      method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,
        ...(body===undefined?{}:{'Content-Type':'application/json'})},
      ...(body===undefined?{}:{body:JSON.stringify(body)}),cache:'no-store',redirect:'error'
    });
    if(!response.ok)throw statusError(response.status===401?401:response.status===429?429:response.status===404?404:502,
        response.status===401?'login':response.status===429?'retry_later':response.status===404?'not_found':'provider_error');
    return response.json();
  }
  function threadMetadata(id){
    const params=new URLSearchParams({format:'metadata'});
    for(const headerName of meta)params.append('metadataHeaders',headerName);
    return gmail('threads/'+id+'?'+params);
  }
  if(action==='list'){
    const params=new URLSearchParams({maxResults:'12'});
    params.append('labelIds','INBOX');
    if(input.unread===true)params.append('labelIds','UNREAD');
    if(typeof input.pageToken==='string'&&input.pageToken.length>0&&input.pageToken.length<=512)params.set('pageToken',input.pageToken);
    const page=await gmail('threads?'+params);
    const ids=(page.threads||[]).slice(0,12);
    const threads=[];
    for(let i=0;i<ids.length;i+=4){
      const next=await Promise.all(ids.slice(i,i+4).map(async record=>{
        if(!idPattern.test(record.id))return null;
        try {
          const messages=ordered(await threadMetadata(record.id)),latest=messages.at(-1);
          if(!latest)return null;
          return {id:record.id,from:headerSafe(header(latest,'From')),subject:headerSafe(header(latest,'Subject')),
            snippet:headerSafe(latest.snippet||record.snippet),date:Number(latest.internalDate)||0,
            unread:messages.some(m=>m.labelIds?.includes('UNREAD'))};
        }catch(error){if(error.status===404)return null;throw error}
      }));
      threads.push(...next.filter(Boolean));
    }
    return {threads,next:page.nextPageToken||''};
  }
  if(action==='open'){
    const data=await gmail('threads/'+thread+'?format=full'),messages=ordered(data);
    const incoming=getLatestIncoming(messages,owner);
    return {id:thread,unread:messages.some(m=>m.labelIds?.includes('UNREAD')),
      reply:incoming?{message:incoming.id,to:receiveAddress(incoming,owner)}:null,
      messages:messages.slice(-40).map(m=>({id:m.id,from:headerSafe(header(m,'From')),
        subject:headerSafe(header(m,'Subject')),date:Number(m.internalDate)||0,
        text:bodyText(m.payload),attachment:(m.payload?.parts||[]).some(p=>p.filename||p.body?.attachmentId)}))};
  }
  if(action==='read'||action==='unread'){
    await gmail('threads/'+thread+'/modify',action==='read'?{removeLabelIds:['UNREAD']}:{addLabelIds:['UNREAD']});
    return {ok:true};
  }
  if(action==='trash'){
    await gmail('threads/'+thread+'/trash',{});
    return {ok:true};
  }
  const text=typeof input.text==='string'?input.text:'';
  if(!text.trim()||new TextEncoder().encode(text).length>24000)throw statusError(400,'invalid_reply');
  const messages=ordered(await threadMetadata(thread));
  const target=getLatestIncoming(messages,owner);
  if(!target||target.id!==input.message)throw statusError(409,'thread_changed');
  const to=receiveAddress(target,owner),id=messageId(header(target,'Message-ID'));
  const refs=header(target,'References').trim().split(/\s+/).map(messageId).filter(Boolean).slice(-8);
  const subject=headerSafe(header(target,'Subject'));
  const body=encode(text).match(/.{1,76}/g).join('\r\n');
  const mime=['From: '+owner,'To: '+to,'Subject: '+encodeSubject(subject),
    'In-Reply-To: '+id,'References: '+[...refs,id].join('\r\n '),
    'MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',''+body].join('\r\n');
  const result=await gmail('messages/send',{threadId:thread,raw:url64(mime)});
  if(!result?.id)throw statusError(502,'send_unknown');
  return {ok:true,id:result.id};
}
export function createHandler(fetchUrl=fetch){
  return async (request,env)=>{
    const origin=request.headers.get('Origin');
    const headers={'Cache-Control':'no-store, private','Referrer-Policy':'no-referrer',
      'Content-Type':'application/json; charset=UTF-8','X-Content-Type-Options':'nosniff','Vary':'Origin'};
    if(origin&&origin===env.GMAIL_ORIGIN){
      headers['Access-Control-Allow-Origin']=origin;
      headers['Access-Control-Allow-Methods']='POST, OPTIONS';
      headers['Access-Control-Allow-Headers']='Authorization, Content-Type';
    }
    const route=new URL(request.url).pathname;
    if(request.method==='OPTIONS')return new Response(null,{status:origin===env.GMAIL_ORIGIN&&route==='/v1/mail'?204:403,headers});
    try{return new Response(JSON.stringify(await sendLocal(route,request,env,fetchUrl)),{headers})}
    catch(error){return new Response(JSON.stringify({error:error instanceof Problem?error.code:'provider_error'}),
      {status:error instanceof Problem?error.status:502,headers})}
  };
}
export default {fetch:(request,env)=>createHandler()(request,env)};
