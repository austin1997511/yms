import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { guardSelection } from './guard-public-artifact.mjs';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const edit=fn=>html.replace(/^const data = (\{[^\r\n]*\});$/m,(_,raw)=>{
  const data=JSON.parse(raw);fn(data.picks);
  return 'const data = '+JSON.stringify(data)+';';
});
const newRow=()=>Array.from({length:24},(_,i)=>i===0?'12/31':i===3?'Synthetic guard fixture':'');
test('legacy exception allows unchanged fields but does not silently pass strict mode',()=>{
  const release=guardSelection(html);
  if(release.legacyException)assert.throws(()=>guardSelection(html,true),/internal selection financial fields|unreviewed selection notes/);
  else assert.equal(guardSelection(html,true).legacyException,false);
});
test('strict guard allows only a sanitized legacy dataset and future safe rows',()=>{
  const clean=edit(picks=>{
    for(const row of picks.slice(1))for(const col of [6,14,15,16,17,18,19,20,21,23])row[col]='';
    const row=newRow();row[9]='Synthetic public selection';picks.push(row);
  });
  assert.equal(guardSelection(clean,true).legacyException,false);
});
test('blocks new cost, margin, assignee and unreviewed notes',()=>{
  for(const index of [6,14,19,20,23]){
    const changed=edit(picks=>{const row=newRow();row[index]='synthetic private marker';picks.push(row)});
    assert.throws(()=>guardSelection(changed),/internal selection financial fields|unreviewed selection notes/);
  }
});
test('fails closed on unexpected dimensions or unknown public payload',()=>{
  assert.throws(()=>guardSelection(edit(picks=>{picks[1].push('unknown column')})),/unexpected selection row/);
  assert.throws(()=>guardSelection('<html></html>'),/unrecognized legacy payload/);
});
