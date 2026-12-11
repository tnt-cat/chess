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
 function boardHtml(chess,{flipped,selected,last,hints,marks={}}){
  let html=''
  const legal=selected?chess.moves({square:selected,verbose:true}):[]
  for(let i=0;i<64;i++){
   const n=flipped?63-i:i,f=n%8,r=8-Math.floor(n/8),s='abcdefgh'[f]+r,p=chess.get(s)
   const cls=['sq',(f+r)%2?'d':'',last&&[last.from,last.to].includes(s)?'last':'',selected===s?'sel':'',
    hints&&legal.some(m=>m.to===s)?'hint':'',marks[s]||'',p?.type==='k'&&p.color===chess.turn()&&chess.inCheck()?'check':''].join(' ')
   html+='<button type="button" class="'+cls+'" data-sq="'+s+'" aria-label="'+s+(p?' '+(p.color==='w'?'белый':'чёрный')+' '+PIECE_NAMES[p.type]:'')+'">'+
    (p?ctx.piece(p.type,p.color):'')+(i%8===0?'<i>'+r+'</i>':'')+(i>=56?'<u>'+s[0]+'</u>':'')+'</button>'
  }
  return '<div class="miniboard" role="grid" aria-label="Шахматная доска">'+html+'</div>'
 }
 const uciOf=m=>m.from+m.to+(m.promotion||'')
 const play=(chess,uci)=>chess.move({from:uci.slice(0,2),to:uci.slice(2,4),promotion:uci[4]})
 const wait=ms=>new Promise(r=>setTimeout(r,ms))

 // ---------- Задачи ----------
 const P={puzzle:null,chess:null,step:1,selected:'',last:null,state:'idle',message:'',theme:'',result:null,hint:false,promo:null,set:null,themes:null,busy:false}
 screens.puzzles={
  async open(opts={}){
   if(opts.theme!==undefined)P.theme=opts.theme
   P.set??=await Data.puzzleSet().catch(()=>null)
   P.themes??=(await Data.themes().catch(()=>({themes:[]}))).themes
   if(!P.puzzle||opts.theme!==undefined||P.state==='done')await next()
   else draw()
  },
  click(x,v){
   if(x==='next')return next()
   if(x==='hint'){if(P.state==='move'){P.hint=true;P.selected=P.puzzle.moves[P.step].slice(0,2);P.message='Подсказка: ходит фигура на '+P.selected+'. Задача не засчитается как решённая.'}return draw()}
   if(x==='giveup')return fail('Решение показано.')
   if(x==='theme'){P.theme=v;return next()}
   if(x==='promote'&&P.promo){const m=P.promo+v;P.promo=null;return tryMove(m)}
   if(x==='sq')return square(v)
  },
  change(e){if(e.target.id==='pzTheme'){P.theme=e.target.value;next()}}
 }
 async function next(){
  P.busy=true;P.message='Загрузка…';draw()
  try{P.puzzle=await Data.nextPuzzle(P.theme?{theme:P.theme}:{})}catch(e){P.puzzle=null;P.message=e.message}
  P.busy=false
  if(!P.puzzle){P.state='idle';P.message=P.theme?'Нет задач с этой темой.':'Задачи не загрузились.';return draw()}
  P.chess=new ChessCore.Chess(P.puzzle.fen);P.step=1;P.selected='';P.last=null;P.result=null;P.hint=false;P.promo=null
  P.state='intro';P.message='Ход соперника…';draw()
  await wait(500)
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
  P.state='reply';P.message='Верно! Соперник отвечает…';draw()
  await wait(450)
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
 function puzzlesHtml(){
  const progress=Data.puzzleProgress(),pz=P.puzzle
  const themes=(P.themes||[]).map(t=>'<option value="'+esc(t.code)+'" '+(P.theme===t.code?'selected':'')+'>'+esc(t.name)+(P.set?.themes?.[t.code]?' ('+P.set.themes[t.code]+')':'')+'</option>').join('')
  const rating=P.result?P.result.rating:null
  const delta=rating?rating.after-rating.before:0
  const resultClass=P.state==='done'?(delta>0?' solved':' failed'):''
  const tone=delta>0?'positive':delta<0?'negative':'neutral'
  return '<div class="screen puzzles"><div class="screen-head"><h1>Задачи</h1>'+demoMark(pz?.demo)+
   '<div class="stats"><span>Рейтинг задач <b>'+progress.rating+'</b></span><span>Решено '+progress.solved+'</span><span>Не решено '+progress.failed+'</span></div></div>'+
   '<div class="puzzle-layout"><div class="puzzle-board">'+(P.chess?boardHtml(P.chess,{flipped:pz.color==='b',selected:P.selected,last:P.last,hints:true}):'<div class="miniboard empty"></div>')+'</div>'+
   '<div class="puzzle-side card"><h2>'+pcIcon('evo-solve')+'Решение</h2>'+
   '<label>Тема <select id="pzTheme"><option value="">Любая</option>'+themes+'</select></label>'+
   (pz?'<p class="puzzle-info">Задача '+esc(pz.id)+' · рейтинг '+pz.rating+' · ходов: '+pz.total+(pz.url?' · <a href="'+esc(pz.url)+'" target="_blank" rel="noopener noreferrer">на Lichess</a>':'')+'</p>':'')+
   '<p class="puzzle-message'+resultClass+'" role="status">'+esc(P.message)+'</p>'+
   (P.promo?'<div class="row">'+['q','r','b','n'].map(k=>b('promote-'+k,ctx.piece(k,pz.color),'option','aria-label="'+PIECE_NAMES[k]+'"')).join('')+'</div>':'')+
   (rating?'<div class="puzzle-rating '+tone+'"><span>Рейтинг задач</span><b>'+rating.after+'</b><span>'+(delta>0?'+':'')+delta+'</span></div>':'')+
   (P.state==='done'?themeCards():'')+
   '<div class="puzzle-actions">'+(P.state==='move'?b('hint',pcIcon('lightbulb')+'Подсказка','option')+b('giveup',pcIcon('evo-solve')+'Показать решение','option'):'')+b('next',pcIcon('evo-next')+(P.state==='done'?'Следующая задача':'Другая задача'),'primary')+'</div>'+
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
  const stats=Data.puzzleThemes().themes
  const weak=Object.entries(stats).filter(([c,s])=>s.failed>=2&&s.failed>s.solved&&L.themes.some(t=>t.code===c)).sort((a,b)=>b[1].failed-a[1].failed).slice(0,5)
  const card=t=>{const s=stats[t.code],n=L.set?.themes?.[t.code]||0,total=(s?.solved||0)+(s?.failed||0)
   return '<div class="theme-card"><div class="theme-heading"><span>'+pcIcon(themeIcon(t.code))+'</span><div><b>'+esc(t.name)+'</b><small>'+esc(t.short)+'</small></div></div><p>'+esc(t.explanation)+'</p>'+
    (total?'<div class="theme-progress"><small>Решено '+s.solved+' из '+total+'</small><progress value="'+s.solved+'" max="'+total+'" aria-label="Решённые задачи этой темы"></progress></div>':'<small>Пока нет попыток</small>')+
    (n?b('solve-'+t.code,pcIcon('evo-solve')+'Решать задачи · '+n,'option'):'')+'</div>'}
  root.innerHTML='<div class="screen learn"><div class="screen-head"><h1>Обучение</h1></div>'+
   (weak.length?'<h2>Над чем поработать</h2><p>Темы, где у вас больше нерешённых задач:</p><div class="theme-cards">'+weak.map(([c])=>card(L.themes.find(t=>t.code===c))).join('')+'</div>':'')+
   '<h2>Темы тактики</h2><div class="theme-cards">'+L.themes.map(card).join('')+'</div></div>'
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
  const x=e.target.closest('[data-x]')?.dataset.x
  if(!x)return
  const i=x.indexOf('-')
  screens[current].click(i<0?x:x.slice(0,i),i<0?'':x.slice(i+1))
 })
 document.addEventListener('change',e=>{if(current&&root?.contains(e.target))screens[current].change?.(e)})
 return {has:n=>n in screens,show,leave,register:(n,s)=>{screens[n]=s},_puzzle:()=>structuredClone({puzzle:P.puzzle,step:P.step,state:P.state}),_ui:{esc,b,demoMark,boardHtml,play,wait,get ctx(){return ctx},get root(){return root},get current(){return current}}}
})()
