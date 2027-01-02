import {threadTypes,threadType,threadLink,filterThreads,type ThreadType,type ThreadQueue} from "./bankThreadsData";
import { bankSectionOrder } from "./bankEditorialOrder";
import { BankTikTok } from "./BankTikTok";
import { newCache, socialPart } from "./bankTikTokData";
import { BankSocialControl } from "./BankSocialControl";
import { BankControl } from "./BankControl";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { desktopApi } from "./api";
import { useReportWorkspace } from "./reportWorkspace";
import { loadWorkroomConfig } from "./workroom";

type Link = { label: string; url: string };
type Card = { id: string; title: string; source: string; text: string; sections: number[];
  links: Link[]; kind: "story" | "article" | "direction"; topic?: string; published?: string;
  lead?: string; full_text?: string; text_status?: "full" | "partial" | "missing" | string;
  text_source?: string; text_length?: number; retrieved_at?: string | null; text_hash?: string | null;
  original_url?: string; origin?: string;
  editorial_rank_by_section?: Partial<Record<"1"|"2"|"3",number>>;
  editorial_topic_id_by_section?: Partial<Record<"1"|"2"|"3",string>> };
type Draft = { run_id: string; mode: string; start: string; end: string; items: Card[] };
const url = "https://caskauzffgfjxiwiexhf.supabase.co/functions/v1/bank-drafts";
import { ReportView } from "./views/ReportView";
import { TranscriptionView } from "./views/TranscriptionView";
import { useI18n } from "./i18n";
import "./bank.css";
type Run = {run_id:string;window_end:string;window_start:string};
type Mark = "clear"|"flag"|"hidden";
type Page = "dashboard"|"archive"|"report"|"analytics"|"sources"|"data"|"audio";
const date=(v:string)=>new Date(v).toLocaleDateString("ru-RU",{timeZone:"Europe/Minsk"});
export function BankDrafts({token,room,query,administrator=false}:{token:string;room:ReactNode;query:string;administrator?:boolean}){
 const {locale,t}=useI18n();
 const tr=(ru:string,be:string)=>locale==="be"?be:ru;
 const report=useReportWorkspace();
 const [page,setPage]=useState<Page>("dashboard");
 const [runs,setRuns]=useState<Run[]>([]);
 const [draft,setDraft]=useState<Draft|null>(null);
 const [rid,setRid]=useState("");
 const [filter,setFilter]=useState("all");
 const [source,setSource]=useState("");
 const [marks,setMarks]=useState<Record<string,Mark>>({});
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState(false);
 const [reload,refresh]=useState(0);
 const [part,setPart]=useState(0);
 const [socialReload,refreshSocial]=useState(0);
 const socialOnly=page==="dashboard"&&socialPart(part);
 const tiktokCache=useMemo(newCache,[token]);
 const labels=[tr("Все разделы","Усе раздзелы"),tr("Национальный банк Беларуси","Нацыянальны банк Беларусі"),tr("Беларусбанк и другие банки","Беларусбанк і іншыя банкі"),tr("Экспертные оценки и экономика Беларуси","Экспертныя ацэнкі і эканоміка Беларусі"),tr("Международные рынки и банки","Міжнародныя рынкі і банкі")];
 const menu:[Page,string,string][]=[["dashboard","▦",t("nav.dashboard")],["archive","▤",t("nav.archive")],["report","✎",t("nav.report")],["analytics","◫",t("nav.analytics")],["sources","◎",t("nav.sources")],["audio","◍",tr("Транскрипция","Транскрыпцыя")],["data","⇩",t("nav.data")]];
 async function request(path:string,body?:object){
   const cfg=loadWorkroomConfig();
   if(new URL(cfg.url).origin!=="https://kcmmnngcjfmyjzzczvko.supabase.co")throw Error();
   const r=await fetch(url+path,{method:body?"PATCH":"GET",body:body?JSON.stringify(body):undefined,
    headers:{Authorization:"Bearer "+token,"x-monitor-key":cfg.anonKey,"Content-Type":"application/json"},
    cache:"no-store",redirect:"error",signal:AbortSignal.timeout(25000)});
   if(r.status===401||r.status===403)window.dispatchEvent(new Event("monitor:bank-access-denied"));
   if(!r.ok)throw Error();
   return r.json();
 }
 useEffect(()=>{
   if(socialOnly){setBusy(false);setError(false);return}
   let current=true;
   setBusy(true);setError(false);setDraft(null);
   Promise.all([request("?list=1"),request("?marks=1&run="+encodeURIComponent(rid))]).then(([list,result])=>{
     if(!current)return;
     if(!Array.isArray(list.runs)||result.draft&&result.draft.schema!=="bank.draft.v1")throw Error();
     setRuns(list.runs);setDraft(result.draft);
     setMarks(Object.fromEntries((result.states||[]).map((m:{item_id:string;state:Mark})=>[m.item_id,m.state])));
   }).catch(()=>{if(current)setError(true)}).finally(()=>{if(current)setBusy(false)});
   return ()=>{current=false};
 },[token,rid,reload,socialOnly]);
 const all=draft?.items||[];
 const active=all.filter(c=>!marks[c.id]||marks[c.id]==="clear");
 const articles=active.filter(c=>c.kind==="article");
 const sources=Array.from(new Set(articles.map(c=>c.source))).sort();
 const flagged=all.filter(c=>marks[c.id]==="flag").length;
 const hidden=all.filter(c=>marks[c.id]==="hidden").length;
 function go(next:Page){
   if(next==='data'&&!administrator)return;
   if(next==="dashboard")setRid("");
   setPage(next);setSource("");setPart(0);setFilter("all");
   document.querySelector(".bank-main")?.scrollTo(0,0);
   window.scrollTo(0,0);
 }
 function chosen(c:Card){return report.items.find(x=>x.title===c.title&&x.url===c.links[0].url)}
 async function mark(c:Card,state:Mark){
   if(!draft||busy)return;
   setBusy(true);setError(false);
   try{
     await request("?run="+encodeURIComponent(draft.run_id),{item_id:c.id,state});
     setMarks(prev=>({...prev,[c.id]:state}));
   }catch{setError(true)}finally{setBusy(false)}
 }
 function toggle(c:Card){
   const prev=chosen(c);
   if(prev){report.remove(prev.documentUid);return}
   const refs=c.kind==="article"?"":"\n\n"+c.links.map(l=>l.label+" — "+l.url).join("\n");
   if(c.kind!=="article"||!draft){report.addManualItem({title:c.title,source:c.source,region:"",text:(c.lead??c.text)+refs,url:c.links[0].url,quality:"partial"});return}
   // New drafts keep the card lead and the publisher's full text separately.
   // Legacy drafts had only the lead for web articles; never label it full just
   // because it is long. Legacy Telegram bodies were already preserved intact.
   const legacyTelegram=c.full_text===undefined&&(/telegram/i.test(c.source)||/https?:\/\/t\.me\//i.test(c.links[0].url));
   const status=c.full_text===undefined?(legacyTelegram?"full":"partial"):(c.text_status==="full"&&c.full_text.trim()?"full":(c.full_text.trim()||c.text_status==="partial"||c.text_status==="missing")?(c.text_status==="missing"?"missing":"partial"):"partial");
   const fullText=c.full_text!==undefined?c.full_text:(legacyTelegram?c.text:"");
   const cardText=c.lead??c.text;
   report.addManualItem({
     documentUid:`bank:${draft.run_id}:${c.id}`, title:c.title, source:c.source, region:"",
     text:(status==="missing"?cardText:fullText)||cardText, url:c.links[0].url, quality:status,
     metadata:{ sourceOrigin:status==="full"?"contract":"excerpt", textStatus:status,
       textSource:c.text_source||(legacyTelegram?"telegram_public":"legacy_bank_lead"), textLength:c.text_length??((status==="missing"?cardText:fullText)||cardText).length,
       textHash:c.text_hash??null, retrievedAt:c.retrieved_at??null, bankRunId:draft.run_id, bankItemId:c.id },
   });
 }
 function open(l:Link){if(/^https?:\/\//i.test(l.url))void desktopApi.openUrl(l.url).catch(()=>setError(true))}
  function rich(c:Card){
   const body=c.lead??c.text;
   let offset=0;const output:ReactNode[]=[];
   c.links.forEach((l,i)=>{
    const pos=body.indexOf(l.label,offset);
    if(pos<0||!l.label)return;
    output.push(body.slice(offset,pos),<button className="bank-link" key={i} onClick={()=>open(l)}>{l.label}</button>);
    offset=pos+l.label.length;
   });
   return [...output,body.slice(offset)];
 }
 function card(c:Card){
   const flag=marks[c.id]==="flag",removed=marks[c.id]==="hidden",added=chosen(c);
   return <article className={"publication-card"+(flag?" flagged":"")} key={c.id}>
      <div className="publication-meta"><button className="bank-link" onClick={()=>open(c.links[0])}>{c.source}</button>
        {c.published&&date(c.published)} {c.kind==="story"?tr("Сюжет","Сюжэт"):c.kind==="direction"?tr("Направление","Напрамак"):""}
        {c.kind==="article"&&(c.text_status==="full"||c.full_text!==undefined)&&<span className={`bank-text-status ${c.text_status==="full"?"full":"partial"}`}>{c.text_status==="full"?tr("полный текст","поўны тэкст"):tr("частичный текст","частковы тэкст")}</span>}
       {flag&&tr("Нерелевантно?","Нерэлевантна?")}</div>
     {c.kind==="article"?<button className="publication-title" onClick={()=>open(c.links[0])}>{c.title}</button>:<h3>{c.title}</h3>}
     <div className="bank-text">{rich(c)}</div>
     <div className="publication-actions">
       <button className={added?"secondary-button":"primary-button"} disabled={!report.ready||(!added&&(flag||removed))} onClick={()=>toggle(c)}>{added?tr("Убрать из обзора","Прыбраць з агляду"):tr("В обзор","У агляд")}</button>
       {!removed&&<button className="secondary-button" style={{color:"#b63032"}} disabled={busy} aria-pressed={flag} onClick={()=>void mark(c,flag?"clear":"flag")}>⚑ {flag?tr("Снять флажок","Зняць сцяжок"):tr("Нерелевантно?","Нерэлевантна?")}</button>}
       <button className="ghost-button" disabled={busy} onClick={()=>void mark(c,removed?"clear":"hidden")}>{removed?tr("Восстановить","Аднавіць"):tr("Удалить из выпуска","Выдаліць з выпуску")}</button>
       {added&&(removed||flag)&&<small>{tr("Осталось в редакторе","Засталося ў рэдактары")}</small>}
     </div>
   </article>
 }
  const visible=all.filter(c=>(!source||c.source===source)&&[c.title,c.source,c.lead??c.text,c.text,c.topic].join(" ").toLowerCase().includes(query.trim().toLowerCase())&&
   (filter==="hidden"?marks[c.id]==="hidden":filter==="flag"?marks[c.id]==="flag":marks[c.id]!=="hidden"&&(filter==="all"||c.kind===filter)));
 function block(i:number){
   const group=bankSectionOrder(visible.filter(c=>c.sections.includes(i)),i);
   const topics=Array.from(new Set(group.filter(c=>c.kind==="story").map(c=>c.title).concat(group.flatMap(c=>c.topic?[c.topic]:[]))));
   const single=tr("Самостоятельные материалы","Самастойныя матэрыялы");
   const extras=group.filter(c=>c.kind!=="story"&&!c.topic);
   return <section className="panel bank-block" key={i}>
     <div className="panel-head"><h3>{i}. {labels[i]}</h3><b>{group.length}</b></div>
     {!group.length&&<p>{tr("Нет материалов по выбранным условиям","Няма матэрыялаў паводле выбраных умоў")}</p>}
     {i!==4?group.map(card):<>
       {topics.filter(t=>group.some(c=>c.title===t&&c.kind==="story")).map(topic=>{
         const related=group.filter(c=>c.topic===topic);
         return <div className="bank-block" key={topic}>{group.filter(c=>c.kind==="story"&&c.title===topic).map(card)}
           {!!related.length&&<details><summary>{tr("Публикации по теме","Публікацыі па тэме")} · {related.length}</summary>{related.map(card)}</details>}</div>
       })}
       {topics.filter(t=>!group.some(c=>c.title===t&&c.kind==="story")).map(topic=><div key={topic}><h3>{topic==="Самостоятельные материалы"?single:topic}</h3>{topic==="Самостоятельные материалы"&&extras.filter(c=>c.kind==="direction").map(card)}{group.filter(c=>c.topic===topic).map(card)}</div>)}
       {extras.filter(c=>c.kind!=="direction"||!topics.includes("Самостоятельные материалы")).map(card)}
     </>}
   </section>
 }
 function nav(m:typeof menu[number]){
   const [id,icon,label]=m;
   return id==='data'&&!administrator?null:<button key={id} className={"nav-item"+(page===id?" active":"")} onClick={()=>go(id)}><span className="nav-icon">{icon}</span>{label}{id==="report"&&!!report.items.length&&<span className="report-count-badge">{report.items.length}</span>}</button>
 }
 const metrics=[[articles.length,tr("публикаций","публікацый")],[sources.length,tr("источников","крыніц")],[active.filter(c=>c.kind==="story").length,tr("сюжетов","сюжэтаў")],[flagged,tr("с флажком","са сцяжком")],[report.items.length,tr("в редакторе","у рэдактары")]];
 return <div className="layout">
   <aside className="sidebar"><div className="nav-label">{t("nav.label")}</div>{menu.slice(0,5).map(nav)}{room}{menu.slice(5).map(nav)}<div className="sidebar-spacer"/><button className="side-status side-status-button" disabled={!administrator} onClick={()=>go("data")}><span className={"status-dot"+(busy?" pulse":"")}/><div><b>Bank-BB</b><small>{draft?date(draft.end):"Supabase"}</small></div></button></aside>
   <main className="content bank-main">{page==="report"?<ReportView bank bankAdministrator={administrator}/>:page==="audio"?<TranscriptionView/>:<div className="view-stack">
    <section className="view-heading"><div><div className="eyebrow dark">BANK-BB</div><h2>{page==="dashboard"?tr("Мониторинг банковского сектора","Маніторынг банкаўскага сектара"):menu.find(x=>x[0]===page)?.[2]}</h2>
     {draft&&!socialPart(part)&&<p>{tr("Выпуск","Выпуск")} · {date(draft.start)} – {date(draft.end)} · {draft.mode==="reviewed"?tr("После редактуры","Пасля рэдагавання"):tr("Автоматический отбор","Аўтаматычны адбор")}</p>}</div>
     <button className="secondary-button" disabled={busy} onClick={()=>socialOnly?refreshSocial(x=>x+1):refresh(x=>x+1)}>{busy?tr("Загрузка…","Загрузка…"):tr("Обновить","Абнавіць")}</button></section>
    {administrator&&page==="data"&&<><BankControl token={token} labels={labels} done={()=>{setRid("");refresh(x=>x+1)}}/><BankSocialControl token={token}/></>}
    {error&&<div role="alert" className="panel">{tr("Действие не выполнено. Проверьте подключение и обновите данные.","Дзеянне не выканана. Праверце падключэнне і абнавіце даныя.")}</div>}
    {!socialPart(part)&&!busy&&!draft&&!error&&<div className="panel">{tr("Выпусков пока нет","Выпускаў пакуль няма")}</div>}
    {page==="archive"&&<select className="bank-select" value={rid||runs[0]?.run_id||""} onChange={e=>setRid(e.target.value)}>{runs.map(r=><option key={r.run_id} value={r.run_id}>{date(r.window_start)} – {date(r.window_end)} · {r.run_id}</option>)}</select>}
    {draft&&!socialPart(part)&&<div className="kpi-grid" style={{gridTemplateColumns:"repeat(5,minmax(0,1fr))"}}>{metrics.map(([n,label])=><div key={label} className="kpi"><strong>{n}</strong><span>{label}</span></div>)}</div>}
      {(page==="dashboard"||page==="archive")&&<>
       <div className="bank-controls">{(page==="dashboard"?[...labels,"Threads","TikTok"]:labels).map((l,i)=><button key={i} className={part===i?"primary-button":"secondary-button"} aria-pressed={part===i} onClick={()=>{setPart(i);if(socialPart(i)){setFilter("all");setSource("")}}}>{l}</button>)}
       {!socialPart(part)&&<select className="bank-select" value={filter} onChange={e=>setFilter(e.target.value)}>
       <option value="all">{tr("Все материалы","Усе матэрыялы")}</option><option value="story">{tr("Сюжеты","Сюжэты")}</option><option value="article">{tr("Публикации","Публікацыі")}</option><option value="flag">⚑ {tr("С флажком","Са сцяжком")} ({flagged})</option><option value="hidden">{tr("Удалённые","Выдаленыя")} ({hidden})</option></select>}
       {source&&<button className="secondary-button" onClick={()=>setSource("")}>{source} ×</button>}</div>
       {draft&&!socialPart(part)&&(part?[part]:[1,2,3,4]).map(block)}
       {page==="dashboard"&&(part===5||part===0&&!source&&["all","article"].includes(filter))&&<BankThreads token={token} query={query} reload={reload+socialReload} only={part===5} open={open}/>}
       {page==="dashboard"&&(part===6||part===0&&!source&&["all","article"].includes(filter))&&<BankTikTok key={token} token={token} query={query} reload={reload+socialReload} only={part===6} cache={tiktokCache} open={open}/>}</>}
      {draft&&<>
      {page==="analytics"&&<section className="panel bank-block"><p>{tr("Без удалённых и отмеченных флажком. Одна публикация может входить в несколько разделов.","Без выдаленых і пазначаных сцяжком. Адна публікацыя можа ўваходзіць у некалькі раздзелаў.")}</p>{[1,2,3,4].map(i=>{
        const n=articles.filter(c=>c.sections.includes(i)).length;
        return <div key={i}><b>{labels[i]} · {n}</b><progress style={{width:"100%"}} max={articles.length||1} value={n}/></div>})}</section>}
      {page==="sources"&&<section className="panel bank-block">{sources.map(s=><button key={s} className="publication-title" onClick={()=>{go("archive");setSource(s)}}>{s} · {articles.filter(c=>c.source===s).length}</button>)}</section>}
      {administrator&&page==="data"&&<section className="panel bank-block"><h3>Bank-BB · Supabase</h3><p>{draft.run_id} · {all.length} {tr("материалов","матэрыялаў")}</p><p>{tr("Выпусков в архиве","Выпускаў у архіве")} · {runs.length}</p><button className="secondary-button" onClick={()=>{go("archive");setFilter("hidden")}}>{tr("Удалённые","Выдаленыя")} · {hidden}</button></section>}
    </>}
   </div>}</main>
 </div>
}

type BankPost={code:string;url:string;text:string;published:string|null;banks:string[];
 likes:number|null;views:number|null;replies:number|null;reposts:number|null;quotes:number|null;
 is_reply?:boolean|null;queue?:"review"|"approved";parent_url?:string|null;root_url?:string|null};
type ThreadRun={run_id:string;collected:string};
type ThreadData={runs:ThreadRun[];bundle:(ThreadRun & {items:BankPost[]})|null};
function BankThreads({token,query,reload,only,open}:{token:string;query:string;reload:number;only:boolean;open:(l:Link)=>void}){
 const {locale}=useI18n();
 const tr=(ru:string,be:string)=>locale==="be"?be:ru;
 const [run,setRun]=useState("");
 const [data,setData]=useState<ThreadData|null>(null);
 const [failed,setFailed]=useState(false);
 const [retry,again]=useState(0);
 const [kind,setKind]=useState<ThreadType|"all">("all");
 const [queue,setQueue]=useState<ThreadQueue|"all">("all");
 const report=useReportWorkspace();
 const selected=only?run:"";
 useEffect(()=>{
   let current=true;
   setData(null);setFailed(false);
   async function load(){
     const cfg=loadWorkroomConfig();
     if(new URL(cfg.url).origin!=="https://kcmmnngcjfmyjzzczvko.supabase.co")throw Error();
     const r=await fetch("https://caskauzffgfjxiwiexhf.supabase.co/functions/v1/bank-threads?run="+encodeURIComponent(selected),{
       headers:{Authorization:"Bearer "+token,"x-monitor-key":cfg.anonKey},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(25000)});
     if(r.status===401||r.status===403)window.dispatchEvent(new Event("monitor:bank-access-denied"));
   if(!r.ok)throw Error();
     const result=await r.json();
     if(!Array.isArray(result.runs)||result.bundle&&!Array.isArray(result.bundle.items))throw Error();
     if(current)setData(result);
   }
   load().catch(()=>{if(current)setFailed(true)});
   return ()=>{current=false};
 },[token,reload,selected,retry]);
 const stamp=(v:string)=>new Date(v).toLocaleString("ru-RU",{timeZone:"Europe/Minsk",dateStyle:"short",timeStyle:"short"});
 const posts=filterThreads(data?.bundle?.items||[],query,queue);
 const labels:Record<ThreadType,string>={post:tr("Исходные посты","Зыходныя допісы"),reply:tr("Комментарии к постам","Каментарыі да допісаў"),unknown:tr("Не определено","Не вызначана")};
 const counts=Object.fromEntries(threadTypes.map(v=>[v,posts.filter(p=>threadType(p)===v).length]));
 const shown=kind==="all"?posts:posts.filter(p=>threadType(p)===kind);
 function card(p:BankPost){
       const title=p.banks.join(" · ")||tr("Банки Беларуси","Банкі Беларусі");
       const prev=report.items.find(x=>x.url===p.url);
       // The producer can provide already-recorded canonical relations. Do not
       // infer a parent from neighboring cards, text, counters or URL structure.
       const parent=threadType(p)==="reply"?threadLink(p.parent_url,p.code):null;
       const root=threadType(p)==="reply"?threadLink(p.root_url,p.code):null;
       return <article className="publication-card" key={p.code}>
         <div className="publication-meta"><button className="bank-link" onClick={()=>open({label:"Threads",url:p.url})}>{p.url.split("/")[3]}</button>
           {p.published&&stamp(p.published)}</div>
         <h3>{title}</h3>
         {p.queue&&<small>{p.queue==="review"?tr("На проверку оператору","На праверку аператару"):tr("Отобрано","Адабрана")}</small>}
         <div className="bank-text">{p.text}</div>
         {(parent||root)&&<div className="bank-controls">
           {parent&&<button className="bank-link" onClick={()=>open({label:"Threads",url:parent})}>{tr("Сообщение, на которое дан ответ","Паведамленне, на якое дадзены адказ")}</button>}
           {root&&root!==parent&&<button className="bank-link" onClick={()=>open({label:"Threads",url:root})}>{tr("Начало ветки","Пачатак галіны")}</button>}
         </div>}
         <small>{[[tr("Просмотры","Прагляды"),p.views],[tr("Лайки","Лайкі"),p.likes],[tr("Ответы","Адказы"),p.replies],[tr("Репосты","Рэпосты"),p.reposts],[tr("Цитаты","Цытаты"),p.quotes]].filter(pair=>pair[1]!=null).map(pair=>pair.join(" · ")).join("  /  ")}</small>
         <div className="publication-actions"><button className={prev?"secondary-button":"primary-button"} disabled={!report.ready} onClick={()=>prev?report.remove(prev.documentUid):report.addManualItem({title,source:"Threads",region:"",text:p.text,url:p.url,quality:"partial"})}>{prev?tr("Убрать из обзора","Прыбраць з агляду"):tr("В обзор","У агляд")}</button></div>
       </article>
 }
 return <section className="panel bank-block" aria-label="Threads">
   <div className="panel-head"><h3>5. Threads</h3><b>{shown.length}</b></div>
   {failed?<div role="alert">{tr("Не удалось загрузить Threads","Не ўдалося загрузіць Threads")} <button className="secondary-button" onClick={()=>again(n=>n+1)}>{tr("Повторить","Паўтарыць")}</button></div>:
    !data?<p>{tr("Загрузка…","Загрузка…")}</p>:!data.bundle?<p>{tr("Банковских выпусков Threads пока нет","Банкаўскіх выпускаў Threads пакуль няма")}</p>:<>
     {only?<select className="bank-select" aria-label="Threads" value={selected} onChange={e=>setRun(e.target.value)}>
      <option value="">{tr("Последний сбор","Апошні збор")} · {stamp(data.runs[0].collected)}</option>
      {data.runs.slice(1).map(r=><option key={r.run_id} value={r.run_id}>{stamp(r.collected)}</option>)}
     </select>:<small>{tr("Последний сбор","Апошні збор")} · {stamp(data.bundle.collected)}</small>}
     <div className="bank-controls">
       <label>{tr("Тип сообщения","Тып паведамлення")} <select className="bank-select" aria-label={tr("Тип сообщения Threads","Тып паведамлення Threads")} value={kind} onChange={e=>setKind(e.target.value as ThreadType|"all")}>
         <option value="all">{tr("Все типы","Усе тыпы")} ({posts.length})</option>
         {threadTypes.map(v=><option value={v} key={v}>{labels[v]} ({counts[v]})</option>)}
       </select></label>
       <label>{tr("Статус","Стан")} <select className="bank-select" aria-label={tr("Статус Threads","Стан Threads")} value={queue} onChange={e=>setQueue(e.target.value as ThreadQueue|"all")}>
         <option value="all">{tr("Все","Усе")}</option><option value="approved">{tr("Отобрано","Адабрана")}</option>
         <option value="review">{tr("На проверку","На праверку")}</option><option value="unknown">{tr("Статус не указан","Стан не пазначаны")}</option>
       </select></label>
     </div>
     {!shown.length&&<p>{tr("Нет подходящих сообщений","Няма адпаведных паведамленняў")}</p>}
     {threadTypes.filter(v=>kind==="all"||kind===v).map(v=><section className="bank-block" key={v} aria-label={labels[v]}><h4>{labels[v]} · {counts[v]}</h4>{posts.filter(p=>threadType(p)===v).map(card)}</section>)}
    </>}
 </section>
}
