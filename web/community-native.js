(()=>{'use strict';
const W=window,D=document;if(W.mrtCommunity)return;let seq=Math.floor(Math.random()*900000000000)+100000000000;const requests=new Map(),nativeDiagnostics={feed:'Not checked',submit:'No upload attempted'};function receiveNative(raw){try{const r=JSON.parse(raw),p=requests.get(String(r.id));if(!p)return true;requests.delete(String(r.id));clearTimeout(p.timer);const elapsed=Date.now()-p.started;nativeDiagnostics[p.op]=r.ok?'OK · '+elapsed+' ms':String(r.error||'Connection unavailable').slice(0,180);r.ok?p.resolve(r.data):p.reject(Error(r.error||'Connection unavailable'));return true;}catch(_){return false;}}W.mrtCommunityNativeResult=receiveNative;const bridge=(W.MrtCommunityNative||W.mrtCommunityBrowserBridge);if(bridge)bridge.onmessage=e=>receiveNative(e.data);function nativeCall(op,payload){return new Promise((resolve,reject)=>{const b=(W.MrtCommunityNative||W.mrtCommunityBrowserBridge);if(!b){nativeDiagnostics[op]='Community transport unavailable';reject(Error('Community connection unavailable'));return}const id=String(++seq),started=Date.now(),timer=setTimeout(()=>{requests.delete(id);nativeDiagnostics[op]=op+' · native reply timed out';reject(Error(nativeDiagnostics[op]));},op.startsWith('outbox-')?8000:op.endsWith('submit')?90000:35000);requests.set(id,{resolve,reject,timer,started,op});nativeDiagnostics[op]='Requesting…';try{b.onmessage=e=>receiveNative(e.data);b.postMessage(JSON.stringify({id,op,payload}))}catch(e){clearTimeout(timer);requests.delete(id);nativeDiagnostics[op]=op+' · bridge send failed';reject(Error(nativeDiagnostics[op]))}})}
const h=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sg=t=>new Date(t).toLocaleTimeString('en-SG',{timeZone:'Asia/Singapore',hour:'2-digit',minute:'2-digit',hour12:false});
const sday=t=>new Date(new Date(t).getTime()+28800000).toISOString().slice(0,10);
const allowed=['NSL','EWL','CG','NEL','CCL','DTL','TEL','BP','SE','SW','PE','PW'];
let client=null,loading=null,channel=null,session=null,feed=[],state='Not connected',rt=false,checked=0,busy=false,dialog=null,pendingId=null,submitting=false,filter='',feedTimer,updated=0;
const sharedIds=new Set(),shareStates=new Map(),queue=[];let sending=false,shareTimer=null,nextSend=0,shareGeneration=0,refreshFailures=0;
const outboxKey='mrt.community.public.outbox.v1',MAX_QUEUE=64;let revision=0,mirror=Promise.resolve(false),storageWarning='',storageOK=true,startup=null,ready=false;const consentKey='mrt.community.public.autoShare.';let memoryConsent=new Map();
function snapshot(){return {revision:++revision,auto:autoEnabled(),nextSend,queue:queue.map(q=>({...q})),states:[...shareStates].slice(-200)}}
function persistOutbox(){const snap=snapshot();let local=false;try{localStorage.setItem(outboxKey,JSON.stringify(snap));local=true;}catch(_){}storageOK=local;storageWarning=local?'':'Local storage unavailable · saving native backup';if((W.MrtCommunityNative||W.mrtCommunityBrowserBridge)){mirror=mirror.catch(()=>false).then(async()=>{try{const r=await nativeCall('outbox-save',snap);if(!r?.saved)throw Error('Native save failed');if(snap.revision===revision){storageOK=true;storageWarning='';}return true;}catch(_){if(snap.revision===revision&&!local){storageOK=false;storageWarning='Storage unavailable · pending uploads are not safely saved';}return false;}});}else mirror=Promise.resolve(false);return local;}
function parseLocal(){try{return JSON.parse(localStorage.getItem(outboxKey)||'{}')}catch(_){return {};}}
function restoreSnapshot(saved){if(!saved||typeof saved!=='object')return;revision=Math.max(revision,Number(saved.revision)||0);if(typeof saved.auto==='boolean')memoryConsent.set(consentId(),saved.auto);nextSend=Math.max(0,Math.min(Date.now()+120000,Number(saved.nextSend)||0));queue.length=0;shareStates.clear();for(const [id,msg] of (Array.isArray(saved.states)?saved.states:[]).slice(-200)){if(typeof id==='string'&&typeof msg==='string')shareStates.set(id,msg)}for(const q of (Array.isArray(saved.queue)?saved.queue:[]).slice(0,MAX_QUEUE)){if(typeof q.id!=='string'||typeof q.payload!=='string')continue;try{const p=JSON.parse(q.payload);if(!Number.isFinite(Date.parse(p.observed_at)))continue;if(!autoEnabled()){shareStates.set(q.id,'Not shared · automatic sharing stopped');continue;}if(Date.now()-Date.parse(p.observed_at)>=1800000){shareStates.set(q.id,'Saved locally · community sharing window expired');continue;}const attempts=Math.max(0,Number(q.attempts)||0);queue.push({...q,generation:shareGeneration,attempts,retryAt:Math.max(0,Math.min(Date.now()+120000,Number(q.retryAt)||0)),submissionId:q.submissionId||(!attempts?newId():null)});shareStates.set(q.id,'Pending · reconnecting');}catch(_){}}}
async function restoreOutbox(){const local=parseLocal();restoreSnapshot(local);const rev=revision;try{if((W.MrtCommunityNative||W.mrtCommunityBrowserBridge)){const native=await nativeCall('outbox-load');if(revision===rev&&native&&typeof native.auto==='boolean'&&(Number(native.revision)||0)>=(Number(local.revision)||0))restoreSnapshot(native);}}catch(_){}ready=true;persistOutbox();scheduleQueue();}
function newId(){const c=W.crypto;if(!c||typeof c.getRandomValues!=='function')return null;if(typeof c.randomUUID==='function')return c.randomUUID();const b=c.getRandomValues(new Uint8Array(16));b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;const x=Array.from(b,n=>n.toString(16).padStart(2,'0')).join('');return x.slice(0,8)+'-'+x.slice(8,12)+'-'+x.slice(12,16)+'-'+x.slice(16,20)+'-'+x.slice(20);}
function exactReport(p,r){return r.status!=='hidden'&&['line_code','station_code','trainset','model','trn','direction'].every(k=>(p[k]??null)===(r[k]??null))&&Date.parse(p.observed_at)===Date.parse(r.observed_at);}
function retryable(e){const msg=String(e?.message||'');return /Please wait before reporting again|Hourly report limit reached|HTTP (408|425|429|5\d\d)\b/i.test(msg)||!(/HTTP \d{3}\b|Duplicate sighting|outside allowed window/i.test(msg));}
function accountId(){return session?.user?.id||'';}
function isGuest(){return !session||session.user?.is_anonymous===true;}
function consentId(){return isGuest()?'guest-device':accountId();}
let guestLogin=null;const preparing=new Set();
function autoEnabled(){const id=consentId();if(!id)return false;if(memoryConsent.has(id))return memoryConsent.get(id)===true;try{return localStorage.getItem(consentKey+id)!=='no'}catch(_){return false}}
function cancelQueue(){shareGeneration++;clearTimeout(shareTimer);shareTimer=null;while(queue.length){const q=queue.shift();shareStates.set(q.id,'Not shared · automatic sharing stopped');}persistOutbox();updateShareLabels();}
function setAuto(value){const id=consentId();if(!id)return;memoryConsent.set(id,!!value);try{localStorage.setItem(consentKey+id,value?'yes':'no')}catch(_){}if(!value)cancelQueue();else persistOutbox();safe(notify);}
function updateShareLabels(){D.querySelectorAll('[data-community-status]').forEach(el=>{const id=el.dataset.communityStatus;el.textContent=shareStates.get(id)||'';el.hidden=!el.textContent;});}
function setShareState(id,msg){shareStates.set(id,msg);persistOutbox();updateShareLabels();}
function scheduleQueue(){if(!ready||sending||shareTimer!==null||!queue.length||D.hidden||!autoEnabled()||!isLive())return;shareTimer=setTimeout(()=>{shareTimer=null;drainQueue()},Math.max(0,nextSend-Date.now(),(queue[0].retryAt||0)-Date.now()));}
function removeQueued(q){const i=queue.indexOf(q);if(i>=0)queue.splice(i,1);}
async function drainQueue(){
 if(!ready||sending||!queue.length||D.hidden||!isLive())return;
 const q=queue[0],valid=()=>autoEnabled()&&q.generation===shareGeneration&&queue.includes(q)&&isLive()&&!D.hidden;
 if(!valid()){if(!autoEnabled()||q.generation!==shareGeneration){removeQueued(q);setShareState(q.id,'Not shared · automatic sharing stopped');}scheduleQueue();return;}
 const p=candidate(currentRecord(q.id));if(!p||JSON.stringify(p)!==q.payload){removeQueued(q);setShareState(q.id,'Saved locally · sighting changed or sharing window expired');scheduleQueue();return;}
 if(Date.now()<Math.max(nextSend,q.retryAt||0)){scheduleQueue();return;}
 sending=true;
 try{
  // Legacy queued attempts predate stable IDs; reconcile conservatively before upgrading.
  if(!q.submissionId&&q.attempts>0){const rows=await nativeCall('feed');if(!valid())return;if(Array.isArray(rows)&&rows.some(r=>exactReport(p,r))){removeQueued(q);sharedIds.add(q.id);setShareState(q.id,'Matching report received by community');requestRefresh();return;}if(!Array.isArray(rows)||rows.length>=150)throw Error('Legacy receipt unavailable');}
  if(!q.submissionId)q.submissionId=newId();
  if(!q.submissionId)throw Error('Secure submission ID unavailable');
  if(!valid()||JSON.stringify(candidate(currentRecord(q.id)))!==q.payload)return;
  q.attempts=(q.attempts||0)+1;nextSend=Date.now()+11000;q.retryAt=nextSend;
  setShareState(q.id,'Syncing with community…');
  const durable=await mirror;
  if(!valid()||JSON.stringify(candidate(currentRecord(q.id)))!==q.payload)return;
  if(!storageOK&&!durable)throw Error('Storage unavailable · upload paused');
  // The native mirror also stores the privacy setting. Do not submit unless it acknowledged this snapshot.
  if(!durable)throw Error('Community outbox unavailable · upload paused');
  await nativeCall('submit',{...p,id:q.submissionId});removeQueued(q);sharedIds.add(q.id);setShareState(q.id,'Shared with community');requestRefresh();
 }catch(e){
  if(!queue.includes(q)||q.generation!==shareGeneration||!autoEnabled())return;
  const msg=String(e.message||'Connection unavailable').slice(0,150);
  if(retryable(e)){q.retryAt=Date.now()+Math.min(120000,15000*2**Math.min(3,Math.max(0,(q.attempts||1)-1)));setShareState(q.id,'Pending · retrying automatically · '+msg);}
  else{removeQueued(q);setShareState(q.id,'Saved locally · '+msg);}
 }finally{sending=false;persistOutbox();scheduleQueue();}
}
async function onSaved(e){
 if(e.detail?.action!=='save'||!e.detail?.id)return;
 if(startup)await startup;
 const id=String(e.detail.id),p=candidate(currentRecord(id));
 if(sharedIds.has(id)||shareStates.has(id)||queue.some(q=>q.id===id))return;
 if(!autoEnabled()){setShareState(id,'Saved privately · community sharing off');return;}
 if(!p){setShareState(id,'Saved locally · not eligible for community sharing');return;}
 if(queue.length>=MAX_QUEUE){setShareState(id,'Saved locally · community queue full');return;}
 queue.push({id,owner:accountId(),payload:JSON.stringify(p),generation:shareGeneration,attempts:0,retryAt:0,submissionId:newId()});
 setShareState(id,'Pending · automatic sharing');scheduleQueue();
}

const safe=(fn,def=null)=>{try{return fn()}catch(_){return def}};
function isLive(){return !safe(()=>W.mrtSpotIntegrity?.sim(),false)&&!W.mrtRailHistory?.active?.()&&!W.mrtExplorerReplay?.active?.();}
function station(line,code){return safe(()=>LINES[line]?.stations.find(s=>s[0]===code)?.[1],null)||code;}
function candidate(s,matchOnly=false){if(!s||!isLive()||!allowed.includes(s.line)||!s.set||!['manual','gps'].includes(s.integrity)||!Number.isFinite(s.at)||(!matchOnly&&Date.now()-s.at>1800000)||s.at>Date.now()||s.movement==='depot-transfer')return null;
 const st=safe(()=>LINES[s.line].stations.find(x=>x[1]===s.st||x[0]===s.st));if(!st)return null;
 const trainset=String(s.set).toUpperCase().replace(/\s+/g,'');if(!/^[A-Z0-9][A-Z0-9 /-]{0,23}$/.test(trainset))return null;
 const model=String(s.model||'').toUpperCase();const trn=/^\d{1,4}$/.test(String(s.slot||''))?String(s.slot):null;
 // Direction is selected station name or known app direction only, never free-form notes.
 const direction=typeof s.dir==='string'&&safe(()=>LINES[s.line].stations.some(x=>x[1]===s.dir),false)?s.dir:null;
 return {line_code:s.line,station_code:st[0],trainset,model:/^[A-Z0-9][A-Z0-9 -]{0,23}$/.test(model)?model:null,trn,direction,observed_at:new Date(s.at).toISOString()};}
function currentRecord(id){return safe(()=>W.spotLog().find(r=>String(r.id)===String(id)),null)}
function visible(){return feed.filter(r=>Date.now()-Date.parse(r.observed_at)<21600000&&r.status!=='hidden');}
function freshRows(){return visible().filter(r=>r.status==='community_reported'&&Date.now()-Date.parse(r.observed_at)<=1800000&&Date.parse(r.observed_at)<=Date.now()&&allowed.includes(r.line_code));}
function row(r,runDetail=false){return `<div class="mrt-community-row" style="--c:var(--${allowed.includes(r.line_code)?r.line_code:'NSL'})"><div><span class="code" style="background:var(--c)">${h(r.line_code)}</span> ${safe(()=>W.mrtSpotFleetFace?.(r.line_code,{set:r.trainset,model:r.model}),"")||""}<b>${h(r.trainset)}</b> ${h(r.model||'')}${r.trn?' · TRN '+h(r.trn):''}</div><small>${h(station(r.line_code,r.station_code))}${r.direction?' · Towards '+h(r.direction):''} · ${h(sg(r.observed_at))} SGT</small><small>${r.status==='disputed'?'Disputed report':!runDetail&&Date.now()-Date.parse(r.observed_at)>1800000?'Older community report':(runDetail?(isOwnReport(r)?'Matches your spotting':'Community spotting'):'Community reported')}${runDetail&&r.duty_end?' · scheduled duty until '+h(sg(r.duty_end))+(r.cached?' · cached report':''):''}</small></div>`}
function setRows(rows,runDetail=false){return rows.map(r=>row(r,runDetail)).join('')}
// The anonymous public feed has no author IDs. Only an exact local record match is labelled as yours.
function isOwnReport(r){return safe(()=>W.spotLog().some(s=>{const p=candidate(s,true);return !!p&&['line_code','station_code','trainset','model','trn','direction'].every(k=>(p[k]??null)===(r[k]??null))&&Date.parse(p.observed_at)===Date.parse(r.observed_at);}),false);}
function communityState(){if(!(W.MrtCommunityNative||W.mrtCommunityBrowserBridge)&&!checked)return 'Community connection unavailable';if(refreshFailures>0&&refreshFailures<3)return 'Reconnecting…';return rt&&checked&&Date.now()-checked<120000&&!/offline|unavailable/i.test(state)?'Realtime connected':checked&&Date.now()-checked<120000&&!/offline|unavailable/i.test(state)?'Online · refreshing':/offline|unavailable/i.test(state)?'Offline':'Connecting…';}
function communitySummary(){const rows=visible(),live=communityState();return `<div class="mrt-community-summary-head"><div><h2>Community sightings</h2><small class="mrt-community-connection"><i class="mrt-community-dot" data-state="${live.startsWith('Realtime')||live.startsWith('Online')?'online':live==='Offline'?'offline':'pending'}"></i>${h(live)} · ${rows.length} recent ${rows.length===1?'report':'reports'}</small></div><button type="button" class="btn ghost" data-community="open-feed">View all ›</button></div>${rows.length?setRows(rows.slice(0,3)):`<p class="hint">${live==='Offline'?'Reconnecting automatically. Personal spotting still works offline.':checked?'No recent sightings. New reports from enthusiasts will appear here.':'Connecting to the community database…'}</p>`}<div class="mrt-community-sharing"><div><b>${autoEnabled()?'Automatic sharing on':'Private spotting'}</b><small>${autoEnabled()?'New eligible train reports are public automatically. No account needed. Notes and GPS stay private.':'New sightings stay on this device.'}</small></div><button type="button" class="btn ghost" data-community="account">Privacy</button></div>`;}
function paintCommunitySummary(){const home=D.getElementById('mrtCommunityHome'),map=D.getElementById('mrtCommunityMap'),board=D.getElementById('mrtCommunityBoard'),live=communityState(),n=visible().length;if(home)home.innerHTML=communitySummary();if(map){map.textContent='Community · '+(live==='Offline'?'Offline':(live==='Connecting…'||live==='Reconnecting…')?live:n+' '+(n===1?'report':'reports'));map.dataset.state=live.startsWith('Realtime')||live.startsWith('Online')?'online':live==='Offline'?'offline':'pending';map.title=live+' · '+(autoEnabled()?'Automatic sharing on':'Sharing off');}if(board)board.innerHTML=`<button type="button" class="btn ghost" data-community="open-feed"><span>Community · ${h(live)}</span><b>${n} recent ${n===1?'report':'reports'} ›</b></button>`+(W.mrtDeployment?.summaryHTML()||'');}
function notify(){updated++;const root=D.getElementById('mrtCommunityFeed');if(root)root.innerHTML=feedHTML();paintCommunitySummary();safe(()=>{mDirty=true;});safe(()=>W.dispatchEvent(new CustomEvent('mrt:community-updated')));}
function feedHTML(){const all=visible(),rows=filter?all.filter(r=>r.line_code===filter):all;return `<div class="hm-h"><h2>Community sightings </h2><button class="btn ghost" type="button" data-community="refresh">Refresh</button></div><p class="hint">${h(state)}${checked?' · checked '+h(sg(checked))+' SGT':''} · ${all.length} recent reports${all.length>=150?' (latest 150 shown)':''}</p><p class="hint">Feed: ${h(nativeDiagnostics.feed)} · Upload: ${h(nativeDiagnostics.submit)}${queue.length?' · '+queue.length+' pending':''}</p>${storageWarning?'<p class="hint" role="status">'+h(storageWarning)+'</p>':''}<div class="mrt-community-actions"><button class="btn ghost" type="button" data-community="account">${isGuest()?'Community settings':'Community account'}</button><label>Line <select aria-label="Community line" id="mrtCommunityLine"><option value="">All lines</option>${allowed.map(c=>`<option value="${c}"${filter===c?' selected':''}>${c}</option>`).join('')}</select></label></div><p class="hint">Only trains reported by users. These are not verified GPS positions. ${autoEnabled()?'Automatic sharing on · eligible new sightings are shared when saved.':'Private spotting · community sharing disabled in settings.'} Your notes and personal location stay private. ${queue.length?'Pending uploads: '+queue.length+' · retry automatically within the 30-minute reporting window.':''}</p>${W.mrtDeployment?.historyHTML()||''}${setRows(rows.slice(0,12))||'<p class="hint">No recent reports'+(checked?' for this selection.':' loaded yet.')+'</p>'}${rows.length>12?'<p class="hint">Showing latest 12 of '+rows.length+' reports for this filter.</p>':''}`;}
async function refresh(){if(busy||D.hidden)return;busy=true;try{const j=await nativeCall('feed');if(!Array.isArray(j))throw Error('Invalid feed');feed=j;checked=Date.now();refreshFailures=0;state='Connected · auto refresh';safe(()=>mergeDutyCache(j));}catch(e){refreshFailures++;state=(refreshFailures<3?'Reconnecting · last loaded reports':checked?'Offline · last loaded reports':'Connection unavailable')+' · '+String(e.message||'Network error').slice(0,120);}finally{busy=false;safe(notify);scheduleQueue();}}
let deploymentBusy=false;
async function refreshDeployment(){if(deploymentBusy||D.hidden||!W.mrtDeployment)return;deploymentBusy=true;try{const rows=await nativeCall('deployment-feed');W.mrtDeployment.updateReports(rows);notify();}catch(_){}finally{deploymentBusy=false;}}
async function reportDeployment(b){if(!isLive()||b.disabled)return;const host=b.closest('section'),msg=host?.querySelector('[data-deployment-feedback]');b.disabled=true;try{if(msg)msg.textContent='Submitting community deployment report…';await nativeCall('deployment-submit',{line_code:b.dataset.deployLine,trn:b.dataset.deploySlot,service_day:b.dataset.deployDay,duty_start:Number(b.dataset.deployStart),status:b.dataset.deployStatus});if(msg)msg.textContent='Report submitted · community evidence';await refreshDeployment();}catch(e){if(msg)msg.textContent=String(e.message||'Report unavailable');}finally{b.disabled=false;}}
function requestRefresh(){clearTimeout(feedTimer);feedTimer=setTimeout(refresh,350);}
async function connect(){if(!bridge)throw Error('Community connection unavailable');return true;}
function dialogClose(){if(submitting)return;dialog?.close();}
function openDialog(){if(!dialog){dialog=D.createElement('dialog');dialog.className='mrt-community-dialog';dialog.setAttribute('aria-labelledby','mrtCommunityTitle');D.body.append(dialog);dialog.addEventListener('cancel',e=>{e.preventDefault();dialogClose()});dialog.addEventListener('click',e=>{if(e.target===dialog)dialogClose()});dialog.addEventListener('close',()=>{dialog.innerHTML='';});}renderDialog();if(!dialog.open)dialog.showModal();}
function status(msg){const el=D.getElementById('mrtCommunityStatus');if(el)el.textContent=msg;}
function renderDialog(){dialog.innerHTML='<div class="mrt-community-dialog-head"><h2 id="mrtCommunityTitle">Community privacy</h2><button type="button" class="btn ghost" data-community="close">Close</button></div><p class="hint">Guest mode · no email, password or registration required.</p><label class="toggle"><input type="checkbox" id="mrtCommunityAuto" '+(autoEnabled()?'checked':'')+'> Automatically share new eligible sightings</label><p class="hint">On by default. A private guest identity is created on the first eligible submission. Station, line, trainset, optional TRN, direction and observation time are public for up to six hours. Downloaded anonymous trainset reports can remain cached on this device until the scheduled duty ends. Personal notes and GPS stay private. Imports, edits and simulations are excluded. Turning off sharing stops future submissions, not reports already sent.</p><p id="mrtCommunityStatus" role="status" class="hint"></p><p class="hint">Shared MRT Spotter community. Personal logs remain on this device.</p>';}
async function auth(e){e.preventDefault();}
D.addEventListener('submit',e=>{if(e.target.id==='mrtCommunityAuth')auth(e)});
D.addEventListener('change',e=>{if(e.target.id==='mrtCommunityLine'){filter=e.target.value;notify();}else if(e.target.id==='mrtCommunityAuto'){setAuto(e.target.checked);status(e.target.checked?'Automatic sharing enabled for new sightings.':'Automatic sharing disabled.');}});
D.addEventListener('click',e=>{const b=e.target.closest('[data-community]');if(!b)return;const a=b.dataset.community;if(a==='account')openDialog();else if(a==='open-feed'){if(typeof W.mrtOpenDirectorySpot==='function')W.mrtOpenDirectorySpot('sightings');else D.getElementById('hmSpot')?.click();requestAnimationFrame(()=>D.getElementById('mrtCommunityFeed')?.scrollIntoView({block:'start'}));}else if(a==='close')dialogClose();else if(a==='refresh'){refresh();refreshDeployment();}else if(a==='deployment-report')reportDeployment(b);});
function section(title,rows,runDetail=false){return rows.length?`<section class="mrt-community-inline"><b>${h(title)}</b>${setRows(rows.slice(0,3),runDetail)}<p class="hint">Reported location/time only; not confirmed live position.</p></section>`:''}
function stationHTML(name){if(!isLive())return '';return section('Recent community sightings',visible().filter(r=>station(r.line_code,r.station_code)===name));}
// Duty identity is separate from the six-hour community feed. No server privacy changes.
// Only retain anonymous reports downloaded on this device, and only while their scheduled working is active.
const dutyCacheKey='mrt.community.public.dutyEvidence.v1', DAY_MS=86400000, MAX_DUTY_AGE=30*3600000;
const dutyCache=new Map();
const reportKey=r=>String(r.id||[r.line_code,r.trn,r.trainset,r.observed_at,r.station_code].join('|'));
const validDutyReport=r=>!!r&&allowed.includes(r.line_code)&&/^\d{1,4}$/.test(String(r.trn||''))&&Number(r.trn)>0&&typeof r.trainset==='string'&&r.trainset.length>0&&r.trainset.length<=24&&Number.isFinite(Date.parse(r.observed_at))&&Date.parse(r.observed_at)<=Date.now()&&Date.now()-Date.parse(r.observed_at)<=MAX_DUTY_AGE;
function loadDutyCache(){safe(()=>{const rows=JSON.parse(localStorage.getItem(dutyCacheKey)||'[]');if(Array.isArray(rows))for(const r of rows.slice(0,1000))if(validDutyReport(r)&&r.status==='community_reported')dutyCache.set(reportKey(r),r);});}
loadDutyCache();
function saveDutyCache(){safe(()=>localStorage.setItem(dutyCacheKey,JSON.stringify([...dutyCache.values()].sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at)).slice(0,1000))));}
function mergeDutyCache(rows){
  const current=new Set(rows.map(reportKey)),floor=rows.length>=150?Math.min(...rows.map(r=>Date.parse(r.observed_at)).filter(Number.isFinite)):Infinity;
  for(const [key,r] of dutyCache){const age=Date.now()-Date.parse(r.observed_at);if(!validDutyReport(r)||(!current.has(key)&&age<21600000&&Date.parse(r.observed_at)>=floor)||(!current.has(key)&&age<21600000&&rows.length<150))dutyCache.delete(key);}
  for(const r of rows){const key=reportKey(r);if(!validDutyReport(r)||r.status!=='community_reported'){dutyCache.delete(key);continue;}dutyCache.set(key,{id:r.id,line_code:r.line_code,station_code:r.station_code,trainset:r.trainset,model:r.model,trn:r.trn,direction:r.direction,observed_at:r.observed_at,status:r.status});}
  if(isLive())for(const [key,r] of dutyCache){const d=dutyForReport(r);if(d.block&&Date.now()>=d.block.end)dutyCache.delete(key);}
  while(dutyCache.size>1000){const oldest=[...dutyCache.entries()].sort((a,b)=>Date.parse(a[1].observed_at)-Date.parse(b[1].observed_at))[0];dutyCache.delete(oldest[0]);}
  saveDutyCache();
}
const isoShift=(iso,n)=>new Date(Date.parse(iso+'T00:00:00Z')+n*DAY_MS).toISOString().slice(0,10);
const baseMs=iso=>Date.parse(iso+'T00:00:00+08:00');
const slotOf=tid=>{const p=String(tid||'').split('_');return p.length>=4&&/^\d+$/.test(p.at(-1))&&/^\d+$/.test(p.at(-2))?Number(p.at(-2)):0;};
// A long gap in one TRN's schedule may represent a different working, not a normal turnback.
// Keep ordinary turnbacks, split gaps of 90 min or more; do not infer a physical train through a long withdrawal.
const dutyBlocksByList=new WeakMap();
function blocksFor(line,iso,slot){
  const list=safe(()=>typeof ttTripsDay==='function'?ttTripsDay(line,iso):null,null);
  if(!Array.isArray(list))return null;
  let by=dutyBlocksByList.get(list);if(!by){by=new Map();const all=new Map();for(const t of list){const n=slotOf(t.tid),end=Number(t.s)+Number(t.p?.end);if(!n||!Number.isFinite(t.s)||!Number.isFinite(end)||end<t.s)continue;if(!all.has(n))all.set(n,[]);all.get(n).push({start:t.s,end});}for(const [n,trips] of all){const blocks=[];for(const t of trips.sort((a,b)=>a.start-b.start)){const last=blocks.at(-1);if(!last||t.start-last.end>=5400)blocks.push({...t});else last.end=Math.max(last.end,t.end);}by.set(n,blocks);}dutyBlocksByList.set(list,by);}
  return (by.get(Number(slot))||[]).map(b=>({iso,start:baseMs(iso)+b.start*1000,end:baseMs(iso)+b.end*1000}));
}
function dutyForReport(r){
  const at=Date.parse(r.observed_at),day=sday(at),prev=isoShift(day,-1);
  const lists=[blocksFor(r.line_code,day,r.trn),blocksFor(r.line_code,prev,r.trn)];
  const known=lists.some(Array.isArray)||safe(()=>typeof TT!=='undefined'&&!!TT?.lines?.[r.line_code],false);
  const matches=lists.flatMap(x=>x||[]).filter(b=>at>=b.start&&at<=b.end);
  // Overlapping service-day duties are ambiguous; never carry the set across either.
  if(matches.length!==1)return {known,block:null};
  return {known,block:matches[0]};
}
function activeDutyReport(r,iso){
  if(!isLive()||!validDutyReport(r)||r.status!=='community_reported')return null;
  const now=Date.now(),at=Date.parse(r.observed_at),d=dutyForReport(r);
  if(d.block){const b=d.block;if(now<b.start||now>=b.end)return null;
    const currentIso=safe(()=>sgNow().iso,sday(now));
    if(iso&&iso!==b.iso&&iso!==currentIso)return null;
    return {...r,duty_end:b.end,duty_day:b.iso};}
  // If GTFS is not available, retain the original 30-minute safety fallback.
  if(!d.known&&now-at<=1800000&&(!iso||sday(at)===iso))return {...r};
  return null;
}
function dutyRows(iso,line,slot){
  if(!isLive())return [];
  const combined=new Map(dutyCache);
  for(const r of feed){const key=reportKey(r);if(r.status==='community_reported')combined.set(key,r);else combined.delete(key);}
  const present=new Set(feed.map(reportKey));
  return [...combined.values()].filter(r=>(!line||r.line_code===line)&&(!slot||Number(r.trn)===Number(slot))).map(r=>{const a=activeDutyReport(r,iso);return a?{...a,cached:!present.has(reportKey(r))||/offline|unavailable/i.test(state)}:null;}).filter(Boolean).sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at));
}
function activePersonalDuty(s,iso){
 if(!s||!isLive()||!Number.isFinite(s.at)||s.at>Date.now())return false;
 const r={line_code:s.line,trn:s.slot,observed_at:new Date(s.at).toISOString()};const d=dutyForReport(r);const now=Date.now();
 if(d.block)return now>=d.block.start&&now<d.block.end+120000&&(!iso||iso===d.block.iso||iso===safe(()=>sgNow().iso,sday(now)));
 // A live-map observation can be just outside the published duty (terminal dwell or delayed trip).
 return now-s.at<=1800000&&(!iso||sday(s.at)===iso);
}
function reportsForRun(line,slot,iso){if(!/^\d{1,4}$/.test(String(slot||''))||Number(slot)<=0)return [];return dutyRows(String(iso).slice(0,10),line,slot);}
function runEvidence(line,slot,iso){const rows=reportsForRun(line,slot,iso),sets=[...new Set(rows.map(r=>String(r.trainset).toUpperCase().replace(/\s+/g,'')))];return {rows,sets,conflict:sets.length>1};}
// Index once per second (or feed refresh), not once per train per rendered frame.
let mapTagIndex=null;
function mapTag(line,t,iso){
 if(!isLive()||!t||t.added||t.testing||t.extTest||!t.ref?.tid||safe(()=>W.mrtSpotIdentity?.group(line),false))return null;
 const slot=slotOf(t.ref.tid);if(!slot)return null;
 const now=Date.now(),tick=Math.floor(now/1000);
 if(!mapTagIndex||mapTagIndex.iso!==iso||mapTagIndex.updated!==updated||mapTagIndex.tick!==tick){
  const by=new Map();for(const r of dutyRows(iso)){const k=r.line_code+'|'+Number(r.trn);if(!by.has(k))by.set(k,[]);by.get(k).push(r);}
  mapTagIndex={iso,updated,tick,by};
 }
 const rows=(mapTagIndex.by.get(line+'|'+slot)||[]).filter(r=>now<(r.duty_end||Date.parse(r.observed_at)+1800000));
 if(!rows.length||new Set(rows.map(r=>String(r.trainset).toUpperCase().replace(/\s+/g,''))).size!==1)return null;
 const r=rows[0];return {kind:'spot',set:r.trainset,model:r.model||'',source:'community'};
}
function runText(line,slot,iso){const e=runEvidence(line,slot,iso);if(!e.rows.length)return '';if(e.conflict)return 'Conflicting community sightings';const r=e.rows[0];return (isOwnReport(r)?'Matches your spotting: ':'Community spotting: ')+r.trainset+' · '+station(r.line_code,r.station_code)+' '+sg(r.observed_at)+' '+(r.duty_end?' · duty until '+sg(r.duty_end):'')+(r.cached?' · cached report':'');}
function runHTML(line,slot,iso){const e=runEvidence(line,slot,iso);return section(e.conflict?'Conflicting community sightings · this TRN':'Community spotting · this TRN',e.rows,true);}
function recentReports(lines,iso){if(!isLive())return [];return freshRows().filter(r=>(!lines||lines.includes(r.line_code))&&(!iso||sday(r.observed_at)===iso)).sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at)).map(r=>({...r,station_name:station(r.line_code,r.station_code),matchesLocal:isOwnReport(r)}));}
function fleetSummaryHTML(lines,iso){if(!isLive())return '';const rows=dutyRows(iso).filter(r=>!lines||lines.includes(r.line_code)),n=new Set(rows.map(r=>r.line_code+'|'+r.trainset)).size;return rows.length?section(n+' recently reported trainset'+(n===1?'':'s')+' · active duties',rows,true):'<p class="hint">No recent community sightings for this fleet.</p>';}
function fleetHTML(n,lines){if(!isLive())return '';const active=dutyRows(safe(()=>sgNow().iso,sday(Date.now()))).filter(r=>lines.includes(r.line_code)&&String(r.trainset)===String(n));return active.length?section('Community spotting · active duty',active,true):section('Recent community sightings',visible().filter(r=>lines.includes(r.line_code)&&String(r.trainset)===String(n)));}
function shareStatus(s){const v=shareStates.get(String(s.id))||'';return `<small class="hint" data-community-status="${h(s.id)}" role="status"${v?'':' hidden'}>${h(v)}</small>`;}
W.mrtCommunity={html:()=>`<section id="mrtCommunityFeed">${feedHTML()}</section>`,shareStatus,stationHTML,runHTML,runText,runEvidence,mapTag,activePersonalDuty,recentReports,fleetSummaryHTML,fleetHTML,refresh,inspect:()=>({reports:visible().length,connected:communityState().startsWith('Online')||communityState().startsWith('Realtime'),realtime:rt,signedIn:!!session&&!isGuest(),guestIdentity:'managed by platform transport',automaticSharing:autoEnabled(),queued:queue.length,diagnostics:{...nativeDiagnostics},connectionState:communityState(),storageWarning,storageOK})};
W.addEventListener('mrt:spotting-changed',onSaved);
function init(){startup=restoreOutbox();paintCommunitySummary();refresh();refreshDeployment();const reconnect=()=>{if(!D.hidden){refresh();refreshDeployment();if(queue.length&&!storageOK)persistOutbox();scheduleQueue();}};setInterval(reconnect,15000);D.addEventListener('visibilitychange',reconnect);W.addEventListener('online',reconnect);scheduleQueue();}
if(D.readyState==='loading')D.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
