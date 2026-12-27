import {probeNewsdata,validateNewsdataSettings} from './newsdata.ts';
import {cloroSearchMetadata} from './cloro-config.ts';
import {COUNTRY_NAMES,VERSION} from './core.ts';
import {Job,Runtime,must,readPages} from './providers.ts';
import {enqueue,workOne} from './worker.ts';
import {probe} from './probe.ts';
import {probeGdelt} from './gdelt.ts';
import {bundleForRun} from './bundle.ts';
import {warningRu} from './warnings.ts';
import {assistantId,probeAssistant2,providerJobLabel,validateAssistant2Settings} from './assistant2.ts';

const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization,apikey,content-type,x-client-info','Access-Control-Allow-Methods':'POST,OPTIONS'};
const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{...cors,'content-type':'application/json'}});

export function createCollectorHandler(rt: Runtime) {
 const db = rt.db;
async function worker(){
 const jobs=must(await db.rpc('l_news_claim_jobs',{p_limit:1})) as (Job&{lease_until:string})[];
 const results=[];let wake=false;
 for(const job of jobs){
  if(!job.lease_until)throw new Error('missing_job_lease');
  let outcome='done',result:any=null,message:string|null=null,availableAt:string|null=null;
  try{
   result=job.kind==='newsdata_probe'?await probeNewsdata(rt):job.kind==='assistant2_probe'?await probeAssistant2(rt):job.kind==='probe'?await probe(rt,job):job.kind==='gdelt_probe'?await probeGdelt(rt,job):await workOne(rt,job);
   if(result.retry_at){outcome='defer';availableAt=result.retry_at;result=null;}
  }catch(error){
   message=error instanceof Error?error.message:'worker_error';
   const retry=job.kind!=='gdelt_probe'&&job.attempts<4&&/translation_unavailable|relevance_review_unavailable|transport|timeout|search_0$|(?:search|subscription)_(?:429|50[0234])$/.test(message);
   outcome=retry?'retry':'failed';
   availableAt=new Date(Date.now()+60000*job.attempts*job.attempts).toISOString();
  }
  // Finalization failures are not provider failures. Leave recovery to the
  // lease/cron mechanism instead of overwriting a possibly committed result.
  const finished=must(await db.rpc('l_news_finish_job',{
   p_job:job.id,p_attempt:job.attempts,p_lease_until:job.lease_until,
   p_outcome:outcome,p_result:result,p_error:message,p_available_at:availableAt,
  }));
  if(!finished?.accepted){results.push({id:job.id,state:'stale_lease'});continue;}
  wake=wake||finished.wake===true;
  results.push({id:job.id,state:outcome==='defer'?'waiting':outcome,...(message?{error:message}:{})});
 }
 if(wake)must(await db.rpc('l_news_wake'));
 return results;
}

// Shared across status requests in this isolate; never cache run or usage data.
let sourcesCache: { rows: any[]; expiresAt: number } | null = null;
let sourcesPending: Promise<any[]> | null = null;
async function statusSources(): Promise<any[]> {
 if (sourcesCache && Date.now() < sourcesCache.expiresAt) return sourcesCache.rows;
 if (sourcesPending) return sourcesPending;
 const pending = readPages(db.from('l_news_sources').select('country,baseline,coverage').eq('enabled',true).order('domain'));
 sourcesPending = pending;
 try {
  const rows = await pending;
  sourcesCache = { rows, expiresAt: Date.now() + 60_000 };
  return rows;
 } finally {
  if (sourcesPending === pending) sourcesPending = null;
 }
}

async function status(assistant:number,terminalId?:string){
 const now=new Date().toISOString();
 const [settings,runs,providers,sources,usageResult]=await Promise.all([
  db.from(assistant===3?'l_news_newsdata_settings':assistant===2?'l_news_assistant2_settings':'l_news_settings').select('*').single(),
  db.from('l_news_runs').select('id,number,assistant_id,assistant_number,status,from_at,to_at,settings,counters,warnings,revision,created_at,completed_at').eq('assistant_id',assistant).order('created_at',{ascending:false}).limit(5),
  db.from('l_news_provider_state').select('*'),
  statusSources(),
  db.rpc('l_news_status_usage',{p_now:now})
 ]);
 const {newscatcher_usage,diagnostic_usage,newsdata_usage}=must(usageResult);
 const localizedRuns=(must(runs) as any[]).map(run=>({
   ...run,warnings:Array.isArray(run.warnings)?run.warnings.map(warningRu):[]
  }));
 const selected=localizedRuns.find(run=>run.id===terminalId)||localizedRuns[0];
 const terminal=selected?must(await db.from('l_news_jobs').select('id,kind,state,attempts,updated_at,error,result').eq('run_id',selected.id).order('updated_at',{ascending:false}).limit(80)):[];
 const usage_limits=assistant===3?must(await db.rpc('l_news_newsdata_usage')):assistant===2?must(await db.rpc('l_news_assistant2_usage')):null;
 return {version:VERSION,assistant_id:assistant,cloro_search:cloroSearchMetadata(),country_names:COUNTRY_NAMES,settings:must(settings),runs:localizedRuns,providers:must(providers),sources,newscatcher_usage,diagnostic_usage,newsdata_usage,usage_limits,
  terminal_run_id:selected?.id??null,terminal:terminal.map((row:any)=>({id:row.id,kind:row.kind,label:providerJobLabel(row.kind),state:row.state,attempts:row.attempts,at:row.updated_at,error:row.error?warningRu(row.error):null,returned:row.result?.returned??row.result?.result_count??null,kept:row.result?.kept??null,new_to_index:row.result?.new_to_index??null,ready:row.result?.ready??false,capped:row.result?.capped??false}))};
}
return async (req: Request): Promise<Response> => {try{
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:cors});if(req.method!=='POST')return json({error:'method_not_allowed'},405);
 const text=await req.text();if(text.length>2000000)return json({error:'request_too_large'},413);let body:any;try{body=JSON.parse(text||'{}');}catch{return json({error:'invalid_json'},400);}
 const action=String(body.action||'status'),workerToken=req.headers.get('x-l-news-worker');
 const assistant=body.assistant_id===undefined?1:Number(body.assistant_id);if(![1,2,3].includes(assistant))return json({error:'invalid_assistant'},400);
 if(workerToken){const verified=must(await db.rpc('l_news_verify_worker',{p_token:workerToken}));if(!verified)return json({error:'unauthorized'},401);if(action!=='worker')return json({error:'worker_only'},403);return json({results:await worker()});}
 const token=(req.headers.get('authorization')||'').replace(/^Bearer\s+/i,'');if(!token)return json({error:'unauthorized'},401);
 const user=await db.auth.getUser(token);if(user.error||!user.data.user)return json({error:'unauthorized'},401);
 const profile=must(await db.from('monitor_profiles').select('id,is_admin,status').eq('id',user.data.user.id).maybeSingle());if(!profile||profile.status!=='active')return json({error:'access_denied'},403);
 if(!profile.is_admin){const [global,personal]=await Promise.all([db.from('monitor_access').select('enabled').eq('monitor_key','lukashenko').maybeSingle(),db.from('user_monitor_access').select('enabled').eq('monitor_key','lukashenko').eq('user_id',user.data.user.id).maybeSingle()]);if(global.error||personal.error||!global.data?.enabled||!personal.data?.enabled)return json({error:'access_denied'},403);}
 if(action==='status')return json(await status(assistant,body.terminal_run_id));
 if(action==='manifest'){
  const runs=must(await db.rpc('l_news_retention_manifest'));
  if(!Array.isArray(runs))throw new Error('invalid_retained_manifest');
  return json({runs});
 }
 if(action==='download'){
  const id=String(body.run_id||'');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))return json({error:'invalid_run_id'},400);
  const allowed=async()=>must(await db.rpc('l_news_retention_download_allowed',{p_run:id}))===true;
  if(!await allowed())return json({error:'bundle_expired_or_unavailable'},410);
  const bundle=await bundleForRun(rt,id);
  if(!await allowed())return json({error:'bundle_expired_or_unavailable'},410);
  return json(bundle);
 }
 if(!profile.is_admin)return json({error:'admin_required'},403);
 if(action==='start'){
  const requested=body.countries;
  if(requested!==undefined&&(!Array.isArray(requested)||requested.length===0||requested.some(code=>typeof code!=='string'||!/^[A-Z]{2}$/.test(code))))return json({error:'invalid_countries'},400);
  const countries=requested===undefined?null:[...new Set(requested)];
  const result=assistant===3?await db.rpc('l_news_enqueue_newsdata_run',{p_trigger:'manual',p_countries:countries}):assistant===2?await db.rpc('l_news_enqueue_assistant2_run',{p_trigger:'manual',p_countries:countries}):countries===null?await db.rpc('l_news_enqueue_run',{p_trigger:'manual'}):
   await db.rpc('l_news_enqueue_scoped_run',{p_trigger:'manual',p_countries:countries});
  if(result.error?.code==='PGRST202')return json({error:'Выбор стран пока не подключён на сервере'},503);
  if(result.error?.code==='22023')return json({error:'invalid_countries'},400);
  const id=must(result);
  must(await db.rpc('l_news_wake'));return json({run_id:id});
 }
 if(action==='settings'){
  if(assistant===3){let patch;try{const catalog=await readPages<{country:string}>(db.from('l_news_sources').select('country').eq('enabled',true).order('domain'));patch=validateNewsdataSettings(body,[...new Set(catalog.map(x=>x.country))]);}catch(error){return json({error:error instanceof Error?error.message:'invalid_settings'},400);}
   must(await db.from('l_news_newsdata_settings').update(patch).eq('id',true));return json({ok:true});
  }
  if(assistant===2){
   let patch;try{const catalog=await readPages<{country:string}>(db.from('l_news_sources').select('country').eq('enabled',true).order('domain'));patch=validateAssistant2Settings(body,[...new Set(catalog.map(x=>x.country))]);}catch(error){return json({error:error instanceof Error?error.message:'invalid_settings'},400);}
   must(await db.from('l_news_assistant2_settings').update(patch).eq('id',true));return json({ok:true});
  }
  const patch:any={updated_at:new Date().toISOString()};
  if(body.local_time!==undefined){if(typeof body.local_time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(body.local_time))return json({error:'invalid_local_time'},400);patch.local_time=body.local_time;}
  if(typeof body.enabled==='boolean')patch.enabled=body.enabled;
  if(body.lookback_hours!==undefined){const hours=Number(body.lookback_hours);if(!Number.isInteger(hours)||hours<1||hours>168)return json({error:'invalid_lookback'},400);patch.lookback_hours=hours;}
  must(await db.from('l_news_settings').update(patch).eq('id',true));return json({ok:true});
 }
 if(action==='quota'){if(assistant===3)return json(await probeNewsdata(rt));await enqueue(rt,null,assistant===2?'assistant2_probe':'probe',{pages:[]},'quota-refresh:'+assistant+':'+crypto.randomUUID());must(await db.rpc('l_news_wake'));return json({queued:true});}
 if(action==='cancel'){
  const run=must(await db.from('l_news_runs').select('id,assistant_id').eq('id',String(body.run_id||'')).maybeSingle());
  if(!run||run.assistant_id!==assistant)return json({error:'invalid_run'},400);
  must(await db.from('l_news_runs').update({status:'cancelled',completed_at:new Date().toISOString()}).eq('id',run.id));
  must(await db.from('l_news_jobs').update({state:'done',result:{cancelled:true}}).eq('run_id',run.id).eq('state','waiting'));
  return json({ok:true});
 }
 if(action==='retry_failed'){
  const runs=must(await db.from('l_news_runs').select('id').eq('assistant_id',assistant).order('created_at',{ascending:false}).limit(5));
  if(!runs.length)return json({retried:0});
  const jobs=must(await db.from('l_news_jobs').select('id,payload,run_id').eq('kind','article').eq('state','failed').in('run_id',runs.map((r:any)=>r.id)).limit(100));
  for(const job of jobs){must(await db.from('l_news_jobs').update({state:'waiting',attempts:0,error:null,available_at:new Date().toISOString()}).eq('id',job.id));must(await db.from('l_news_items').update({state:'pending'}).eq('id',job.payload.item_id).eq('state','failed'));}
  must(await db.rpc('l_news_wake'));return json({retried:jobs.length});
 }
 return json({error:'unknown_action'},400);
 }catch(error){console.error('l_news_error',error instanceof Error?error.message.slice(0,300):'unknown');return json({error:'collector_error'},500);}};
}
