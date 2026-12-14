// End-to-end check in a real browser against a running server:
//   target/release/chess-server &   then   node tests/e2e.cjs
// or against the static site without our server (everything runs in the browser):
//   scripts/build-site.sh; CHESS_TEST_OWNER=Владелец_1 node tests/static-server.cjs dist/site/public 3211 &
//   CHESS_URL=http://127.0.0.1:3211 CHESS_STATIC=1 node tests/e2e.cjs
// Fails on any page error or console error, including CSP violations.
const {chromium}=require('playwright'),assert=require('node:assert/strict'),path=require('node:path'),os=require('node:os')
const base=process.env.CHESS_URL||'http://127.0.0.1:3210'
const shots=process.env.CHESS_SCREENSHOTS||os.tmpdir()
const local=!!process.env.CHESS_STATIC

;(async()=>{
 const browser=await chromium.launch()
 try{
  const page=await browser.newPage({viewport:{width:1366,height:768}})
  const errors=[]
  page.on('pageerror',e=>errors.push('pageerror: '+e.message))
  // Refusals of the accounts Worker (wrong password: 401) are answers, not errors; Chromium still logs them.
  page.on('console',m=>{if(m.type()==='error'&&!(/^Failed to load resource/.test(m.text())&&/\/api\/(account|cloud|admin|friends)([/?]|$)/.test(m.location().url)))errors.push('console: '+m.text())})
  page.setDefaultTimeout(20000)
  page.on('dialog',d=>d.accept()) // "replace the current game?" confirmations
  // Polls an async check in the page (waitForFunction does not wait for promises).
  const until=async(check,timeout)=>{
   const end=Date.now()+timeout
   for(;;){
    if(await page.evaluate(check))return
    if(Date.now()>end)throw new Error('timeout: '+check)
    await page.waitForTimeout(500)
   }
  }
  const dialogButtons=()=>page.evaluate(()=>[...document.querySelectorAll('dialog .profile-own [data-a]')].map(x=>x.dataset.a).join(' '))
  const click=a=>page.locator('[data-a="'+a+'"]:visible').first().click(),sq=s=>page.locator('[data-s="'+s+'"]')

  await page.goto(base+'/')
  // Static site (as on Cloudflare): without an account only login and registration are shown.
  if(local){
   // The door opens on login; registration is one click away (B-003).
   await page.waitForSelector('#gate #acc-login')
   assert(await page.locator('header').isHidden())
   await page.screenshot({path:path.join(shots,'chess-gate.png'),fullPage:true})
   await page.click('#gate [data-x="authview-register"]')
   await page.waitForSelector('#gate #acc-new-login')
   // A short password is pointed out right in the form: 7 letters — the note, 8 — none.
   await page.fill('#acc-new-pass','1234567')
   assert.equal((await page.innerText('#entry-pass-note')).trim(),'Минимум 8 символов.')
   await page.fill('#acc-new-pass','12345678')
   assert.equal((await page.innerText('#entry-pass-note')).trim(),'')
   await page.fill('#acc-new-login','Игрок_1');await page.fill('#acc-new-pass','пароль-игрока');await page.fill('#acc-new-pass2','пароль-игрока')
   await page.click('#gate [data-x="register"]')
  }
  await page.waitForSelector('nav [data-a="playmenu"]')
  assert.equal(await page.evaluate(()=>Backend.mode()),local?'local':'server')
  await page.screenshot({path:path.join(shots,'chess-home.png'),fullPage:true})

  // The data layer works in the page (data files load under the CSP).
  const data=await page.evaluate(async()=>{
   const p=await Data.nextPuzzle(),t=await Data.titles(),b=await Data.bots()
   return [p.demo,p.moves.length>1,t.brackets[0].name,b.bots.length>0,Data.playerStats().demo]
  })
  assert.deepEqual(data,[false,true,'Старт',true,false])

  // Trainer: solve a Lichess puzzle by clicking, then give up on the next one.
  // «Задачи» opens the catalogue first (ChatGPT, PR #5): the warm-up starts the rated puzzles.
  await page.click('nav [data-a="puzzles"]')
  await page.click('[data-x="warmup"]')
  await page.waitForFunction(()=>Screens._puzzle().state==='move')
  for(let i=0;i<8;i++){
   const s=await page.evaluate(()=>Screens._puzzle())
   if(s.state!=='move')break
   const m=s.puzzle.moves[s.step]
   await page.click('.miniboard [data-sq="'+m.slice(0,2)+'"]')
   await page.click('.miniboard [data-sq="'+m.slice(2,4)+'"]')
   if(m[4])await page.click('[data-x="promote-'+m[4]+'"]')
   await page.waitForFunction(()=>['move','done'].includes(Screens._puzzle().state))
  }
  assert.equal(await page.textContent('.puzzle-message'),'Решено!')
  assert.match(await page.textContent('.puzzle-rating'),/816\+16$/)
  await page.screenshot({path:path.join(shots,'chess-puzzle.png')})
  await page.click('[data-x="next"]')
  await page.waitForFunction(()=>Screens._puzzle().state==='move')
  await page.click('[data-x="giveup"]')
  assert.match(await page.textContent('.puzzle-rating'),/800-16$/)
  await page.click('nav [data-a="learn"]')
  await page.click('[data-x="solve-fork"]')
  await page.waitForFunction(()=>Screens._puzzle().state==='move'&&Screens._puzzle().puzzle.themes.includes('fork'))
  await page.click('nav [data-a="home"]')
  await page.waitForSelector('nav [data-a="playmenu"]')

  let ownerId=null,helperContext=null
  // Static site: Evolution Core is the owner's only; the owner's lab runs in this browser and is kept in the cloud.
  if(local){
   await page.click('nav [data-a="core"]')
   await page.waitForSelector('text=Evolution Core — только для владельца')
   const refused=await page.evaluate(async()=>(await Backend.request('/api/lab/start',{method:'POST',body:'{}'})).status)
   assert.equal(refused,403)
   await page.evaluate(()=>Account.register('Владелец_1','пароль-владельца'))
   const boss=await page.evaluate(()=>Account.me())
   assert.equal(boss.role,'owner');ownerId=boss.id
   // This device leads the lab (one thread: most games go to the helper).
   await page.evaluate(()=>Data.power({threads:1}))
   await until(async()=>(await Data.lab()).access==='owner',20000)
   // Another device of the owner (its own browser) helps the lab: it takes games from the cloud.
   helperContext=await browser.newContext()
   const helper=await helperContext.newPage()
   helper.on('pageerror',e=>errors.push('helper pageerror: '+e.message))
   await helper.goto(base+'/');await helper.waitForSelector('#gate #acc-login')
   await helper.evaluate(()=>Account.login('Владелец_1','пароль-владельца'))
   await helper.waitForSelector('nav [data-a="core"]')
   await until(async()=>(await Data.lab()).cloud?.helpers?.length>0,60000)
   await helper.click('nav [data-a="core"]')
   await helper.waitForSelector('.lab-helping')
   await page.click('nav [data-a="home"]')
  }

  // Evolution Core: a tiny generation (4 bots, 500 nodes) runs to the end on the server
  // (static site: in this browser, saved in the cloud).
  await page.click('nav [data-a="core"]')
  await page.waitForSelector('.core #labSize')
  await page.fill('#labSize','4');await page.fill('#labNodes','500')
  await page.click('[data-x="start"]')
  const started=Date.now()
  if(local){
   // Once the helper has sent some games, it loses the network right after taking new ones: a few seconds
   // later the lab's idle device plays copies of them. Back online, its late results are not counted twice.
   let cut='no'
   await helperContext.route('**/api/cloud/lab/work',async route=>{
    if(cut==='yes')return route.abort('internetdisconnected')
    const response=await route.fetch(),json=await response.json()
    if(cut==='armed'&&json.chunks?.length)cut='yes'
    await route.fulfill({response,json})
   })
   await until(async()=>(await Data.lab()).cloud?.helpers?.[0]?.done>0,120000)
   cut='armed'
   for(const end=Date.now()+120000;cut!=='yes';await page.waitForTimeout(500))if(Date.now()>end)throw new Error('timeout: the helper took no games after its first results')
   await until(async()=>(await Data.power()).share?.copied>0,60000)
   await helperContext.unroute('**/api/cloud/lab/work')
  }
  await until(async()=>{const l=await Data.lab();return !l.demo&&!l.running&&l.generations.at(-1)?.status==='finished'},180000)
  console.log('generation: '+Math.round((Date.now()-started)/1000)+' s')
  if(local){
   // The helper played some of the games, and the lab's device knows it.
   await until(async()=>(await Data.lab()).cloud?.helpers?.[0]?.done>0,60000)
   // Statistics: each device counts only the games it played and the time it really computed (not the wall
   // clock while waiting for the other one).
   const wall=Date.now()-started
   const [mine,theirs]=await Promise.all([page,helperContext.pages()[0]].map(x=>x.evaluate(async()=>Object.values((await Data.power()).stats.days)[0])))
   assert(theirs.game>0&&theirs.ms>1000&&theirs.ms<=wall+10000,'helper '+JSON.stringify(theirs))
   assert(mine.ms>1000&&mine.ms<=wall+10000,'lab device '+JSON.stringify(mine))
   console.log('games: this device '+mine.game+', helper '+theirs.game+', time '+Math.round(mine.ms/1000)+' s / '+Math.round(theirs.ms/1000)+' s')
   await helperContext.close()
   await page.evaluate(()=>Data.power({threads:2}))
  }
  await page.click('[data-x="refresh"]')
  // Live: the bracket of the latest generation (first round «Старт», bots as «G1-n · NAME»); full results on «Поколения».
  const bracket=await page.innerText('.core')
  assert.match(bracket,/Старт/);assert.match(bracket,/Финал/);assert.match(bracket,/G\d+-\d+ · /)
  await page.locator('.core [data-x^="gen-G"]:visible').first().click()
  await page.waitForSelector('text=Титулы G1')
  // History tabs: Hall of Fame, family tree, Time Machine (compare two bots), Alpha League, Evolution Control.
  await page.click('[data-x="tab-hall"]')
  await page.waitForSelector('text=Альфы поколений')
  assert.doesNotMatch(await page.innerText('.core'),/протокол|бриф/,'no explanations on screens')
  await page.click('[data-x="tab-tree"]')
  await page.waitForSelector('.core .family-card')
  assert.match(await page.innerText('.core'),/GENESIS-000/)
  await page.click('[data-x="tab-time"]')
  await page.waitForSelector('#cmpA')
  await page.click('[data-x="compare"]')
  await page.waitForSelector('text=Личные встречи')
  await page.click('[data-x="tab-league"]')
  await page.waitForSelector('text=Проведённые лиги')
  await page.click('[data-x="tab-control"]')
  await page.waitForSelector('#ecCount')
  if(local){
   // This device: helper workers (2+ threads); what it played is counted in the statistics.
   await page.waitForSelector('text=Мощность устройства')
   const p=await page.evaluate(()=>Data.power())
   assert(p.threads>=2&&p.helpers===p.threads,JSON.stringify(p))
   assert((await page.evaluate(()=>Data.lab())).threads>=p.threads,'Live shows the helpers (of all devices), not 1')
   const d=Object.values(p.stats.days)[0]
   assert(d.game>0&&d.match>0&&d.arena>0&&d.ms>=0,JSON.stringify(d))
   await page.selectOption('#pwThreads','1');await page.click('[data-x="power"]')
   await page.waitForSelector('text=Настройки устройства сохранены')
   // One thread: the lab plays itself (or keeps one helper while another device still helps).
   const one=await page.evaluate(()=>Data.power())
   assert(one.threads===1&&one.helpers===(one.share.remoteThreads?1:0),JSON.stringify(one))
   await page.check('#pwWake')
   assert.equal(await page.evaluate(()=>localStorage.getItem('chess.wake')),'1')
  }
  await page.click('[data-x="tab-bots"]')
  await page.locator('.lab-grid .lab-card button').first().click()
  await page.waitForSelector('[data-x="playbot"]')
  await page.screenshot({path:path.join(shots,'chess-core.png')})
  // Sandbox: a two-game match between lab bots.
  await page.click('nav [data-a="lab"]')
  await page.waitForSelector('.sandbox #sbGames')
  assert.equal(await page.isChecked('#sbTraining'),false)
  await page.fill('#sbGames','2');await page.fill('#sbNodes','500')
  await page.click('[data-x="match"]')
  await until(async()=>{const s=await Data.sandbox();return s.jobs[0]?.status==='finished'},120000)
  await page.click('nav [data-a="home"]')
  await page.waitForSelector('nav [data-a="playmenu"]')

  // Local game: drag and click moves, reload keeps the game, fool's mate ends it.
  await click('playmenu');await click('choose-local');await click('start')
  await sq('f2').dragTo(sq('f3'))
  await sq('e7').click();await sq('e5').click()
  await page.reload()
  await click('resume')
  await sq('g2').click();await sq('g4').click();await sq('d8').click();await sq('h4').click()
  assert.match(await page.innerText('#panel .status'),/Мат · Чёрные победили/)

  // History navigation and FEN export.
  await page.locator('.track [data-a="go-2"]').click();await click('playmenu');await click('io');await click('fen')
  assert.equal(await page.inputValue('textarea'),'rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2')
  await click('pgn')
  assert.match(await page.inputValue('textarea'),/1\. f3 e5 2\. g4 Qh4# 0-1/)

  // Import a FEN, promote to a knight: only kings and a knight are left, a draw.
  await page.fill('textarea','7k/P7/8/8/8/8/8/4K3 w - - 0 1');await click('import')
  await sq('a7').click();await sq('a8').click();await click('promote-n')
  assert.match(await page.innerText('#panel'),/материал/)

  // Game against the bot as Black: the bot (White) moves first.
  await click('playmenu');await click('choose-bot');await click('level-1');await click('side-b');await click('start')
  await page.waitForSelector('.track [data-a="go-1"]')
  const first=await page.innerText('.track [data-a="go-1"]')
  assert.match(first,/^1\. \S+/,first)
  assert.match(await page.innerText('main'),/Новичок/)

  // Adaptive level: losing (resigning) at "Любитель" lowers the next game to "Новичок".
  await click('playmenu');await click('choose-bot');await click('level-2');await click('side-w');await click('start')
  await click('pcEnd');await click('resign')
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('vix.prefs')||'{}').level===1)

  // Review an imported game with Stockfish on the server (static site: our engine in the browser).
  await click('home');await click('playmenu');await click('io')
  await page.fill('textarea','1. f3 e5 2. g4 Qh4# 0-1')
  await click('import');await click('review');await click('analyse')
  await page.waitForFunction(()=>document.querySelectorAll('.plot button').length===5||document.querySelector('#analysis .error'),null,{timeout:60000})
  assert.equal(await page.locator('#analysis .error').count(),0,await page.innerText('#analysis'))
  await page.locator('.plot button').nth(3).click()
  const review=await page.innerText('#analysis')
  assert.match(review,/Qh4#/);assert.match(review,local?/Chess Engine/:/Stockfish/);assert.match(review,/Зевок/)
  await page.screenshot({path:path.join(shots,'chess-review.png'),fullPage:true})
  await click('retry');await click('restore')
  assert.equal(await page.locator('.plot button').count(),5)

  // Static site: the lab is saved to the cloud and survives a reload; a lab bot plays from the browser.
  if(local){
   assert.deepEqual(await page.evaluate(async()=>(await Backend.request('/local/flush',{method:'POST',body:'{}'})).json()),{saved:true})
   const stored=await page.evaluate(async()=>(await (await fetch('/api/cloud/lab')).json()).files.map(f=>f.name).sort())
   assert.deepEqual(stored,['G1.json','bots.json','sandbox.json'])
   await page.reload()
   await page.waitForSelector('nav [data-a="playmenu"]')
   const kept=await page.evaluate(async()=>{const l=await Data.lab();return [l.demo,l.generations.length,l.generations[0].status]})
   assert.deepEqual(kept,[false,1,'finished'])
   const reply=await page.evaluate(async()=>{const r=await Backend.request('/api/move',{method:'POST',body:JSON.stringify({moves:['e2e4'],bot:'genesis-000'})});return [r.status,(await r.json()).move?.length]})
   assert.deepEqual(reply,[200,4])
   // Another device of the owner watches the lab and can move it to itself; the first one then watches.
   const other=await browser.newPage()
   other.on('pageerror',e=>errors.push('other pageerror: '+e.message))
   await other.goto(base+'/')
   await other.waitForSelector('#gate #acc-login')
   await other.evaluate(()=>Account.login('Владелец_1','пароль-владельца'))
   await other.waitForSelector('nav [data-a="core"]')
   await other.click('nav [data-a="core"]')
   await other.waitForSelector('[data-x="cloudtake"]')
   assert.equal(await other.evaluate(async()=>(await Data.lab()).generations.length),1)
   await other.click('[data-x="cloudtake"]')
   await other.waitForSelector('#labSize')
   assert.equal(await other.evaluate(async()=>(await Data.lab()).access),'owner')
   await page.evaluate(()=>Backend.request('/local/flush',{method:'POST',body:'{}'}))
   assert.equal(await page.evaluate(async()=>(await Data.lab()).access),'viewer')
   // The lab's device is closed without a word: this one takes the lab over by itself (lease 45 s + one poll).
   await other.close()
   await until(async()=>(await Data.lab()).access==='owner',100000)
   assert.equal(await page.evaluate(async()=>(await Data.lab()).generations.length),1)
  }

  // Account: on the static site the accounts Worker answers (tests/static-server.cjs, as on Cloudflare);
  // with our own server there are no accounts. Nick, id and «Выйти» are in the profile; «Безопасность» has the
  // codes from the app and the password.
  const openProfile=async()=>{await page.click('header [data-a="profile"]');await page.waitForSelector('dialog .profile-cover')}
  if(!local){
   await page.click('nav [data-a="account"]')
   await page.waitForSelector('.account .error')
   assert.match(await page.innerText('.account'),/только на сайте/)
   await page.click('nav [data-a="friendlist"]');await page.waitForSelector('#fr-msg.error')
   assert.match(await page.innerText('#fr-msg'),/только на сайте/)
   await openProfile()
   assert.equal(await dialogButtons(),'edit','without accounts: no id, «Безопасность» or «Выйти»')
   await page.keyboard.press('Escape')
  }else{
   // Logging out (profile → «Выйти») closes the site again.
   await openProfile()
   assert.equal(await dialogButtons(),'edit security logout')
   await page.click('dialog [data-a="logout"]');await page.waitForSelector('#gate #acc-login');assert(await page.locator('header').isHidden())
   const {totp}=await import('../cloud/worker.mjs')
   const fromBase32=t=>{let bits='';for(const c of t.replace(/\s/g,''))bits+='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')
    return Uint8Array.from({length:Math.floor(bits.length/8)},(_,i)=>parseInt(bits.slice(i*8,i*8+8),2))}
   const step=()=>Math.floor(Date.now()/30000)
   const msg=()=>page.innerText('#acc-msg')
   await page.click('#gate [data-x="authview-register"]')
   await page.waitForSelector('#acc-new-login')
   await page.fill('#acc-new-login','Тестер');await page.fill('#acc-new-pass','пароль-123');await page.fill('#acc-new-pass2','пароль-12')
   await page.click('[data-x="register"]');assert.equal(await msg(),'Пароли не совпадают')
   await page.fill('#acc-new-pass2','пароль-123');await page.click('[data-x="register"]')
   await page.waitForSelector('nav [data-a="playmenu"]')
   // Profile: no nick yet — the id is shown; a reserved nick is refused, a free one is kept. The login is never shown.
   await openProfile()
   const cover=await page.innerText('dialog .profile-cover')
   assert.match(cover,/Без ника/);assert.match(cover,/id \d{8}/);assert.doesNotMatch(cover,/Тестер/)
   await page.click('dialog [data-a="edit"]')
   assert.equal(await page.locator('#accountId').count(),0,'only the owner changes the id')
   await page.fill('#nickname','admin_ch');await page.click('dialog [data-a="saveProfile"]')
   await page.waitForFunction(()=>document.querySelector('#nickStatus')?.textContent==='Этот ник нельзя занять')
   await page.fill('#nickname','Слон_42');await page.click('dialog [data-a="saveProfile"]')
   await page.waitForSelector('dialog .profile-cover h3:has-text("Слон_42")')
   assert.match(await page.innerText('header [data-a="profile"]'),/Слон_42/)
   // Security: codes from the app — the key on screen, a code made from it, recovery codes shown once.
   await page.click('dialog [data-a="security"]')
   await page.waitForSelector('.account [data-x="totpstart"]')
   assert.match(await page.innerText('.security-identity'),/Тестер/,'the login only on the own security screen')
   await page.click('[data-x="totpstart"]');await page.waitForSelector('#acc-on-code')
   const secret=fromBase32(await page.innerText('.account-codes'))
   await page.fill('#acc-on-code',await totp(secret,step()-1));await page.click('[data-x="totpon"]')
   await page.waitForSelector('text=Коды восстановления')
   const codes=(await page.innerText('.account-codes')).trim().split('\n')
   assert.equal(codes.length,8)
   const [file]=await Promise.all([page.waitForEvent('download'),page.click('[data-x="codesfile"]')])
   assert.equal(file.suggestedFilename(),'chess-recovery-codes.txt')
   const saved=require('node:fs').readFileSync(await file.path(),'utf8')
   assert(codes.every(c=>saved.includes(c))&&saved.includes('Логин: Тестер'))
   await page.click('[data-x="recoverydone"]');await page.waitForSelector('[data-x="totpoff"]')
   // Password: behind its own button.
   await page.click('[data-x="passwordopen"]');await page.waitForSelector('#acc-old')
   await openProfile();await page.click('dialog [data-a="logout"]');await page.waitForSelector('#gate #acc-login')
   // Login: wrong password, then the right one asks for the code.
   await page.fill('#acc-login','тестер');await page.fill('#acc-pass','не тот пароль');await page.click('[data-x="login"]')
   await page.waitForFunction(()=>document.querySelector('#acc-msg')?.textContent==='Неверный логин или пароль')
   await page.fill('#acc-pass','пароль-123');await page.click('[data-x="login"]')
   await page.waitForSelector('#acc-code:visible')
   await page.fill('#acc-code',await totp(secret,step()+1));await page.click('[data-x="login"]')
   await page.waitForSelector('nav [data-a="playmenu"]')
   assert.match(await page.innerText('header [data-a="profile"]'),/Слон_42/)
   // The session is a cookie the page cannot read; it survives a reload.
   assert.equal(await page.evaluate(()=>document.cookie),'')
   await page.reload();await page.waitForSelector('header [data-a="profile"]:has-text("Слон_42")')
   // Not the owner: the cloud lab is closed, Evolution Core cannot start, Sandbox works.
   assert.equal(await page.evaluate(async()=>(await fetch('/api/cloud/lab')).status),403)
   assert.deepEqual(await page.evaluate(async()=>[(await Backend.request('/api/lab/start',{method:'POST',body:'{}'})).status,(await Backend.request('/api/sandbox')).status]),[403,200])
   // Friends: found by the exact id (the owner has no nick), asked; the owner accepts.
   await page.click('nav [data-a="friendlist"]');await page.waitForSelector('.friend-empty')
   await page.fill('#fr-q',String(ownerId));await page.press('#fr-q','Enter')
   await page.waitForSelector('.friend-list.found [data-x="add-'+ownerId+'"]')
   await page.click('.friend-list.found [data-x="add-'+ownerId+'"]')
   await page.waitForSelector('.friend-list.found >> text=Заявка отправлена')
   assert.match(await page.innerText('.friends'),/Отправленные[\s\S]*ID \d{8}/)
   // Admin panel: only the owner has it; he finds «Слон_42» and blocks it — that account cannot sign in.
   await page.click('nav [data-a="account"]');await page.waitForSelector('[data-x="totpoff"]')
   assert.equal(await page.locator('[data-x="admin"]').count(),0)
   await openProfile();await page.click('dialog [data-a="logout"]');await page.waitForSelector('#gate #acc-login')
   await page.fill('#acc-login','Владелец_1');await page.fill('#acc-pass','пароль-владельца');await page.click('[data-x="login"]')
   await page.waitForSelector('nav [data-a="playmenu"]')
   await page.click('nav [data-a="friendlist"]');await page.waitForSelector('.friends >> text=Заявки')
   assert.match(await page.innerText('.friend-list'),/Слон_42/)
   await page.click('.friend-list [data-x^="add-"]')
   await page.waitForSelector('.friends h2:has-text("Друзья")')
   assert.match(await page.innerText('.friends'),/Друзья[\s\S]*Слон_42/)
   await page.click('nav [data-a="account"]');await page.click('[data-x="admin"]')
   await page.waitForSelector('.admin-users li')
   await page.fill('#adm-q','слон');await page.press('#adm-q','Enter')
   await page.waitForFunction(()=>document.querySelectorAll('.admin-users li').length===1)
   const row=await page.innerText('.admin-users li')
   assert.match(row,/Слон_42/);assert.doesNotMatch(row,/Тестер/,'no logins in the panel')
   await page.click('.admin-users [data-x^="block-"]')
   await page.waitForSelector('.admin-users li.blocked [data-x^="unblock-"]')
   assert.match(await page.innerText('.admin'),/заблокировано 1/)
   await page.click('nav [data-a="friendlist"]');await page.waitForSelector('.friend-empty')
   await openProfile();await page.click('dialog [data-a="logout"]');await page.waitForSelector('#gate #acc-login')
   await page.fill('#acc-login','Тестер');await page.fill('#acc-pass','пароль-123');await page.click('[data-x="login"]')
   await page.waitForFunction(()=>document.querySelector('#acc-msg')?.textContent==='Аккаунт заблокирован')
   await page.fill('#acc-login','Владелец_1');await page.fill('#acc-pass','пароль-владельца');await page.click('[data-x="login"]')
   await page.waitForSelector('nav [data-a="playmenu"]')
  }
  await page.click('nav [data-a="home"]')

  // Phone layout: no horizontal scrolling.
  await page.setViewportSize({width:375,height:812})
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await page.screenshot({path:path.join(shots,'chess-mobile.png'),fullPage:true})

  assert.deepEqual(errors,[])
  console.log('Browser OK · screenshots in '+shots)
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
