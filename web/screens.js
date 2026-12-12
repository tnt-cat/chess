// Working screens for the trainer (Задачи, Обучение), Evolution Core and Sandbox.
// Technical part (Claude): the logic and a plain first layout. ChatGPT restyles and rearranges
// them (docs/agents/FRONTEND_TASKS.md); the data calls (Data.*, ChessCore) stay as they are.
// Clicks inside these screens use data-x="action" (app.js handles data-a).
const Screens=(()=>{
 const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
 const b=(x,label,cls='option',attr='')=>'<button type="button" data-x="'+x+'" class="'+cls+'" '+attr+'>'+label+'</button>'
 const demoMark=d=>d?'<span class="demo-mark" title="Данные для макета, не настоящие">демо</span>':''
 const PIECE_NAMES={p:'пешка',n:'конь',b:'слон',r:'ладья',q:'ферзь',k:'король'}
 let root=null,ctx=null,current=null
 const screens={}

 // ---------- Board (click to move) ----------
 function boardHtml(chess,{flipped,selected,last,hints,marks={},focusSquare,dragOrigins}){
  let html=''
  const legal=selected?chess.moves({square:selected,verbose:true}):[]
  for(let i=0;i<64;i++){
   const n=flipped?63-i:i,f=n%8,r=8-Math.floor(n/8),s='abcdefgh'[f]+r,p=chess.get(s)
   const cls=['sq',(f+r)%2?'d':'',last&&[last.from,last.to].includes(s)?'last':'',selected===s?'sel':'',
    hints&&legal.some(m=>m.to===s)?'hint':'',marks[s]||'',p?.type==='k'&&p.color===chess.turn()&&chess.inCheck()?'check':''].join(' ')
   html+='<button type="button" class="'+cls+'" data-sq="'+s+'"'+(focusSquare?' tabindex="'+(focusSquare===s?0:-1)+'"':'')+(dragOrigins?.has(s)?' draggable="true"':'')+' aria-label="'+s+(p?' '+(p.color==='w'?'белый':'чёрный')+' '+PIECE_NAMES[p.type]:'')+'">'+
    (p?(ctx?.piece||piece)(p.type,p.color):'')+(i%8===0?'<i>'+r+'</i>':'')+(i>=56?'<u>'+s[0]+'</u>':'')+'</button>'
  }
  return '<div class="miniboard" role="'+(focusSquare?'group':'grid')+'" aria-label="Шахматная доска">'+html+'</div>'
 }
 const uciOf=m=>m.from+m.to+(m.promotion||'')
 const play=(chess,uci)=>chess.move({from:uci.slice(0,2),to:uci.slice(2,4),promotion:uci[4]})
 const wait=ms=>new Promise(r=>setTimeout(r,ms))

 // ---------- Задачи ----------
 const P={puzzle:null,chess:null,step:1,selected:'',last:null,state:'idle',message:'',theme:'',result:null,hint:false,promo:null,set:null,themes:null,busy:false,menu:true,request:0}
 screens.puzzles={
  async open(opts={}){
   P.menu=true
   const request=++P.request
   P.set??=await Data.puzzleSet().catch(()=>null)
   P.themes??=(await Data.themes().catch(()=>({themes:[]}))).themes
   if(current!=='puzzles'||P.request!==request)return
   if(opts.theme!==undefined){P.theme=opts.theme;return next()}
   draw()
  },
  click(x,v){
   if(x==='puzzlemenu'){P.menu=true;P.request++;P.busy=false;return draw()}
   if(x==='warmup'){P.theme='';return next()}
   if(x==='next')return next()
   if(x==='hint'){if(P.state==='move'){P.hint=true;P.selected=P.puzzle.moves[P.step].slice(0,2);P.message='Подсказка: ходит фигура на '+P.selected+'. Задача не засчитается как решённая.'}return draw()}
   if(x==='giveup')return fail('Решение показано.')
   if(x==='theme'){P.theme=v;return next()}
   if(x==='promote'&&P.promo){const m=P.promo+v;P.promo=null;return tryMove(m)}
   if(x==='sq')return square(v)
  },
  leave(){P.request++;P.busy=false},
  change(e){if(e.target.id==='pzTheme'){P.theme=e.target.value;next()}}
 }
 async function next(){
  const request=++P.request
  P.menu=false;P.busy=true;P.puzzle=null;P.chess=null;P.last=null;P.state='loading';P.message='Загрузка…';draw()
  let puzzle=null
  try{puzzle=await Data.nextPuzzle(P.theme?{theme:P.theme}:{})}catch{}
  if(P.request!==request||current!=='puzzles')return
  P.puzzle=puzzle;P.busy=false
  if(!P.puzzle){P.state='idle';P.message=P.theme?'Нет задач с этой темой.':'Задачи не загрузились.';return draw()}
  P.chess=new ChessCore.Chess(P.puzzle.fen);P.step=1;P.selected='';P.last=null;P.result=null;P.hint=false;P.promo=null
  P.state='intro';P.message='Ход соперника…';draw()
  await wait(500)
  if(P.request!==request||current!=='puzzles')return
  const m=play(P.chess,P.puzzle.moves[0]);P.last=m
  P.state='move';P.message='Ваш ход: '+(P.puzzle.color==='w'?'белые':'чёрные')+'. Найдите лучший ход.';draw()
 }
 function square(s){
  if(P.state!=='move')return
  const p=P.chess.get(s)
  if(P.selected&&P.selected!==s){
   const m=P.chess.moves({square:P.selected,verbose:true}).filter(m=>m.to===s)
   if(m.length){
    if(m[0].promotion){P.promo=P.selected+s;return draw()}
    return tryMove(P.selected+s)
   }
  }
  P.selected=p&&p.color===P.chess.turn()&&P.selected!==s?s:''
  draw()
 }
 async function tryMove(uci){
  P.selected=''
  const check=Data.checkPuzzleMove(P.puzzle,P.step,uci)
  if(!check.correct)return fail('Неверно. Правильный ход показан на доске.',uci)
  P.last=play(P.chess,uci)
  if(check.done)return solve()
  const request=P.request
  P.state='reply';P.message='Верно! Соперник отвечает…';draw()
  await wait(450)
  if(P.request!==request||current!=='puzzles')return
  P.last=play(P.chess,check.reply);P.step+=2
  P.state='move';P.message='Верно! Продолжайте.';draw()
 }
 function solve(){
  P.result=Data.submitPuzzle(P.puzzle,!P.hint)
  P.state='done';P.message=P.hint?'Решено с подсказкой: задача не засчитана как решённая.':'Решено!'
  draw()
 }
 function fail(text,wrong){
  if(P.state!=='move')return
  P.result=Data.submitPuzzle(P.puzzle,false)
  // Show the rest of the solution on the board.
  try{for(let i=P.step;i<P.puzzle.moves.length;i++)P.last=play(P.chess,P.puzzle.moves[i])}catch{}
  P.state='done';P.message=text+(wrong?' Ваш ход: '+wrong+'.':'');draw()
 }
 const themeIcon=code=>/^mate|Mate$/.test(code)?'mate':({fork:'evo-fork',pin:'evo-pin',skewer:'evo-pin',promotion:'evo-next',deflection:'evo-cross',sacrifice:'capture',endgame:'evo-solve',opening:'evo-start'})[code]||'evo-tactic'
 function themeCards(){
  if(!P.puzzle||!P.themes)return ''
  const known=P.puzzle.themes.map(c=>P.themes.find(t=>t.code===c)).filter(Boolean)
  return known.length?'<div class="theme-cards">'+known.map(t=>'<div class="theme-card"><div class="theme-heading">'+pcIcon(themeIcon(t.code))+'<b>'+esc(t.name)+'</b></div><p>'+esc(t.explanation)+'</p></div>').join('')+'</div>':''
 }
 function puzzleHeader(progress,pz,back=false){
  const metric=(icon,label,value)=>'<div><dt>'+pcIcon(icon)+label+'</dt><dd>'+value+'</dd></div>'
  return '<div class="screen-head puzzle-head"><div><h1>Задачи</h1>'+demoMark(pz?.demo)+'</div>'+
   '<dl class="puzzle-stats">'+metric('puzzle','Рейтинг задач',progress.rating)+metric('win','Решено',progress.solved)+metric('loss','Не решено',progress.failed)+'</dl>'+
   (back?b('puzzlemenu','К задачам','option'):'')+'</div>'
 }
 function puzzleMenu(progress){
  const featured=['fork','mateIn2','quietMove','defensiveMove','pin','discoveredAttack']
  const available=(P.themes||[]).filter(t=>P.set?.themes?.[t.code])
  const priority=featured.map(code=>available.find(t=>t.code===code)).filter(Boolean)
  const plural=new Intl.PluralRules('ru')
  const labelCount=count=>count+' '+({one:'задача',few:'задачи',many:'задач'}[plural.select(count)]||'задачи')
  const theme=(t)=>b('theme-'+t.code,pcIcon(themeIcon(t.code))+'<span><strong>'+esc(t.name)+'</strong><small>'+labelCount(P.set.themes[t.code])+'</small></span>','puzzle-choice option')
  return '<div class="screen puzzles">'+puzzleHeader(progress,null)+'<section class="puzzle-warmup">'+
   '<div><h2>Ежедневная разминка</h2><p>Подбор по вашему рейтингу</p></div>'+b('warmup','Начать разминку','primary')+'</section>'+
   '<h2>По темам</h2><div class="puzzle-choice-list">'+priority.map(theme).join('')+'</div>'+
   '<details class="puzzle-all"><summary>Все темы</summary><div class="puzzle-choice-list">'+available.filter(t=>!priority.includes(t)).map(theme).join('')+'</div></details></div>'
 }
 function puzzlesHtml(){
  const progress=Data.puzzleProgress(),pz=P.puzzle
  if(P.menu)return puzzleMenu(progress)
  const themes=(P.themes||[]).map(t=>'<option value="'+esc(t.code)+'" '+(P.theme===t.code?'selected':'')+'>'+esc(t.name)+(P.set?.themes?.[t.code]?' ('+P.set.themes[t.code]+')':'')+'</option>').join('')
  const rating=P.result?P.result.rating:null
  const delta=rating?rating.after-rating.before:0
  const resultClass=P.state==='done'?(delta>0?' solved':' failed'):''
  const tone=delta>0?'positive':delta<0?'negative':'neutral'
  return '<div class="screen puzzles">'+puzzleHeader(progress,pz,true)+
   '<div class="puzzle-layout"><div class="puzzle-board">'+(P.chess?boardHtml(P.chess,{flipped:pz.color==='b',selected:P.selected,last:P.last,hints:true}):'<div class="miniboard empty"></div>')+'</div>'+
   '<div class="puzzle-side card"><h2>'+pcIcon('evo-solve')+'Решение</h2>'+
   '<label>Тема <select id="pzTheme"><option value="">Любая</option>'+themes+'</select></label>'+
   (pz?'<dl class="puzzle-details"><div><dt>Задача</dt><dd>#'+esc(pz.id)+'</dd></div><div><dt>Рейтинг</dt><dd>'+esc(pz.rating)+'</dd></div><div><dt>Ходов</dt><dd>'+esc(pz.total)+'</dd></div></dl>'+
    (pz.url?'<a class="puzzle-source-link" href="'+esc(pz.url)+'" target="_blank" rel="noopener noreferrer">На Lichess</a>':''):'')+
   '<p class="puzzle-message'+resultClass+'" role="status">'+esc(P.message)+'</p>'+
   (P.promo?'<div class="row">'+['q','r','b','n'].map(k=>b('promote-'+k,ctx.piece(k,pz.color),'option','aria-label="'+PIECE_NAMES[k]+'"')).join('')+'</div>':'')+
   (rating?'<div class="puzzle-rating '+tone+'"><span>Рейтинг задач</span><b>'+rating.after+'</b><span>'+(delta>0?'+':'')+delta+'</span></div>':'')+
   (P.state==='done'?themeCards():'')+
   '<div class="puzzle-actions">'+(P.state==='move'?b('hint',pcIcon('lightbulb')+'Подсказка','option')+b('giveup',pcIcon('evo-solve')+'Показать решение','option'):'')+b('next',pcIcon('evo-next')+(P.state==='done'?'Следующая задача':'Другая задача'),'primary',P.busy?'disabled':'')+'</div>'+
   (P.set&&!P.set.demo?'<p class="source">Задачи: база Lichess, лицензия '+esc(P.set.license)+'. В наборе '+P.set.count+'.</p>':'')+
   '</div></div></div>'
 }
 let lastAnimated=null
 function draw(){
  if(current!=='puzzles'||!root)return
  root.innerHTML=puzzlesHtml()
  const last=P.last
  if(!last||lastAnimated===last)return
  lastAnimated=last
  if(matchMedia('(prefers-reduced-motion: reduce)').matches||document.body.classList.contains('noMotion'))return
  const from=root.querySelector('[data-sq="'+last.from+'"]')
  const to=root.querySelector('[data-sq="'+last.to+'"]')
  const figure=to?.querySelector('svg')
  if(!from||!figure)return
  const dx=from.offsetLeft-to.offsetLeft,dy=from.offsetTop-to.offsetTop
  figure.animate([{transform:'translate('+dx+'px,'+dy+'px)'},{transform:'translate(0,0)'}],{duration:170,easing:'ease-out'})
 }

 // ---------- Обучение ----------
 const L={themes:null,set:null}
 screens.learn={
  async open(){
   L.themes??=(await Data.themes()).themes
   L.set??=await Data.puzzleSet().catch(()=>null)
   drawLearn()
  },
  click(x,v){if(x==='solve'){ctx.go('puzzles',{theme:v})}}
 }
 function drawLearn(){
  if(current!=='learn'||!root)return
  const lessons=[
   ['evo-start','Доска и первый ход','Каждая клетка имеет адрес, например e4. Белые начинают. Затем стороны ходят по очереди.'],
   ['local','Как ходят фигуры','Ладья ходит по прямой, слон по диагонали, ферзь умеет и то и другое. Конь ходит буквой Г и перепрыгивает фигуры. Король ходит на одну клетку, пешка идёт вперёд, а берёт по диагонали.'],
   ['mate','Шах, мат и пат','Шах — нападение на короля. Если защититься от шаха невозможно, это мат. Если шаха нет, но делать ход нечем, это пат.'],
   ['evo-next','Особые ходы','У короля с ладьёй есть рокировка. Пешка может взять на проходе сразу после двойного хода соседней пешки. Дойдя до последней горизонтали, пешка становится ферзём, ладьёй, слоном или конём.']
  ]
  const basics='<section class="learn-basics"><h2>С нуля</h2>'+lessons.map(([icon,title,content])=>'<details><summary>'+pcIcon(icon)+title+'</summary><p>'+esc(content)+'</p></details>').join('')+'</section>'
  const stats=Data.puzzleThemes().themes
  const weak=Object.entries(stats).filter(([c,s])=>s.failed>=2&&s.failed>s.solved&&L.themes.some(t=>t.code===c)).sort((a,b)=>b[1].failed-a[1].failed).slice(0,5)
  const card=t=>{const s=stats[t.code],n=L.set?.themes?.[t.code]||0,total=(s?.solved||0)+(s?.failed||0)
   return '<div class="theme-card"><div class="theme-heading"><span>'+pcIcon(themeIcon(t.code))+'</span><div><b>'+esc(t.name)+'</b><small>'+esc(t.short)+'</small></div></div><p>'+esc(t.explanation)+'</p>'+
    (total?'<div class="theme-progress"><small>Решено '+s.solved+' из '+total+'</small><progress value="'+s.solved+'" max="'+total+'" aria-label="Решённые задачи этой темы"></progress></div>':'<small>Пока нет попыток</small>')+
    (n?b('solve-'+t.code,pcIcon('evo-solve')+'Решать задачи · '+n,'option'):'')+'</div>'}
  root.innerHTML='<div class="screen learn"><div class="screen-head"><h1>Обучение</h1></div>'+
   basics+(weak.length?'<h2>Над чем поработать</h2><p>Темы, где у вас больше нерешённых задач:</p><div class="theme-cards">'+weak.map(([c])=>card(L.themes.find(t=>t.code===c))).join('')+'</div>':'')+
   '<h2>Темы тактики</h2><div class="theme-cards">'+L.themes.map(card).join('')+'</div></div>'
 }

 // ---------- Account (core/account.js, docs/api/accounts.md) ----------
 const ACC={mode:'login',password:false,busy:false,setup:null,recovery:null,captchaKey:null,captcha:'',widget:null}
 // Cloudflare Turnstile («я не робот»): its script is loaded only here, only when the site has a key.
 let turnstile=null
 function loadTurnstile(){
  return turnstile??=new Promise((resolve,reject)=>{
   const script=document.createElement('script')
   script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
   script.onload=()=>window.turnstile?resolve(window.turnstile):reject(new Error('Проверка «я не робот» не загрузилась'))
   script.onerror=()=>{turnstile=null;reject(new Error('Проверка «я не робот» не загрузилась'))}
   document.head.appendChild(script)
  })
 }
 async function showCaptcha(){
  const box=root?.querySelector('#acc-captcha')
  if(!box||!ACC.captchaKey)return
  try{
   const t=await loadTurnstile()
   if(!box.isConnected)return
   if(ACC.widget!==null)try{t.remove(ACC.widget)}catch{}
   ACC.captcha=''
   ACC.widget=t.render(box,{sitekey:ACC.captchaKey,action:'register',size:box.clientWidth<300?'compact':'flexible',callback:token=>{ACC.captcha=token},'expired-callback':()=>{ACC.captcha=''},'error-callback':()=>{ACC.captcha=''}})
  }catch(e){accountMsg(e.message,false)}
 }
 function resetCaptcha(){ACC.captcha='';if(ACC.widget!==null)try{window.turnstile?.reset(ACC.widget)}catch{}}
 // The recovery codes as a text file on the device.
 function codesFile(){
  const who=Account.known()
  const text='Chess — коды восстановления\nЛогин: '+(who?.login||'')+'\nДата: '+new Date().toISOString().slice(0,10)+'\n\n'+ACC.recovery.join('\n')+'\n\nКаждый код работает один раз, вместо кода из приложения.\n'
  const link=document.createElement('a')
  link.href=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}))
  link.download='chess-recovery-codes.txt'
  document.body.appendChild(link);link.click();link.remove()
  setTimeout(()=>URL.revokeObjectURL(link.href),10000)
 }
 const field=(id,label,type,auto,extra='',value='')=>'<label class="field"><span>'+label+'</span><input id="'+id+'" type="'+type+'" autocomplete="'+auto+'" maxlength="'+(type==='password'?200:32)+'" value="'+esc(value)+'" '+extra+'></label>'
 const val=id=>root?.querySelector('#'+id)?.value??''
 function accountMsg(text,ok){const m=root?.querySelector('#acc-msg');if(m){m.textContent=text;m.className=ok?'note':'error'}}
 // Inside the gate (core/gate.js) the screen is the site's front door.
 const accountHead=()=>'<div class="screen-head"><h1>'+(root?.id==='gate'?'Chess':'Безопасность')+'</h1></div>'

 const ENTRY_ARROWS={ArrowLeft:-1,ArrowRight:1,ArrowUp:-8,ArrowDown:8}
 let entryGame=null
 function entranceBoard(){
  return '<section class="entry-visual" aria-label="Доска для игры без аккаунта"><div class="entry-brand"><strong>Chess</strong></div>'+
   '<div class="entry-board-wrap"><div class="entry-board"></div><div class="entry-board-actions"><span role="status" class="entry-turn"></span>'+
   b('entryreset','Сбросить','entry-reset')+'</div><div class="entry-promotions"></div></div></section>'
 }
 function renderEntryBoard(focus){
  const board=root?.querySelector('.entry-board')
  if(!board||!entryGame)return
  const {chess,selected,last,focusSquare,promotion}=entryGame
  const dragOrigins=chess&&!chess.isGameOver()?new Set(chess.moves({verbose:true}).map(move=>move.from)):null
  board.innerHTML=chess?boardHtml(chess,{selected,last,hints:true,focusSquare,dragOrigins}):'<div class="miniboard empty"></div>'
  const turn=root.querySelector('.entry-turn')
  if(chess)turn.dataset.side=chess.turn()
  turn.textContent=!chess?(entryGame.failed?'Доска недоступна':'Загрузка доски…'):chess.isCheckmate()?'Мат':chess.isDraw()?'Ничья':
   promotion.length?'Выберите фигуру':(chess.turn()==='w'?'Ход белых':'Ход чёрных')+(chess.inCheck()?' · Шах':'')
  const controls=root.querySelector('.entry-promotions')
  controls.innerHTML=promotion.map(move=>b('entrypromote-'+move.promotion,piece(move.promotion,chess.turn()),'option','aria-label="'+PIECE_NAMES[move.promotion]+'"')).join('')
  root.querySelector('.entry-reset').disabled=!last
  if(focus){
   if(promotion.length)controls.querySelector('button')?.focus({preventScroll:true})
   else board.querySelector('[data-sq="'+focusSquare+'"]')?.focus({preventScroll:true})
  }
 }
 function bindEntryBoard(visual){
  const board=visual.querySelector('.entry-board')
  let dragFrom=null
  const clearDrag=()=>{
   dragFrom=null
   board.querySelectorAll('.drag-origin,.drop-target').forEach(square=>square.classList.remove('drag-origin','drop-target'))
  }
  board.addEventListener('dragstart',event=>{
   const square=event.target.closest('[draggable=true][data-sq]')
   if(!square||!event.dataTransfer)return
   dragFrom=square.dataset.sq
   event.dataTransfer.setData('text/plain',dragFrom);event.dataTransfer.effectAllowed='move'
   square.classList.add('drag-origin')
   for(const move of entryGame.chess.moves({square:dragFrom,verbose:true})){
    board.querySelector('[data-sq="'+move.to+'"]')?.classList.add('drop-target')
   }
  })
  board.addEventListener('dragover',event=>{
   if(!dragFrom||!event.target.closest('.drop-target'))return
   event.preventDefault()
   if(event.dataTransfer)event.dataTransfer.dropEffect='move'
  })
  board.addEventListener('drop',event=>{
   const target=event.target.closest('.drop-target')
   if(!dragFrom||!target)return
   event.preventDefault()
   entryGame.selected=dragFrom;clearDrag();entrySquare(target.dataset.sq)
  })
  board.addEventListener('dragend',clearDrag)
  visual.addEventListener('keydown',event=>{
   const square=event.target.closest('[data-sq]'),step=ENTRY_ARROWS[event.key]
   if(!square||!step)return
   const squares=[...visual.querySelectorAll('[data-sq]')],index=squares.indexOf(square)
   const next=index+step
   event.preventDefault()
   if(!squares[next]||Math.abs(step)===1&&(index>>3)!==(next>>3))return
   square.tabIndex=-1;squares[next].tabIndex=0
   entryGame.focusSquare=squares[next].dataset.sq;squares[next].focus()
  })
  if(entryGame){renderEntryBoard();return}
  const game=entryGame={chess:null,selected:'',last:null,focusSquare:'e2',promotion:[],failed:false}
  renderEntryBoard()
  ChessCore.init(new URL('core/chess_core.wasm',document.baseURI)).then(()=>{
   if(entryGame!==game)return
   game.chess=new ChessCore.Chess();renderEntryBoard()
  }).catch(()=>{if(entryGame===game){game.failed=true;renderEntryBoard()}})
 }
 function entryMove(move){
  entryGame.last=entryGame.chess.move(move)
  entryGame.selected='';entryGame.promotion=[];renderEntryBoard(true)
 }
 function entrySquare(square){
  const game=entryGame
  if(!game?.chess||game.chess.isGameOver())return
  const {chess,selected}=game,man=chess.get(square)
  game.focusSquare=square
  const moves=selected?chess.moves({square:selected,verbose:true}).filter(move=>move.to===square):[]
  game.promotion=[]
  if(moves.length===1)return entryMove(moves[0])
  if(moves.length)game.promotion=moves
  else game.selected=man?.color===chess.turn()&&selected!==square?square:''
  renderEntryBoard(true)
 }
 const entryShakes=new WeakMap()
 function shakeEntry(element){
  if(!element||!element.animate||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return
  entryShakes.get(element)?.cancel()
  entryShakes.set(element,element.animate([
   {transform:'translateX(0)'},{transform:'translateX(-4px)'},{transform:'translateX(3px)'},
   {transform:'translateX(-2px)'},{transform:'translateX(0)'}
  ],{duration:230,easing:'ease-out'}))
 }
 function updateEntryPassword(form){
  const input=form.querySelector('#acc-new-pass'),note=form.querySelector('#entry-pass-note')
  const short=input.value.length>0&&input.value.length<Account.MIN_PASSWORD
  const message=short?'Минимум '+Account.MIN_PASSWORD+' символов.':''
  if(short&&!note.textContent)shakeEntry(input)
  if(note.textContent!==message)note.textContent=message
  input.setCustomValidity(message)
  input.setAttribute('aria-invalid',String(short))
  return short
 }
 function accountEntry(){
  const register=ACC.mode==='register',gate=root.id==='gate'
  const direction=register?'login':'register',mode=register?'register':'login'
  const loginAttrs='required autocapitalize="none" spellcheck="false"'
  const signIn=field('acc-login','Логин','text','username',loginAttrs)+field('acc-pass','Пароль','password','current-password','required')+
   '<div id="acc-code-box" hidden>'+field('acc-code','Код из приложения или восстановления','text','one-time-code')+'</div>'
  const signUp=field('acc-new-login','Логин','text','username',loginAttrs+' minlength="'+Account.LOGIN_MIN+'"')+
   field('acc-new-pass','Пароль','password','new-password','required minlength="'+Account.MIN_PASSWORD+'" aria-describedby="entry-pass-note"')+
   '<small class="entry-field-note" id="entry-pass-note" aria-live="polite"></small>'+
   field('acc-new-pass2','Повторите пароль','password','new-password','required')+
   (ACC.captchaKey?'<div id="acc-captcha" class="entry-captcha"></div>':'')
  const title=register?'Регистрация':'Вход'
  return '<div class="screen account account-entry'+(gate?' account-front-door':'')+' account-entry-'+mode+'">'+
   '<section class="entry-panel" aria-labelledby="entry-title"><div class="entry-heading"><h1 id="entry-title">'+title+'</h1></div>'+
   '<form class="entry-form" data-account-form="'+mode+'">'+(register?signUp:signIn)+
   '<button type="submit" class="primary entry-submit" data-x="'+mode+'">'+(register?'Создать аккаунт':'Войти')+'</button></form>'+
   '<p id="acc-msg" class="entry-status" role="status"></p>'+
   '<div class="entry-switch"><span>'+(register?'Уже есть аккаунт?':'Впервые в Chess?')+'</span>'+
   b('authview-'+direction,register?'Войти':'Зарегистрироваться','entry-link')+'</div></section>'+(gate?entranceBoard():'')+'</div>'
 }
 function removeCaptcha(){
  if(ACC.widget!==null)try{window.turnstile?.remove(ACC.widget)}catch{}
  ACC.widget=null
  ACC.captcha=''
 }
 function drawAccount(){
  if(current!=='account'||!root)return
  const who=Account.known()
  if(!who?.login){
   root.innerHTML=accountEntry()
   const visual=root.querySelector('.entry-visual')
   if(visual)bindEntryBoard(visual)
   const form=root.querySelector('.entry-form')
   form.addEventListener('invalid',event=>{
    if(event.target.id==='acc-new-pass')updateEntryPassword(form)
    shakeEntry(event.target)
   },true)
   if(ACC.mode==='register'){
    const input=form.querySelector('#acc-new-pass')
    input.addEventListener('input',()=>updateEntryPassword(form))
    form.addEventListener('input',event=>{
     if(event.target.id!=='acc-new-pass'&&event.target.id!=='acc-new-pass2')return
     const confirmation=form.querySelector('#acc-new-pass2')
     if(confirmation.getAttribute('aria-invalid')!=='true')return
     confirmation.removeAttribute('aria-invalid');accountMsg('',true)
    })
    showCaptcha()
   }
   return
  }
  let html='<div class="screen account security-screen">'+accountHead()
  {
   // Security of one's own account (the nick, id and «Выйти» are in the profile).
   html+='<div class="security-identity">'+pcIcon('security')+'<div><span>Логин</span><strong>'+esc(who.login)+'</strong></div></div><div class="account-cards">'+
    '<section class="card security-card"><h2>'+pcIcon('security-device')+'Коды из приложения</h2>'
   if(ACC.recovery)html+='<p>Коды восстановления. Сохраните — больше не покажутся:</p><pre class="account-codes">'+ACC.recovery.map(esc).join('\n')+'</pre>'+b('codesfile','Скачать файлом','option')+b('recoverydone','Сохранил','primary')
   else if(who.totp)html+='<p class="security-state active">Включены</p>'+field('acc-off-code','Код или код восстановления','text','one-time-code')+b('totpoff','Выключить','option danger')
   else if(ACC.setup)html+='<p>Ключ для приложения (Google Authenticator, Aegis, 2FAS):</p><pre class="account-codes">'+esc(ACC.setup.secret.replace(/(.{4})/g,'$1 ').trim())+'</pre>'+
    '<p><a href="'+esc(ACC.setup.uri)+'">Открыть в приложении</a></p>'+field('acc-on-code','Код из приложения','text','one-time-code','inputmode="numeric"')+b('totpon','Включить','primary')
   else html+='<p class="security-state">Выключены</p>'+b('totpstart','Подключить','option')
   html+='</section><section class="card security-card"><h2>'+pcIcon('security-key')+'Пароль</h2>'+(ACC.password?field('acc-old','Старый пароль','password','current-password')+field('acc-next','Новый пароль','password','new-password')+
    field('acc-next2','Новый ещё раз','password','new-password')+b('password','Сменить','primary'):b('passwordopen','Сменить пароль','option'))+'</section>'+
    (who.role==='owner'?'<section class="card security-card"><h2>'+pcIcon('friends')+'Пользователи</h2>'+b('admin','Открыть','option')+'</section>':'')+'</div>'
  }
  root.innerHTML=html+'<p id="acc-msg" role="status"></p></div>'
 }
 // Runs one request; the screen is redrawn on success, on failure the typed fields stay.
 async function accountDo(fn,done){
  if(ACC.busy)return
  ACC.busy=true;accountMsg('Проверка…',true)
  const buttons=[...(root?.querySelectorAll('button[data-x]')||[])]
  buttons.forEach(x=>x.disabled=true)
  try{await fn();ACC.busy=false;drawAccount();if(done)accountMsg(done,true)}
  catch(e){
   ACC.busy=false;buttons.forEach(x=>x.disabled=false)
   if(ACC.captchaKey)resetCaptcha()
   if(e.need==='totp'){const box=root?.querySelector('#acc-code-box');if(box){box.hidden=false;root.querySelector('#acc-code').focus()}}
   accountMsg(e.message,false)
   if(e.need!=='totp')shakeEntry(root?.querySelector('.entry-status'))
  }
 }
 screens.account={
  async open(){
   ACC.mode='login';ACC.password=false;ACC.setup=null;ACC.recovery=null;ACC.busy=false;removeCaptcha()
   try{await Account.me();ACC.captchaKey=(await Account.config().catch(()=>({}))).captcha||null}
   catch(e){if(current==='account')root.innerHTML='<div class="screen account">'+accountHead()+'<p class="error">'+esc(e.message)+'</p></div>';return}
   drawAccount()
  },
  leave(){ACC.setup=null;ACC.recovery=null;entryGame=null;removeCaptcha()},
  click(x,v){
   switch(x){
    case 'authview':
     if(ACC.busy||Account.known()?.login||(v!=='login'&&v!=='register'))return
     removeCaptcha();ACC.mode=v;drawAccount()
     root.querySelector(v==='register'?'#acc-new-login':'#acc-login')?.focus();return
    case 'sq':return entrySquare(v)
    case 'entrypromote':{
     const move=entryGame?.promotion.find(move=>move.promotion===v)
     if(move)entryMove(move);return
    }
    case 'entryreset':
     if(!entryGame?.chess)return
     entryGame.chess.load(ChessCore.DEFAULT_POSITION)
     Object.assign(entryGame,{selected:'',last:null,focusSquare:'e2',promotion:[]})
     return renderEntryBoard(true)
    case 'login':return accountDo(()=>Account.login(val('acc-login').trim(),val('acc-pass'),val('acc-code')))
    case 'register':
     if(updateEntryPassword(root.querySelector('.entry-form'))){
      const input=root.querySelector('#acc-new-pass');input.focus();shakeEntry(input);return
     }
     if(val('acc-new-pass')!==val('acc-new-pass2')){
      const confirmation=root.querySelector('#acc-new-pass2')
      confirmation.setAttribute('aria-invalid','true');confirmation.focus();shakeEntry(confirmation)
      return accountMsg('Пароли не совпадают',false)
     }
     if(ACC.captchaKey&&!ACC.captcha)return accountMsg('Пройдите проверку «я не робот»',false)
     return accountDo(()=>Account.register(val('acc-new-login').trim(),val('acc-new-pass'),ACC.captcha))
    case 'passwordopen':ACC.password=true;drawAccount();return root.querySelector('#acc-old')?.focus()
    case 'logout':return accountDo(()=>Account.logout())
    case 'password':
     if(val('acc-next')!==val('acc-next2'))return accountMsg('Пароли не совпадают',false)
     return accountDo(async()=>{await Account.changePassword(val('acc-old'),val('acc-next'));ACC.password=false},'Пароль изменён')
    case 'totpstart':return accountDo(async()=>{ACC.setup=await Account.totpStart()})
    case 'totpon':return accountDo(async()=>{ACC.recovery=(await Account.totpEnable(val('acc-on-code'))).recovery;ACC.setup=null})
    case 'totpoff':return accountDo(()=>Account.totpDisable(val('acc-off-code')),'Коды выключены')
    case 'codesfile':return codesFile()
    case 'recoverydone':ACC.recovery=null;return drawAccount()
    case 'admin':return ctx.go('admin')
   }
  }
 }

 // ---------- Friends (Account.friends*): search by exact nick or id, requests, the list ----------
 const FR={data:null,found:null,q:'',busy:false}
 const who2=u=>'<div class="friend-person"><span class="friend-avatar">'+pcIcon('ui-player')+'</span><div><b>'+
  (u.nick?esc(u.nick):'Без ника')+'</b><small>ID '+esc(u.id)+'</small></div></div>'
 const STATE={friends:'В друзьях',outgoing:'Заявка отправлена',incoming:'Хочет в друзья',me:'Это вы'}
 function drawFriends(){
  if(current!=='friends'||!root)return
  const d=FR.data,f=FR.found
  const row=(u,actions)=>'<li>'+who2(u)+'<div class="friend-actions">'+actions+'</div></li>'
  const list=(icon,title,items,actions)=>items?.length?'<section class="friend-panel"><h2>'+pcIcon(icon)+title+'</h2><ul class="friend-list">'+items.map(u=>row(u,actions(u))).join('')+'</ul></section>':''
  let html='<div class="screen friends"><div class="screen-head"><h1>Друзья</h1></div>'+
   '<section class="friend-panel friend-search-panel"><h2>'+pcIcon('player-search')+'Поиск игроков</h2><form class="admin-search friends-search" data-friends-form>'+
   field('fr-q','Ник или ID','search','off','required',FR.q)+'<button type="submit" class="primary">Найти</button></form>'
  if(f){
   const action=f.state==='none'?b('add-'+f.id,'Добавить','primary'):f.state==='incoming'?b('add-'+f.id,'Принять','primary'):'<span class="friend-status">'+esc(STATE[f.state])+'</span>'
   html+='<ul class="friend-list found">'+row(f,action)+'</ul>'
  }
  html+='<p id="fr-msg" role="status"></p></section>'
  if(d){
   html+='<div class="friend-panels">'+list('user-plus','Заявки',d.incoming,u=>b('add-'+u.id,'Принять','primary')+b('remove-'+u.id,'Отклонить','option'))+
    list('friends','Друзья',d.friends,u=>b('remove-'+u.id,'Удалить','option danger'))+
    list('evo-next','Отправленные',d.outgoing,u=>b('remove-'+u.id,'Отменить','option'))+'</div>'
   if(!d.friends.length&&!d.incoming.length&&!d.outgoing.length)html+='<p class="friend-empty">Список друзей пока пуст.</p>'
  }
  root.innerHTML=html+'</div>'
 }
 const frError=e=>{FR.busy=false;drawFriends();const m=root?.querySelector('#fr-msg');if(m){m.textContent=e.message;m.className='error'}}
 async function frRun(fn){
  if(FR.busy)return
  FR.busy=true
  try{await fn();FR.data=await Account.friends();FR.busy=false;drawFriends()}catch(e){frError(e)}
 }
 screens.friends={
  async open(){FR.data=null;FR.found=null;FR.q='';FR.busy=false;drawFriends();await frRun(async()=>{});if(current==='friends')root.querySelector('#fr-q')?.focus()},
  click(x,v){
   switch(x){
    case 'search':
     FR.q=val('fr-q').trim()
     if(!FR.q)return
     return frRun(async()=>{FR.found=null;FR.found=await Account.friendsFind(FR.q)})
    case 'add':return frRun(async()=>{const r=await Account.friendAdd(v);if(FR.found&&String(FR.found.id)===v)FR.found=r})
    case 'remove':{
     const u=[...(FR.data?.friends||[])].find(u=>String(u.id)===v)
     if(u&&!confirm('Удалить '+(u.nick||'id '+u.id)+' из друзей?'))return
     return frRun(async()=>{await Account.friendRemove(v);if(FR.found&&String(FR.found.id)===v)FR.found.state='none'})
    }
   }
  }
 }

 // ---------- Admin panel: the owner lists and blocks accounts (Account.adminUsers / adminBlock) ----------
 const ADM={q:'',page:0,data:null,busy:false}
 const day=t=>new Date(t*1000).toISOString().slice(0,10)
 function drawAdmin(){
  if(current!=='admin'||!root)return
  const d=ADM.data
  let html='<div class="screen admin"><div class="screen-head"><h1>Пользователи</h1></div>'+
   (d?'<p>Всего '+d.total+', заблокировано '+d.blocked+'</p>':'')+
   '<form class="admin-search" data-admin-form>'+field('adm-q','id или ник','search','off','',ADM.q)+'<button type="submit" class="option">Найти</button></form>'
  if(d){
   html+=d.users.length?'<ul class="admin-users">'+d.users.map(u=>'<li class="'+(u.blocked?'blocked':'')+'"><b>'+(u.nick?esc(u.nick):'Без ника')+'</b> '+
    '<span>id '+u.id+'</span> <span>'+day(u.created)+'</span> '+(u.role==='owner'?'<span>владелец</span>':
    u.blocked?'<span>заблокирован</span> '+b('unblock-'+u.id,'Разблокировать','option'):b('block-'+u.id,'Заблокировать','option danger'))+'</li>').join('')+'</ul>':'<p>Никого не нашлось.</p>'
   if(ADM.page>0)html+=b('admpage-'+(ADM.page-1),'‹ Назад','option')
   if(d.more)html+=b('admpage-'+(ADM.page+1),'Дальше ›','option')
  }
  root.innerHTML=html+'<p id="adm-msg" role="status"></p></div>'
 }
 async function loadAdmin(){
  if(ADM.busy)return
  ADM.busy=true
  try{ADM.data=await Account.adminUsers(ADM.q,ADM.page);ADM.busy=false;drawAdmin()}
  catch(e){ADM.busy=false;const m=root?.querySelector('#adm-msg');if(m){m.textContent=e.message;m.className='error'}}
 }
 screens.admin={
  async open(){ADM.q='';ADM.page=0;ADM.data=null;drawAdmin();await loadAdmin()},
  click(x,v){
   switch(x){
    case 'admpage':ADM.page=Math.max(0,Number(v)||0);return loadAdmin()
    case 'search':ADM.q=val('adm-q').trim();ADM.page=0;return loadAdmin()
    case 'block':case 'unblock':{
     const u=ADM.data?.users.find(u=>String(u.id)===v)
     if(!u||ADM.busy)return
     if(x==='block'&&!confirm('Заблокировать '+(u.nick||'id '+u.id)+'?'))return
     ADM.busy=true
     return Account.adminBlock(u.id,x==='block').then(r=>{ADM.busy=false;Object.assign(u,r);ADM.data.blocked+=x==='block'?1:-1;drawAdmin()},
      e=>{ADM.busy=false;const m=root?.querySelector('#adm-msg');if(m){m.textContent=e.message;m.className='error'}})
    }
   }
  }
 }

 // ---------- Router ----------
 function show(name,container,context,opts){
  root=container;ctx=context;current=name
  root.innerHTML='<p class="loading">Загрузка…</p>'
  Promise.resolve(screens[name].open(opts||{})).catch(e=>{if(current===name)root.innerHTML='<p class="error">'+esc(e.message)+'</p>'})
 }
 function leave(){const was=current;current=null;if(was)screens[was].leave?.()}
 document.addEventListener('click',e=>{
  if(!current||!root?.contains(e.target))return
  const sq=e.target.closest('[data-sq]')
  if(sq)return screens[current].click('sq',sq.dataset.sq)
  const action=e.target.closest('[data-x]')
  if(!action||action.matches('button[type=submit]')&&action.form?.hasAttribute('data-account-form'))return
  const x=action.dataset.x
  if(!x)return
  const i=x.indexOf('-')
  screens[current].click(i<0?x:x.slice(0,i),i<0?'':x.slice(i+1))
 })
 document.addEventListener('submit',e=>{
  if(current==='admin'&&e.target.hasAttribute('data-admin-form')&&root?.contains(e.target)){e.preventDefault();return screens.admin.click('search')}
  if(current==='friends'&&e.target.hasAttribute('data-friends-form')&&root?.contains(e.target)){e.preventDefault();return screens.friends.click('search')}
  if(current!=='account'||!root?.contains(e.target))return
  const mode=e.target.dataset.accountForm
  if(mode!=='login'&&mode!=='register')return
  e.preventDefault();screens.account.click(mode)
 })
 document.addEventListener('change',e=>{if(current&&root?.contains(e.target))screens[current].change?.(e)})
 return {has:n=>n in screens,show,leave,register:(n,s)=>{screens[n]=s},_puzzle:()=>structuredClone({puzzle:P.puzzle,step:P.step,state:P.state}),_ui:{esc,b,demoMark,boardHtml,play,wait,get ctx(){return ctx},get root(){return root},get current(){return current}}}
})()
