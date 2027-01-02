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