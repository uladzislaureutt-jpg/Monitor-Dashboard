// Secure transport for an authenticated user's W-Review cloud state.
import {ensureWorkroomSession,loadWorkroomConfig,loadWorkroomSession} from "./workroom";
import {syncCloudWithTransport,CLOUD_LIMIT_BYTES,type CloudWorkspaces,type CloudRow,type CloudRevision,
  type SyncBaseline,type SyncOutcome,type SyncConflictMemo} from "./wReviewCloudCore";
export {fingerprint,mergeCloudPayload,CLOUD_LIMIT_BYTES,isNonemptyWorkspace} from "./wReviewCloudCore";
export type {CloudWorkspaces,CloudRow,SyncBaseline,SyncOutcome,SyncConflictMemo} from "./wReviewCloudCore";
const baseUrl=()=>loadWorkroomConfig().url.replace(/\/+$/,"");
async function request(userId:string,path:string,init:RequestInit={}):Promise<any>{
  const session=loadWorkroomSession();
  if(!session||session.userId!==userId)throw Error("W_REVIEW_SYNC_ACCOUNT_CHANGED");
  const config=loadWorkroomConfig(),active=await ensureWorkroomSession(config,session);
  if(active.userId!==userId)throw Error("W_REVIEW_SYNC_ACCOUNT_CHANGED");
  const response=await fetch(baseUrl()+"/rest/v1/"+path,{
    ...init,headers:{apikey:config.anonKey,Authorization:"Bearer "+active.accessToken,
      "Content-Type":"application/json",...(init.headers||{})}
  });
  const raw=await response.text();
  let payload:any;try{payload=raw?JSON.parse(raw):null;}catch{payload=raw;}
  if(!response.ok)throw Error("W_REVIEW_SYNC_HTTP_"+response.status+":"+String(payload?.message||payload?.hint||raw||"").slice(0,180));
  return payload;
}
export async function fetchCloud<T>(userId:string):Promise<CloudRow<T>|null>{
  const params=new URLSearchParams({user_id:"eq."+userId,select:"revision,payload,updated_at",limit:"1"});
  const rows=await request(userId,"w_review_cloud_state?"+params.toString());
  if(!Array.isArray(rows))throw Error("W_REVIEW_SYNC_INVALID_RESPONSE");
  return rows[0]||null;
}
async function fetchCloudRevision(userId:string):Promise<CloudRevision|null>{
  const params=new URLSearchParams({user_id:"eq."+userId,select:"revision,updated_at",limit:"1"});
  const rows=await request(userId,"w_review_cloud_state?"+params.toString());
  if(!Array.isArray(rows))throw Error("W_REVIEW_SYNC_INVALID_RESPONSE");
  const row=rows[0];
  if(row&&(!Number.isSafeInteger(row.revision)||typeof row.updated_at!=="string"))
    throw Error("W_REVIEW_SYNC_INVALID_REVISION");
  return row||null;
}
export async function writeCloud<T>(userId:string,revision:number,payload:CloudWorkspaces<T>,
  expectedUpdatedAt?:string):Promise<CloudRevision|null>{
  const body=JSON.stringify(payload);
  if(new TextEncoder().encode(body).length>CLOUD_LIMIT_BYTES)
    throw Error("W_REVIEW_SYNC_TOO_LARGE");
  if(revision===0){
    const rows=await request(userId,"w_review_cloud_state?on_conflict=user_id&select=revision,updated_at",{
      method:"POST",headers:{Prefer:"resolution=ignore-duplicates,return=representation"},
      body:JSON.stringify({user_id:userId,revision:1,payload})
    });
    return Array.isArray(rows)?rows[0]||null:null;
  }
  const params=new URLSearchParams({user_id:"eq."+userId,revision:"eq."+revision,
    select:"revision,updated_at"});
  if(expectedUpdatedAt)params.set("updated_at","eq."+expectedUpdatedAt);
  const rows=await request(userId,"w_review_cloud_state?"+params.toString(),{
    method:"PATCH",headers:{Prefer:"return=representation"},
    body:JSON.stringify({revision:revision+1,payload,updated_at:new Date().toISOString()})
  });
  return Array.isArray(rows)?rows[0]||null:null;
}
export async function syncCloudOnce<T>(userId:string,local:CloudWorkspaces<T>,
  baseline:SyncBaseline|null,conflictMemo?:SyncConflictMemo|null):Promise<SyncOutcome<T>>{
  return syncCloudWithTransport(local,baseline,{
    inspect:()=>fetchCloudRevision(userId),
    read:()=>fetchCloud<T>(userId),
    write:(revision,payload,expectedUpdatedAt)=>writeCloud(userId,revision,payload,expectedUpdatedAt),
  },conflictMemo);
}
