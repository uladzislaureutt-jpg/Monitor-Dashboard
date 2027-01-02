import {useEffect,useState} from 'react';
import {desktopApi} from '../api';
import {useI18n} from '../i18n';

type Row={key:string;label:string;unit:string;day_used:number;day_limit:number;day_remaining:number;month_used:number;month_limit:number|null;month_remaining:number|null;account_remaining:number|null;account_checked_at:string|null;reserve:number|null;reset_timezone:string;provider_daily_requests_remaining?:number|null};
type Status={version:number;checked_at:string;note:string;rows:Row[];last_analysis?:{at:string;status:string;production_run_number?:number;trends?:number;healthy_sources?:number;configured_sources?:number;lead_translation?:{pending?:number}}};
export function WorldBudgetPanel({refreshToken=''}:{refreshToken?:string}){
 const {locale,formatLocale}=useI18n();const be=locale==='be';
 const [status,setStatus]=useState<Status|null>(null);const [error,setError]=useState('');
 useEffect(()=>{let active=true;const load=()=>{void desktopApi.getSetting('world_trends.runtime_status.v1').then(raw=>{
  if(!active)return;if(!raw){setStatus(null);return;}const value=JSON.parse(raw);
  if(value?.version!==1||!Array.isArray(value.rows)||value.rows.length>20)throw Error('Некорректный отчёт лимитов');setStatus(value);setError('');
 }).catch(reason=>{if(active)setError(String(reason));});};load();window.addEventListener('monitor:data-updated',load);window.addEventListener('monitor:status-updated',load);return()=>{active=false;window.removeEventListener('monitor:data-updated',load);window.removeEventListener('monitor:status-updated',load);};},[refreshToken]);
 const num=(value:number|null|undefined)=>typeof value==='number'&&Number.isFinite(value)?value.toLocaleString(formatLocale):'—';
 const at=(value:string|null|undefined)=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString(formatLocale,{timeZone:'Europe/Minsk',dateStyle:'short',timeStyle:'short'}):'—';
 const units:Record<string,string>={credits:'NCC',requests:be?'запытаў':'запросов',tokens:be?'токенаў':'токенов',neurons:be?'нейронаў':'нейронов',calls:be?'выклікаў':'вызовов'};
 // Runtime-status v1 intentionally retains the requests unit for local budgets.
 // The producer's exact starter-grant label is the v1 credit-contract signal;
 // require the reported balance to agree with that label, not just be <=1000.
 const accountUnit=(row:Row)=>row.key==='perigon'&&row.unit==='requests'&&typeof row.account_remaining==='number'&&Number.isInteger(row.account_remaining)&&row.account_remaining>=0&&row.account_remaining<=1000&&row.label===`Perigon · остаток ${row.account_remaining} из 1000 кредитов, без пополнения`?(be?'крэдытаў':'кредитов'):units[row.unit]??row.unit;
 const last=status?.last_analysis;const success=last?.status==='completed';
 return <section className="panel world-budget-panel" aria-label={be?'Ліміты Міравых трэндаў':'Лимиты Мировых трендов'}>
  <div className="panel-head"><div><h3>{be?'Ліміты і вынік апошняга пошуку':'Лимиты и результат последнего поиска'}</h3><p>{be?'Рабочыя бюджэты гэтага маніторынгу. Агульны баланс API — толькі з адказу сэрвісу.':'Рабочие бюджеты этого мониторинга. Общий баланс API — только по ответу сервиса.'}</p></div></div>
  {error&&<p role="alert" className="notice error">{error}</p>}
  {!status&&!error&&<p className="muted">{be?'Даныя лімітаў яшчэ не атрыманы. Выканайце сінхранізацыю.':'Данные лимитов ещё не получены. Выполните синхронизацию.'}</p>}
  {status&&<><p className={`notice ${success?'success':'error'}`}>
   {be?'Апошні аналіз':'Последний анализ'}: {at(last?.at)} · {success?(be?'Пакет сфармаваны':'Пакет сформирован'):(last?.status==='partial_semantics'?(be?'Пакет не сфармаваны: пераклад сюжэтаў не завершаны':'Пакет не сформирован: перевод сюжетов не завершён'):(last?.status??'Нет данных'))}
   {success&&last?.production_run_number!=null&&` №${last.production_run_number}`}{last?.trends!=null&&` · ${last.trends} ${be?'сюжэтаў':'сюжетов'}`}
   {last?.healthy_sources!=null&&` · ${last.healthy_sources}/${last.configured_sources} ${be?'рэдакцый':'редакций'}`}
   {!!last?.lead_translation?.pending&&` · ${be?'чакаюць перакладу ліда':'ожидают перевода лида'}: ${last.lead_translation.pending}`}
  </p><p className="muted">{be?'Ліміты правераны':'Лимиты проверены'}: {at(status.checked_at)} {be?'па Мінску':'по Минску'}. {be?'Месячны рабочы бюджэт — за апошнія 30 дзён.':'Месячный рабочий бюджет — за последние 30 дней.'}</p>
  <div className="table-wrap"><table className="sources-table world-budget-table"><thead><tr><th>{be?'Сэрвіс':'Сервис'}</th><th>{be?'За суткі':'За сутки'}</th><th>{be?'За 30 дзён':'За 30 дней'}</th><th>{be?'Баланс API і рэзерв':'Баланс API и резерв'}</th></tr></thead><tbody>{status.rows.map(row=><tr key={row.key}><td><b>{row.label}</b><small>{units[row.unit]??row.unit}</small></td><td><b>{be?'Засталося':'Осталось'} {num(row.day_remaining)} / {num(row.day_limit)}</b><small>{be?'Улічана':'Учтено'} {num(row.day_used)}; {row.reset_timezone==='UTC'?'UTC · 03:00 Минск':'Минск · 00:00'}</small></td><td>{row.month_limit==null?<><b>{be?'Месячнай квоты няма':'Месячной квоты нет'}</b><small>{be?'Улічана':'Учтено'} {num(row.month_used)}</small></>:<><b>{be?'Засталося':'Осталось'} {num(row.month_remaining)} / {num(row.month_limit)}</b><small>{be?'Улічана':'Учтено'} {num(row.month_used)}</small></>}</td><td>{row.account_remaining==null?<small>{be?'Агульны астатак API не паведамляе':'Общий остаток API не сообщает'}</small>:<><b>{num(row.account_remaining)} {accountUnit(row)}</b><small>{be?'Рэзерв':'Резерв'} {num(row.reserve)} · {at(row.account_checked_at)}</small>{row.provider_daily_requests_remaining!=null&&<small>API · {num(row.provider_daily_requests_remaining)} {be?'запытаў да канца сутак':'запросов до конца суток'}</small>}</>}</td></tr>)}</tbody></table></div>
  <p className="muted">{be?'Для Cloudflare дзейнічае сутачная квота; яна абнаўляецца ў 03:00 Мінска. Выдаткі іншых праектаў агульнага акаўнта не ўваходзяць у рабочы бюджэт гэтага маніторынгу.':'Для Cloudflare действует суточная квота; она обновляется в 03:00 Минска. Расходы других проектов общего аккаунта не входят в рабочий бюджет этого мониторинга.'}</p></>}
 </section>;
}
