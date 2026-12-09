// Integration test for a separate VM. Explicitly loads the pinned browser engine.
const {chromium}=require('playwright'),assert=require('node:assert/strict')
;(async()=>{
 const browser=await chromium.launch()
 try{
  const p=await browser.newPage()
  p.setDefaultTimeout(120000)
  await p.goto('http://127.0.0.1:3210/')
  const click=a=>p.locator('[data-a="'+a+'"]:visible').first().click()
  await click('io')
  await p.fill('textarea','1. f3 e5 2. g4 Qh4# 0-1')
  await click('import');await click('review');await click('analyse')
  await p.waitForFunction(()=>document.querySelectorAll('.plot button').length===5||document.querySelector('#analysis .error'))
  assert.equal(await p.locator('#analysis .error').count(),0,await p.innerText('#analysis'))
  await p.locator('.plot button').nth(3).click()
  assert.match(await p.innerText('#analysis'),/Qh4#/)
  assert.match(await p.innerText('#analysis'),/чёрные/i)
  await click('retry');await click('restore')
  assert.equal(await p.locator('.plot button').count(),5)
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
