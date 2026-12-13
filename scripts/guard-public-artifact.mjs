import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const publicFiles=[
  'index.html','preview-v2.html','apple-touch-icon.png','yms-brand-logo-dark.svg','yms-brand-logo.svg',
  'yms-favicon.png','yms-gemini-orb-150.webp','yms-nav-mark.svg','yms-notification-sw.js',
  'yms-notification.webmanifest','yms-site-icon.svg','yms-tab-wordmark.png','yms-tab-wordmark.svg',
  'yms-analytics-snapshot.json'
];
const headers=['日期','優先','發布方式','商品','日幣單價','建議售價TWD','同業定價','原價說明','IG標題',
  'LINE 社群內文','發售','廣告投放建議','官方來源','情報來源','負責人','匯率','集運TWD','買手費TWD',
  '稅金TWD','成本TWD','毛利TWD','毛利率','類別','備註'];
// Only for the cutover window. Never update these fingerprints for new data.
const existingFinanceFingerprint="cd28adee9536df1726e2f9a88684e12b6d8089d10aca99171c35980f5e9f3bf5";
const existingNoteFingerprint="1a31500a1423d53ed599521ff2b477180df9d36f17a35e61d17ba5659da3af76";
const nonempty=v=>v!==null&&v!==undefined&&String(v).trim()!=='';
export function selectionFingerprints(html) {
  const payload=html.match(/^const data = (\{[^\r\n]*\});$/gm);
  if(!payload||payload.length!==1)throw Error('Public artifact: unrecognized legacy payload; use the explicit cutover entry-point policy.');
  const data=JSON.parse(payload[0].slice(13,-1));
  const [columns,...rows]=Array.isArray(data.picks)?data.picks:[];
  if(JSON.stringify(columns)!==JSON.stringify(headers))throw Error('Public artifact: unexpected selection schema.');
  const finance=[],notes=[],seen=new Set();
  for(const row of rows){
    if(!Array.isArray(row)||row.length!==headers.length||row.some(v=>v!==null&&!['string','number'].includes(typeof v)))throw Error('Public artifact: unexpected selection row.');
    if(!nonempty(row[0])||!nonempty(row[3]))throw Error('Public artifact: missing selection row identity.');
    const key=JSON.stringify([row[0],row[3]]);
    if(seen.has(key))throw Error('Public artifact: duplicate selection row.');
    seen.add(key);
    for(const i of [6,14,15,16,17,18,19,20,21])if(nonempty(row[i]))finance.push(JSON.stringify([key,i,row[i]]));
    if(nonempty(row[23]))notes.push(JSON.stringify([key,23,row[23]]));
  }
  const digest=values=>values.length?createHash('sha256').update(JSON.stringify(values.sort())).digest('hex'):null;
  return {finance:digest(finance),notes:digest(notes)};
}
export function guardSelection(html,strict=false){
  const values=selectionFingerprints(html);
  if(values.finance&&(strict||values.finance!==existingFinanceFingerprint))throw Error('Public artifact: blocked by internal selection financial fields.');
  if(values.notes&&(strict||values.notes!==existingNoteFingerprint))throw Error('Public artifact: blocked by unreviewed selection notes.');
  return {legacyException:Boolean(values.finance||values.notes)};
}
export async function guardPublicArtifact(directory) {
  const present=await readdir(directory);
  if(present.length!==publicFiles.length||present.some(name=>!publicFiles.includes(name)))throw Error('Public artifact: unexpected package file list.');
  for(const name of publicFiles){
    const file=await lstat(join(directory,name));
    if(!file.isFile()||file.size===0)throw Error('Public artifact: unexpected package file type.');
  }
  const result=guardSelection(await readFile(join(directory,'index.html'),'utf8'));
  if(result.legacyException)console.warn('Public artifact: existing legacy exception remains. New restricted fields are blocked until cutover.');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  if(!process.argv[2])throw Error('Usage: guard-public-artifact.mjs directory');
  await guardPublicArtifact(process.argv[2]);
}
