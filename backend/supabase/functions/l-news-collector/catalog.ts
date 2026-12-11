import {domainOf,Source} from './core.ts';
import {Runtime,must,readPages} from './providers.ts';

// Only fields used in planning, source matching, extraction and card creation.
// Dynamic coverage and other bookkeeping remain available in status/bundles.
export const SOURCE_FIELDS='domain,name,country,language,source_type,priority';

export async function activeSources(rt:Runtime):Promise<Source[]>{
 return readPages<Source>(rt.db.from('l_news_sources').select(SOURCE_FIELDS).eq('enabled',true).order('country').order('domain'));
}

export async function activeSource(rt:Runtime,domain:string):Promise<Source|undefined>{
 return must(await rt.db.from('l_news_sources').select(SOURCE_FIELDS).eq('enabled',true).eq('domain',domain).maybeSingle())??undefined;
}

// sourceFor matches an exact hostname first, then the longest registered
// parent domain (except the Euronews root). Include every possible suffix
// so the existing matcher, rather than this query, decides the winner.
export function matchingDomains(urls:string[],extra:string[]=[]):string[]|null{
 const domains=new Set<string>();
 for(const url of urls){
  const host=domainOf(url);
  if(!host)continue;
  if(!/^[a-z0-9.-]+$/.test(host))return null;
  const labels=host.split('.');
  for(let i=0;i<labels.length;i++)domains.add(labels.slice(i).join('.'));
 }
 for(const domain of extra){
  if(typeof domain!=='string'||!/^[a-z0-9.-]+$/.test(domain))return null;
  domains.add(domain);
 }
 return [...domains].sort();
}

export async function sourcesForCandidates(rt:Runtime,urls:string[],extra:string[]=[]):Promise<Source[]>{
 const domains=matchingDomains(urls,extra);
 // Bound request count and URL size; unusual/large result sets retain a
 // complete, fresh catalogue rather than risking incomplete matching.
 if(domains===null||domains.length>240)return activeSources(rt);
 const rows:Source[]=[];
 for(let i=0;i<domains.length;i+=80){
  rows.push(...must(await rt.db.from('l_news_sources').select(SOURCE_FIELDS).eq('enabled',true).in('domain',domains.slice(i,i+80))));
 }
 return rows;
}

// Only recovery of publisher canonical/AMP links needs the global matcher.
// Share its narrow projection within a warm runtime for at most 30 seconds;
// discovery and the article's own enabled-source check always read fresh.
const recoveryCache=new WeakMap<Runtime,{expires:number;value:Promise<Source[]>}>();
export function recoverySources(rt:Runtime,now=Date.now()):Promise<Source[]>{
 const previous=recoveryCache.get(rt);
 if(previous&&previous.expires>now)return previous.value;
 const value=activeSources(rt);
 const entry={expires:now+30_000,value};
 recoveryCache.set(rt,entry);
 value.catch(()=>{if(recoveryCache.get(rt)===entry)recoveryCache.delete(rt);});
 return value;
}
