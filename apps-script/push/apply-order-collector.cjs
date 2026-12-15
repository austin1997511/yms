'use strict';
// Apply against an authorized private editor export: do not commit that export or the generated file.
const fs=require('node:fs'),path=require('node:path');
const adapter=fs.readFileSync(path.join(__dirname,'order-ops-producer.gs'),'utf8');
function patchCollector(source){
 function once(before,after){
  if(source.split(before).length!==2)throw Error('Expected one collector anchor: '+before.slice(0,90));
  source=source.replace(before,after);
 }
 once('function ymsOrderSnapshotIncrement(snapshot,now,gmail){','function ymsOrderSnapshotIncrement(snapshot,now,gmail,orderOps=null){');
 once(' const pending=[], scanned=new Set();',' const orderKnown=orderOps&&caughtUp?new Set(rows.keys()):null,orderNotices=new Map();\n const pending=[], scanned=new Set();');
 once("  ymsMergeOrder(rows.get(event.id),event,at,transfer?'':msg.getBody(),transfer?'':msg.getPlainBody());\n  seen.set(id,at);",
 "  ymsMergeOrder(rows.get(event.id),event,at,transfer?'':msg.getBody(),transfer?'':msg.getPlainBody());\n"+
 "  if(orderKnown&&event.kind==='new'&&!orderKnown.has(event.id)&&!orderNotices.has(event.id)&&orderNotices.size<ymsOpsOrderMaxFanout){\n"+
 "   const notice=ymsOpsOrderNewCandidate(event,rows.get(event.id),at,orderOps,now);\n"+
 "   if(notice&&ymsOpsOrderAuthenticated(msg,orderOps.trusted))orderNotices.set(event.id,notice);\n"+
 "  }\n  seen.set(id,at);");
 once("  stats:{mode:'incremental',cursor:new Date(end).toISOString(),caughtUp,sweep,threads:threadCount,notices:pending.length,orders:active.length}};",
 "  stats:{mode:'incremental',cursor:new Date(end).toISOString(),caughtUp,sweep,threads:threadCount,notices:pending.length,orders:active.length},\n"+
 "  orderNotices:ymsOpsOrderAfterScan(orderNotices,rows)};");
 once(" const lock=LockService.getUserLock();lock.waitLock(10000);\n try{\n  const id=PropertiesService.getScriptProperties().getProperty('YMS_ORDERS_FILE');",
 " const pushProps=PropertiesService.getScriptProperties();let orderOps=null;\n try{orderOps=ymsOpsOrderActivation(pushProps);}catch(_){}\n"+
 " const lock=LockService.getUserLock();lock.waitLock(10000);\n let orderNotices=[];\n try{\n  const id=pushProps.getProperty('YMS_ORDERS_FILE');");
 once('const next=ymsOrderSnapshotIncrement(snapshot,Date.now(),GmailApp);','const next=ymsOrderSnapshotIncrement(snapshot,Date.now(),GmailApp,orderOps);');
 once("  file.setContent(JSON.stringify(next.snapshot));\n  console.info(JSON.stringify({event:'yms-order-sync',...next.stats}));\n }finally{lock.releaseLock();}\n}",
 "  file.setContent(JSON.stringify(next.snapshot));\n  orderNotices=next.orderNotices;\n"+
 "  console.info(JSON.stringify({event:'yms-order-sync',...next.stats}));\n }finally{lock.releaseLock();}\n"+
 " // Delivery never runs before a successful commit or under the collector's lock.\n"+
 " for(const notice of orderNotices){try{ymsOpsOrderSend(notice,pushProps);}catch(_){/* Order commit was already durable. */}}\n}");
 if(source.includes('function ymsOpsOrderActivation('))throw Error('Order adapter already present');
 return source+'\n\n'+adapter;
}
module.exports=patchCollector;
if(require.main===module){
 const [input,output]=process.argv.slice(2);
 if(!input||!output||path.resolve(input)===path.resolve(output))throw Error('Expected separate private input/export and output paths');
 const source=fs.readFileSync(input,'utf8');
 fs.writeFileSync(output,patchCollector(source),{flag:'wx',mode:0o600});
}
