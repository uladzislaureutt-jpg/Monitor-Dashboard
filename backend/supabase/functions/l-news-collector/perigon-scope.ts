import {QUERY,ROLE_QUERY,Source} from './core.ts';
import type {Run,Runtime} from './providers.ts';

export const PERIGON_CATALOG_QUERY='('+QUERY+') OR ('+ROLE_QUERY+')';
export const PERIGON_MAX_URL=7800;
export type PerigonPlan={page:number;layer:'catalog';partition:string;source_domains:string[]};

export function catalogDomains(sources:Source[],countries:string[]):string[]{
 return [...new Set(sources.filter(s=>countries.includes(s.country)).map(s=>{
  const domain=s.domain.toLowerCase().replace(/^www\./,'');
  if(!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/.test(domain))throw new Error('perigon_invalid_catalog_domain');
  return domain;
 }))].sort();
}
// Perigon filters its publisher domain, which can differ from the article host.
// 24 Kanal indexes its thematic subdomains separately; retain their known alias.
export const sourcePatterns=(domains:string[])=>domains.flatMap(domain=>domain==='24tv.ua'?[domain,'*.'+domain]:[domain]);

export function perigonURL(run:Pick<Run,'from_at'|'to_at'>,plan:Pick<PerigonPlan,'source_domains'>,page=0,size=100){
 if(!Array.isArray(plan.source_domains)||!plan.source_domains.length)throw new Error('perigon_catalog_scope_missing');
 if(plan.source_domains.some(d=>typeof d!=='string'||!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/.test(d)))throw new Error('perigon_invalid_catalog_domain');
 const q=new URLSearchParams({q:PERIGON_CATALOG_QUERY,searchTranslation:'true',from:run.from_at,to:run.to_at,
  sortBy:'date',showReprints:'true',showNumResults:'true',page:String(page),size:String(size)});
 q.set('source',sourcePatterns(plan.source_domains).join(','));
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

/** Always fence by the approved publisher catalog, never publisher-country guesses. */
export async function perigonCatalog(_rt:Runtime,run:Run,sources:Source[]){
 const domains=catalogDomains(sources,run.settings.countries);
 return {plans:directCatalogPlans(run,domains),warnings:domains.length?[]:['Perigon: в выбранном каталоге нет источников.'],management_calls:0,domains:domains.length};
}

export function budgetedCatalogPlans(plans:PerigonPlan[],limit:number,number:number){
 if(limit>=plans.length)return plans;
 const offset=plans.length?((number-1)*Math.max(1,limit))%plans.length:0;
 return [...plans.slice(offset),...plans.slice(0,offset)].slice(0,Math.max(0,limit));
}

export function splitPerigonPlan(plan:PerigonPlan,total:number,page:number,cap=300):PerigonPlan[]{
 if(page!==0||total<=cap||plan.source_domains.length<2)return [];
 const middle=Math.ceil(plan.source_domains.length/2);
 return [plan.source_domains.slice(0,middle),plan.source_domains.slice(middle)].map((source_domains,i)=>({
  page:0,layer:'catalog',partition:plan.partition+'.'+i,source_domains}));
}
