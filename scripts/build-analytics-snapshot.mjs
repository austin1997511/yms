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

export function standaloneAnalyticsSnapshot(raw){
  const snapshot=JSON.parse(raw);
  if(snapshot?.schema!==1||!Array.isArray(snapshot.reports)||snapshot.reports.length!==3||
     !snapshot.trend?.instagram||!snapshot.trend?.threads||
     Object.keys(snapshot).some(k=>!['schema','reports','stories','instagramPosts','threadsPosts','trend'].includes(k))||
     Object.keys(snapshot.trend).some(k=>!['instagram','threads','website'].includes(k))){
    throw new Error('Invalid independent public analytics source');
  }
  return {...snapshot,source:'standalone'};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [, , input, output, standalone] = process.argv;
  if (!input || !output) throw new Error('Usage: build-analytics-snapshot.mjs index.html output.json [analytics-source.json]');
  const snapshot = standalone?standaloneAnalyticsSnapshot(await readFile(standalone,'utf8')):
    analyticsSnapshot(await readFile(input,'utf8'));
  await writeFile(output, JSON.stringify(snapshot) + '\n', 'utf8');
}
