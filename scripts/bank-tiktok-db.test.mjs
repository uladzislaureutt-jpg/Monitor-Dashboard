import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
const pkg=process.env.PGLITE_PATH||'@electric-sql/pglite'
const require=createRequire(import.meta.url);const {PGlite}=require(pkg)
test('real PostgreSQL: RLS denies direct clients, service cannot overwrite archive; concurrent CAS, unknown card, reversible moves',async()=>{
 const db=await PGlite.create()
 try{
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;')
  await db.exec(await readFile(new URL('../backend/bank-bb/supabase/migrations/20270102133000_bank_tiktok.sql',import.meta.url),'utf8'))
  await db.exec('SET ROLE service_role')
  await db.query("INSERT INTO bank_tiktok_runs(run_id,run_number,generated_at,week_key,lookback_hours,item_count,items,content_hash) VALUES ('112',9,now(),'2026-W53',168,1,$1::jsonb,$2)",[JSON.stringify([{item_id:'222',bucket:'review'}]),'0'.repeat(64)])
  const m=async(id,bucket,rev)=>(await db.query('SELECT public.bank_tiktok_moderate($1,$2,$3,$4) AS n',['112',id,bucket,rev])).rows[0].n
  assert.equal(await m('223','hidden',1),null);assert.equal(await m('222','n/a',1),null);assert.equal(Number(await m('222','hidden',1)),2);assert.equal(await m('222','accepted',1),null);assert.equal(Number(await m('222','comparison',2)),3)
  await assert.rejects(()=>db.exec("UPDATE bank_tiktok_runs SET items='[]'::jsonb"));await assert.rejects(()=>db.exec('DELETE FROM bank_tiktok_runs'))
  const r=(await db.query('SELECT items,decisions FROM bank_tiktok_runs')).rows[0];assert.equal(r.items[0].bucket,'review');assert.equal(r.decisions['222'],'comparison')
  for(const role of ['anon','authenticated']){
   await db.exec('RESET ROLE; SET ROLE '+role)
   await assert.rejects(()=>db.query('SELECT * FROM public.bank_tiktok_runs'))
   await assert.rejects(()=>m('222','hidden',3))
  }
 }finally{await db.close()}
})
