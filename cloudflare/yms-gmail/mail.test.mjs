import test from 'node:test';
import assert from 'node:assert/strict';
import {createHandler} from './worker.mjs';
const env={
  GMAIL_ORIGIN:'https://dashboard.example.invalid',
  GMAIL_CLIENT_ID:'mock-client',
  GMAIL_OWNER_EMAIL:'yeemianselect@gmail.com',
  GMAIL_OWNER_SUB:'fixture-brand-google-id'
};
const token='mock-google-token-1234567';
const text64=(s)=>Buffer.from(s).toString('base64url');
const message={id:'first',internalDate:'1797040800000',labelIds:['INBOX','UNREAD'],
  payload:{mimeType:'multipart/alternative',headers:[
    {name:'From',value:'Jane <jane@example.invalid>'},{name:'Reply-To',value:'help@example.invalid'},
    {name:'Subject',value:'黑色外套'},{name:'Message-ID',value:'<original@example.invalid>'}],
  parts:[{mimeType:'text/plain',body:{data:text64('Hello 🕷️\nbody')}},
    {mimeType:'text/html',body:{data:text64('<img src="https://pixel.example.invalid">')}}]}};
function fixture(overrides={}){
  const gmail=[];
  const messages=[structuredClone(message)];
  if(overrides.from)messages[0].payload.headers.push({name:'From',value:overrides.from});
  const handler=createHandler(async (input,options)=>{
    const url=new URL(input);
    if(url.hostname==='oauth2.googleapis.com')return Response.json({
      aud:overrides.aud||env.GMAIL_CLIENT_ID,expires_in:300,
      scope:overrides.scope||'openid email https://www.googleapis.com/auth/gmail.modify'
    });
    if(url.hostname==='openidconnect.googleapis.com')return Response.json({
      email:overrides.email||env.GMAIL_OWNER_EMAIL,email_verified:overrides.verified!==false,
      sub:overrides.sub||env.GMAIL_OWNER_SUB
    });
    assert.equal(url.hostname,'gmail.googleapis.com');
    const path=url.pathname.split('/users/me/')[1];
    gmail.push({path,params:url.searchParams,body:options.body?JSON.parse(options.body):undefined,method:options.method});
    if(path==='threads')return Response.json({nextPageToken:'next-page-token',threads:[{id:'thread'}]});
    if(path==='threads/thread')return Response.json({id:'thread',messages});
    return Response.json(path==='messages/send'?{id:'sent-message'}:{id:'thread'});
  });
  return {gmail,primary(body,origin=env.GMAIL_ORIGIN){
    return handler(new Request('https://worker.example.invalid/v1/mail',{method:'POST',
      headers:{Origin:origin,Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify(body)}),env);
  }};
}
test('brand only: origin, client, scope, verified email, and stable subject fail before Gmail',async()=>{
  for(const overrides of [{aud:'wrong-client'},{scope:'openid email'},{verified:false},
      {email:'other@example.invalid'},{sub:'other-google-id'}]){
    const f=fixture(overrides); const result=await f.primary({action:'list'});
    assert.equal(result.status,403);assert.equal(f.gmail.length,0);
  }
  const f=fixture();
  assert.equal((await f.primary({action:'list'},'https://evil.example.invalid')).status,403);
  assert.equal(f.gmail.length,0);
});
test('loads paginated unread inbox only and opens without changing read state or exposing raw HTML',async()=>{
  const initial=fixture();
  assert.equal((await initial.primary({action:'list',pageToken:''})).status,200);
  assert.equal(initial.gmail[0].params.has('pageToken'),false);
  const f=fixture();let result=await f.primary({action:'list',unread:true,pageToken:'from-before'});
  assert.equal(result.headers.get('cache-control'),'no-store, private');
  const data=await result.json();assert.equal(data.next,'next-page-token');assert.equal(data.threads[0].unread,true);
  assert.deepEqual(f.gmail[0].params.getAll('labelIds'),['INBOX','UNREAD']);assert.equal(f.gmail[0].params.get('pageToken'),'from-before');
  result=await f.primary({action:'open',thread:'thread'});const thread=await result.json();
  assert.equal(thread.messages[0].text,'Hello 🕷️\nbody');assert.equal(thread.reply.to,'help@example.invalid');
  assert.ok(!JSON.stringify(thread).includes('pixel.example.invalid'));
  assert.ok(f.gmail.every(call=>call.method==='GET'));
});
test('requires confirmation, modifies unread labels, and only moves to trash',async()=>{
  const f=fixture();
  assert.equal((await f.primary({action:'trash',thread:'thread'})).status,400);
  assert.equal((await f.primary({action:'delete',thread:'thread',confirm:true})).status,400);
  assert.equal(f.gmail.length,0);
  for(const action of ['read','unread','trash']){
    const result=await f.primary({action,thread:'thread',confirm:true});
    assert.equal((await result.json()).ok,true);
  }
  assert.deepEqual(f.gmail.map(call=>[call.path,call.method,call.body]),[
    ['threads/thread/modify','POST',{removeLabelIds:['UNREAD']}],
    ['threads/thread/modify','POST',{addLabelIds:['UNREAD']}],
    ['threads/thread/trash','POST',{}]
  ]);
});
test('replies only to fixed thread-derived target and rejects stale or ambiguous sender metadata',async()=>{
  const f=fixture();
  const input={action:'reply',thread:'thread',message:'first',text:'謝謝 🕷️',confirm:true,to:'attacker@example.invalid'};
  assert.equal((await f.primary({...input,message:'stale'})).status,409);
  assert.ok(!f.gmail.some(call=>call.path==='messages/send'));
  const bad=fixture({from:'Duplicated <dupe@example.invalid>'});
  assert.equal((await bad.primary(input)).status,409);
  const result=await f.primary(input);assert.equal((await result.json()).id,'sent-message');
  const {threadId,raw}=f.gmail.at(-1).body;
  assert.equal(threadId,'thread');
  const mime=Buffer.from(raw,'base64url').toString();
  assert.match(mime,/To: help@example.invalid\r\n/);
  assert.match(mime,/In-Reply-To: <original@example.invalid>/);
  assert.ok(!mime.includes('attacker@example.invalid'));
  assert.equal(Buffer.from(mime.split('\r\n\r\n')[1],'base64').toString(),'謝謝 🕷️');
});
