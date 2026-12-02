import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const read=p=>fs.readFileSync(new URL('../'+p,import.meta.url),'utf8');
const browser=read('web/community-browser.js'),shared=read('web/community-native.js'),html=read('web/index.html'),native=read('tools/android/CommunitySightings.java'),build=read('.github/workflows/build-android.yml');
function harness({nativeBridge=null,duplicate=false}={}){
 const data=new Map(),calls=[];
 const storage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v))};
 const p={id:'b7403d94-428f-4d11-a876-71a2e9000000',line_code:'NSL',station_code:'NS17',trainset:'851/852',model:'R151',trn:'232',direction:'Marina South Pier',observed_at:'2026-12-02T00:00:00.000Z'};
 const response=(code,value)=>({ok:code>=200&&code<300,status:code,text:async()=>JSON.stringify(value)});
 const fetch=async(url,opts)=>{calls.push({url,opts});
 if(url.endsWith('/auth/v1/signup'))return response(200,{access_token:'guest-token',refresh_token:'refresh',expires_in:3600});
 if(opts.method==='POST'&&url.includes('/rest/v1/'))return duplicate?response(409,{message:'Duplicate sighting'}):response(201,null);
 if(url.includes('&id=eq.'))return response(200,[p]);
 return response(200,[p]);};
 const window={MrtCommunityNative:nativeBridge};
 const ctx={window,localStorage:storage,fetch,navigator:{},AbortController,setTimeout,clearTimeout,console};
 vm.runInNewContext(browser,ctx);
 const bridge=window.mrtCommunityBrowserBridge;
 let seq=0;
 const call=(op,payload)=>new Promise((resolve,reject)=>{bridge.onmessage=e=>{const r=JSON.parse(e.data);r.ok?resolve(r.data):reject(Error(r.error))};bridge.postMessage(JSON.stringify({id:String(++seq),op,payload}));});
 return {calls,call,p,bridge};
}
test('existing native bridge wins over browser transport',()=>assert.equal(harness({nativeBridge:{}}).bridge,undefined));
test('public feed reads anonymously without creating a guest session',async()=>{const h=harness();assert.equal((await h.call('feed')).length,1);assert.equal(h.calls.length,1);assert.equal(h.calls[0].opts.headers.Authorization,undefined);});
test('durable privacy setting blocks uploads until enabled; anonymous session reused',async()=>{
 const h=harness();await assert.rejects(h.call('submit',h.p),/sharing disabled/);assert.equal(h.calls.length,0);
 await h.call('outbox-save',{auto:true,revision:1,queue:[]});assert.equal((await h.call('outbox-load')).auto,true);
 await h.call('submit',h.p);await h.call('submit',h.p);
 assert.equal(h.calls.filter(c=>c.url.endsWith('/auth/v1/signup')).length,1);
 const writes=h.calls.filter(c=>c.url.includes('/rest/v1/')&&c.opts.method==='POST');assert.equal(writes.length,2);assert.equal(writes[0].opts.headers.Authorization,'Bearer guest-token');
 assert.deepEqual(JSON.parse(writes[0].opts.body),h.p);
 await h.call('outbox-save',{auto:false,revision:2,queue:[]});await assert.rejects(h.call('submit',h.p),/sharing disabled/);
});
test('retry of same report UUID reconciles exact receipt',async()=>{const h=harness({duplicate:true});await h.call('outbox-save',{auto:true,revision:1});assert.equal((await h.call('submit',h.p)).submitted,true);assert.ok(h.calls.some(c=>c.url.includes('&id=eq.')));});
test('integration hooks retain live duty lifecycle and public-only native origin guard',()=>{
 for(const token of ['mrt:spotting-changed','community-browser.js','community-native.js','activePersonalDuty','mrtCommunity?.mapTag','rmkcqfidjipwfgamoiig.supabase.co'])assert.ok(html.includes(token),token);
 assert.match(shared,/setInterval\(reconnect,15000\)/);assert.match(shared,/mrtCommunityBrowserBridge/);assert.match(shared,/dutyForReport/);
 assert.match(native,/MainActivity\.isAppPage\(view\.getUrl\(\)\)/);assert.match(build,/CommunitySightings\.install\(this, web, io\)/);
 assert.doesNotMatch(browser,/sb_secret_/);assert.doesNotMatch(native,/sb_secret_/);
});
