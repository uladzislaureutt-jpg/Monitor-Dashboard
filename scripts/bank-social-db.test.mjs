import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url),{PGlite}=require(process.env.PGLITE_PATH||'@electric-sql/pglite')
test('atomic receipt claim and independent modules, no guest access, no duplicate UUID even terminal',async()=>{
 const db=await PGlite.create()
 try{
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;')
  await db.exec(await readFile(new URL('../backend/bank-bb/supabase/migrations/20270102140500_bank_social_dispatch.sql',import.meta.url),'utf8'))
  await db.exec('SET ROLE service_role')
  const a='705af6c1-ff3e-4222-8455-6893ac4bc602',b='705af6c1-ff3e-4222-8455-6893ac4bc603',c='705af6c1-ff3e-4222-8455-6893ac4bc604'
  const claim=async(m,id,h=24)=>(await db.query('SELECT bank_social_claim_dispatch($1,$2,$3) AS yes',[m,id,h])).rows[0].yes
  const results=await Promise.all([claim('threads',a),claim('threads',b)]);assert.equal(results.filter(Boolean).length,1)
  assert.equal(await claim('tiktok',c),true);assert.equal(await claim('tiktok',c),false)
  await db.exec("UPDATE bank_social_dispatches SET outcome='observed' WHERE module='threads'")
  assert.equal(await claim('threads',results[0]?a:b),false);assert.equal(await claim('threads',results[0]?b:a),true)
  for(const role of ['anon','authenticated']){await db.exec('RESET ROLE;SET ROLE '+role);await assert.rejects(()=>db.query('SELECT * FROM bank_social_dispatches'));await assert.rejects(()=>claim('threads',a))}
 }finally{await db.close()}
})
