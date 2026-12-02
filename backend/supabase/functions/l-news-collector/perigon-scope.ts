import {QUERY,ROLE_QUERY,Source,sha} from './core.ts';
import type {Run,Runtime} from './providers.ts';

export const PERIGON_CATALOG_QUERY='('+QUERY+') OR ('+ROLE_QUERY+')';
export const PERIGON_MAX_URL=7800;
export type PerigonPlan={page:number;layer:'catalog';partition:string;source_domains:string[];source_group?:string};

export function catalogDomains(sources:Source[],countries:string[]):string[]{
 return [...new Set(sources.filter(s=>countries.includes(s.country)).map(s=>{
  const domain=s.domain.toLowerCase().replace(/^www\./,'');
  if(!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/.test(domain))throw new Error('perigon_invalid_catalog_domain');
  return domain;
 }))].sort();
}
export const sourcePatterns=(domains:string[])=>domains.flatMap(domain=>[domain,'*.'+domain]);

export function perigonURL(run:Pick<Run,'from_at'|'to_at'>,plan:Pick<PerigonPlan,'source_domains'|'source_group'>,page=0,size=100){
 if(!Array.isArray(plan.source_domains)||!plan.source_domains.length)throw new Error('perigon_catalog_scope_missing');
 if(plan.source_domains.some(d=>typeof d!=='string'||!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/.test(d)))throw new Error('perigon_invalid_catalog_domain');
 const q=new URLSearchParams({q:PERIGON_CATALOG_QUERY,searchTranslation:'true',from:run.from_at,to:run.to_at,
  sortBy:'date',showReprints:'true',showNumResults:'true',page:String(page),size:String(size)});
 if(plan.source_group){
  if(!/^monitor-l1-[a-f0-9]{16}$/.test(plan.source_group))throw new Error('perigon_invalid_catalog_group');
  q.set('sourceGroup',plan.source_group);
 }else q.set('source',sourcePatterns(plan.source_domains).join(','));
 const url='https://api.perigon.io/v1/all?'+q;
 if(url.length>PERIGON_MAX_URL)throw new Error('perigon_catalog_filter_too_long');
 return url;
}

export function directCatalogPlans(run:Run,domains:string[]):PerigonPlan[]{
 const plans:PerigonPlan[]=[];let part:string[]=[];
 for(const domain of domains){
  try{perigonURL(run,{source_domains:[...part,domain]});part.push(domain);}
  catch(error){
   if(!(error instanceof Error)||error.message!=='perigon_catalog_filter_too_long'||!part.length)throw error;
   plans.push({page:0,layer:'catalog',partition:'d'+plans.length,source_domains:part});part=[domain];
   perigonURL(run,{source_domains:part});
  }
 }
 if(part.length)plans.push({page:0,layer:'catalog',partition:'d'+plans.length,source_domains:part});
 return plans;
}

function groupRecord(value:any,name:string,patterns:string[]):boolean{
 if(!value||typeof value!=='object')return false;
 if(value.name===name&&Array.isArray(value.domains)){
  const actual=new Set(value.domains);
  return actual.size===patterns.length&&patterns.every(d=>actual.has(d));
 }
 return Object.values(value).some(v=>v&&typeof v==='object'&&groupRecord(v,name,patterns));
}

/** Immutable names freeze a run's catalog; a later settings change cannot broaden it. */
export async function perigonCatalog(rt:Runtime,run:Run,sources:Source[]){
 const domains=catalogDomains(sources,run.settings.countries);
 if(!domains.length)return {plans:[] as PerigonPlan[],warnings:['Perigon: в выбранном каталоге нет источников.'],management_calls:0,domains:0};
 const patterns=sourcePatterns(domains),fingerprint=(await sha(patterns.join('\n'))).slice(0,16),name='monitor-l1-'+fingerprint;
 const cached=await rt.db.from('l_news_provider_state').select('info').eq('provider','perigon_catalog').maybeSingle();
 if(cached.error)throw new Error('perigon_catalog_cache_unavailable');
 if(cached.data?.info?.name===name&&cached.data.info.domains===domains.length&&cached.data.info.supported!==false){
  return {plans:[{page:0,layer:'catalog',partition:fingerprint,source_domains:domains,source_group:name} as PerigonPlan],warnings:[],management_calls:0,domains:domains.length};
 }
 if(cached.data?.info?.name===name&&cached.data.info.supported===false&&Date.parse(cached.data.info.retry_after)>Date.now()){
  return {plans:directCatalogPlans(run,domains),warnings:[],management_calls:0,domains:domains.length};
 }
 // Private source groups avoid resending thousands of publisher filters and
 // reuse both surname and role searches in one request. Some plans deny group
 // management: their fallback still sends explicit approved domains, never a
 // global search or a publisher-country approximation.
 const statuses:number[]=[];let reason='unsupported';
 try{
  const request=async(method:string,path:string,body?:unknown)=>{
   const index=statuses.push(0)-1;
   const response=await fetch('https://api.perigon.io/v1/api/sourceGroups'+path,{
    method,headers:{'x-api-key':rt.perigonKey,...(body?{'content-type':'application/json'}:{})},
    ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000)});
   statuses[index]=response.status;return {ok:response.ok,status:response.status,value:await response.json().catch(()=>null)};
  };
  const found=await request('GET','/resolve?'+new URLSearchParams({name}));
  let valid=found.ok&&groupRecord(found.value,name,patterns);
  if((found.ok||found.status===404)&&!valid){
   const made=await request('POST','',{name,displayName:'L-Monitor: approved sources',domains:patterns});
   valid=made.ok&&groupRecord(made.value,name,patterns);
   if(made.status===409)valid=groupRecord((await request('GET','/resolve?'+new URLSearchParams({name}))).value,name,patterns);
  }
  if(valid){
   const saved=await rt.db.from('l_news_provider_state').upsert({provider:'perigon_catalog',
    info:{name,domains:domains.length,patterns:patterns.length,verified_at:new Date().toISOString()},updated_at:new Date().toISOString()});
   if(saved.error)throw new Error('cache_write_failed');
   return {plans:[{page:0,layer:'catalog',partition:fingerprint,source_domains:domains,source_group:name} as PerigonPlan],warnings:[],management_calls:statuses.length,domains:domains.length};
  }
  reason=statuses.join('/');
 }catch{reason='transport_or_validation';}
 const saved=await rt.db.from('l_news_provider_state').upsert({provider:'perigon_catalog',info:{name,domains:domains.length,supported:false,
  retry_after:new Date(Date.now()+86400000).toISOString(),statuses},updated_at:new Date().toISOString()});
 if(saved.error)throw new Error('perigon_catalog_cache_unavailable');
 return {plans:directCatalogPlans(run,domains),domains:domains.length,management_calls:statuses.length,
  warnings:['Perigon: именованная группа каталога недоступна ('+reason+'); используются явные фильтры разрешённых источников.']};
}

export function budgetedCatalogPlans(plans:PerigonPlan[],limit:number,number:number){
 if(limit>=plans.length)return plans;
 const offset=plans.length?((number-1)*Math.max(1,limit))%plans.length:0;
 return [...plans.slice(offset),...plans.slice(0,offset)].slice(0,Math.max(0,limit));
}
