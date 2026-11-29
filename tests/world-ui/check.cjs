const runtime=process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES;
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||(runtime?runtime+'/playwright':'playwright'));
const assert=require('node:assert/strict');
const fs=require('node:fs');
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{})});
 const page=await browser.newPage({viewport:{width:1536,height:1000}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:1422/tests/world-ui/');await page.getByRole('heading',{name:'World News Trends',exact:true}).waitFor();await page.locator('.world-story-card').first().waitFor();
 assert.equal(await page.locator('.world-story-card').count(),3);assert.equal(await page.locator('.world-source-table').count(),0);assert.equal(await page.locator('.visual-stories-panel').count(),0);
 for(const [label,count] of [['3 дня',5],['7 дней',7],['1 день',3]]){await page.getByRole('button',{name:label,exact:true}).click();await page.waitForFunction(n=>document.querySelectorAll('.world-story-card').length===n,count);}
 const source=page.locator('.world-source-headlines').filter({has:page.locator('summary b',{hasText:'Reuters'})});
 await source.locator('summary').click();await page.waitForFunction(()=>document.querySelectorAll('.world-headline').length===50);await source.getByRole('button',{name:'Ещё 50',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('.world-headline').length===55);
 await source.locator('summary').click();await source.locator('summary').click();await page.waitForFunction(()=>document.querySelectorAll('.world-headline').length===55);assert.equal(await source.locator('.world-headline').count(),55);assert.equal((await page.evaluate(()=>window.__archives)).every(o=>o.monitorKey==='world_trends'&&o.periodDays===1),true);
 await source.locator('summary').click();await page.getByRole('button',{name:'Перейти в архив',exact:true}).click();assert.equal(await page.getAttribute('body','data-archive'),'world_trends');
 await page.screenshot({path:'tests/world-ui/desktop.png',fullPage:true});
 await page.goto('http://127.0.0.1:1422/tests/world-ui/?catalog');await page.locator('.world-source-table tbody tr').nth(10).waitFor();assert.equal(await page.locator('.world-source-table tbody tr').count(),11);await page.goto('http://127.0.0.1:1422/tests/world-ui/?catalog&expanded');await page.locator('.world-source-table tbody tr').nth(14).waitFor();assert.equal(await page.locator('.world-source-table tbody tr').count(),15);await page.goto('http://127.0.0.1:1422/tests/world-ui/?expanded&photos');await page.locator('.world-story-card').first().waitFor();assert.equal(await page.locator('.visual-stories-panel').count(),1);assert.equal(await page.locator('.world-source-table').count(),0);assert.equal(await page.locator('.visual-story img').count(),2);
 await page.setViewportSize({width:980,height:850});await page.screenshot({path:'tests/world-ui/980.png',fullPage:true});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);await page.goto('http://127.0.0.1:1422/tests/world-ui/?photos&broken');await page.locator('.world-story-card').first().waitFor();await page.waitForFunction(()=>!document.querySelector('.visual-stories-panel'));assert.deepEqual(errors,[]);
 console.log(JSON.stringify({passed:true,periods:[1,3,7],uniqueHeadlines:55,catalogSizes:[11,15],photosConditional:true,archiveIsolated:true,consoleErrors:errors}));await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
