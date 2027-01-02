import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
const ui=readFileSync('src/BankDrafts.tsx','utf8')
test('Threads is separate from the four monitoring targets',()=>{
 assert.ok(ui.includes('page==="dashboard"?[...labels,"Threads","TikTok"]:labels'))
 assert.ok(ui.includes('<BankControl token={token} labels={labels}'))
 assert.ok(ui.indexOf('[1,2,3,4]).map(block)') < ui.indexOf('<BankThreads token='))
 assert.ok(ui.includes('part===5||part===0'))
 assert.ok(ui.includes('caskauzffgfjxiwiexhf.supabase.co/functions/v1/bank-threads'))
})
import {threadType,threadQueue,threadLink,filterThreads} from '../src/bankThreadsData.ts'
test('explicit audit type only, unknown legacy and nonbooleans are never guessed',()=>{
 assert.equal(threadType({is_reply:true}),'reply');assert.equal(threadType({is_reply:false}),'post')
 for(const x of [undefined,null,0,1,'false','reply',{}])assert.equal(threadType({is_reply:x}),'unknown')
 assert.equal(threadQueue({queue:'review'}),'review');assert.equal(threadQueue({queue:'approved'}),'approved');assert.equal(threadQueue({}),'unknown')
})
test('parent and root links are canonical recorded Threads permalinks only',()=>{
 const p='https://www.threads.com/@fixture/post/PARENT'
 assert.equal(threadLink(p,'REPLY'),p)
 for(const bad of [null,undefined,p+'?x=1',p+'/',p.replace('www.threads.com','evil.test'),p.replace('https:','http:'),p.replace('@fixture','@fixture%2F'),p.replace('PARENT','REPLY')])assert.equal(threadLink(bad,'REPLY'),null)
})
test('search and existing review/approved selection compose with reply types',()=>{
 const items=[
 {text:'Банк карта',banks:['Банк'],url:'https://example.invalid/one',queue:'approved',is_reply:false},
 {text:'Ответ клиента',banks:['Банк'],url:'https://example.invalid/two',queue:'review',is_reply:true},
 {text:'Старый выпуск',banks:['Карта'],url:'https://example.invalid/three'}
 ]
 assert.deepEqual(filterThreads(items,'банк','all').map(threadType),['post','reply'])
 assert.deepEqual(filterThreads(items,'банк','review').map(threadType),['reply'])
 assert.deepEqual(filterThreads(items,'КАРТА','unknown').map(threadType),['unknown'])
 assert.deepEqual(filterThreads(items,'example.invalid/two','all').map(threadType),['reply'])
})
