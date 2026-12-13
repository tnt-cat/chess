// Checks the site in the internet right after CI put it there (.github/workflows/ci.yml, job «site»):
// it opens, the front door shows, no script errors, the security headers are on, the accounts Worker answers
// and refuses what it must. PC and phone. Usage: node tests/live-smoke.cjs <url> [built index.html]
// CHESS_LIVE=1: the real site — the «not a robot» check must be configured and load.
// Locally (to check this script): scripts/build-site.sh; node tests/static-server.cjs dist/site/public 3211 &
//   node tests/live-smoke.cjs http://127.0.0.1:3211 dist/site/public/index.html
'use strict'
const assert=require('node:assert/strict'),fs=require('node:fs')
const {chromium,devices}=require('playwright')
const base=String(process.argv[2]||'').replace(/\/$/,''),built=process.argv[3],live=process.env.CHESS_LIVE==='1'
if(!/^https?:\/\/[^/]+$/.test(base))throw new Error('usage: node tests/live-smoke.cjs <url> [index.html]')

async function get(path,init={}){
 const r=await fetch(base+path,{redirect:'manual',signal:AbortSignal.timeout(20000),...init})
 return {status:r.status,headers:r.headers,text:await r.text()}
}

;(async()=>{
 // The new version is out: Cloudflare may serve the old one for a few seconds.
 if(built){
  const want=fs.readFileSync(built,'utf8')
  const end=Date.now()+120000
  for(;;){
   const r=await get('/').catch(()=>null)
   if(r?.status===200&&r.text===want)break
   if(Date.now()>end)throw new Error('the site does not serve the new build: '+(r?r.status:'no answer'))
   await new Promise(r=>setTimeout(r,5000))
  }
 }
 // Headers: the strict policy, no inline scripts.
 const index=await get('/')
 assert.equal(index.status,200)
 const csp=index.headers.get('content-security-policy')||''
 assert.match(csp,/default-src 'none'/,'CSP: '+csp)
 assert.doesNotMatch(csp.match(/script-src[^;]*/)?.[0]||'',/'unsafe-inline'|'unsafe-eval'/,'no inline scripts or eval')
 assert.match(csp,/frame-ancestors 'none'/)
 for(const [h,v] of [['x-content-type-options','nosniff'],['x-frame-options','DENY'],['referrer-policy','no-referrer']])
  assert.equal(index.headers.get(h),v,h)
 assert.doesNotMatch(index.text,/<script>[^<]/,'no inline script in the page')
 // Files that must not be served.
 for(const p of ['/_headers','/../Cargo.toml','/.git/config','/cloud/worker.mjs'])
  assert.notEqual((await get(p)).status,200,p)
 // The accounts Worker: answers JSON, refuses without a session and from other sites.
 const config=await get('/api/account/config')
 assert.equal(config.status,200,'accounts: '+config.text.slice(0,200))
 const captcha=JSON.parse(config.text).captcha
 if(live)assert(typeof captcha==='string'&&captcha.length>10,'the «not a robot» check is configured')
 assert.equal(JSON.parse((await get('/api/account/me')).text).login,null)
 for(const p of ['/api/admin/users','/api/friends','/api/cloud/lab'])assert.equal((await get(p)).status,401,p)
 const forged=await get('/api/account/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://evil.example'},body:'{"login":"x","key":"0"}'})
 assert.equal(forged.status,403,'a request from another site')
 assert.equal((await get('/api/account/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:'{'})).status,400,'broken JSON')

 const browser=await chromium.launch()
 try{
  for(const [name,options] of [['PC',{viewport:{width:1366,height:768}}],['phone',devices['iPhone 13']]]){
   const context=await browser.newContext(options),page=await context.newPage(),errors=[]
   page.on('pageerror',e=>errors.push('pageerror: '+e.message))
   page.on('requestfailed',r=>{if(/challenges\.cloudflare\.com/.test(r.url()))errors.push('failed: '+r.url()+' '+r.failure()?.errorText)})
   // /api/ready answers 404 on Cloudflare (no Rust server there): the page then runs the engine itself.
   page.on('console',m=>{if(m.type()==='error'&&!(/^Failed to load resource/.test(m.text())&&/\/api\//.test(m.location().url)))errors.push('console: '+m.text())})
   await page.goto(base+'/')
   await page.waitForSelector('#gate #acc-login',{timeout:30000})
   assert(await page.locator('header').isHidden(),name+': nothing but the front door without an account')
   await page.click('#gate [data-x="authview-register"]')
   await page.waitForSelector('#acc-new-login')
   // The «not a robot» check loads its frame from Cloudflare (allowed by the CSP); the frame may sit in a closed
   // shadow root, so it is looked for among the page's frames.
   if(captcha){
    const end=Date.now()+30000
    while(!page.frames().some(f=>/^https:\/\/challenges\.cloudflare\.com\//.test(f.url()))){
     if(Date.now()>end){
      const state=await page.evaluate(()=>({turnstile:typeof window.turnstile,box:!!document.querySelector('#acc-captcha'),
       children:document.querySelector('#acc-captcha')?.children.length,message:document.querySelector('#acc-msg')?.textContent,
       scripts:[...document.scripts].map(s=>s.src).filter(Boolean).filter(s=>!s.startsWith(location.origin))}))
      throw new Error(name+': the «not a robot» frame did not load · '+JSON.stringify(state)+' · '+JSON.stringify(errors)+' · frames '+JSON.stringify(page.frames().map(f=>f.url())))
     }
     await page.waitForTimeout(500)
    }
   }
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,name+': no sideways scrolling')
   assert.deepEqual(errors,[],name)
   console.log(name+': ok')
   await context.close()
  }
 }finally{await browser.close()}
 console.log('Live site OK · '+base)
})().catch(e=>{console.error(e);process.exitCode=1})
