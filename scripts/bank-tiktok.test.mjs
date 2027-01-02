import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {handle,bankBase,normalize,writerKind} from '../backend/bank-bb/supabase/functions/bank-tiktok/handler.js'
import {newCache,loadTikTok,remember,displayBucket,socialPart} from '../src/bankTikTokData.ts'
const repo='vlreuth-ctrl/TikTok-Monitor'
const claims={repository_id:'1429340564',repository_owner_id:'341491410',repository:repo,ref:'refs/heads/main',workflow_ref:repo+'/.github/workflows/tiktok-banks.yml@refs/heads/main',event_name:'workflow_dispatch',run_id:'112',run_number:'9'}
const source={item_id:'222',bucket:'review',url:'https://www.tiktok.com/@test/video/222',title:'Банк',excerpt:'Тест',banks:['Банк'],topic:'Карта',published_at:null}
const bundle={schema_version:1,monitor_key:'tiktok_banks',run_id:'112',run_number:9,generated_at:'2027-01-02T10:00:00Z',week_key:'2026-W53',lookback_hours:168,items:[source]}
function sim(){
 const rows=new Map(),calls=[],roles=[]
 const send=async(url,opt)=>{
  assert.equal(new URL(url).origin,bankBase);calls.push(url);assert.equal(opt.redirect,'error');assert.equal(opt.headers.apikey,'testkey')
  if(url.endsWith('/rpc/bank_tiktok_moderate')){
   const p=JSON.parse(opt.body),r=rows.get(p.p_run_id)
   if(!r||r.revision!==p.p_revision||!r.items.some(i=>i.item_id===p.p_item_id))return Response.json(null)
   r.decisions[p.p_item_id]=p.p_bucket;return Response.json(++r.revision)
  }
  assert.equal(new URL(url).pathname,'/rest/v1/bank_tiktok_runs')
  if(opt.method==='POST'){const b=JSON.parse(opt.body);if(rows.has(b.run_id))return new Response(null,{status:409})
   rows.set(b.run_id,{...b,decisions:{},revision:1});return new Response(null,{status:201})}
  const u=new URL(url),key=u.searchParams.get('run_id')?.slice(3),cols=u.searchParams.get('select').split(',')
  return Response.json((key?(rows.has(key)?[rows.get(key)]:[]):[...rows.values()]).map(r=>Object.fromEntries(cols.map(k=>[k,r[k]]))))
 }
 const request=(method,path='',body,extra={})=>handle(new Request('https://test.invalid'+path,{method,headers:{authorization:'Bearer valid'},body:body===undefined?undefined:JSON.stringify(body)}),{send,base:bankBase,key:'testkey',writer:async()=>claims,admin:async(_req,_send,read)=>{roles.push(read);return true},...extra})
 return {request,rows,calls,roles}
}
test('issuer verified before strict owner/repository/ref/workflow/event/run scope; replay exact attested origin',()=>{
 assert.equal(writerKind(claims),'live');for(const k of ['repository','repository_id','repository_owner_id','ref','workflow_ref','event_name','run_id','run_number'])assert.equal(writerKind({...claims,[k]:'unrelated'}),'')
 assert.equal(normalize({...bundle,run_id:'113'},claims,'live'),null)
 const replay={...claims,workflow_ref:repo+'/.github/workflows/publish-saved-tiktok-banks.yml@refs/heads/main',run_id:'333'}
 assert.equal(writerKind(replay),'replay');assert.equal(writerKind({...replay,event_name:'push'}),'replay');assert.equal(writerKind({...replay,event_name:'schedule'}),'')
 const b={...bundle,run_id:'53281052989',source_artifact_id:'18459875430'}
 assert.ok(normalize(b,replay,'replay'));assert.equal(normalize({...b,source_artifact_id:'111'},replay,'replay'),null);assert.equal(normalize(b,claims,'live'),null)
})
test('projection validates source canonical video/photo; no general TikTok, rejected rows, downloads, arbitrary text fields or duplicate IDs',()=>{
 assert.ok(normalize(bundle,claims,'live'));assert.ok(normalize({...bundle,items:[{...source,url:source.url.replace('/video/','/photo/')}]},claims,'live'))
 for(const delta of [{bucket:'reject'},{audio:'x'},{profile:'anything'},{url:source.url+'?x=y'},{url:source.url.replace('222','223')},{url:'https://foo.test/@test/video/222'},{title:'a'.repeat(301)},{banks:Array(9).fill('b')},{published_at:'tomorrow'}])assert.equal(normalize({...bundle,items:[{...source,...delta}]},claims,'live'),null)
 assert.equal(normalize({...bundle,items:[source,source]},claims,'live'),null);assert.equal(normalize({...bundle,monitor_key:'tiktok'},claims,'live'),null)
})
test('account pin, rights and body size checked before data reads/writes',async()=>{
 const s=sim();assert.equal((await s.request('GET','',undefined,{base:'https://other.supabase.co'})).status,503)
 assert.equal((await s.request('GET','',undefined,{admin:async()=>null})).status,403)
 assert.equal((await s.request('POST','',bundle,{writer:async()=>null})).status,403)
 assert.equal((await s.request('POST','','a'.repeat(1048577))).status,413)
 assert.equal(s.calls.length,0)
})
test('past/empty/review run; receipt, compact list, idempotence, two operators, soft delete and restore',async()=>{
 const s=sim(),get=async(path)=>(await s.request('GET',path)).json()
 assert.deepEqual(await get(''),{runs:[]})
 assert.deepEqual(await (await s.request('POST','',bundle)).json(),{ok:true,run_id:'112',item_count:1})
 const list=await get('');assert.equal(list.runs[0].revision,1);assert.equal(list.runs[0].items,undefined);assert.equal(list.runs[0].decisions,undefined)
 for(const [v,rev] of [['comparison',1],['hidden',2],['accepted',3],['review',4]]){
  assert.equal((await s.request('PATCH','?run=112',{item_id:'222',bucket:v,revision:rev})).status,200)
  assert.equal((await s.request('PATCH','?run=112',{item_id:'222',bucket:'review',revision:rev})).status,409)
  const b=(await get('?run=112')).bundle;assert.equal(b.decisions['222'],v);assert.equal(b.items[0].bucket,'review')
 }
 assert.deepEqual(await (await s.request('POST','',bundle)).json(),{ok:true,run_id:'112',item_count:1});assert.match(s.calls.at(-1),/select=content_hash&/)
 assert.equal((await s.request('POST','',{...bundle,items:[]})).status,409);assert.equal((await get('?run=112')).bundle.revision,5)
 assert.equal((await s.request('GET','?run=113')).status,404)
 assert.equal((await s.request('POST','',{...bundle,run_id:'113',run_number:10,items:[]},{writer:async()=>({...claims,run_id:'113',run_number:'10'})})).status,200)
 assert.equal((await get('?run=113')).bundle.item_count,0);assert.ok(s.roles.includes(false));assert.ok(s.roles.includes(true))
})
test('client fetches only bounded run headers on repeated refresh; never another bundle; refresh sees a remote decision',async()=>{
 const s=sim();await s.request('POST','',bundle);const cache=newCache(),call=async(p)=>(await s.request('GET',p)).json()
 let r=await loadTikTok(call,cache,'');remember(cache,r.bundle)
 for(let i=0;i<10;i++)assert.equal((await loadTikTok(call,cache,'112')).bundle,r.bundle)
 assert.equal(s.calls.filter(x=>x.includes(',items,decisions')).length,1)
 await s.request('PATCH','?run=112',{item_id:'222',bucket:'comparison',revision:1});r=await loadTikTok(call,cache,'112')
 assert.equal(displayBucket(r.bundle,r.bundle.items[0]),'comparison');assert.equal(s.calls.filter(x=>x.includes(',items,decisions')).length,2)
 assert.equal(socialPart(5)&&socialPart(6),true);assert.equal(socialPart(0),false)
})
test('dashboard exposes TikTok independently of a Bank-BB or Threads run; standalone refresh cannot trigger bank draft load',async()=>{
 const f=await readFile(new URL('../src/BankDrafts.tsx',import.meta.url),'utf8')
 assert.match(f,/\[\.\.\.labels,"Threads","TikTok"\]/);assert.match(f,/part===6\|\|part===0&&!source/);assert.match(f,/if\(socialOnly\)\{setBusy\(false\);setError\(false\);return\}/)
 assert.match(f,/socialOnly\?refreshSocial\(x=>x\+1\):refresh\(x=>x\+1\)/)
})

test('real content authorizer checks identity and fresh explicit role before listing or moderating',async()=>{
 const {bankContentAccess,bankAdmin}=await import('../backend/bank-bb/supabase/functions/bank-tiktok/bank_auth.js')
 const s=sim();let role='operator';const uid='a'.repeat(36);const origin='https://kcmmnngcjfmyjzzczvko.supabase.co';let checks=0,dbReads=0;
 const req=(method,path='',body)=>new Request('https://fixture.invalid'+path,{method,headers:{Authorization:'Bearer fixture','x-monitor-key':'fixture-key'},body:body===undefined?undefined:JSON.stringify(body)})
 const authSend=async(url,opt)=>{
  if(url===origin+'/auth/v1/user'){checks++;return Response.json({id:uid})}
  if(url===origin+'/rest/v1/rpc/monitor_bank_content_access')return Response.json(role?{uid,role}:null)
  if(url.startsWith(origin+'/rest/v1/monitor_profiles?'))return Response.json([{id:uid,status:'active',password_change_required:false,is_admin:role==='admin'}])
  assert.ok(url.startsWith(bankBase));dbReads++;
  if(url.includes('rpc/bank_tiktok_moderate'))return Response.json(2)
  return Response.json([])
 }
 const call=(method,path='',body)=>handle(req(method,path,body),{send:authSend,base:bankBase,key:'fixture',admin:bankContentAccess,writer:async()=>null})
 assert.equal((await call('GET')).status,200)
 assert.equal((await call('PATCH','?run=112',{item_id:'222',bucket:'hidden',revision:1})).status,200)
 assert.equal(await bankAdmin(req('GET'),authSend),null)
 role=null;const before=dbReads
 assert.equal((await call('GET')).status,403)
 assert.equal((await call('PATCH','?run=112',{item_id:'222',bucket:'review',revision:1})).status,403)
 assert.equal(dbReads,before);assert.equal(checks,5)
 role='admin';assert.equal((await call('GET')).status,200)
})
