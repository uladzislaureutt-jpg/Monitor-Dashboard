import {useState,useEffect,useRef} from "react";
import {useMonitorAccess} from "./access";
import {useI18n} from "./i18n";
import {loadWorkroomConfig} from "./workroom";

type State={ready:boolean,status:string,id?:string,time?:string,seconds?:number,count?:number,usage?:string};
export function BankControl({token,labels,done}:{token:string,labels:string[],done:()=>void}){
 const admin=useMonitorAccess().profile.isAdmin;
 const be=useI18n().locale==="be";
 const t=(ru:string,by:string)=>be?by:ru;
 const [hours,H]=useState(96),[sections,S]=useState([1,2,3,4]);
 const [state,set]=useState<State>(),[busy,B]=useState(false),[error,E]=useState(false),[confirm,C]=useState(false);
 const lock=useRef(false),last=useRef("");
 const active=["queued","in_progress","pending","waiting","requested"].includes(state?.status||"");
 async function request(start=false){
   if(!admin||lock.current||start&&(!sections.length||!state?.ready||active||!confirm||error))return;
   lock.current=true;B(true);C(false);
   try{
    const cfg=loadWorkroomConfig();
    const r=await fetch("https://caskauzffgfjxiwiexhf.supabase.co/functions/v1/bank-control",{
     method:start?"POST":"GET",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20000),
     headers:{Authorization:"Bearer "+token,"x-monitor-key":cfg.anonKey,"Content-Type":"application/json"},
     body:start?JSON.stringify({hours,sections}):undefined});
    if(!r.ok)throw Error();
    const x:State=await r.json();
    set(x);E(false);
    if(x.status==="success"&&x.id&&last.current!==x.id)done();
    last.current=x.id||"";
   }catch{E(true)}finally{B(false);lock.current=false}
 }
 useEffect(()=>{if(admin)void request()},[admin,token]);
 useEffect(()=>{if(!active||!admin)return;const timer=setInterval(()=>{if(!document.hidden)void request()},60000);return()=>clearInterval(timer)},[active,admin,token]);
 if(!admin)return null;
 const status=error?t("Статус неизвестен. Обновите перед запуском.","Стан невядомы. Абнавіце перад запускам."):!state?"…":!state.ready?t("Запуск на сервере не настроен","Запуск на серверы не наладжаны"):active?(state.status==="in_progress"?t("Сбор","Збор"):t("В очереди","У чарзе")):state.status==="success"?t("Завершён","Завершаны"):state.status==="idle"?t("Запусков нет","Запускаў няма"):t("Не завершён","Не завершаны");
 return <section className="panel bank-block">
 <div className="panel-head"><h3>{t("Управление Bank-BB","Кіраванне Bank-BB")}</h3><small>{t("Администратор","Адміністратар")}</small></div>
 <b>{t("Глубина сбора","Глыбіня збору")}</b>
 <div className="bank-controls">{[24,48,72,96,168].map(h=><button key={h} aria-pressed={h===hours} className={h===hours?"primary-button":"secondary-button"} onClick={()=>{H(h);C(false)}}>{h} {t("ч","г")}</button>)}</div>
 {labels.slice(1).map((label,i)=><label key={i}><input type="checkbox" checked={sections.includes(i+1)} onChange={e=>{S(e.target.checked?[...sections,i+1].sort():sections.filter(n=>n!==i+1));C(false)}}/> {label}</label>)}
 <small>{t("Разделы 1–3 используют общий сбор. В выпуск войдут выбранные разделы.","Раздзелы 1–3 маюць агульны збор. У выпуск увойдуць выбраныя раздзелы.")}</small>
 {confirm&&<strong>{t("Подтвердите расход API","Пацвердзіце выдатак API")} · {hours} {t("ч","г")} · № {sections.join(", ")}</strong>}
 <div className="bank-controls"><button className="primary-button" disabled={!state?.ready||error||active||busy||!sections.length} onClick={()=>confirm?void request(true):C(true)}>{confirm?t("Подтвердить","Пацвердзіць"):t("Запустить мониторинг","Запусціць маніторынг")}</button>
 {confirm&&<button className="secondary-button" onClick={()=>C(false)}>{t("Отмена","Адмена")}</button>}
 <button className="secondary-button" disabled={busy} onClick={()=>void request()}>{t("Обновить статус","Абнавіць стан")}</button></div>
 <b role="status">{status} {state?.time&&new Date(state.time).toLocaleString(be?"be-BY":"ru-RU",{timeZone:"Europe/Minsk"})}</b>
 <span>{t("Длительность","Працягласць")} · {state?.seconds??"—"} {t("с","с")}　{t("Публикаций","Публікацый")} · {state?.count??"—"}　API · {state?.usage||"—"}</span>
 </section>
}