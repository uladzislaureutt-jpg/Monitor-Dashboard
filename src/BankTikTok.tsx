import {useEffect,useRef,useState} from "react";
import {useI18n} from "./i18n";
import {loadWorkroomConfig} from "./workroom";
import {bankTikTokURL,buckets,displayBucket,loadTikTok,remember,type Bundle,type Bucket,type Run,type Cache} from "./bankTikTokData";

export function BankTikTok({token,query,reload,only,cache,open}:{token:string;query:string;reload:number;only:boolean;cache:Cache;open:(l:{label:string;url:string})=>void}){
 const {locale}=useI18n();const tr=(ru:string,be:string)=>locale==="be"?be:ru;
 const [id,setId]=useState(""), [retry,refresh]=useState(0);
 const [data,setData]=useState<{runs:Run[];bundle:Bundle|null}|null>(null);
 const [message,msg]=useState(""),[failed,fail]=useState(false),[busy,setBusy]=useState(true),[deleted,trash]=useState(false);
 const epoch=useRef(0),lock=useRef(false),selected=only?id:"";
 const labels:Record<Bucket,string>={accepted:tr("Первичные отзывы и комментарии граждан","Першасныя водгукі і каментарыі грамадзян"),comparison:tr("Сравнения банков","Параўнанні банкаў"),review:tr("Очередь проверки","Чарга праверкі"),hidden:tr("Удалённые","Выдаленыя")};
 async function call(path:string,patch?:object){
  const cfg=loadWorkroomConfig();
  if(new URL(cfg.url).origin!=="https://kcmmnngcjfmyjzzczvko.supabase.co")throw Error("identity");
  const r=await fetch(bankTikTokURL+path,{method:patch?"PATCH":"GET",headers:{Authorization:"Bearer "+token,"x-monitor-key":cfg.anonKey,...(patch?{"Content-Type":"application/json"}:{})},body:patch?JSON.stringify(patch):undefined,cache:"no-store",redirect:"error",signal:AbortSignal.timeout(25000)});
  if(r.status===401||r.status===403)window.dispatchEvent(new Event("monitor:bank-access-denied"));
  if(!r.ok)throw Error(String(r.status));return r.json();
 }
 useEffect(()=>{
  const seq=++epoch.current;setBusy(true);fail(false);setData(null);lock.current=false;
  loadTikTok(call,cache,selected).then(r=>{if(seq===epoch.current){if(r.bundle)remember(cache,r.bundle);setData(r)}})
   .catch(()=>{if(seq===epoch.current)fail(true)}).finally(()=>{if(seq===epoch.current)setBusy(false)});
  return ()=>{++epoch.current};
 },[token,cache,reload,selected,retry]);
 const b=data?.bundle;
 async function move(item_id:string,bucket:Bucket){
  if(!b||busy||lock.current)return;lock.current=true;setBusy(true);msg("");const seq=epoch.current;
  try{
   const r=await call("?run="+encodeURIComponent(b.run_id),{item_id,bucket,revision:b.revision});
   if(r.revision!==b.revision+1)throw Error("invalid receipt");
   if(seq!==epoch.current)return;
   const next={...b,revision:r.revision,decisions:{...b.decisions,[item_id]:bucket}};
   remember(cache,next);setData(s=>s?{...s,bundle:next}:s);
   msg(labels[bucket]);
  }catch(e){
   if(seq!==epoch.current)return;
   msg((e as Error).message==="409"?tr("Другой оператор уже изменил выпуск. Данные обновлены; проверьте карточку.","Іншы аператар ужо змяніў выпуск. Праверце абноўленыя даныя."):tr("Изменение не подтверждено. Сверьте обновлённые данные.","Змяненне не пацверджана. Праверце абноўленыя даныя."));
   cache.bundles.delete(b.run_id);refresh(x=>x+1);
  }finally{if(seq===epoch.current){lock.current=false;setBusy(false)}}
 }
 const subset=(b?.items||[]).filter(x=>[x.title,x.excerpt,x.topic,...x.banks].join(" ").toLocaleLowerCase().includes(query.toLocaleLowerCase().trim()));
 const stamp=(s:string)=>new Date(s).toLocaleString(locale==="be"?"be-BY":"ru-RU",{timeZone:"Europe/Minsk",dateStyle:"short",timeStyle:"short"});
 return <section className="panel bank-block" aria-label="TikTok"><div className="panel-head"><h3>6. TikTok</h3></div>
 {message&&<p role="status">{message}</p>}
 {failed?<div role="alert">{tr("Не удалось загрузить банковский TikTok.","Не ўдалося загрузіць банкаўскі TikTok.")} <button className="secondary-button" onClick={()=>refresh(x=>x+1)}>{tr("Повторить","Паўтарыць")}</button></div>:!data?<p>{tr("Загрузка…","Загрузка…")}</p>:!b?<p>{tr("Банковских выпусков TikTok пока нет.","Банкаўскіх выпускаў TikTok пакуль няма.")}</p>:<>
 {only&&<label>{tr("Выпуск","Выпуск")} <select aria-label="TikTok" disabled={busy} value={selected} onChange={e=>{setId(e.target.value);msg("");trash(false)}}><option value="">{tr("Последний","Апошні")}</option>{data.runs.map(r=><option key={r.run_id} value={r.run_id}>№{r.run_number} · {stamp(r.generated_at)}</option>)}</select></label>}
 <p>№{b.run_number} · {b.week_key} · {stamp(b.generated_at)} · {b.lookback_hours} {tr("ч","г")}</p>
 {(deleted?[...buckets,"hidden"] as Bucket[]:buckets).map(k=>{const a=subset.filter(x=>displayBucket(b,x)===k);return <section className="bank-block" key={k}><h4>{labels[k]} · {a.length}</h4>
 {a.map(i=><article className="publication" key={i.item_id}><div className="publication-meta">{i.banks.join(" · ")}{i.published_at&&" · "+stamp(i.published_at)}</div>
 <button className="publication-title" onClick={()=>open({label:"TikTok",url:i.url})}>{i.title||tr("Открыть ролик","Адкрыць ролік")}</button>
 {!!i.excerpt&&<p>{i.excerpt}</p>}{i.topic&&<small>{i.topic}</small>}
 <div className="bank-controls"><label>{tr("Раздел","Раздзел")} <select disabled={busy} value={k} onChange={e=>void move(i.item_id,e.target.value as Bucket)}>{(k==="hidden"?[...buckets,"hidden"] as Bucket[]:buckets).map(v=><option key={v} value={v}>{labels[v]}</option>)}</select></label>
 {k!=="hidden"&&<button className="secondary-button" disabled={busy} onClick={()=>void move(i.item_id,"hidden")}>{tr("Удалить","Выдаліць")}</button>}</div></article>)}</section>})}
 <button className="secondary-button" aria-pressed={deleted} onClick={()=>trash(!deleted)}>{deleted?tr("Скрыть удалённые","Схаваць выдаленыя"):tr("Показать удалённые","Паказаць выдаленыя")} ({b.items.filter(i=>displayBucket(b,i)==="hidden").length})</button>
 </>}</section>
}
