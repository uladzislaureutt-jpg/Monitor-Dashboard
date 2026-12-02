import {QUERY,VERSION,Source,Candidate,sourceFor} from './core.ts';
import {Job,Runtime,Run,must,newscatcherSubscription,perigonLimits,reserve,readPages,searchPerigon} from './providers.ts';
import {perigonCatalog} from './perigon-scope.ts';

export async function probe(rt:Runtime,job:Job){
 if(job.payload.catalog_scope){
  const sources=await readPages<Source>(rt.db.from('l_news_sources').select('*').eq('enabled',true).order('country').order('domain'));
  const to=job.payload.to_at??new Date().toISOString(),from=job.payload.from_at??new Date(Date.parse(to)-26*3600000).toISOString();
  if(!Number.isFinite(Date.parse(from))||!Number.isFinite(Date.parse(to))||Date.parse(from)>=Date.parse(to)||Date.parse(to)-Date.parse(from)>72*3600000)throw new Error('invalid_probe_window');
  const run={id:null,from_at:from,to_at:to,settings:{countries:[...new Set(sources.map(s=>s.country))],perigon_per_run:1,perigon_reserve:10},assistant_id:1,number:1} as unknown as Run;
  const before=await perigonLimits(rt),catalog=await perigonCatalog(rt,run,sources),quota=catalog.management_calls?await perigonLimits(rt):before;
  const partition=Number(job.payload.partition??0);
  if(!Number.isInteger(partition)||partition<0||partition>=catalog.plans.length)throw new Error('invalid_probe_partition');
  let plan=catalog.plans[partition];
  if(Array.isArray(job.payload.control_domains)){
   const domains=job.payload.control_domains;
   if(!domains.length||domains.length>10||domains.some((d:unknown)=>typeof d!=='string'||!sources.some(s=>s.domain===d)))throw new Error('invalid_probe_catalog_control');
   plan={page:0,layer:'catalog',partition:'control',source_domains:domains};
  }
  const sampleSize=job.payload.sample_size===100?100:5;
  const found=plan?await searchPerigon(rt,{...job,payload:{...plan,catalog_probe:true,modern_endpoint:job.payload.modern_endpoint===true,quota:{...quota,maxPageSize:sampleSize}}},run):null;
  const after=await perigonLimits(rt);
  return {version:VERSION,diagnostic:'catalog_scope_only',catalog_sources:catalog.domains,groups:catalog.plans.length,
   mode:'source',management_calls:catalog.management_calls,warnings:catalog.warnings,
   total_hits:found?.total??null,returned:found?.candidates?.length??0,capped:found?.capped??false,
   outside_catalog:found?.candidates?.filter((c:Candidate)=>!sourceFor(c.url,sources)).length??0,
   samples:found?.candidates?.slice(0,5).map((c:Candidate)=>({domain:c.domain,title:c.title})),
   requests_used_before:before.requestsUsed,requests_used_after:after.requestsUsed,
   measured_billable_delta:Number(after.requestsUsed)-Number(before.requestsUsed),cards_enqueued:0};
 }
 const result:any={version:VERSION,configured:{perigon:!!rt.perigonKey,newscatcher:!!rt.newscatcherKey}};
 if(rt.perigonKey&&!job.payload.skip_perigon){
  const before:any=await perigonLimits(rt);result.perigon={before,pages:[]};
  const pages=Array.isArray(job.payload.pages)?job.payload.pages.map(Number).filter((p:number)=>p>=0&&p<3).slice(0,2):[];
  for(const page of pages){
   if(Number(before.requestsUsed)+result.perigon.pages.length>=Math.min(150,Number(before.requestLimit)))break;
   const id=await reserve(rt,job,null,'perigon','articles_probe',page,2,150);if(!id)break;
   const to=new Date(),from=new Date(to.getTime()-26*3600000),q=new URLSearchParams({q:QUERY,searchTranslation:'true',from:from.toISOString(),to:to.toISOString(),sortBy:'date',showReprints:'true',page:String(page),size:'1'});
   const start=Date.now();let status=0,payload:any={};
   try{const response=await fetch('https://api.perigon.io/v1/all?'+q,{headers:{'x-api-key':rt.perigonKey},signal:AbortSignal.timeout(25000)});status=response.status;payload=await response.json().catch(()=>({}));}catch{/* reserve remains conservative */}
   const usage:any=await perigonLimits(rt);const articles=payload.articles||[];
   const detail={page,status,numResults:payload.numResults??null,returned:articles.length,content_lengths:articles.map((a:any)=>String(a.content||'').length),requestsUsed:usage.requestsUsed};
   must(await rt.db.from('l_news_usage').update({status,result_count:articles.length,elapsed_ms:Date.now()-start,details:{probe:true,limits_after:usage}}).eq('id',id));result.perigon.pages.push(detail);if(status!==200)break;
  }
  const after:any=await perigonLimits(rt);result.perigon.after=after;result.perigon.measured_billable_delta=Number(after.requestsUsed)-Number(before.requestsUsed);
 }
 if(rt.newscatcherKey&&!job.payload.skip_newscatcher)result.newscatcher=await newscatcherSubscription(rt);
 return result;
}
