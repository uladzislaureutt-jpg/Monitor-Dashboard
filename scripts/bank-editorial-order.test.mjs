import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {bankSectionOrder} from '../src/bankEditorialOrder.ts'
const a={id:'a',editorial_rank_by_section:{1:1,2:3,3:2}}
const b={id:'b',editorial_rank_by_section:{1:3,2:1,3:1}}
const c={id:'c',editorial_rank_by_section:{1:2,2:2,3:3}}
const legacy={id:'legacy'}
const cards=[legacy,c,b,a],ids=a=>a.map(c=>c.id)
test('independent section ranks (same articles), without mutation, IV untouched',()=>{
 assert.deepEqual(ids(bankSectionOrder(cards,1)),['a','c','b','legacy'])
 assert.deepEqual(ids(bankSectionOrder(cards,2)),['b','c','a','legacy'])
 assert.deepEqual(ids(bankSectionOrder(cards,3)),['b','a','c','legacy'])
 assert.strictEqual(bankSectionOrder(cards,4),cards)
 assert.deepEqual(ids(cards),['legacy','c','b','a'])
})
test('stable ties and invalid/unranked tails, no date/score/title fallback',()=>{
 const bad=[{id:'x',editorial_rank_by_section:{1:0}},{id:'y',editorial_rank_by_section:{1:-1}},{id:'z',editorial_rank_by_section:{1:'1'}},{id:'q',editorial_rank_by_section:{1:1.5}},{id:'w',editorial_rank_by_section:{1:Infinity}},{id:'p',editorial_rank_by_section:[1,2]},legacy]
 const tied=[{id:'t1',editorial_rank_by_section:{1:1}},{id:'t2',editorial_rank_by_section:{1:1}}]
 const input=[...bad,...tied,a]
 assert.deepEqual(ids(bankSectionOrder(input,1)),['t1','t2','a',...ids(bad)])
 assert.strictEqual(bankSectionOrder(bad,1),bad)
 assert.deepEqual(ids(bankSectionOrder([b,c,a],17)),['b','c','a'])
})
test('the common dashboard/archive section renderer uses selected section ranking only',()=>{
 const ui=readFileSync('src/BankDrafts.tsx','utf8')
 assert.match(ui,/bankSectionOrder\(visible\.filter\(c=>c\.sections\.includes\(i\)\),i\)/)
 assert.match(ui,/\(part\?\[part\]:\[1,2,3,4\]\)\.map\(block\)/)
 assert.match(ui,/i!==4\?group\.map\(card\)/)
})
