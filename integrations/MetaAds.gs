// Deploy as a separate Apps Script web app, execute as owner.
// Set META_ACCESS_TOKEN and ALLOWED_EMAILS (comma separated) in Script Properties.
// Never log request bodies or credentials.
const ADS_CLIENT_ID = '552897521549-i37g8m59g91jt9j9hr048pjmauvt68h4.apps.googleusercontent.com';
const ADS_ACCOUNTS = ['act_950563024780148','act_926364609557728'];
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
    const preset=body.preset||'last_30d';
    let query;
    if(preset==='custom'){
      const valid=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&!isNaN(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
      if(!valid(body.since)||!valid(body.until)||body.since>body.until||body.until>Utilities.formatDate(new Date(),'Asia/Taipei','yyyy-MM-dd'))throw new Error('Invalid dates');
      query='time_range='+encodeURIComponent(JSON.stringify({since:body.since,until:body.until}));
    }else{
      if(!['last_7d','last_30d','last_90d','this_month','last_month'].includes(preset))throw new Error('Invalid preset');
      query='date_preset='+preset;
    }
    const accounts=[],unavailable=[];
    for(const id of ADS_ACCOUNTS){
      try{accounts.push(readAdsAccount(id,token,query,preset,body));}
      catch(error){
        unavailable.push(id.slice(-4));
        console.warn('Meta Ads '+id.slice(-4)+': '+error.message);
      }
    }
    if(!accounts.length)throw Error('No authorized ad account');
    const campaigns=accounts.flatMap(account=>account.campaigns).sort((a,b)=>
      Number(b.running)-Number(a.running)||(Date.parse(b.startedAt)||0)-(Date.parse(a.startedAt)||0)||
      a.campaign_id.localeCompare(b.campaign_id));
    return adsOutput({ok:true,rangeVersion:2,preset,since:body.since||null,until:body.until||null,
      currency:accounts[0].currency,summary:accounts[0].summary,
      accounts:accounts.map(({account,currency,summary})=>({account,currency,summary})),
      campaigns,unavailable,updatedAt:new Date().toISOString()});
  }catch(err){return adsOutput({ok:false,error:'廣告更新失敗，請確認登入權限及後端設定。'});}
}

function readAdsAccount(id,token,query,preset,body){
  const base='https://graph.facebook.com/v27.0/'+id;
  const fields='spend,impressions,reach,clicks,ctr,cpc,cpm,frequency,date_start,date_stop';
  const {currency}=adsJson(base+'?fields=currency',token);
  const totals=adsJson(base+'/insights?'+query+'&fields='+fields,token).data;
  if(!Array.isArray(totals))throw Error('Invalid summary');
  const insights=adsPages(base+'/insights?level=campaign&'+query+'&limit=100&fields=campaign_id,campaign_name,'+fields,token);
  const metadata=adsPages(base+'/campaigns?limit=100&fields=id,name,effective_status,start_time,stop_time,created_time',token);
  const byId=new Map(metadata.map(row=>[row.id,row]));
  const now=Date.now(),today=Utilities.formatDate(new Date(now),'Asia/Taipei','yyyy-MM-dd');
  const includesToday=preset==='custom'?body.until===today:preset==='this_month';
  const decorate=(row,campaign)=>{
    const startedAt=campaign?.start_time||campaign?.created_time||null;
    const from=Date.parse(startedAt),to=Date.parse(campaign?.stop_time);
    return {...row,account:id.slice(-4),currency,startedAt,
      running:campaign?.effective_status==='ACTIVE'&&Number.isFinite(from)&&from<=now&&(!Number.isFinite(to)||to>now)};
  };
  const campaigns=insights.map(row=>decorate(row,byId.get(row.campaign_id)));
  if(includesToday){
    const seen=new Set(insights.map(row=>row.campaign_id));
    for(const meta of metadata){
      if(seen.has(meta.id))continue;
      const row=decorate({campaign_id:meta.id,campaign_name:meta.name},meta);
      if(row.running)campaigns.push(row);
    }
  }
  return {account:id.slice(-4),currency,summary:totals[0]||null,campaigns};
}

function adsPages(url,token){
  let after='';
  const rows=[];
  for(let page=0;page<20;page++){
    const batch=adsJson(url+(after?'&after='+encodeURIComponent(after):''),token);
    if(!Array.isArray(batch.data))throw Error('Invalid response');
    rows.push(...batch.data);
    if(!batch.paging?.next)return rows;
    after=batch.paging?.cursors?.after;
    if(!after)break;
  }
  throw Error('Incomplete results');
}

function adsJson(url,token){
  const response=UrlFetchApp.fetch(url,{muteHttpExceptions:true,headers:token?{Authorization:'Bearer '+token}:{}});
  if(response.getResponseCode()!==200)throw new Error('Upstream HTTP '+response.getResponseCode());
  return JSON.parse(response.getContentText());
}
function adsOutput(value){return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);}
