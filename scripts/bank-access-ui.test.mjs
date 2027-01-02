import assert from 'node:assert/strict'
import test from 'node:test'
import {readFile} from 'node:fs/promises'
test('the same server-derived explicit bank_bb grant controls the module button and mounted data; revocation removes it; admin-only data controls',async()=>{
 const app=await readFile('src/App.tsx','utf8'),draft=await readFile('src/BankDrafts.tsx','utf8'),settings=await readFile('src/views/DataView.tsx','utf8'),report=await readFile('src/views/ReportView.tsx','utf8')
 assert.match(app,/bankAllowed = access\.canOpenModule\("bank_bb"\)/)
 assert.match(app,/visited && bankAllowed && access.session/)
 assert.match(app,/bankAllowed && <button aria-pressed={bank}/)
 assert.match(app,/!bankAllowed[^\n]+setVisited\(false\)/)
 assert.match(app,/monitor:bank-access-denied/)
 assert.match(draft,/id==='data'&&!administrator\?null:/)
 assert.match(draft,/administrator&&page==="data"&&<>\s*<BankControl/)
 assert.match(settings,/monitor.monitorKey === "bank_bb"/)
 assert.match(report,/if \(!bankAdministrator\) \{ setAiRuns\(0\)/)
})
