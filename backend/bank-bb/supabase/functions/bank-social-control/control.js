const base='https://caskauzffgfjxiwiexhf.supabase.co'
const gh='https://api.github.com/repos/vlreuth-ctrl/'
const modules={
 threads:{workflow:'Threads-monitor/actions/workflows/threads-banks.yml',depth:'window_hours',title:id=>'Threads Banks · '+id},
 tiktok:{workflow:'TikTok-Monitor/actions/workflows/tiktok-banks.yml',depth:'lookback_hours',title:id=>'TikTok Banks — manual '+id}
}
export const depths=[24,48,72,96,168]
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const active=['queued','in_progress','waiting','requested','pending']
const cors={'Access-Control-Allow-Origin':'http://tauri.localhost','Access-Control-Allow-Headers':'authorization,content-type,x-monitor-key','Access-Control-Allow-Methods':'GET,POST,OPTIONS','Cache-Control':'no-store'}
const reply=(n,b={})=>Response.json(b,{status:n,headers:cors})
const state=(x)=>x?{ready:true,status:x.status==='completed'?(x.conclusion||'completed'):(active.includes(x.status)?x.status:'requested'),id:String(x.id),time:x.created_at,seconds:Math.max(0,Math.round(((x.status==='completed'?Date.parse(x.updated_at):Date.now())-Date.parse(x.created_at))/1000))}:{ready:true,status:'idle'}
const positiveInt=x=>Number.isSafeInteger(x)&&x>0
async function readJson(r){if(!r.ok)throw Error('upstream');return r.json()}
const validRuns=x=>Number.isSafeInteger(x?.total_count)&&x.total_count>=0&&Array.isArray(x.workflow_runs)&&x.workflow_runs.length<=x.total_count&&(x.total_count===0||x.workflow_runs.length>0)&&x.workflow_runs.every(r=>positiveInt(r.id)&&typeof r.status==='string'&&typeof r.display_title==='string'&&r.head_branch==='main')
export async function control(req,env,send,admin){
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:cors})
 if(!['GET','POST'].includes(req.method))return reply(405)
 if(env('SUPABASE_URL')!==base)return reply(503)
 try{
  if(!await admin(req,send,req.method==='GET'))return reply(403)
  const u=new URL(req.url),module=u.searchParams.get('module')
  if(!Object.hasOwn(modules,module))return reply(400)
  const spec=modules[module],token=env('BANK_SOCIAL_GITHUB_TOKEN'),serviceKey=env('SUPABASE_SERVICE_ROLE_KEY')
  // Never use Bank-BB's existing token for another repository by default.
  if(!token)return reply(200,{ready:false,status:'credential_missing'})
  if(!serviceKey)return reply(503)
  let data
  if(req.method==='POST'){
   if(Number(req.headers.get('content-length'))>256)return reply(413)
   // Only accept two fields and a small UTF8 body; do not accept arbitrary GitHub inputs/ref.
   const rd=req.body?.getReader();let n=0,body='';if(!rd)return reply(400)
   const dec=new TextDecoder()
   for(;;){const t=await rd.read();if(t.done)break;n+=t.value.length;if(n>256){await rd.cancel();return reply(413)}body+=dec.decode(t.value,{stream:true})}
   try{data=JSON.parse(body+dec.decode())}catch{return reply(400)}
   if(!data||Object.keys(data).length!==2||!depths.includes(data.hours)||typeof data.request_id!=='string'||!uuid.test(data.request_id))return reply(422)
  }
  const api=gh+spec.workflow,db=base+'/rest/v1/'
  const github=(suffix,method='GET',obj)=>send(api+suffix,{method,redirect:'error',signal:AbortSignal.timeout(9000),headers:{'Accept':'application/vnd.github+json','User-Agent':'Monitor-Bank-Social','X-GitHub-Api-Version':'2026-03-10',Authorization:'Bearer '+token,...(obj?{'Content-Type':'application/json'}:{})},...(obj?{body:JSON.stringify(obj)}:{})})
  const sq=(suffix,method='GET',obj)=>send(db+suffix,{method,redirect:'error',signal:AbortSignal.timeout(5000),headers:{apikey:serviceKey,Authorization:'Bearer '+serviceKey,...(obj?{'Content-Type':'application/json'}:{})},...(obj?{body:JSON.stringify(obj)}:{})})
  const statusPath='/runs?branch=main&per_page=10'
  const latest=await github(statusPath)
  if([401,403,404].includes(latest.status))return reply(200,{ready:false,status:'github_unavailable'})
  const initial=await readJson(latest);if(!validRuns(initial))throw Error()
  const runs=initial.workflow_runs
  const q=await readJson(await sq('bank_social_dispatches?select=request_id,created_at&module=eq.'+module+'&outcome=eq.pending&limit=1'))
  const pending=q[0]
  const finish=async(id,outcome)=>{const r=await sq('bank_social_dispatches?request_id=eq.'+id+'&module=eq.'+module+'&outcome=eq.pending','PATCH',{outcome});if(!r.ok)throw Error('lease')}
  if(pending){
   if(!uuid.test(pending.request_id))throw Error()
   let found=runs.find(x=>x.event==='workflow_dispatch'&&x.display_title===spec.title(pending.request_id))
   if(!found&&runs.length===10&&Date.parse(pending.created_at)<=Date.parse(runs.at(-1).created_at)){
    const page=await readJson(await github('/runs?branch=main&event=workflow_dispatch&per_page=100&created='+encodeURIComponent('>='+pending.created_at)))
    if(!validRuns(page))throw Error()
    found=page.workflow_runs.find(x=>x.event==='workflow_dispatch'&&x.display_title===spec.title(pending.request_id))
   }
   if(found){await finish(pending.request_id,'observed');if(!runs.some(x=>x.id===found.id))runs.unshift(found)}
   else return reply(200,{ready:true,status:Date.now()-Date.parse(pending.created_at)>900000?'dispatch_unknown':'requested'})
  }
  const checkActive=async()=>{const rs=await Promise.all(active.map(s=>github('/runs?branch=main&status='+s+'&per_page=1').then(readJson)));if(!rs.every(validRuns))throw Error();return rs.flatMap(x=>x.workflow_runs).filter(x=>x.status!=='completed')}
  let running=runs.find(x=>x.status!=='completed')
  if(req.method==='GET'){
   if(!running&&initial.total_count>runs.length)running=(await checkActive())[0];
   return reply(200,state(running||runs[0]))
  }
  if(running)return reply(409,state(running))
  const claim=await readJson(await sq('rpc/bank_social_claim_dispatch','POST',{p_module:module,p_request_id:data.request_id,p_hours:data.hours}))
  if(claim!==true)return reply(409,{ready:true,status:'requested'})
  // Re-check after the atomic claim: another operator/automatic run may have appeared
  // since the first list. Check all supported active states, not just the recent page.
  let activeRuns
  try{
   activeRuns=await checkActive()
  }catch{await finish(data.request_id,'rejected');return reply(502)}
  if(activeRuns.length){await finish(data.request_id,'rejected');return reply(409,state(activeRuns[0]))}
  let result
  try{result=await github('/dispatches','POST',{ref:'main',inputs:{preflight_only:'false',run_live:'true',[spec.depth]:String(data.hours),request_id:data.request_id}})}catch{return reply(202,{ready:true,status:'requested'})}
  if(result.ok)return reply(202,{ready:true,status:'requested'})
  // Explicit auth/validation errors are safe negatives. A lost response/5xx
  // might have accepted a job: leave the ledger pending, never retry dispatch.
  if([400,401,403,404,422].includes(result.status)){
   await finish(data.request_id,'rejected');return reply(502)
  }
  return reply(202,{ready:true,status:'requested'})
 }catch{return reply(503)}
}
