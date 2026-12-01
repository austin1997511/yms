// YMS AI beta. Deploy as owner; access anyone; every request is authenticated.
// Script properties: GEMINI_API_KEY, ALLOWED_EMAILS.
const AI_CLIENT_ID='552897521549-i37g8m59g91jt9j9hr048pjmauvt68h4.apps.googleusercontent.com';
const AI_MODEL='gemini-3.1-flash-lite';
function doPost(e){
  try{
    const b=JSON.parse(e.postData.contents);
    const p=PropertiesService.getScriptProperties();
    const allowed=(p.getProperty('ALLOWED_EMAILS')||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);
    if(typeof b.googleToken!=='string'||b.googleToken.length>4096)return aiOut({ok:false,error:'請重新登入'});
    const info=aiGet('https://oauth2.googleapis.com/tokeninfo?access_token='+encodeURIComponent(b.googleToken));
    const profile=aiGet('https://openidconnect.googleapis.com/v1/userinfo',b.googleToken);
    if(info.aud!==AI_CLIENT_ID||!(Number(info.expires_in)>0)||profile.email_verified!==true||!allowed.includes(String(profile.email).toLowerCase()))return aiOut({ok:false,error:'未授權'});
    if(b.action==='ping')return aiOut({ok:true,model:AI_MODEL});
    if(b.action!=='chat'||!Array.isArray(b.messages)||b.messages.length<1||b.messages.length>15)return aiOut({ok:false,error:'訊息格式錯誤'});
    const contents=b.messages.map((m,i)=>{
      if(m.role!==(i%2===0?'user':'model')||typeof m.text!=='string'||!m.text.trim()||m.text.length>4000)throw Error('Invalid message');
      return {role:m.role,parts:[{text:m.text}]};
    });
    if(contents[contents.length-1].role!=='user')throw Error('Invalid turn');
    const key=p.getProperty('GEMINI_API_KEY');
    if(!key)return aiOut({ok:false,error:'尚未設定 AI'});
    const lock=LockService.getScriptLock();
    if(!lock.tryLock(5000))return aiOut({ok:false,error:'請稍後再試'});
    try{
      const day=Utilities.formatDate(new Date(),'Asia/Taipei','yyyy-MM-dd');
      const count=JSON.parse(p.getProperty('AI_DAILY_USAGE')||'{}');
      const n=count.day===day?Number(count.n)||0:0;
      if(n>=200)return aiOut({ok:false,error:'今日 Beta 測試額度已用完'});
      p.setProperty('AI_DAILY_USAGE',JSON.stringify({day:day,n:n+1}));
    }finally{lock.releaseLock();}
    const res=UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/'+AI_MODEL+':generateContent',{
      method:'post',contentType:'application/json',headers:{'x-goog-api-key':key},muteHttpExceptions:true,
      payload:JSON.stringify({systemInstruction:{parts:[{text:'你是 YEEMIANSELECT（yms）的 AI 營運顧問。使用台灣繁體中文，提供具體可執行的建議。yms 是日本商品代購品牌。不得假裝已取得營運數據；缺少資料時明確說明。不要要求客戶個資或金鑰。只提供建議，不執行外部操作。'}]},contents:contents,generationConfig:{maxOutputTokens:2048}})
    });
    if(res.getResponseCode()!==200)return aiOut({ok:false,error:res.getResponseCode()===429?'Gemini 額度已達上限，請稍後再試':'Gemini 暫時無法回覆'});
    const data=JSON.parse(res.getContentText());
    const reply=(data.candidates?.[0]?.content?.parts||[]).filter(x=>!x.thought).map(x=>x.text||'').join('\n').trim();
    return reply?aiOut({ok:true,reply:reply,model:AI_MODEL}):aiOut({ok:false,error:'未取得文字回覆'});
  }catch(err){return aiOut({ok:false,error:'AI 請求失敗，請確認登入及後端設定'});}
}
function aiGet(url,token){
  const r=UrlFetchApp.fetch(url,{muteHttpExceptions:true,headers:token?{Authorization:'Bearer '+token}:{}});
  if(r.getResponseCode()!==200)throw Error('Unauthorized');
  return JSON.parse(r.getContentText());
}
function aiOut(v){return ContentService.createTextOutput(JSON.stringify(v)).setMimeType(ContentService.MimeType.JSON);}
