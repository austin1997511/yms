// Apps Script V8, credentialless. Does not send or update any store.
function collectYmsAnalyticsActivity(cutoffOverride){
  const dateTaipei=Utilities.formatDate(new Date(),'Asia/Taipei','yyyy-MM-dd');
  const cutoff=cutoffOverride||new Date(Date.parse(dateTaipei+'T00:00:00Z')-86400000).toISOString().slice(0,10);
  const read=(url,raw=false)=>{
    try{
      const r=UrlFetchApp.fetch(url,{muteHttpExceptions:true,followRedirects:false,
        headers:{Accept:raw?'application/vnd.github.raw+json':'application/vnd.github+json','Cache-Control':'no-cache'}});
      if(r.getResponseCode()!==200)return null;
      const t=r.getContentText();
      if(t.length>1200000)return null;
      return JSON.parse(t);
    }catch(_){return null;}
  };
  const makeId=date=>Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
    'yms-activity-v1|analytics|Asia/Taipei|'+date,Utilities.Charset.UTF_8)).replace(/=+$/,'');
  return ymsAnalyticsActivityCollect_(cutoff,read,makeId);
}
function ymsAnalyticsActivityCollect_(date,read,makeId){
  const api='https://api.github.com/repos/austin1997511/yms',file='data/analytics-source.json';
  const absent=why=>({ok:false,why});
  const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
  const count=x=>Number.isSafeInteger(x)&&x>=0;
  if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||
    new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date)return absent('bad-cutoff');
  const day=date.replace(/-/g,'');
  const heads=read(api+'/commits?sha=main&path='+encodeURIComponent(file)+'&per_page=1');
  const head=Array.isArray(heads)?heads[0]:null;
  if(!head||!sha(head.sha))return absent('source-read');
  const msg='Sync analytics source through '+date;
  if(head.commit?.message?.split('\n')[0]!==msg)return absent('cutoff-not-published');
  const c=read(api+'/commits/'+head.sha);
  if(c?.sha!==head.sha||c.commit?.message?.split('\n')[0]!==msg||
    c.author?.login!=='austin1997511'||c.committer?.login!=='austin1997511'||
    c.parents?.length!==1||!sha(c.parents[0].sha)||c.files?.length!==1||
    c.files[0].filename!==file||c.files[0].status!=='modified')return absent('writer-receipt');
  const runs=read(api+'/actions/runs?head_sha='+head.sha+'&event=push&per_page=12');
  if(!Array.isArray(runs?.workflow_runs))return absent('actions-read');
  const candidates=runs.workflow_runs.filter(r=>r.name==='YMS verified Pages release'&&r.path==='.github/workflows/pages-release.yml'&&
    r.event==='push'&&r.head_branch==='main'&&r.head_sha===head.sha&&r.status==='completed'&&r.conclusion==='success'&&
    Number.isSafeInteger(r.id)&&r.id>0);
  let actual=false,releasedAt=0;
  for(const run of candidates.slice(0,3)){
    const jobs=read(api+'/actions/runs/'+run.id+'/jobs');
    const deployment=jobs?.jobs?.find(j=>j.run_id===run.id&&j.name==='deploy'&&j.status==='completed'&&j.conclusion==='success'&&
      j.steps?.some(s=>s.name==='Deploy the verified artifact'&&s.status==='completed'&&s.conclusion==='success'));
    if(deployment&&Number.isFinite(Date.parse(deployment.completed_at))){actual=true;releasedAt=Date.parse(deployment.completed_at);break;}
  }
  if(!actual)return absent('deploy-unverified');
  const path=api+'/contents/'+file+'?ref=';
  const pinned=read(path+head.sha,true),prior=read(path+c.parents[0].sha,true);
  const served=read('https://austin1997511.github.io/yms/yms-analytics-snapshot.json?verified='+head.sha,true);
  const canonical=o=>JSON.stringify(o,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?
    Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
  if(pinned?.schema!==1||prior?.schema!==1||served?.schema!==1||served.source!=='standalone')return absent('snapshot-read');
  const {source,...publicData}=served;
  if(canonical(pinned)!==canonical(publicData))return absent('snapshot-parity');
  const ig=pinned.trend?.instagram?.[day], threads=pinned.trend?.threads?.[day];
  if(!Array.isArray(ig)||!count(ig[0])||!count(threads))return absent('partial-accounts');
  if(prior.trend?.instagram?.[day]?.[0]===ig[0]||prior.trend?.threads?.[day]===threads)return absent('unverified-carried-forward');
  const id=makeId(date);
  if(typeof id!=='string'||!/^[A-Za-z0-9_-]{22,128}$/.test(id))return absent('event-id');
  return {ok:true,releasedAt,event:{kind:'yms-activity-v1',type:'analytics',id,analytics:{date,igViews:ig[0],threadsViews:threads}}};
}
function dispatchYmsAnalyticsActivity(){
  const p=ps(),start=opsStart('analytics',p),now=Date.now();
  if(!start)return;
  const hour=Number(Utilities.formatDate(new Date(now),PUSH_TZ,'HH'));
  if(hour<12||hour>22)return;
  const taipei=Utilities.formatDate(new Date(now),PUSH_TZ,'yyyy-MM-dd');
  const cutoff=new Date(Date.parse(taipei+'T00:00:00Z')-86400000).toISOString().slice(0,10);
  if(p.getProperty('YMS_OPS_ANALYTICS_LAST')===cutoff)return;
  const result=collectYmsAnalyticsActivity();
  if(!result?.ok||!result.event||!opsValidTime(result.releasedAt)||result.event.analytics?.date!==cutoff)return;
  const reply=opsDispatch({type:'analytics',sourceId:result.event.id,occurredAt:result.releasedAt,analytics:result.event.analytics},now,p);
  if(reply.ok)p.setProperty('YMS_OPS_ANALYTICS_LAST',cutoff);
}
function installYmsAnalyticsActivity(){
  if(Session.getEffectiveUser().getEmail().toLowerCase()!==PUSH_OWNER)throw Error('請用 YMS 帳號執行');
  const name='dispatchYmsAnalyticsActivity';
  if(!ScriptApp.getProjectTriggers().some(x=>x.getHandlerFunction()===name)){
    ScriptApp.newTrigger(name).timeBased().everyMinutes(15).create();
  }
}
