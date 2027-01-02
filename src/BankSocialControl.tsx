import {useEffect,useRef,useState} from "react";
import {useMonitorAccess} from "./access";
import {useI18n} from "./i18n";
import {loadWorkroomConfig} from "./workroom";
import {socialDepths,isActiveSocial,isBlockedSocial,bankSocialURL,type SocialModule,type SocialState} from "./bankSocialControlData";

function ModuleControl({module,token}:{module:SocialModule;token:string}){
 const be=useI18n().locale==="be",tr=(ru:string,by:string)=>be?by:ru;
 const name=module==="threads"?"Threads Banks":"TikTok Banks";
 const [hours,H]=useState<number>(168),[state,S]=useState<SocialState>(),[busy,B]=useState(false),[error,E]=useState(false),[confirm,C]=useState(false);
 const lock=useRef(false),panel=useRef<HTMLElement>(null),epoch=useRef(0);
 const active=isActiveSocial(state),blocked=isBlockedSocial(state);
 async function request(start=false){
  if(lock.current||start&&(!state?.ready||blocked||!confirm||error))return;
  const seq=epoch.current;lock.current=true;B(true);C(false);
  try{
   const cfg=loadWorkroomConfig();
   if(new URL(cfg.url).origin!=="https://kcmmnngcjfmyjzzczvko.supabase.co")throw Error();
   const r=await fetch(bankSocialURL+"?module="+module,{method:start?"POST":"GET",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(55000),headers:{Authorization:"Bearer "+token,"x-monitor-key":cfg.anonKey,...(start?{"Content-Type":"application/json"}:{})},body:start?JSON.stringify({hours,request_id:crypto.randomUUID()}):undefined});
   if(!r.ok&&r.status!==409)throw Error();
   const x:SocialState=await r.json();
   if(typeof x.ready!=="boolean"||typeof x.status!=="string")throw Error();
   if(seq===epoch.current){S(x);E(false)}
  }catch{if(seq===epoch.current)E(true)}finally{if(seq===epoch.current){lock.current=false;B(false)}}
 }
 useEffect(()=>{++epoch.current;lock.current=false;S(undefined);E(false);void request();return()=>{++epoch.current}},[token,module]);
 useEffect(()=>{
  if(!active||error)return;
  const timer=setInterval(()=>{if(!document.hidden&&panel.current?.getClientRects().length)void request()},60000);
  return()=>clearInterval(timer)
 },[active,error,token,module]);
 const status=error?tr("Статус неизвестен. Обновите статус перед запуском.","Стан невядомы. Абнавіце стан перад запускам."):!state?"…":
 state.status==="credential_missing"?tr("Серверный ключ запуска не настроен.","Серверны ключ запуску не наладжаны."):
 state.status==="github_unavailable"?tr("У сервера нет доступа к workflow или GitHub недоступен.","Сервер не мае доступу да workflow або GitHub недаступны."):
 state.status==="dispatch_unknown"?tr("GitHub ещё не подтвердил запрос. Повторный платный запуск заблокирован; проверьте GitHub.","GitHub яшчэ не пацвердзіў запыт. Паўторны платны запуск заблакаваны; праверце GitHub."):
 active?(state.status==="in_progress"?tr("Сбор","Збор"):tr("В очереди / ожидает подтверждения","У чарзе / чакае пацверджання")):
 state.status==="success"?tr("Завершён","Завершаны"):state.status==="idle"?tr("Запусков нет","Запускаў няма"):tr("Не завершён","Не завершаны");
 return <section className="panel bank-block" aria-label={name} ref={panel}>
 <div className="panel-head"><h3>{name}</h3><small>{tr("Администратор","Адміністратар")}</small></div>
 <b>{tr("Глубина сбора","Глыбіня збору")}</b>
 <div className="bank-controls">{socialDepths.map(h=><button key={h} aria-pressed={h===hours} className={hours===h?"primary-button":"secondary-button"} disabled={busy||blocked} onClick={()=>{H(h);C(false)}}>{h} {tr("ч","г")}</button>)}</div>
 {confirm&&<strong>{tr("Подтвердите расход API","Пацвердзіце выдатак API")} · {name} · {hours} {tr("ч","г")}</strong>}
 <div className="bank-controls"><button className="primary-button" disabled={busy||blocked||error||!state?.ready} onClick={()=>confirm?void request(true):C(true)}>{confirm?tr("Подтвердить","Пацвердзіць"):tr("Запустить мониторинг","Запусціць маніторынг")}</button>
 {confirm&&<button className="secondary-button" onClick={()=>C(false)}>{tr("Отмена","Адмена")}</button>}
 <button className="secondary-button" disabled={busy} onClick={()=>void request()}>{tr("Обновить статус","Абнавіць стан")}</button></div>
 <b role="status">{status} {state?.time&&new Date(state.time).toLocaleString(be?"be-BY":"ru-RU",{timeZone:"Europe/Minsk"})}</b>
 <small>{tr("Длительность","Працягласць")} · {state?.seconds??"—"} {tr("с","с")}</small>
 </section>
}
export function BankSocialControl({token}:{token:string}){
 const admin=useMonitorAccess().profile.isAdmin;
 return admin?<><ModuleControl key="threads" token={token} module="threads"/><ModuleControl key="tiktok" token={token} module="tiktok"/></>:null;
}
