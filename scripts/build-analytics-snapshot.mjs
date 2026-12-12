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

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [, , input, output] = process.argv;
  if (!input || !output) throw new Error('Usage: build-analytics-snapshot.mjs index.html output.json');
  const snapshot = analyticsSnapshot(await readFile(input, 'utf8'));
  await writeFile(output, JSON.stringify(snapshot) + '\n', 'utf8');
}
