import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

function readStaticJson(html, name) {
  const prefix = 'const ' + name + ' = ';
  const row = html.split(/\r?\n/).find(line=>line.startsWith(prefix));
  if (!row) throw new Error('Missing public snapshot field: ' + name);
  return JSON.parse(row.slice(prefix.length).trim().replace(/;$/, ''));
}

export function analyticsSnapshot(html) {
  const data = readStaticJson(html, 'data');
  const trend = readStaticJson(html, 'dailyTrend');
  if (!Array.isArray(data.reports) || data.reports.length !== 3 ||
      !trend?.instagram || !trend?.threads) throw new Error('Invalid public analytics schema');
  const knownTrend = Object.fromEntries(Object.entries(trend).filter(([key])=>['instagram','threads','website'].includes(key)));
  // Only the analytics already published in index.html. Never include selections,
  // order data, accounts, settings, or anything from authenticated services.
  return { schema:1, reports:data.reports, stories:data.stories??null,
    instagramPosts:data.instagramPosts??{}, threadsPosts:data.threadsPosts??{}, trend:knownTrend };
}


const comparisonHeaders=['商品','IG 發布','Threads 發布','IG 瀏覽','Threads 瀏覽','IG 按讚','Threads 按讚','分析'];
const epochDay=key=>{
  if(typeof key!=='string'||!/^\d{8}$/.test(key))return null;
  const iso=key.replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3');
  const n=Date.parse(iso+'T00:00:00Z');
  return Number.isFinite(n)&&new Date(n).toISOString().slice(0,10)===iso?n/86400000:null;
};
const productKey=value=>{
  if(!value||typeof value.path!=='string'||typeof value.title!=='string')return null;
  const title=value.title.trim();
  if(!title||title.length>120||/[\r\n<>]/u.test(title))return null;
  const parts=/^\/(products|categories)\/([^/?#]+)\/?$/u.exec(value.path);
  if(!parts)return null;
  let slug;
  try{slug=decodeURIComponent(parts[2]).normalize('NFKC').toLowerCase()}catch{return null}
  if(!/^[\p{L}\p{M}\p{N}][-_.~\p{L}\p{M}\p{N}]*$/u.test(slug))return null;
  return {key:parts[1]+'/'+slug,title,series:parts[1]==='categories'};
};
const publication=(item,platform)=>{
  if(typeof item?.id!=='string'||!/^[a-zA-Z0-9_-]+$/.test(item.id)||typeof item.url!=='string')return null;
  let url;try{url=new URL(item.url)}catch{return null}
  if(url.protocol!=='https:'||url.username||url.password||url.port)return null;
  const match=platform==='ig'
    ? /^(?:www\.)?instagram\.com$/.test(url.hostname)&&/^\/(?:p|reel)\/([a-zA-Z0-9_-]+)\/?$/.exec(url.pathname)
    : /^(?:www\.)?threads\.(?:com|net)$/.test(url.hostname)&&/^\/@yeemian\.select\/post\/([a-zA-Z0-9_-]+)\/?$/.exec(url.pathname);
  if(!match)return null;
  const product=productKey(item.comparisonProduct);
  return product?{id:item.id,shortcode:match[1],...product}:null;
};
const metricValue=value=>Number.isSafeInteger(value)&&value>=0?value.toLocaleString('en-US'):'—';
const shortDate=key=>Number(key.slice(4,6))+'/'+Number(key.slice(6));
const mmdd=value=>{
  const m=/^(\d{1,2})\/(\d{1,2})$/.exec(String(value));
  return m?Number(m[1])+'/'+Number(m[2]):null;
};
const titleKey=value=>value.normalize('NFKC').replace(/\s+/gu,'').toLowerCase();

// comparisonProduct is emitted by the data writer only when the exact public
// SHOPLINE destination is confirmed in that post. Never infer it from a hook.
export function socialProductComparisons(snapshot){
  const daily=snapshot?.reports?.[0];
  if(!Array.isArray(daily)||!comparisonHeaders.every((value,index)=>daily[11]?.[index]===value))return snapshot;
  const records=(platform,batches)=>{
    const seenIds=new Set(),seenLinks=new Set(),result=[];
    for(const [date,batch] of Object.entries(batches||{}).sort(([a],[b])=>b.localeCompare(a))){
      const day=epochDay(date);
      if(day===null||!Array.isArray(batch?.items))continue;
      for(const item of batch.items){
        if(typeof item?.id!=='string'||seenIds.has(item.id))continue;
        seenIds.add(item.id);
        const publicPost=publication(item,platform);
        if(!publicPost||seenLinks.has(publicPost.shortcode))continue;
        seenLinks.add(publicPost.shortcode);
        result.push({...publicPost,day,date,views:item.views,likes:item.likes});
      }
    }
    return result;
  };
  const instagram=records('ig',snapshot.instagramPosts),threads=records('threads',snapshot.threadsPosts);
  const candidates=(post,list)=>list.filter(other=>other.key===post.key&&titleKey(other.title)===titleKey(post.title)&&Math.abs(other.day-post.day)<=7);
  const legacy= daily.slice(12);
  const knownDatePairs=new Set(legacy.map(row=>JSON.stringify([mmdd(row?.[1]),mmdd(row?.[2])])));
  const added=[];
  for(const ig of instagram){
    const candidatesOnThreads=candidates(ig,threads);
    if(candidatesOnThreads.length!==1)continue;
    const th=candidatesOnThreads[0];
    if(candidates(th,instagram).length!==1)continue;
    const dates=[shortDate(ig.date),shortDate(th.date)];
    const dateKey=JSON.stringify(dates);
    // Legacy rows have no post IDs. If that date pair is already accounted
    // for, preserve the verified legacy row rather than double-count it.
    if(knownDatePairs.has(dateKey))continue;
    added.push({igDate:ig.date,thDate:th.date,row:[ig.title,...dates,metricValue(ig.views),metricValue(th.views),metricValue(ig.likes),metricValue(th.likes),
      ig.series?'兩篇均核對為同一官網系列；各篇發文後累計。':'兩篇均核對為同一官網商品；各篇發文後累計。']});
  }
  if(!added.length)return snapshot;
  const recent=[...Object.keys(snapshot.instagramPosts||{}),...Object.keys(snapshot.threadsPosts||{}),...Object.keys(snapshot.trend?.instagram||{}),...Object.keys(snapshot.trend?.threads||{})].filter(key=>epochDay(key)!==null).sort().at(-1);
  const legacyAsDate=value=>{
    const m=mmdd(value)?.split('/').map(x=>x.padStart(2,'0')).join('');
    if(!m)return '';
    const current=recent.slice(0,4)+m;
    return current>recent?String(Number(recent.slice(0,4))-1)+m:current;
  };
  const all=[...legacy.map(row=>({igDate:legacyAsDate(row?.[1]),thDate:legacyAsDate(row?.[2]),row})),...added];
  all.sort((a,b)=>(b.igDate>b.thDate?b.igDate:b.thDate).localeCompare(a.igDate>a.thDate?a.igDate:a.thDate));
  return {...snapshot,reports:[daily.slice(0,12).concat(all.map(entry=>entry.row)),...snapshot.reports.slice(1)]};
}

export function standaloneAnalyticsSnapshot(raw){
  const snapshot=JSON.parse(raw);
  if(snapshot?.schema!==1||!Array.isArray(snapshot.reports)||snapshot.reports.length!==3||
     !snapshot.trend?.instagram||!snapshot.trend?.threads||
     Object.keys(snapshot).some(k=>!['schema','reports','stories','instagramPosts','threadsPosts','trend'].includes(k))||
     Object.keys(snapshot.trend).some(k=>!['instagram','threads','website'].includes(k))){
    throw new Error('Invalid independent public analytics source');
  }
  return {...socialProductComparisons(snapshot),source:'standalone'};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [, , input, output, standalone] = process.argv;
  if (!input || !output) throw new Error('Usage: build-analytics-snapshot.mjs index.html output.json [analytics-source.json]');
  const snapshot = standalone?standaloneAnalyticsSnapshot(await readFile(standalone,'utf8')):
    analyticsSnapshot(await readFile(input,'utf8'));
  await writeFile(output, JSON.stringify(snapshot) + '\n', 'utf8');
}
