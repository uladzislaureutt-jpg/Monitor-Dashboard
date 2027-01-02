// Account 2 only. Never call a data API selected by a request parameter.
export const bankBase='https://caskauzffgfjxiwiexhf.supabase.co'
const repo='vlreuth-ctrl/TikTok-Monitor', folder=repo+'/.github/workflows/', main='@refs/heads/main'
const heads={'Access-Control-Allow-Origin':'http://tauri.localhost','Access-Control-Allow-Headers':'authorization,content-type,x-monitor-key','Access-Control-Allow-Methods':'GET,POST,PATCH,OPTIONS','Cache-Control':'no-store'}
const out=(s,v={})=>Response.json(v,{status:s,headers:heads})
const id=s=>typeof s==='string'&&/^[1-9]\d{0,21}$/.test(s)
const str=(s,n)=>typeof s==='string'&&Array.from(s).length<=n
const iso=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(s)&&Number.isFinite(Date.parse(s))
const exact=(o,ks)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===ks.length&&ks.every(k=>Object.hasOwn(o,k))
const ih=['item_id','bucket','url','title','excerpt','banks','topic','published_at']
const bh=['schema_version','monitor_key','run_id','run_number','generated_at','week_key','lookback_hours','items']
export const groups=['accepted','comparison','review']
export function writerKind(p) {
 if(p?.repository_id!=='1429340564'||p.repository_owner_id!=='341491410'||p.repository!==repo||p.ref!=='refs/heads/main'||!id(p.run_id)||!id(p.run_number))return ''
 if(p.workflow_ref===folder+'tiktok-banks.yml'+main&&['workflow_dispatch','schedule'].includes(p.event_name))return 'live'
 if(p.workflow_ref===folder+'publish-saved-tiktok-banks.yml'+main&&['workflow_dispatch','push'].includes(p.event_name))return 'replay'
 return ''
}
export function normalize(b,p,kind){
 if(!kind||!exact(b,kind==='replay'?[...bh,'source_artifact_id']:bh)||b.schema_version!==1||b.monitor_key!=='tiktok_banks'||!id(b.run_id)||!Number.isSafeInteger(b.run_number)||b.run_number<1||!iso(b.generated_at)||!/^20\d\d-W(?:0[1-9]|[1-4]\d|5[0-3])$/.test(b.week_key)||!Number.isInteger(b.lookback_hours)||b.lookback_hours<1||b.lookback_hours>744||!Array.isArray(b.items)||b.items.length>500)return null
 if(kind==='live'?(b.run_id!==p.run_id||String(b.run_number)!==p.run_number):(b.run_id!=='53281052989'||b.run_number!==9||b.source_artifact_id!=='18459875430'))return null
 const seen=new Set(),items=[]
 for(const v of b.items){
  if(!exact(v,ih)||!id(v.item_id)||seen.has(v.item_id)||!groups.includes(v.bucket)||!str(v.url,300)||!/^https:\/\/www\.tiktok\.com\/@[A-Za-z0-9._-]{1,64}\/(?:video|photo)\/[1-9]\d{0,21}$/.test(v.url)||!v.url.endsWith('/'+v.item_id)||!str(v.title,300)||!str(v.excerpt,600)||!str(v.topic,100)||!Array.isArray(v.banks)||v.banks.length>8||!v.banks.every(x=>str(x,80))||v.published_at!==null&&!iso(v.published_at))return null
  seen.add(v.item_id);items.push({item_id:v.item_id,bucket:v.bucket,url:v.url,title:v.title,excerpt:v.excerpt,banks:v.banks,topic:v.topic,published_at:v.published_at===null?null:new Date(v.published_at).toISOString()})
 }
 return {run_id:b.run_id,run_number:b.run_number,generated_at:new Date(b.generated_at).toISOString(),week_key:b.week_key,lookback_hours:b.lookback_hours,items}
}
async function json(req,max){
 if(Number(req.headers.get('content-length'))>max)throw 413
 const rd=req.body?.getReader(); if(!rd)throw 400
 let n=0,txt='';const dec=new TextDecoder('utf-8',{fatal:true})
 for(;;){const r=await rd.read();if(r.done)break;n+=r.value.byteLength;if(n>max){await rd.cancel();throw 413}txt+=dec.decode(r.value,{stream:true})}
 try{return JSON.parse(txt+dec.decode())}catch{throw 400}
}
const meta='run_id,run_number,generated_at,week_key,lookback_hours,item_count,revision'
export async function handle(req,{writer,admin,send,base,key}){
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:heads})
 if(base!==bankBase||!key)return out(503)
 const api=base+'/rest/v1/',rows=api+'bank_tiktok_runs'
 const hdr={apikey:key,Authorization:'Bearer '+key}
 const db=(url,method='GET',b)=>send(url,{method,redirect:'error',headers:{...hdr,...(b?{'Content-Type':'application/json'}:{})},...(b?{body:JSON.stringify(b)}:{})})
 try{
  if(req.method==='POST'){
   const auth=req.headers.get('authorization')||''
   if(!/^Bearer [\w.-]+$/.test(auth))return out(401)
   const p=await writer(auth.slice(7)).catch(()=>null),kind=writerKind(p)
   if(!kind)return out(403)
   const b=normalize(await json(req,1048576),p,kind)
   if(!b)return out(400)
   const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(b)))),v=>v.toString(16).padStart(2,'0')).join('')
   const r=await db(rows,'POST',{...b,item_count:b.items.length,content_hash:hash})
   if(!r.ok){if(r.status!==409)return out(502)
    const old=await db(rows+'?select=content_hash&run_id=eq.'+b.run_id+'&limit=1')
    if(!old.ok)return out(502)
    if((await old.json())[0]?.content_hash!==hash)return out(409)
   }
   return out(200,{ok:true,run_id:b.run_id,item_count:b.items.length})
  }
  if(!['GET','PATCH'].includes(req.method))return out(405)
  if(!await admin(req,send,req.method==='GET'))return out(403)
  const u=new URL(req.url),run=u.searchParams.get('run')
  if(run!==null&&!id(run))return out(400)
  if(req.method==='PATCH'){
   const b=await json(req,2048)
   if(!run||!exact(b,['item_id','bucket','revision'])||!id(b.item_id)||![...groups,'hidden'].includes(b.bucket)||!Number.isSafeInteger(b.revision)||b.revision<1)return out(400)
   const r=await db(api+'rpc/bank_tiktok_moderate','POST',{p_run_id:run,p_item_id:b.item_id,p_bucket:b.bucket,p_revision:b.revision})
   if(!r.ok)return out(502)
   const rev=await r.json()
   if(rev===null)return out(409)
   if(!Number.isSafeInteger(rev)||rev!==b.revision+1)return out(502)
   return out(200,{revision:rev})
  }
  if(!run){
   const r=await db(rows+'?select='+meta+'&order=generated_at.desc,run_id.desc&limit=100')
   return r.ok?out(200,{runs:await r.json()}):out(502)
  }
  const r=await db(rows+'?select='+meta+',items,decisions&run_id=eq.'+run+'&limit=1')
  if(!r.ok)return out(502);const row=(await r.json())[0]
  return row?out(200,{bundle:row}):out(404)
 }catch(e){return out(e===413?413:e===400||e instanceof SyntaxError?400:502)}
}
