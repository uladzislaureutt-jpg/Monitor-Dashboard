import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {control} from '../backend/bank-bb/supabase/functions/bank-social-control/control.js'
import {bankSocialURL,socialDepths,isActiveSocial,isBlockedSocial} from '../src/bankSocialControlData.ts'
const origin='https://caskauzffgfjxiwiexhf.supabase.co',id='705af6c1-ff3e-4222-8455-6893ac4bc602',id2='705af6c1-ff3e-4222-8455-6893ac4bc603'
function scenario(opts={}){
 const receipts=new Map(),runs={threads:[],tiktok:[]},calls=[],roles=[]
 let secret=opts.secret===false?'':'social-only',outcome='accepted'
 const env=k=>({SUPABASE_URL:origin,SUPABASE_SERVICE_ROLE_KEY:'fake-db',BANK_GITHUB_TOKEN:'wrong-owner',BANK_SOCIAL_GITHUB_TOKEN:secret})[k]
 const response=(status,data={})=>Response.json(data,{status})
 const send=async(url,opt)=>{
  calls.push([url,opt.method,opt.body]);const u=new URL(url),b=opt.body&&JSON.parse(opt.body)
  if(u.origin===origin){
   const arr=[...receipts.values()]
   assert.equal(opt.headers.apikey,'fake-db')
   if(url.endsWith('/rpc/bank_social_claim_dispatch')){
    if(receipts.has(b.p_request_id)||arr.some(r=>r.module===b.p_module&&r.outcome==='pending'))return Response.json(false)
    receipts.set(b.p_request_id,{request_id:b.p_request_id,module:b.p_module,hours:b.p_hours,created_at:new Date().toISOString(),outcome:'pending'});return Response.json(true)
   }
   assert.match(u.pathname,/\/bank_social_dispatches$/);const module=u.searchParams.get('module').slice(3)
   if(opt.method==='PATCH'){let r=receipts.get(u.searchParams.get('request_id').slice(3));if(r?.module===module&&r.outcome==='pending')r.outcome=b.outcome;return new Response(null,{status:204})}
   assert.equal(u.searchParams.get('select'),'request_id,created_at')
   return Response.json(arr.filter(r=>r.module===module&&r.outcome==='pending').map(r=>({request_id:r.request_id,created_at:r.created_at})))
  }
  assert.equal(u.origin,'https://api.github.com');assert.equal(opt.headers.Authorization,'Bearer social-only');assert.equal(opt.redirect,'error')
  const module=u.pathname.includes('threads-banks.yml')?'threads':u.pathname.includes('tiktok-banks.yml')?'tiktok':null
  assert.ok(module);assert.match(u.pathname,/\/repos\/vlreuth-ctrl\/(Threads-monitor|TikTok-Monitor)\/actions\/workflows\/(threads-banks|tiktok-banks)\.yml\/(runs|dispatches)$/)
  if(u.pathname.endsWith('/runs')){
   if(opts.ghFailure)return response(opts.ghFailure)
   const s=u.searchParams.get('status'),list=s?runs[module].filter(r=>r.status===s):runs[module]
   return Response.json({total_count:list.length,workflow_runs:list})
  }
  assert.equal(b.ref,'main');assert.equal(b.inputs.run_live,'true');assert.equal(b.inputs.preflight_only,'false')
  const field=module==='threads'?'window_hours':'lookback_hours';assert.ok(socialDepths.map(String).includes(b.inputs[field]));assert.equal(Object.keys(b.inputs).length,4)
  if(outcome==='lost')throw Error('ambiguous')
  if(outcome==='denied')return response(422)
  return new Response(null,{status:204})
 }
 const req=(module,body,override={})=>control(new Request('https://example.invalid?module='+module,{method:body?'POST':'GET',body:body?JSON.stringify(body):undefined}),override.env||env,send,async(_req,_send,read)=>{roles.push(read);return !override.denied})
 function simulateRun(module,id,status,auto=false){
  runs[module].unshift({id:123+Math.floor(Math.random()*100000),status,display_title:auto?'Scheduled':(module==='threads'?'Threads Banks · ':'TikTok Banks — manual ')+id,created_at:new Date().toISOString(),updated_at:new Date().toISOString(),event:auto?'schedule':'workflow_dispatch',head_branch:'main',conclusion:status==='completed'?'success':null})
 }
 return {req,receipts,runs,calls,roles,simulateRun,lost:()=>outcome='lost',denied:()=>outcome='denied'}
}
const body=(request_id=id,hours=168)=>({request_id,hours})
const dispatches=s=>s.calls.filter(a=>a[0].endsWith('/dispatches'))
test('fixed targets + depth allowlist and admin, missing credentials never fallback',async()=>{
 const x=scenario({secret:false});assert.deepEqual(await (await x.req('threads')).json(),{ready:false,status:'credential_missing'});assert.equal(x.calls.length,0)
 const s=scenario()
 assert.equal((await s.req('threads',body(),{denied:true})).status,403)
 assert.equal((await s.req('general_tiktok',body())).status,400)
 assert.equal((await s.req('threads',body(id,12))).status,422)
 assert.equal((await s.req('threads',{...body(),ref:'side'})).status,422)
 assert.equal((await s.req('threads',body('arbitrary'))).status,422)
 assert.equal(s.calls.length,0);assert.equal(bankSocialURL,origin+'/functions/v1/bank-social-control')
})
test('metadata-only status and pre-/post-claim active: scheduled run must block manual',async()=>{
 const s=scenario();assert.equal((await (await s.req('tiktok')).json()).status,'idle')
 s.simulateRun('tiktok',id,'pending',true);assert.equal((await (await s.req('tiktok')).json()).status,'pending')
 assert.equal((await s.req('tiktok',body())).status,409);assert.equal(dispatches(s).length,0)
 for(const bad of [401,403,404,429,500]){const z=scenario({ghFailure:bad});assert.notEqual((await (await z.req('tiktok')).json()).status,'idle')}
})
test('two operators cannot duplicate dispatch; each module independent; matched completed receipt releases but old UUID never reused',async()=>{
 const s=scenario()
 await Promise.all([s.req('threads',body()),s.req('threads',body(id2))]);assert.equal(dispatches(s).length,1);const first=[...s.receipts.values()][0]
 const other=first.request_id===id?id2:id
 assert.equal((await s.req('tiktok',body(other,24))).status,202);assert.equal(dispatches(s).length,2)
 assert.equal((await (await s.req('threads')).json()).status,'requested')
 s.simulateRun('threads',first.request_id,'completed')
 assert.equal((await (await s.req('threads')).json()).status,'success');assert.equal(s.receipts.get(first.request_id).outcome,'observed')
 await s.req('threads',body(first.request_id));assert.equal(dispatches(s).length,2)
 assert.ok(s.roles.includes(true)&&s.roles.includes(false))
})
test('lost dispatch acknowledgement is sticky, never automatically redispatched; explicit rejection releases lease',async()=>{
 const s=scenario();s.lost();assert.equal((await s.req('threads',body())).status,202)
 for(let n=0;n<3;n++)await s.req('threads',body(id2))
 assert.equal(dispatches(s).length,1);assert.equal(s.receipts.get(id).outcome,'pending')
 s.receipts.get(id).created_at='2000-01-01T00:00:00Z';assert.equal((await (await s.req('threads')).json()).status,'dispatch_unknown')
 const t=scenario();t.denied();assert.equal((await t.req('tiktok',body())).status,502);assert.equal(t.receipts.get(id).outcome,'rejected')
 assert.equal(isBlockedSocial({ready:true,status:'dispatch_unknown'}),true);assert.equal(isActiveSocial({ready:true,status:'waiting'}),true)
})
test('manual Bank-BB unchanged; separate social controls gated by admin and visible-only polling',async()=>{
 const draft=await readFile(new URL('../src/BankDrafts.tsx',import.meta.url),'utf8')
 const ui=await readFile(new URL('../src/BankSocialControl.tsx',import.meta.url),'utf8')
 assert.match(draft,/<BankControl token=\{token\} labels=\{labels\}/);assert.match(draft,/<BankSocialControl token=\{token\}/);assert.match(ui,/return admin\?</);assert.match(ui,/getClientRects\(\)\.length/)
})
