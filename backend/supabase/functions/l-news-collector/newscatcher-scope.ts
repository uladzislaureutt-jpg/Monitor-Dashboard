import {batches,QUERY,ROLE_QUERY,type Source} from './core.ts';
import type {Run} from './providers.ts';

export const PROTECTED_DOMAINS=['swissinfo.ch','theprint.in','tvpworld.com','tf1info.fr','omannews.gov.om'];
const extraRoles=['président biélorusse','président du Bélarus','presidente bielorruso','presidente de Bielorrusia','belarussischer Präsident','Präsident von Belarus','رئيس بيلاروس','رئيس بيلاروسيا'];
export const helperOne=(run:Run)=>Number(run.assistant_id??run.settings.assistant_id??1)===1;
const positive=(value:unknown,fallback:number)=>Number.isFinite(Number(value))&&Number(value)>0?Math.floor(Number(value)):fallback;
const nonnegative=(value:unknown,fallback:number)=>value!=null&&value!==''&&Number.isFinite(Number(value))&&Number(value)>=0?Math.floor(Number(value)):fallback;
export function newscatcherQuery(mode:string){
 if(mode!=='protected')return QUERY;
 let roles=ROLE_QUERY;
 for(const role of extraRoles){
  const next=roles+' OR "'+role+'"';
  if(Array.from('('+QUERY+') OR ('+next+')').length<=1000)roles=next;
 }
 return '('+QUERY+') OR ('+roles+')';
}
export function newscatcherPlans(run:Run,sources:Source[],account:{family:string;subscription:any}){
 const sub=account.subscription||{},modern=account.family==='news-api',limits=sub.articles||{};
 const page_size=Math.min(100,positive(modern?limits.max_articles_per_page:sub.max_page_size,100));
 const max_query_articles=Math.min(modern?1000:10000,positive(limits.max_articles_per_query,modern?1000:10000));
 const max_pages=Math.min(Math.floor((modern?1000:10000)/page_size),Math.ceil(max_query_articles/page_size),positive(limits.max_pages,Infinity));
 const cap=nonnegative(run.settings.newscatcher_per_run,0);
 const request_cap=Math.min(cap,modern?Math.floor(nonnegative(sub.credits_balance,cap*5)/5):nonnegative(sub.remaining_calls,cap));
 const unique=[...new Map(sources.map(s=>[s.domain,s])).values()];
 const targeted=unique.filter(s=>PROTECTED_DOMAINS.includes(s.domain));
 let groups=unique.length?batches(unique,100).map(domains=>({domains,query_mode:'name'})):[];
 if(targeted.length){
  const counts=new Map<string,number>();for(const s of unique)counts.set(s.country,(counts.get(s.country)||0)+1);
  const others=unique.filter(s=>!PROTECTED_DOMAINS.includes(s.domain));
  const size=Math.max(targeted.length,unique.length%100||Math.min(unique.length,100));
  const filler=[...others].sort((a,b)=>(counts.get(a.country)||0)-(counts.get(b.country)||0)||a.domain.localeCompare(b.domain)).slice(0,size-targeted.length);
  const chosen=new Set([...targeted,...filler].map(s=>s.domain));
  groups=[{domains:[...targeted,...filler],query_mode:'protected'},...batches(others.filter(s=>!chosen.has(s.domain)),100).map(domains=>({domains,query_mode:'name'}))];
 }
 const plans=groups.map((g,group)=>({group,query_mode:g.query_mode,page:1,page_size,max_pages,max_query_articles,request_cap,family:account.family,domains:g.domains.map(s=>s.domain)}));
 // Reserve roots before extensions; rotate even under a one-request cap.
 let selected=plans;
 if(request_cap<plans.length){
  const first=request_cap>1&&targeted.length?[plans[0]]:[];
  const rest=plans.slice(first.length);
  const cursor=(Math.max(0,Number(run.assistant_number??run.number)||0)*Math.max(1,request_cap-first.length))%rest.length;
  selected=[...first,...[...rest.slice(cursor),...rest.slice(0,cursor)].slice(0,Math.max(0,request_cap-first.length))];
 }
 return {plans:selected,warnings:selected.length<plans.length?['Newscatcher: бюджет позволяет проверить '+selected.length+' из '+plans.length+' групп каталога; непокрытые группы участвуют в ротации.']:[]};
}
export function newscatcherPaging(run:Run,payload:any,data:any,page:number,size:number){
 const modern=(payload.family||'news-api')==='news-api',maxArticles=positive(payload.max_query_articles,modern?1000:10000);
 const maxPages=Math.min(positive(payload.max_pages,Infinity),Math.floor((modern?1000:10000)/size),Math.ceil(maxArticles/size));
 const total=nonnegative(data.total_hits,0);
 const pages=Math.min(maxPages,nonnegative(data.total_pages,Math.ceil(total/size)||1));
 let query_from=payload.query_from||run.from_at,query_to=payload.query_to||run.to_at;
 const warnings:string[]=[];
 const wf=data.window?.from,wt=data.window?.to;
 let inconsistent=(data.page!=null&&Number(data.page)!==page)||(data.page_size!=null&&Number(data.page_size)!==size);
 if(wf!=null||wt!=null||data.window?.clamped){
  if(Date.parse(wf)>=Date.parse(query_from)&&Date.parse(wt)<=Date.parse(query_to)&&Date.parse(wf)<Date.parse(wt)){
   // A first-page clamp is reported; a changed window on later pages
   // invalidates the offsets and cannot safely be continued.
   if(page>1&&(Date.parse(wf)!==Date.parse(query_from)||Date.parse(wt)!==Date.parse(query_to)))inconsistent=true;
   query_from=wf;query_to=wt;
  }else inconsistent=true;
 }
 if(data.window?.clamped===true)warnings.push('Newscatcher: поставщик ограничил запрошенный период.');
 if(inconsistent)warnings.push('Newscatcher: параметры страницы или периода не совпали; постраничный обход остановлен.');
 const truncated=total>Math.min(maxArticles,pages*size)||Number(data.total_pages)>maxPages;
 return {next:!inconsistent&&page<pages,page,page_size:size,total,total_pages:pages,truncated,inconsistent,query_from,query_to,warnings};
}
export function splitNewscatcherPlan(payload:any,found:any){
 if(found.inconsistent||!found.truncated||Number(found.page)!==1||payload.domains.length<2)return [];
 const mid=Math.ceil(payload.domains.length/2),prefix=payload.partition??'g'+payload.group;
 return [payload.domains.slice(0,mid),payload.domains.slice(mid)].map((domains,i)=>({...payload,domains,page:1,partition:prefix+'.'+i,query_from:found.query_from,query_to:found.query_to}));
}
