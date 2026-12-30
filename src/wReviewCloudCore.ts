// Pure merge logic shared with Node regressions, no Tauri or network imports.
export type CloudWorkspaces<T>={
  names:string[];slots:T[];
};
export type CloudRow<T>={
  revision:number;payload:CloudWorkspaces<T>;updated_at:string;
};
export type CloudRevision={revision:number;updated_at:string};
export type SyncBaseline={revision:number;fingerprint:string;updatedAt?:string};
// Only a deterministic merge conflict is memoized, not a network/CAS failure.
// No draft bodies are stored here and the accepted baseline stays unchanged.
export type SyncConflictMemo={
  localFingerprint:string;baselineFingerprint:string;remoteBaseline:SyncBaseline;
  detail:string;
};
export type SyncOutcome<T>={
  kind:"uploaded"|"downloaded"|"merged"|"unchanged"|"conflict";
  payload:CloudWorkspaces<T>;baseline:SyncBaseline;detail?:string;conflictMemo?:SyncConflictMemo;
};
export const CLOUD_LIMIT_BYTES=4_800_000;
const MAX_ITEMS=30;
const MAX_SAMPLES=5;

function canonical(value:any):string{
  if(value===null||typeof value!=="object")return JSON.stringify(value)??"null";
  if(Array.isArray(value))return "["+value.map(v=>canonical(v)).join(",")+"]";
  return "{"+Object.keys(value).filter(k=>value[k]!==undefined).sort()
    .map(k=>JSON.stringify(k)+":"+canonical(value[k])).join(",")+"}";
}
export function fingerprint(value:unknown):string{
  // Postgres jsonb may reorder object keys. Compare canonical content, not
  // incidental JS serialization order.
  const str=canonical(value);
  let h1=2166136261,h2=2166136261;
  for(let i=0;i<str.length;i++){
    const code=str.charCodeAt(i);
    h1=Math.imul(h1^code,16777619);
    h2=Math.imul(h2^(code+i),16777619);
  }
  return [str.length,h1>>>0,h2>>>0].join(":");
}
const equal=(a:unknown,b:unknown)=>canonical(a)===canonical(b);
const own=(v:unknown)=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:{};
const articleCount=(s:any)=>Array.isArray(s?.items)?s.items.length:0;
export function isNonemptyWorkspace(s:any):boolean{
  return articleCount(s)>0||Boolean(String(s?.topic||"").trim())||
    Boolean(String(s?.reviewText||"").trim())||Boolean(s?.editorialMap);
}
function mergeSamples(local:any,remote:any){
  const both=[...(Array.isArray(local)?local:[]),...(Array.isArray(remote)?remote:[])];
  const seen=new Map<string,any>();
  const usedTexts=new Set<string>();
  const byId=new Map<string,string>();
  for(const x of both){
    const key=String(x?.id||"");
    const source=String(x?.text||"").trim();
    if(byId.has(key)&&byId.get(key)!==source)return null;
    byId.set(key,source);
    // The same author document may have been imported separately on each
    // computer with different locally generated IDs. Its text is identical,
    // so it still counts as ONE distinct style sample.
    if(usedTexts.has(source))continue;
    usedTexts.add(source);
    seen.set(key,x);
  }
  if(seen.size>MAX_SAMPLES)return null;
  return [...seen.values()];
}
function mergeWorkspace(local:any,remote:any):{value:any|null;reason?:string}{
  if(equal(local,remote))return {value:local};
  if(!isNonemptyWorkspace(local))return {value:remote};
  if(!isNonemptyWorkspace(remote))return {value:local};
  // Separate articles can be combined WITHOUT throwing away any Evidence.
  // But existing analyses/drafts cannot be rebuilt by concatenation, and
  // repeated IDs may refer to different edits; both are explicit conflicts.
  const a=Array.isArray(local.items)?local.items:[],b=Array.isArray(remote.items)?remote.items:[];
  const byId=new Map<string,any>(a.map((x:any)=>[String(x.id),x]));
  for(const item of b){
    const id=String(item.id);
    if(byId.has(id)&&!equal(byId.get(id),item))
      return {value:null,reason:"Один материал отредактирован по-разному на двух компьютерах."};
    if(!byId.has(id))byId.set(id,item);
  }
  if(byId.size>MAX_ITEMS)
    return {value:null,reason:"Объединённый пул превысил безопасный предел 30 материалов."};
  if(local.topic&&remote.topic&&local.topic!==remote.topic)
    return {value:null,reason:"В одном слоте находятся две разные темы."};
  if(local.reviewText&&remote.reviewText&&local.reviewText!==remote.reviewText)
    return {value:null,reason:"На двух устройствах сохранены разные варианты итогового обзора."};
  if(local.editorialMap&&remote.editorialMap&&!equal(local.editorialMap,remote.editorialMap))
    return {value:null,reason:"На двух устройствах отличаются рассчитанные тенденции."};
  // If material sets differ, the previously calculated trends cannot claim to
  // cover both sets. Stop instead of silently discarding an editorial dossier.
  if((local.editorialMap||remote.editorialMap)&&!equal(a,b))
    return {value:null,reason:"Для объединения пулов нужно сохранить обе рассчитанные карты тенденций отдельно."};
  const keys=["tasks","exclusions","targetChars","density","selectedTrendIds","reviewVariants"];
  for(const key of keys){
    const x=local[key],y=remote[key];
    if(x!==undefined&&y!==undefined&&!equal(x,y)){
      const defaults:Record<string,unknown>={tasks:[""],exclusions:"",targetChars:3000,
        density:{quotes:"moderate",headlines:"moderate",experts:"moderate"},
        selectedTrendIds:[],reviewVariants:{}};
      if(!equal(x,defaults[key])&&!equal(y,defaults[key]))
        return {value:null,reason:"В теме отличаются редакционные настройки ("+key+")."};
    }
  }
  const winner={...remote,...local,items:[...byId.values()],
    topic:local.topic||remote.topic,
    reviewText:local.reviewText||remote.reviewText,
    editorialMap:local.editorialMap||remote.editorialMap
  };
  return {value:winner};
}
export function mergeCloudPayload<T>(local:CloudWorkspaces<T>,remote:CloudWorkspaces<T>):
  {value:CloudWorkspaces<T>|null;reason?:string}{
  if(equal(local,remote))return {value:remote};
  if(!Array.isArray(local?.slots)||!Array.isArray(remote?.slots)||
     local.slots.length!==3||remote.slots.length!==3)
    return {value:null,reason:"Несовместимый формат облачных рабочих тем."};
  // A home machine and an office machine often both use "Тема 1" for
  // DIFFERENT subjects. Preserve both completed drafts and their Evidence
  // by relocating one complete subject to a jointly vacant slot. Never
  // silently reassign when all three slots are occupied.
  const localSlots=[...local.slots] as any[];
  const localNames=[...local.names];
  for(let i=0;i<3;i++){
    const lhs=localSlots[i],rhs=remote.slots[i] as any;
    if(!isNonemptyWorkspace(lhs)||!isNonemptyWorkspace(rhs)||
       !lhs.topic||!rhs.topic||lhs.topic===rhs.topic)continue;
    const free=[0,1,2].find(j=>j!==i&&!isNonemptyWorkspace(localSlots[j])&&
      !isNonemptyWorkspace(remote.slots[j]));
    if(free===undefined)continue;
    localSlots[free]=lhs;
    localNames[free]=localNames[i];
    localSlots[i]=rhs;
    localNames[i]=remote.names[i];
  }
  const ls=own(local.slots[0]),rs=own(remote.slots[0]);
  const samples=mergeSamples(ls.samples,rs.samples);
  if(!samples)return {value:null,reason:"В профилях устройств более пяти образцов или разные редакции одного образца."};
  if(ls.styleProfile&&rs.styleProfile&&ls.styleProfile!==rs.styleProfile)
    return {value:null,reason:"На устройствах разные построенные профили авторского стиля."};
  const values:any[]=[];
  for(let i=0;i<3;i++){
    const result=mergeWorkspace(localSlots[i],remote.slots[i]);
    if(!result.value)return {value:null,reason:"Тема "+(i+1)+": "+result.reason};
    values.push(result.value);
  }
  const profile=ls.styleProfile||rs.styleProfile||"";
  const owner=ls.styleProfile?ls:rs;
  // A previously built style is valid only if the merged set of author
  // texts is unchanged. Do not silently mark a stale profile as ready.
  const ownerTexts=Array.isArray(owner.samples)?owner.samples.map((x:any)=>String(x.text||"")).sort():[];
  const mergedTexts=samples.map((x:any)=>String(x.text||"")).sort();
  const contract=equal(ownerTexts,mergedTexts)?Number(owner.styleContract||0):0;
  const slots=values.map(v=>({...v,samples,styleProfile:profile,styleContract:contract}));
  const names=remote.names.map((n,i)=>n.startsWith("Тема ")&&localNames[i]?localNames[i]:n);
  return {value:{names,slots}};
}

// The cloud row is versioned atomically. An unchanged revision is enough to
// skip sending the large payload; only first connection/remote changes need it.
// The timestamp additionally protects against delete/recreate of a revision.
export type CloudSyncTransport<T>={
  inspect:()=>Promise<CloudRevision|null>;
  read:()=>Promise<CloudRow<T>|null>;
  write:(revision:number,payload:CloudWorkspaces<T>,expectedUpdatedAt?:string)=>Promise<CloudRevision|null>;
};
function acceptedBase(row:CloudRevision,payload:CloudWorkspaces<unknown>):SyncBaseline{
  return {revision:row.revision,fingerprint:fingerprint(payload),updatedAt:row.updated_at};
}
function sameRevision(base:SyncBaseline,row:CloudRevision):boolean{
  return base.revision===row.revision&&Boolean(base.updatedAt)&&base.updatedAt===row.updated_at;
}
function conflicted<T>(local:CloudWorkspaces<T>,base:SyncBaseline,detail:string):SyncOutcome<T>{
  return {kind:"conflict",payload:local,baseline:base,detail};
}
export async function syncCloudWithTransport<T>(local:CloudWorkspaces<T>,
  baseline:SyncBaseline|null,transport:CloudSyncTransport<T>,
  conflictMemo?:SyncConflictMemo|null):Promise<SyncOutcome<T>>{
  const localFp=fingerprint(local);
  const baselineFp=fingerprint(baseline);
  if(conflictMemo||baseline?.updatedAt){
    const head=await transport.inspect();
    if(head&&conflictMemo&&conflictMemo.localFingerprint===localFp&&
      conflictMemo.baselineFingerprint===baselineFp&&sameRevision(conflictMemo.remoteBaseline,head)){
      return {...conflicted(local,baseline||conflictMemo.remoteBaseline,conflictMemo.detail),conflictMemo};
    }
    if(head&&baseline&&sameRevision(baseline,head)){
      if(baseline.fingerprint===localFp)return {kind:"unchanged",payload:local,baseline};
      const saved=await transport.write(head.revision,local,head.updated_at);
      if(saved)return {kind:"uploaded",payload:local,baseline:acceptedBase(saved,local)};
      return conflicted(local,baseline,"Облачная версия изменилась одновременно с локальной. Повторите синхронизацию.");
    }
  }
  // No usable baseline, or a remote change: read the complete canonical row.
  // Do not trust the preceding revision probe for data read later.
  let remote=await transport.read();
  if(!remote){
    const created=await transport.write(0,local);
    if(created)return {kind:"uploaded",payload:local,baseline:acceptedBase(created,local)};
    remote=await transport.read();
    if(!remote)throw Error("W_REVIEW_SYNC_RACE_RETRY");
  }
  const remoteFp=fingerprint(remote.payload);
  const remoteBase=acceptedBase(remote,remote.payload);
  if(localFp===remoteFp)return {kind:"unchanged",payload:local,baseline:remoteBase};
  if(baseline&&baseline.fingerprint===localFp)
    return {kind:"downloaded",payload:remote.payload,baseline:remoteBase};
  // Legacy baseline has revision only; preserve its former comparison for
  // this first read, then every accepted baseline records the server timestamp.
  if(baseline&&baseline.revision===remote.revision&&
    (!baseline.updatedAt||baseline.updatedAt===remote.updated_at)){
    const saved=await transport.write(remote.revision,local,remote.updated_at);
    if(saved)return {kind:"uploaded",payload:local,baseline:acceptedBase(saved,local)};
    return conflicted(local,baseline,"Облачная версия изменилась одновременно с локальной. Повторите синхронизацию.");
  }
  const merged=mergeCloudPayload(local,remote.payload);
  if(!merged.value){
    const detail=merged.reason||"Облачные изменения требуют ручной проверки.";
    return {...conflicted(local,baseline||remoteBase,detail),
      conflictMemo:{localFingerprint:localFp,baselineFingerprint:baselineFp,remoteBaseline:remoteBase,detail}};
  }
  if(fingerprint(merged.value)===remoteFp)
    return {kind:"downloaded",payload:remote.payload,baseline:remoteBase};
  const saved=await transport.write(remote.revision,merged.value,remote.updated_at);
  if(!saved)return conflicted(local,baseline||remoteBase,"Другой компьютер обновил облако во время объединения.");
  return {kind:"merged",payload:merged.value,baseline:acceptedBase(saved,merged.value)};
}
