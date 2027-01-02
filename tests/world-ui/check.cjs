const runtime=process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES;
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||(runtime?runtime+'/playwright':'playwright'));
const assert=require('node:assert/strict');
const fs=require('node:fs');
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{})});
 const page=await browser.newPage({viewport:{width:1536,height:1000}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:1422/tests/world-ui/');await page.getByRole('heading',{name:'World News Trends',exact:true}).waitFor();await page.locator('.world-story-card').first().waitFor();
 assert.equal(await page.locator('.world-story-card').count(),3);assert.equal(await page.locator('.world-source-table').count(),0);assert.equal(await page.locator('.visual-stories-panel').count(),0);
 assert.deepEqual(await page.locator('.world-source-headlines summary b').allTextContents(),['Reuters','Associated Press']);
 for(const [label,count] of [['3 дня',5],['7 дней',7],['1 день',3]]){await page.getByRole('button',{name:label,exact:true}).click();await page.waitForFunction(n=>document.querySelectorAll('.world-story-card').length===n,count);}
 const source=page.locator('.world-source-headlines').filter({has:page.locator('summary b',{hasText:'Reuters'})});
 await source.locator('summary').click();await page.waitForFunction(()=>document.querySelectorAll('.world-headline').length===50);await source.getByRole('button',{name:'Ещё 50',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('.world-headline').length===55);
 await source.locator('summary').click();await source.locator('summary').click();await page.waitForFunction(()=>document.querySelectorAll('.world-headline').length===55);assert.equal(await source.locator('.world-headline').count(),55);assert.equal((await page.evaluate(()=>window.__archives)).every(o=>o.monitorKey==='world_trends'&&o.periodDays===1),true);
 await source.locator('summary').click();await page.getByRole('button',{name:'Перейти в архив',exact:true}).click();assert.equal(await page.getAttribute('body','data-archive'),'world_trends');
 await page.screenshot({path:'tests/world-ui/desktop.png',fullPage:true});
 await page.goto('http://127.0.0.1:1422/tests/world-ui/?belarus');
 const pap=page.locator('.world-source-headlines').filter({has:page.locator('summary b',{hasText:'PAP'})});
 await pap.locator('summary').waitFor();
 assert.deepEqual(await page.locator('.world-source-headlines summary b').allTextContents(),['Reuters','Associated Press','PAP']);
 assert.deepEqual(await page.locator('.world-source-headlines summary strong').allTextContents(),['55','12','1']);
 await pap.locator('summary').click();
 await pap.getByRole('button',{name:'Публикация о Беларуси — PAP',exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>window.__archives?.length??0),0);
 await page.getByRole('button',{name:'7 дней',exact:true}).click();
 await page.getByRole('heading',{name:'Сообщение о Беларуси — Kyodo',exact:true}).waitFor();
 assert.deepEqual(await page.locator('.world-source-headlines summary b').allTextContents(),['Reuters','Associated Press','PAP']);
 await page.goto('http://127.0.0.1:1422/tests/world-ui/?catalog');await page.locator('.world-source-table tbody tr').nth(10).waitFor();assert.equal(await page.locator('.world-source-table tbody tr').count(),11);await page.goto('http://127.0.0.1:1422/tests/world-ui/?catalog&expanded');await page.locator('.world-source-table tbody tr').nth(14).waitFor();assert.equal(await page.locator('.world-source-table tbody tr').count(),15);await page.goto('http://127.0.0.1:1422/tests/world-ui/?expanded&photos');await page.locator('.world-story-card').first().waitFor();assert.equal(await page.locator('.visual-stories-panel').count(),1);assert.equal(await page.locator('.world-source-table').count(),0);assert.equal(await page.locator('.visual-story img').count(),6);assert.equal(new Set(await page.locator('.visual-story img').evaluateAll(imgs=>imgs.map(i=>i.src))).size,6);assert.equal(await page.locator('.visual-story img[src*=apnews]').count(),0);assert.deepEqual(await page.locator('.visual-story-copy small').allTextContents().then(v=>v.slice(0,4)),['BBC','Euronews','Kyodo','Al Jazeera']);
 for (const zoom of [100,90,80,110,120]) { await page.evaluate(value=>localStorage.setItem('monitor-desktop-zoom-v1',String(value)),zoom); await page.reload(); await page.locator('.world-story-card').first().waitFor(); const geometry=await page.evaluate(()=>({bottom:document.querySelector('.sidebar').getBoundingClientRect().bottom,viewport:window.innerHeight}));assert.ok(Math.abs(geometry.bottom-geometry.viewport)<3,JSON.stringify({zoom,...geometry})); await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight)); const background=await page.evaluate(()=>getComputedStyle(document.querySelector('.layout')).backgroundImage);assert.match(background,/linear-gradient/); } await page.evaluate(()=>localStorage.setItem('monitor-desktop-zoom-v1','100'));await page.reload();await page.locator('.world-story-card').first().waitFor();await page.setViewportSize({width:980,height:850});await page.screenshot({path:'tests/world-ui/980.png',fullPage:true});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);await page.goto('http://127.0.0.1:1422/tests/world-ui/?photos&broken');await page.locator('.world-story-card').first().waitFor();await page.waitForFunction(()=>!document.querySelector('.visual-stories-panel'));assert.deepEqual(errors,[]);
 await page.goto('http://127.0.0.1:1422/tests/world-ui/?budgets');await page.locator('.world-budget-table tbody tr').nth(1).waitFor();assert.equal(await page.locator('.world-budget-table tbody tr').count(),2);assert.match(await page.locator('.world-budget-panel').innerText(),/Пакет не сформирован/);assert.match(await page.locator('.world-budget-panel').innerText(),/Месячной квоты нет/);assert.match(await page.locator('.world-budget-panel').innerText(),/Общий остаток API не сообщает/);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);await page.screenshot({path:'tests/world-ui/budgets.png',fullPage:true});const priorReads=await page.evaluate(()=>window.__budgetReads);
 await page.evaluate(()=>{window.__budgetLimit=320;window.dispatchEvent(new CustomEvent('monitor:status-updated',{detail:{monitorKey:'world_trends'}}));});
 await page.waitForFunction(()=>document.querySelector('.world-budget-panel')?.textContent.includes('320'));
 assert.equal(await page.evaluate(()=>window.__budgetReads),priorReads+1);
 for(const [kind,balance] of [['grant','987 кредитов'],['zero','0 кредитов'],['legacy','147 запросов'],['mismatch','987 запросов']]){
  await page.goto('http://127.0.0.1:1422/tests/world-ui/?budgets&perigon='+kind);
  const perigon=page.locator('.world-budget-table tbody tr').filter({has:page.locator('td:first-child b',{hasText:'Perigon'})});
  await perigon.waitFor();
  assert.equal(await perigon.locator('td').nth(0).locator('small').innerText(),'запросов');
  assert.equal(await perigon.locator('td').nth(1).locator('b').innerText(),'Осталось 3 / 4');
  assert.equal(await perigon.locator('td').nth(2).locator('b').innerText(),'Осталось 23 / 30');
  assert.equal(await perigon.locator('td').nth(3).locator('b').innerText(),balance);
  assert.equal(await page.locator('.world-budget-table tbody tr').count(),3);
 }
 await page.goto('http://127.0.0.1:1422/tests/world-ui/?budgets&empty');await page.getByText('Данные лимитов ещё не получены. Выполните синхронизацию.').waitFor();assert.equal(await page.locator('.world-budget-table').count(),0);
 console.log(JSON.stringify({passed:true,periods:[1,3,7],uniqueHeadlines:55,catalogSizes:[11,15],photosConditional:true,photoDiversity:true,zoomGeometry:true,archiveIsolated:true,consoleErrors:errors}));await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
