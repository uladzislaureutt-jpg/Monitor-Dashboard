import { useState } from "react";
import { BILLING_KEY, normalizeDays, parseMb, summarizeDays, validDate, type BillingDay } from "../supabaseBilling";
function dateLocal(d: Date) { return [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-"); }
function load(): BillingDay[] { try { return normalizeDays(JSON.parse(localStorage.getItem(BILLING_KEY) ?? "[]")); } catch { return []; } }
export function SupabaseBillingPanel({be}: {be:boolean}) {
  const [days,setDays]=useState(load);
  const [date,setDate]=useState(()=>{const d=new Date();d.setDate(d.getDate()-1);return dateLocal(d);});
  const [egress,setEgress]=useState("");
  const [logs,setLogs]=useState("");
  const [message,setMessage]=useState("");
  const today=dateLocal(new Date());
  const {last,recentCount,forecast,stale}=summarizeDays(days,today);
  const fmt=(n:number|null|undefined,digits=1)=>n==null?"—":n.toLocaleString(be?"be-BY":"ru-RU",{maximumFractionDigits:digits});
  const selectDate=(value:string)=>{setDate(value);const row=days.find(d=>d.date===value);setEgress(row?String(row.egressMb):"");setLogs(row?String(row.logsMb):"");setMessage("");};
  const save=()=>{
    const e=parseMb(egress),l=parseMb(logs);
    if (!validDate(date)||date>=today||e===null||l===null) {setMessage(be?"Пазначце мінулы поўны дзень і абодва аб'ёмы ў МБ.":"Укажите завершившийся день и оба объёма в МБ.");return;}
    const next=normalizeDays([...days,{date,egressMb:e,logsMb:l}]);
    try {localStorage.setItem(BILLING_KEY,JSON.stringify(next));setDays(next);setMessage(be?"Захавана на гэтым камп'ютары.":"Сохранено на этом компьютере.");}
    catch {setMessage(be?"Не ўдалося захаваць.":"Не удалось сохранить.");}
  };
  const rows=[["Egress",last?.egressMb,83,"МБ"],["Log Ingestion",last?.logsMb,17,"МБ"],[be?"Прагноз Egress (30 дзён)":"Прогноз Egress (30 дней)",forecast?.egressGb,2.5,"ГБ"],[be?"Прагноз Log Ingestion (30 дзён)":"Прогноз Log Ingestion (30 дней)",forecast?.logsGb,0.5,"ГБ"]] as const;
  return <div className="admin-access-block">
    <h4>{be?"Білінгавыя аб'ёмы Supabase":"Биллинговые объёмы Supabase"}</h4>
    <p className="muted">{be?"Ручны ўвод фактычных значэнняў з Usage → Organization total за завершаны дзень. Даныя захоўваюцца лакальна.":"Ручной ввод фактических значений из Usage → Organization total за завершившиеся сутки. Данные хранятся локально; SQL-вызовы не пересчитываются в МБ."}</p>
    <p>{be?"Апошні поўны дзень":"Последний внесённый полный день"}: {last?.date??"—"}{stale&&last?" · "+(be?"няма свежага замеру":"нет свежего замера"):""}</p>
    <table style={{width:"100%"}}><thead><tr><th style={{textAlign:"left"}}>{be?"Паказчык":"Показатель"}</th><th>{be?"Факт / прагноз":"Факт / прогноз"}</th><th>{be?"Мэта":"Цель"}</th></tr></thead><tbody>
      {rows.map(([label,value,target,unit])=><tr key={label}><td>{label}</td><td style={{textAlign:"center",color:value!=null&&value>target?"#a63b28":undefined}}>{fmt(value,unit==="ГБ"?3:1)} {unit}</td><td style={{textAlign:"center"}}>{fmt(target)} {unit}</td></tr>)}
    </tbody></table>
    <p className="muted">{be?"Прагноз: сярэдні расход за ўнесеныя дні з апошніх сямі × 30.":"Прогноз: средний расход по внесённым дням за последние семь суток × 30."} {recentCount}/7. {forecast? "":(be?"Патрэбны мінімум тры дні.":"Нужно минимум три полных дня.")} {be?"Гэта не афіцыйны рахунак.":"Это не официальный счёт; пропуски не считаются нулями."}</p>
    <div style={{display:"flex",gap:12,flexWrap:"wrap",alignItems:"end"}}>
      <label>{be?"Дата":"Дата"}<br/><input type="date" value={date} max={dateLocal(new Date(Date.now()-86400000))} onChange={e=>selectDate(e.target.value)}/></label>
      <label>Egress, МБ<br/><input type="text" inputMode="decimal" value={egress} onChange={e=>setEgress(e.target.value)} placeholder="83"/></label>
      <label>Log Ingestion, МБ<br/><input type="text" inputMode="decimal" value={logs} onChange={e=>setLogs(e.target.value)} placeholder="17"/></label>
      <button className="secondary-button" onClick={save}>{be?"Захаваць замер":"Сохранить замер"}</button>
    </div>
    {message&&<p role="status">{message}</p>}
  </div>;
}
