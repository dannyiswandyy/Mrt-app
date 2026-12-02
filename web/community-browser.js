/* Browser counterpart to the origin-scoped Android community bridge. */
(()=>{"use strict";
if(window.MrtCommunityNative||window.mrtCommunityBrowserBridge)return;
const API="https://rmkcqfidjipwfgamoiig.supabase.co";
const KEY="sb_publishable_JQKfXf-no7GlmF6FWDyYsw_lWLdOQcl";
const TABLE="/rest/v1/mrt_community_sightings",DEP="/rest/v1/mrt_community_deployment";
const SESSION="mrt.community.public.guest.v1",OUTBOX="mrt.community.public.browserMirror.v1";
const fields=["id","line_code","station_code","trainset","model","trn","direction","observed_at"];
const select=fields.join(",")+",status";
let serial=Promise.resolve();
function read(k){try{return JSON.parse(localStorage.getItem(k)||"null")}catch(_){return null}}
function write(k,v){const raw=JSON.stringify(v);localStorage.setItem(k,raw);if(localStorage.getItem(k)!==raw)throw Error("Storage unavailable")}
async function request(path,body,token){
 const headers={apikey:KEY,Accept:"application/json"};
 if(token)headers.Authorization="Bearer "+token;
 if(body!==undefined){headers["Content-Type"]="application/json";if(path.startsWith("/rest/v1/"))headers.Prefer="return=minimal";}
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
 try{
 const response=await fetch(API+path,{method:body===undefined?"GET":"POST",headers,body:body===undefined?undefined:JSON.stringify(body),signal:controller.signal,credentials:"omit",redirect:"error",cache:"no-store"});
 const raw=await response.text();let data=null;try{data=raw?JSON.parse(raw):null}catch(_){}
 if(!response.ok){const error=Error("HTTP "+response.status+" · "+String(data?.message||data?.msg||data?.error_description||"Request rejected").slice(0,140));error.status=response.status;throw error;}
 return data;
 }finally{clearTimeout(timer);}
}
async function getSession(force=false){
 let saved=read(SESSION);if(!force&&saved?.access_token&&saved.expires>Date.now()+60000)return saved.access_token;
 let data;
 if(saved?.refresh_token){try{data=await request("/auth/v1/token?grant_type=refresh_token",{refresh_token:saved.refresh_token});}catch(e){if(e.status!==400&&e.status!==401)throw e;}}
 if(!data)data=await request("/auth/v1/signup",{});
 if(!data?.access_token||!data.refresh_token)throw Error("Guest authentication unavailable");
 write(SESSION,{access_token:data.access_token,refresh_token:data.refresh_token,expires:data.expires_at?data.expires_at*1000:Date.now()+(data.expires_in||3600)*1000});
 return data.access_token;
}
async function submit(path,p){
 const privacy=()=>{if(read(OUTBOX)?.auto!==true)throw Error("HTTP 403 · Automatic sharing disabled");};
 const isSpot=path===TABLE;if(isSpot)privacy();
 let token=await getSession();if(isSpot)privacy();
 try{await request(path,p,token);}catch(e){
 if(e.status!==401)throw e;token=await getSession(true);if(isSpot)privacy();await request(path,p,token);}
 return {submitted:true};
}
async function spot(p){
 if(!p||!(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(p.id||"")))throw Error("HTTP 400 · Invalid submission ID");
 const body=Object.fromEntries(fields.map(k=>[k,p[k]??null]));
 try{return await submit(TABLE,body)}catch(e){
 if(e.status===403&&read(OUTBOX)?.auto!==true)throw e;
 const rows=await request(TABLE+"?select="+select+"&id=eq."+encodeURIComponent(body.id)+"&limit=1");
 if(Array.isArray(rows)&&rows.length===1&&fields.every(k=>k==="observed_at"?Date.parse(rows[0][k])===Date.parse(body[k]):(rows[0][k]??null)===(body[k]??null)))return {submitted:true};
 throw e;
 }
}
function exclusive(fn){const run=()=>navigator.locks?.request?navigator.locks.request("mrt-community-public-write",fn):fn();const result=serial.then(run,run);serial=result.catch(()=>{});return result;}
async function dispatch(op,p){
 switch(op){
 case "outbox-load":return read(OUTBOX)||{};
 case "outbox-save":if(!p||typeof p.auto!=="boolean"||!Number.isFinite(p.revision)||JSON.stringify(p).length>120000)throw Error("Invalid outbox");write(OUTBOX,p);return {saved:true};
 case "feed":return request(TABLE+"?select="+select+"&order=observed_at.desc&limit=150");
 case "deployment-feed":return request(DEP+"?select=id,line_code,trn,service_day,duty_start,status,reported_at&order=reported_at.desc&limit=1000");
 case "submit":return exclusive(()=>spot(p));
 case "deployment-submit":return exclusive(()=>submit(DEP,Object.fromEntries(["line_code","trn","service_day","duty_start","status"].map(k=>[k,p[k]]))));
 default:throw Error("Unsupported community request");
 }
}
window.mrtCommunityBrowserBridge={onmessage:null,postMessage(raw){
 const q=JSON.parse(raw);if(!/^\d{1,12}$/.test(q.id||"")||raw.length>131072)throw Error("Invalid request");
 const reply=r=>this.onmessage?.({data:JSON.stringify({id:q.id,...r})});
 Promise.resolve().then(()=>dispatch(q.op,q.payload)).then(data=>reply({ok:true,data}),e=>reply({ok:false,error:String(e.message||"Connection unavailable").slice(0,180)}));
}};
})();
