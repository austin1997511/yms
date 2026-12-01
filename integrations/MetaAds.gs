// Deploy as a separate Apps Script web app, execute as owner.
// Set META_ACCESS_TOKEN and ALLOWED_EMAILS (comma separated) in Script Properties.
// Never log request bodies or credentials.
const ADS_CLIENT_ID = '552897521549-i37g8m59g91jt9j9hr048pjmauvt68h4.apps.googleusercontent.com';
const ADS_ACCOUNT = 'act_926364609557728';
function doPost(e) {
  try {
    const body=JSON.parse(e.postData.contents);
    if(body.action!=='refreshAds'||typeof body.googleToken!=='string')throw new Error('Invalid request');
    const props=PropertiesService.getScriptProperties();
    const allowed=(props.getProperty('ALLOWED_EMAILS')||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);
    const info=adsJson('https://oauth2.googleapis.com/tokeninfo?access_token='+encodeURIComponent(body.googleToken));
    if(info.aud!==ADS_CLIENT_ID||Number(info.expires_in)<=0)throw new Error('Unauthorized');
    const profile=adsJson('https://openidconnect.googleapis.com/v1/userinfo',body.googleToken);
    if(profile.email_verified!==true||!allowed.includes(String(profile.email).toLowerCase()))throw new Error('Unauthorized');
    const token=props.getProperty('META_ACCESS_TOKEN');
    if(!token)throw new Error('Not configured');
    const base='https://graph.facebook.com/v27.0/'+ADS_ACCOUNT;
    const fields='spend,impressions,reach,clicks,ctr,cpc,cpm,frequency,date_start,date_stop';
    const account=adsJson(base+'?fields=currency',token);
    const summary=adsJson(base+'/insights?date_preset=last_30d&fields='+fields,token);
    const campaigns=[];
    let after='';
    for(let page=0;page<20;page++){
      const result=adsJson(base+'/insights?level=campaign&date_preset=last_30d&limit=100&fields=campaign_id,campaign_name,'+fields+(after?'&after='+encodeURIComponent(after):''),token);
      if(!Array.isArray(result.data))throw new Error('Invalid response');
      campaigns.push(...result.data);
      if(!result.paging?.next){after='';break;}
      after=result.paging?.cursors?.after;
      if(!after)throw new Error('Incomplete results');
    }
    if(after||!Array.isArray(summary.data))throw new Error('Incomplete results');
    return adsOutput({ok:true,currency:account.currency,summary:summary.data[0]||null,campaigns,updatedAt:new Date().toISOString()});
  }catch(err){return adsOutput({ok:false,error:'廣告更新失敗，請確認登入權限及後端設定。'});}
}
function adsJson(url,token){
  const response=UrlFetchApp.fetch(url,{muteHttpExceptions:true,headers:token?{Authorization:'Bearer '+token}:{}});
  if(response.getResponseCode()!==200)throw new Error('Upstream request failed');
  return JSON.parse(response.getContentText());
}
function adsOutput(value){return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);}
