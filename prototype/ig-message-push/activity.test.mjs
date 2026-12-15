import assert from 'node:assert/strict';
import {instagramActivityFromRaw,fanoutPersistedInstagram,previewForDevice} from './activity.mjs';
const appSecret='synthetic-meta-secret-0000000000000001',eventKeySecret='synthetic-event-key-00000000000000002';
const now=Date.now(),account='100001',fixtureEncoder=new TextEncoder();
const msg=(id,attrs={})=>({sender:{id:'100002'},recipient:{id:account},timestamp:now,message:{mid:id,text:'請問這款還有貨嗎？'},...attrs});
const allowed=msg('fixture-message-000001'),expired=msg('fixture-message-000002',{timestamp:now-6*60000}),
 echo=msg('fixture-message-000003',{message:{mid:'fixture-message-000003',text:'好的',is_echo:true}}),
 wrong=msg('fixture-message-000004',{recipient:{id:'9000'}}),backFromAccount=msg('fixture-message-000005',{sender:{id:account}}),
 wrongThread=msg('fixture-message-000006');
const raw=fixtureEncoder.encode(JSON.stringify({object:'instagram',entry:[{id:'9000',messaging:[wrongThread]},{id:account,messaging:[allowed,allowed,expired,echo,wrong,backFromAccount,{sender:{id:'3'},recipient:{id:account},timestamp:now,read:{watermark:now}}]}]}));
const key=await crypto.subtle.importKey('raw',fixtureEncoder.encode(appSecret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
const signature='sha256='+Array.from(new Uint8Array(await crypto.subtle.sign('HMAC',key,raw)),n=>n.toString(16).padStart(2,'0')).join('');
const request={raw,signature,appSecret,eventKeySecret,account,now};
const okay=await instagramActivityFromRaw(request);
assert.equal(okay.verified,true);assert.equal(okay.events.length,1);
assert.match(okay.events[0].eventId,/^[a-f0-9]{48}$/);
assert.equal(okay.events[0].providerMessageId,allowed.message.mid);
assert.deepEqual(await instagramActivityFromRaw({...request,raw:fixtureEncoder.encode('{}')}),{verified:false,events:[]});
assert.deepEqual(await instagramActivityFromRaw({...request,signature:'sha256='+'0'.repeat(64)}),{verified:false,events:[]});
for(const text of ['我是小美','我的電話 0912345678','好，我的地址在台北市某街','@handle 請問','https://example.test','訂單編號12345','關於驗證碼','資料被\u202e披露'])assert.equal(previewForDevice(text),null);
assert.equal(previewForDevice(allowed.message.text),'請問這款還有貨嗎?');
const [event]=okay.events;
const devices=[
 {id:'fake_device_00001',ownerSubject:'brand',active:true,dmOptIn:true},
 {id:'fake_device_00002',ownerSubject:'staff-a',active:true,dmOptIn:true,lockScreenPreviewOptIn:true},
 {id:'fake_device_00003',ownerSubject:'staff-b',active:true,dmOptIn:false,lockScreenPreviewOptIn:true},
 {id:'fake_device_00004',ownerSubject:'fourth',active:true,dmOptIn:true,lockScreenPreviewOptIn:true}
];
const sent=[],seen=new Set(), args={event,receipt:{inserted:true,eventId:event.eventId,persistedAt:now},
 expectedSubjects:['brand','staff-a','staff-b'],now,listAuthorizedDevices:async()=>devices,
 claim:async(e,d)=>{const k=e+':'+d;if(seen.has(k))return false;seen.add(k);return true;},
 send:async(id,payload)=>{sent.push([id,payload]);}};
assert.equal(await fanoutPersistedInstagram({...args,receipt:{...args.receipt,inserted:false}}),0);
assert.equal(await fanoutPersistedInstagram({...args,event:{...event,timestamp:now-6*60000}}),0);
assert.equal(await fanoutPersistedInstagram(args),2);
assert.equal(await fanoutPersistedInstagram(args),0);
assert.deepEqual(sent.map(([id])=>id),['fake_device_00001','fake_device_00002']);
assert.deepEqual(sent[0][1],{kind:'yms-activity-v1',type:'ig',id:event.eventId});
assert.deepEqual(sent[1][1],{kind:'yms-activity-v1',type:'ig',id:event.eventId,excerpt:'請問這款還有貨嗎?'});
sent.length=0;seen.clear();
assert.equal(await fanoutPersistedInstagram({...args,event:{...event,attachment:true}}),2);
assert.ok(sent.every(([,p])=>!('excerpt' in p)));
console.log('PASS original-byte HMAC, account/direction/freshness, dedupe after persist and per-device private text gate');
