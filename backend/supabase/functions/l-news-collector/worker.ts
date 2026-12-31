import {newsdataQueries,probeNewsdata,searchNewsdata} from './newsdata.ts';
import {Candidate,Source,batches,buildCard,contentLevel,containsName,domainOf,perigonBudget,publisherArticleKey,publisherCopyKey,relevant,samePublisherHeadlineKey,sha,sourceFor,urlKey,validDate} from './core.ts';
import {Job,Run,Runtime,must,newscatcherSubscription,perigonLimits,searchNewscatcher,searchPerigon} from './providers.ts';
import {searchGdelt} from './gdelt.ts';
import {recoverArticle} from './extraction.ts';
import {translateCard} from './translation.ts';
import {indexGithub} from './github.ts';
import {assistantId,cloroCountries,currentsPlans,probeAssistant2,submitCloro,pollCloro,searchCurrents} from './assistant2.ts';
import {thenewsPlans,searchTheNews,continueDiscovery,discoveryJobKey,thenewsSplitPlans} from './discovery.ts';
import {perigonCatalog,budgetedCatalogPlans,splitPerigonPlan} from './perigon-scope.ts';
import {newscatcherPlans,splitNewscatcherPlan,helperOne} from './newscatcher-scope.ts';
import {thenewsPlanBudget} from './discovery-budget.ts';
import {activeSources,activeSource,sourcesForCandidates,recoverySources} from './catalog.ts';

export async function enqueue(rt:Runtime,run:string|null,kind:string,payload:any,key:string,available?:string){
 const result=await rt.db.from('l_news_jobs').upsert({run_id:run,kind,payload,dedupe_key:key,...(available?{available_at:available}:{})},{onConflict:'dedupe_key',ignoreDuplicates:true});must(result);
}
async function setup(rt:Runtime,job:Job,run:Run){
 const warnings:string[]=[];
 const second=assistantId(run)===2;
 const sources=(await activeSources(rt)).filter(source=>run.settings.countries.includes(source.country));
 try{warnings.push(...(await indexGithub(rt)).warnings);}catch{warnings.push('GitHub-индекс временно недоступен; повторы дополнительно объединяются в приложении');}
 if(assistantId(run)===3){
  if(rt.secret('NEWSDATA_API_KEY'))for(const [query_index] of newsdataQueries().entries())await enqueue(rt,run.id,'newsdata',{query_index,page:1},run.id+':newsdata:'+query_index+':root');else warnings.push('NewsData: ключ отсутствует');
  return {catalog_sources:sources.length,warnings};
 }
 const secondQuota=second?await probeAssistant2(rt):null;
 if(secondQuota)warnings.push(...secondQuota.warnings);
 if(!second&&rt.perigonKey){try{
  let quota=await perigonLimits(rt);const catalog=await perigonCatalog(rt,run,sources);warnings.push(...catalog.warnings);
  if(catalog.management_calls)quota=await perigonLimits(rt);
  const limit=perigonBudget(quota,run.settings.perigon_per_run,run.settings.perigon_reserve);
  const plans=budgetedCatalogPlans(catalog.plans,limit,Number(run.assistant_number??run.number));
  if(plans.length<catalog.plans.length)warnings.push('Perigon: бюджет позволяет проверить '+plans.length+' из '+catalog.plans.length+' групп каталога; остальные группы участвуют в ротации.');
  for(const plan of plans)await enqueue(rt,run.id,'perigon',{...plan,quota},run.id+':perigon:'+plan.partition+':0');
 }catch{warnings.push('Perigon: не удалось подготовить поиск по разрешённому каталогу');}}
 else if(!second)warnings.push('Perigon: ключ отсутствует');
 if((!second||run.settings.newscatcher_enabled)&&rt.newscatcherKey){try{const account=secondQuota?.newscatcher||await newscatcherSubscription(rt);
  if(!second){const scoped=newscatcherPlans(run,sources,account);warnings.push(...scoped.warnings);for(const plan of scoped.plans)await enqueue(rt,run.id,'newscatcher',plan,run.id+':newscatcher:'+plan.group+':1');}
  else {
  const pageSize=Math.min(100,Number((account.subscription as any).articles?.max_articles_per_page)||100);
  if(Number((account.subscription as any).credits_balance??1)<5)warnings.push('Newscatcher: недостаточно кредитов');
  else for(const [i,part] of batches(sources,100).entries())await enqueue(rt,run.id,'newscatcher',{page:1,page_size:pageSize,domains:part.map(s=>s.domain),family:account.family,group:i},run.id+':newscatcher:'+i+':1');}
 }catch{warnings.push('Newscatcher: не удалось подтвердить подписку');}}
 else if(!second||run.settings.newscatcher_enabled)warnings.push('Newscatcher: ключ отсутствует');
 if(!second&&run.settings.gdelt_per_run>0)await enqueue(rt,run.id,'gdelt',{},run.id+':gdelt:root');
 if(second&&run.settings.cloro_enabled){
  if(rt.secret('CLORO_API_KEY'))for(const country of cloroCountries(run))await enqueue(rt,run.id,'cloro',{country},run.id+':cloro:'+country);
  else warnings.push('Cloro: ключ отсутствует');
 }
 if(second&&run.settings.currents_enabled){
  if(rt.secret('CURRENTSAPI_API_KEY'))for(const plan of currentsPlans(run))await enqueue(rt,run.id,'currents',plan,discoveryJobKey(run.id,'currents',plan));
  else warnings.push('Currents: ключ отсутствует');
 }
 if(second&&run.settings.thenews_enabled){
  if(rt.secret('THENEWSAPI_API_KEY','THE_NEWS_API_KEY')){
   const budget=await thenewsPlanBudget(rt,run);
   const plans=thenewsPlans(run,sources,budget);
   for(const plan of plans)await enqueue(rt,run.id,'thenews',{...plan,request_cap:budget.available},discoveryJobKey(run.id,'thenews',plan));
   if(plans.length<Math.ceil(sources.length/40))warnings.push('The News API: доступно '+budget.available+' запросов; запланировано '+plans.length+' групп ('+plans.reduce((n,p)=>n+p.domains.length,0)+' из '+sources.length+' доменов). Остальные группы имеют приоритет в следующем запуске.');
  }
  else warnings.push('The News API: ключ отсутствует');
 }
 return {catalog_sources:sources.length,warnings};
}

async function ingest(rt:Runtime,job:Job,run:Run,candidates:Candidate[],sources:Source[]){
 const counts={returned:candidates.length,new_to_index:0,kept:0,duplicates:0,known:0,excluded:0,wrong_date:0,capped:false};
 const countResult=await rt.db.from('l_news_run_items').select('item_id',{count:'exact',head:true}).eq('run_id',run.id);if(countResult.error)throw countResult.error;
 let accepted=countResult.count||0;
 for(const c of candidates){
  const source=sourceFor(c.url,sources);if(!source||!run.settings.countries.includes(source.country)){counts.excluded++;continue;}
  let key:string;try{key=urlKey(c.url);}catch{counts.excluded++;continue;}
  c.country=source.country;c.domain=source.domain;c.title=String(c.title||'').slice(0,1500);c.lead=String(c.lead||'').slice(0,10000);c.body=String(c.body||'').slice(0,150000);
  if(c.published_at&&!validDate(c.published_at,run.from_at,run.to_at)){counts.wrong_date++;continue;}
  c.published_at=c.published_at?validDate(c.published_at,run.from_at,run.to_at):null;
  must(await rt.db.rpc('l_news_source_seen',{p_domain:source.domain,p_provider:c.provider,p_published:c.published_at}));
  const observation={run_id:run.id,provider:c.provider,provider_id:c.provider_id,url:c.url,content_level:contentLevel(c.body,!!c.paywall,!!c.content_truncated)};
  const already=must(await rt.db.from('l_news_observations').select('id').eq('run_id',run.id).eq('provider',c.provider).eq('provider_id',c.provider_id).maybeSingle());if(already){counts.duplicates++;continue;}
  const edition=publisherArticleKey(key);
  let alias=must(await rt.db.from('l_news_url_aliases').select('item_id').eq('alias',key).maybeSingle());
  if(!alias&&edition)alias=must(await rt.db.from('l_news_url_aliases').select('item_id').eq('alias',edition).maybeSingle());
  let item=alias?must(await rt.db.from('l_news_items').select('*').eq('id',alias.item_id).maybeSingle()):must(await rt.db.from('l_news_items').select('*').eq('canonical_url',key).maybeSingle());
  if(!item){
   let known=must(await rt.db.from('l_news_known_urls').select('*').eq('canonical_url',key).maybeSingle());
   if(!known&&edition)known=must(await rt.db.from('l_news_known_urls').select('*').eq('origin','github_bundle').contains('aliases',[edition]).order('observed_at').limit(1).maybeSingle());
   if(known&&String(known.origin).startsWith('github')){
    const inserted=must(await rt.db.from('l_news_observations').upsert(
     {...observation,disposition:'already_reported_github'},
     {onConflict:'run_id,provider,provider_id',ignoreDuplicates:true}
    ).select('id'));
    if(!inserted.length){counts.duplicates++;continue;}
    counts.known++;continue;
   }
   if(accepted>=run.settings.candidate_limit){counts.capped=true;continue;}
   const uid=known?.document_uid||'lapi_'+(await sha(key)).slice(0,32);
   const result=await rt.db.from('l_news_items').insert({canonical_url:key,document_uid:uid,source_domain:source.domain,country:source.country,published_at:c.published_at,original:c,first_run_id:run.id}).select('*').single();
   if(result.error?.code==='23505')item=must(await rt.db.from('l_news_items').select('*').eq('canonical_url',key).single());else {item=must(result);counts.new_to_index++;}
   must(await rt.db.rpc('l_news_claim_alias',{p_alias:key,p_item:item.id}));accepted++;
   // Regional Diena URLs carry the same publisher-assigned article ID. Claim
   // it before extraction so parallel search layers share one pending item.
   if(edition?.startsWith('edition:diena.lt:')){
    const owner=must(await rt.db.rpc('l_news_claim_alias',{p_alias:edition,p_item:item.id}));
    if(owner!==item.id){
     const target=must(await rt.db.from('l_news_items').select('*').eq('id',owner).single());
     if(publisherArticleKey(target.canonical_url)!==edition)throw new Error('publisher_alias_conflict');
     must(await rt.db.from('l_news_url_aliases').update({item_id:owner}).eq('alias',key).eq('item_id',item.id));
     must(await rt.db.from('l_news_items').update({state:'rejected',reason:'canonical_duplicate'}).eq('id',item.id).eq('state','pending'));
     item=target;accepted--;
    }
   }
  }
  const state=item.state==='ready'?'already_ready':'candidate';
  // Atomic uniqueness check: another search layer can ingest this provider ID
  // between our preflight SELECT and INSERT. Ignore the conflicting row safely.
  const inserted=must(await rt.db.from('l_news_observations').upsert(
   {...observation,item_id:item.id,disposition:state},
   {onConflict:'run_id,provider,provider_id',ignoreDuplicates:true}
  ).select('id'));
  if(!inserted.length){counts.duplicates++;continue;}
  must(await rt.db.from('l_news_items').update({last_seen_at:new Date().toISOString()}).eq('id',item.id));
  must(await rt.db.from('l_news_run_items').upsert({run_id:run.id,item_id:item.id,role:item.state==='ready'?'seen':'new'},{onConflict:'run_id,item_id',ignoreDuplicates:true}));
  if(item.state==='ready'){
   if(edition)must(await rt.db.rpc('l_news_claim_alias',{p_alias:key,p_item:item.id}));
   counts.duplicates++;continue;
  }
  if(item.state==='rejected'){
   const strong=containsName(c.title+' '+c.lead+' '+c.url)||/belarusian president|president of belarus/i.test(c.title+' '+c.lead);
   const recoverable=['no_substantive_lukashenko_mention','passing_lukashenko_mention','insufficient_lukashenko_context','unconfirmed_or_outside_publication_window'].includes(item.reason);
   if(assistantId(run)!==3||!strong||!recoverable){counts.excluded++;continue;}
   const checked=await rt.db.from('l_news_jobs').select('id',{count:'exact',head:true}).eq('run_id',run.id).eq('kind','article').contains('payload',{recheck:true});if(checked.error)throw checked.error;
   if(assistantId(run)!==3||!strong||!recoverable||(checked.count||0)>=Number(run.settings.rechecks_per_run??0)){counts.excluded++;continue;}
   let body=containsName(String(item.original?.body||''))?String(item.original.body):'';
   if(/^(?:www\.|edition\.|lite\.)?cnn\.com$/.test(new URL(c.url).hostname)){
    const path=new URL(c.url).pathname,variants=['cnn.com','edition.cnn.com','lite.cnn.com'].map(host=>'https://'+host+path);
    const copies=must(await rt.db.from('l_news_items').select('original').in('canonical_url',variants));for(const copy of copies)if(containsName(copy.original?.body||'')&&String(copy.original.body).length>body.length)body=copy.original.body;
   }
   const original={...c,lead:c.lead||item.original?.lead||'',body,content_truncated:!body,extraction_done:false};
   const changed=must(await rt.db.from('l_news_items').update({state:'pending',reason:null,original}).eq('id',item.id).eq('state','rejected').select('id'));
   if(!changed.length){counts.duplicates++;continue;}
   await enqueue(rt,run.id,'article',{item_id:item.id,recheck:true},run.id+':article:'+item.id);counts.kept++;continue;
  }
  if(c.body.length>String(item.original?.body||'').length){must(await rt.db.from('l_news_items').update({original:c,state:'pending'}).eq('id',item.id));}
  else if(!item.original?.published_at&&c.published_at){
   must(await rt.db.from('l_news_items').update({original:{...item.original,published_at:c.published_at,lead:item.original?.lead||c.lead},published_at:c.published_at}).eq('id',item.id));
  }
  await enqueue(rt,run.id,'article',{item_id:item.id},run.id+':article:'+item.id);counts.kept++;
 }
 return counts;
}

async function article(rt:Runtime,job:Job,run:Run){
 const item=must(await rt.db.from('l_news_items').select('*').eq('id',job.payload.item_id).single());
 if(item.state==='ready'||item.reason==='canonical_duplicate')return {duplicate:true};
 // Another helper may have already rejected the shared item. Rechecks explicitly reopen it before enqueue.
 if(item.state==='rejected')return {rejected:true,reason:item.reason};
 const source=await activeSource(rt,item.source_domain);if(!source)throw new Error('source_not_in_catalog');
 let c=item.original as Candidate;let level=item.content_level,strategy='provider',attempts:any[]=[];
 // Persist extraction independently of translation, so retries reuse its bytes.
 if(!item.original.extraction_done){const recovered=await recoverArticle(rt,job,run,c,source,()=>recoverySources(rt));c=recovered.candidate;level=recovered.level;strategy=recovered.strategy;attempts=recovered.attempts;
  must(await rt.db.from('l_news_items').update({original:{...c,extraction_done:true,extraction_strategy:strategy,extraction_attempts:attempts},content_level:level}).eq('id',item.id));
 }else strategy=item.original.extraction_strategy||'cached_original';
 const published=validDate(c.published_at,run.from_at,run.to_at);
 const rel=relevant(c);
 if(!published||!rel.pass){const reason=!published?'unconfirmed_or_outside_publication_window':rel.reason;must(await rt.db.from('l_news_items').update({state:'rejected',reason,updated_at:new Date().toISOString()}).eq('id',item.id));return {rejected:true,reason};}
 c.published_at=published;
 const canonical=urlKey(c.identity_url||c.canonical||c.url);
 const articleEdition=publisherArticleKey(c.url);
 const edition=(articleEdition?.startsWith('edition:yahoo.com:')?articleEdition:null)??await publisherCopyKey(source.domain,c.body,published,level)??articleEdition??(c.identity_url?`edition:${canonical}`:null);
 const owner=edition?item.id:must(await rt.db.rpc('l_news_claim_alias',{p_alias:canonical,p_item:item.id}));
 if(owner!==item.id){
  const target=must(await rt.db.from('l_news_items').select('state,reason,original').eq('id',owner).single());
  if(target.state!=='ready'&&c.body.length>String(target.original?.body||'').length&&containsName(c.body)&&(!target.reason||['no_substantive_lukashenko_mention','passing_lukashenko_mention','insufficient_lukashenko_context'].includes(target.reason))){
   must(await rt.db.from('l_news_items').update({state:'pending',reason:null,original:{...c,extraction_done:true,extraction_strategy:strategy},content_level:level,published_at:published}).eq('id',owner).neq('state','ready'));
   await enqueue(rt,run.id,'article',{item_id:owner},run.id+':article:'+owner+':richer:'+item.id);
  }
  must(await rt.db.from('l_news_url_aliases').update({item_id:owner}).eq('item_id',item.id));
  must(await rt.db.from('l_news_observations').update({item_id:owner,disposition:'canonical_duplicate'}).eq('item_id',item.id));
  must(await rt.db.from('l_news_run_items').upsert({run_id:run.id,item_id:owner,role:'seen'},{onConflict:'run_id,item_id',ignoreDuplicates:true}));
  must(await rt.db.from('l_news_run_items').delete().eq('run_id',run.id).eq('item_id',item.id));
  must(await rt.db.from('l_news_items').update({state:'rejected',reason:'canonical_duplicate'}).eq('id',item.id));
  await enqueue(rt,run.id,'article',{item_id:owner},run.id+':article:'+owner);return {duplicate:true};
 }
 if(!edition)for(const alias of c.aliases??[])await rt.db.rpc('l_news_claim_alias',{p_alias:urlKey(alias),p_item:item.id}).then(must);
 if(source.domain==='fontanka.ru'&&/\/comments\/?$/.test(new URL(c.url).pathname))c={...c,url:urlKey(c.url)};
 const known=must(await rt.db.from('l_news_known_urls').select('*').eq('canonical_url',canonical).maybeSingle());
 if(known&&String(known.origin).startsWith('github')){
  must(await rt.db.from('l_news_items').update({state:'rejected',reason:'already_reported_github'}).eq('id',item.id));return {already_reported_github:true};
 }
 if(edition){
  const registered=must(await rt.db.from('l_news_url_aliases').select('item_id').eq('alias',edition).maybeSingle());
  if(registered&&registered.item_id!==item.id){
   must(await rt.db.rpc('l_news_merge_edition',{p_winner:registered.item_id,p_duplicate:item.id}));
   return {duplicate:true};
  }
 }
 const excerpt=rel.review?rel.evidence:(c.lead||c.body.slice(0,800));
 const translated=await translateCard(rt,job,run,c,source,excerpt,rel.review);
 if(!translated.accepted){
  must(await rt.db.from('l_news_items').update({state:'rejected',reason:translated.reason,updated_at:new Date().toISOString()}).eq('id',item.id));
  return {rejected:true,reason:translated.reason};
 }
 const uid=item.document_uid;
 const publicationEdition=edition||await samePublisherHeadlineKey(source.domain,translated.title,published);
 const card=buildCard(c,source,uid,translated.title,translated.lead,level,translated.evidence??rel.evidence,run.id);
 (card.provenance as any).translation_provider=translated.route;(card.provenance as any).extraction_strategy=strategy;
 (card.provenance as any).relevance_reason=rel.review?'context_confirmed':rel.reason;
 const full=c.body.length>=350?{schema_version:'0.3',monitor_key:'lukashenko',document_id:uid,text:c.body,text_sha256:await sha(c.body),text_length:c.body.length,quality:level,extraction_strategy:strategy,transport:c.provider}:null;
 if(publicationEdition){
  const result=must(await rt.db.rpc('l_news_publish_edition',{
   p_key:publicationEdition,p_item:item.id,p_run:run.id,p_canonical:canonical,
   p_aliases:[...new Set([canonical,item.canonical_url,...(c.aliases??[]).map(urlKey),...(articleEdition&&articleEdition!==publicationEdition?[articleEdition]:[])])],
   p_card:card,p_full_text:full,p_level:level,p_published:published,
  }));
  return result?{ready:true,level,translation:translated.route,extraction:strategy}:{duplicate:true};
 }
 const revision=must(await rt.db.rpc('l_news_new_revision'));
 must(await rt.db.from('l_news_items').update({state:'ready',reason:null,card,full_text:full,content_level:level,published_at:published,ready_at:new Date().toISOString(),ready_run_id:run.id,revision,updated_at:new Date().toISOString()}).eq('id',item.id));
 must(await rt.db.from('l_news_known_urls').upsert({canonical_url:canonical,document_uid:uid,origin:'api_collector',content_level:level,aliases:[item.canonical_url],observed_at:new Date().toISOString()},{onConflict:'canonical_url'}));
 return {ready:true,level,translation:translated.route,extraction:strategy};
}

export async function workOne(rt:Runtime,job:Job){
 if(job.kind==='github_index')return await indexGithub(rt);
 const run=job.run_id?must(await rt.db.from('l_news_runs').select('*').eq('id',job.run_id).single()) as Run:null;
 if(!run)throw new Error('job_run_missing');if(run.status==='cancelled')return {cancelled:true};
 if(job.kind==='repair_card'){
  const item=must(await rt.db.from('l_news_items').select('*').eq('id',job.payload.item_id).single());
  if(item.state!=='ready'||!item.card||item.retention_payload_purged_at||containsName(item.card?.provenance?.evidence||''))return {unchanged:true};
  const rel=relevant(item.original);if(!rel.pass)return {unchanged:true};
  const source=await activeSource(rt,item.source_domain);if(!source)throw new Error('source_not_in_catalog');
  const translated=await translateCard(rt,job,run,item.original,source,rel.evidence);
  if(!translated.accepted)return {unchanged:true};
  item.card.publication.excerpt=translated.lead;item.card.provenance.evidence=rel.evidence;
  const revision=must(await rt.db.rpc('l_news_new_revision'));
  must(await rt.db.from('l_news_items').update({card:item.card,revision,updated_at:new Date().toISOString()}).eq('id',item.id));return {repaired:true};
 }
 if(job.kind==='setup')return setup(rt,job,run);
 if(job.kind==='cloro'){
  const submitted=await submitCloro(rt,job,run);
  if(submitted.capped)return {capped:true,provider:'cloro'};
  await enqueue(rt,run.id,'cloro_poll',submitted,run.id+':cloro_poll:'+job.id,new Date(Date.now()+2000).toISOString());
  return {submitted:true,country:job.payload.country};
 }
 if(job.kind==='article')return article(rt,job,run);
 if(['perigon','newscatcher','gdelt','currents','thenews','cloro_poll','newsdata'].includes(job.kind)){
  if(['currents','thenews','newsdata'].includes(job.kind)){const cap=await rt.db.from('l_news_run_items').select('item_id',{count:'exact',head:true}).eq('run_id',run.id);if(cap.error)throw cap.error;if((cap.count||0)>=run.settings.candidate_limit)return {warnings:['Достигнут лимит кандидатов на сбор; дальнейшие поисковые обращения остановлены.']};}
  const found:any=job.kind==='newsdata'?await searchNewsdata(rt,job,run):job.kind==='cloro_poll'?await pollCloro(rt,job):job.kind==='thenews'?await searchTheNews(rt,job,run):job.kind==='currents'?await searchCurrents(rt,job,run):job.kind==='perigon'?await searchPerigon(rt,job,run):job.kind==='newscatcher'?await searchNewscatcher(rt,job,run):await searchGdelt(rt,job,run);
  if(found.capped)return {capped:true,provider:job.kind,...(job.kind==='newscatcher'&&helperOne(run)?{warnings:['Newscatcher: лимит поиска достигнут; группа каталога не проверена.']}: {})};
  if(found.retry_at||(job.kind==='gdelt'&&found.warnings))return found;
  const sources=await sourcesForCandidates(rt,found.candidates.map((c:Candidate)=>c.url),job.kind==='thenews'?(job.payload.domains??[]):[]);
  const result=await ingest(rt,job,run,found.candidates,sources);
  let extend=found.next&&!result.capped;
  let room=true;
  let split=false;
  if(['currents','thenews','perigon'].includes(job.kind)){
   const planned=await rt.db.from('l_news_jobs').select('id',{count:'exact',head:true}).eq('run_id',run.id).eq('kind',job.kind);
   if(planned.error)throw planned.error;
   const limit=job.kind==='perigon'?perigonBudget(found.quota||job.payload.quota||{},run.settings.perigon_per_run,run.settings.perigon_reserve):job.kind==='thenews'?Math.min(Number(run.settings.thenews_per_run),Number(job.payload.request_cap??run.settings.thenews_per_run)):Number(run.settings[job.kind+'_per_run']);
   room=(planned.count||0)<limit;
   if(job.kind==='perigon'&&room){
    const parts=splitPerigonPlan(job.payload,Number(found.total),Number(found.page),Number(found.quota?.paginationLimit)||300);
    if(parts.length&&(planned.count||0)+parts.length<=limit){
     for(const part of parts)await enqueue(rt,run.id,'perigon',{...part,quota:found.quota},run.id+':perigon:'+part.partition+':0');
     split=true;
    }
   }
   if(job.kind==='perigon'&&found.next&&!room)found.warnings=[...(found.warnings||[]),'Perigon: достигнут бюджет запросов; оставшиеся записи этой группы каталога не проверены.'];
   if(job.kind==='thenews'&&extend&&room){
    const parts=thenewsSplitPlans(run,job.payload,found,sources);
    // Split only when all child directions fit; otherwise retain parent paging.
    if(parts.length&&parts.length<=limit-(planned.count||0)){
     for(const plan of parts)await enqueue(rt,run.id,'thenews',plan,discoveryJobKey(run.id,'thenews',plan));
     split=true;
    }
   }
   extend=extend&&room&&!split&&(job.kind==='perigon'||continueDiscovery(job.kind,Number(found.page),Number(found.max_pages),true,result.new_to_index+result.kept));
  }
  if(job.kind==='newscatcher'&&helperOne(run)&&(extend||found.truncated)&&!result.capped){
   const planned=await rt.db.from('l_news_jobs').select('id',{count:'exact',head:true}).eq('run_id',run.id).eq('kind','newscatcher');
   if(planned.error)throw planned.error;
   const cap=Math.min(Number(run.settings.newscatcher_per_run),Number(job.payload.request_cap??run.settings.newscatcher_per_run));
   room=(planned.count||0)<cap;
   const parts=splitNewscatcherPlan(job.payload,found);
   if(parts.length&&(planned.count||0)+parts.length<=cap){
    for(const part of parts)await enqueue(rt,run.id,'newscatcher',part,run.id+':newscatcher:'+part.partition+':1');
    split=true;
   }
   if(!split&&(!room&&extend||found.truncated&&!extend))found.warnings=[...(found.warnings||[]),'Newscatcher: часть выдачи группы не проверена — достигнут предел запросов или доступных страниц.'];
   extend=extend&&room&&!split;
  }
  if(extend&&job.kind==='newsdata'){const cursor=found.next_cursor;await enqueue(rt,run.id,'newsdata',{...job.payload,cursor,page:Number(found.page)+1},run.id+':newsdata:'+job.payload.query_index+':'+cursor);extend=false;}
  if(extend){const next=Number(found.page)+1,plan={...job.payload,page:next,quota:found.quota||job.payload.quota,...(job.kind==='newscatcher'&&helperOne(run)?{query_from:found.query_from,query_to:found.query_to}:{})};
   const key=job.kind==='currents'||job.kind==='thenews'?discoveryJobKey(run.id,job.kind,plan):run.id+':'+job.kind+':'+(job.payload.partition??job.payload.layer??job.payload.group)+':'+next;
   await enqueue(rt,run.id,job.kind,plan,key);
  }
  if(found.split){const middle=new Date(Math.floor((Date.parse(found.from)+Date.parse(found.to))/2)).toISOString();for(const [from,to] of [[found.from,middle],[middle,found.to]])await enqueue(rt,run.id,'gdelt',{from,to},run.id+':gdelt:'+from+':'+to);}
  const discovery=job.kind==='perigon'?{page:found.page,total_hits:found.total,catalog_only:true,source_domains:job.payload.source_domains.length,partition:job.payload.partition,split}:
   job.kind==='newscatcher'&&helperOne(run)?{page:found.page,page_size:found.page_size,total_hits:found.total,total_pages:found.total_pages,source_domains:job.payload.domains.length,query_mode:job.payload.query_mode||'name',partition:job.payload.partition??job.payload.group,split,truncated:found.truncated}:['currents','thenews'].includes(job.kind)?{page:found.page,...(job.kind==='currents'?{language:job.payload.language,type:found.type,variant:found.variant}:{total_hits:found.total_hits,partition:job.payload.partition??null,split})}:{};
  return found.warnings?.length?{...result,...discovery,warnings:found.warnings}:{...result,...discovery};
 }
 throw new Error('unknown_job_kind');
}
