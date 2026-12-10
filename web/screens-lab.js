// Evolution Core and Sandbox screens (technical part, Claude): working logic and a plain first layout.
// ChatGPT restyles them (docs/agents/FRONTEND_TASKS.md); keep the Data.* calls.
;(()=>{
 const {esc,b,demoMark,boardHtml,play}=Screens._ui
 const ui=Screens._ui
 const BRACKETS=['START','UB','LB1','LB2','LB3','FINAL']
 // The first round is shown as «Старт»; in the data it is UB (no separate loss level).
 const shownBracket=m=>m.bracket==='UB'&&m.round===1?'START':m.bracket
 const bracketName=code=>catalog?.brackets.find(x=>x.code===code)?.name||code
 const ROMAN=['','','II','III']
 const SKILL_NAMES={attack:'Атака',defense:'Защита',positional:'Стратегия',endgame:'Эндшпиль',opening:'Дебюты',conversion:'Реализация',survival:'Выживание',tactical:'Тактика',creativity:'Креативность',human:'Имитация человека',speed:'Скорость'}
 const ROLE_NAMES={original:'оригинал',specialist:'специалист',recovered:'восстановленный',mutant:'мутант',descendant:'потомок'}
 const KIND_NAMES={genesis:'основа',descendant:'потомок',mutant:'мутант',recovered:'восстановленный',sandbox:'Sandbox'}
 const STAGES={tournament:'главный турнир',arenas:'арены навыков',recovery:'Recovery',done:'готово'}
 const REASONS={checkmate:'мат',stalemate:'пат',threefold:'троекратное повторение','fifty-moves':'правило 50 ходов','insufficient-material':'мало материала','ply-limit':'лимит ходов'}
 const GENES=[
  ['materialMg','Материал, миттельшпиль',['пешка','конь','слон','ладья','ферзь']],
  ['materialEg','Материал, эндшпиль',['пешка','конь','слон','ладья','ферзь']],
  ['placement','Расстановка фигур, %',['пешки','кони','слоны','ладьи','ферзь','король']],
  ['mobility','Подвижность, десятые доли',['конь','слон','ладья','ферзь']],
  ['rookOpen','Ладья на открытой линии'],['rookHalfOpen','Ладья на полуоткрытой линии'],
  ['bishopPair','Пара слонов',['миттельшпиль','эндшпиль']],
  ['doubled','Штраф: сдвоенные пешки',['миттельшпиль','эндшпиль']],
  ['isolated','Штраф: изолированные пешки',['миттельшпиль','эндшпиль']],
  ['passed','Проходные пешки, %'],['tempo','Право хода']
 ]
 const STATUS={finished:'готово',running:'идёт',queued:'в очереди',stopped:'остановлено',paused:'на паузе',planned:'запланировано',active:'в игре',eliminated:'выбыл',archived:'архив',genesis:'основа',sandbox:'Sandbox'}
 const st=v=>STATUS[v]||v
 const num=(v,d=0)=>v==null?'—':Number(v).toFixed(d)
 let catalog=null
 async function titlesCatalog(){return catalog??=await Data.titles()}
 function titleName(a){
  const t=catalog?.titles.find(x=>x.code===a.code)
  const name=t?t.name:a.code
  if(t?.kind==='single'&&a.place===1)return 'Alpha '+name
  return name+(a.place>1?' '+ROMAN[a.place]:'')
 }
 const chip=a=>'<span class="title-chip p'+a.place+'" title="'+esc((a.provisional?'предварительно · ':'')+(a.generation||'')+(a.value!=null?' · '+a.value:''))+'">'+esc(titleName(a))+'</span>'

 // ---------- Replay of any lab game ----------
 const R={game:null,ply:0}
 async function openReplay(id,redraw){
  try{R.game=await Data.game(id);R.ply=R.game.moves.length}catch(e){alert(e.message)}
  redraw()
 }
 function replayHtml(){
  const g=R.game
  if(!g)return ''
  const chess=new ChessCore.Chess(g.start==='startpos'?undefined:g.start)
  for(const m of g.prelude)play(chess,m)
  let last=null
  for(const m of g.moves.slice(0,R.ply))last=play(chess,m)
  return '<div class="lab-card replay"><h3>'+esc(g.whiteName)+' — '+esc(g.blackName)+' · '+esc(g.result)+'</h3><small>'+esc(g.context)+' · '+esc(REASONS[g.reason]||g.reason)+'</small>'+
   boardHtml(chess,{flipped:false,last})+
   '<div class="row">'+b('rp-0','«')+b('rp-'+Math.max(0,R.ply-1),'‹')+'<span>'+R.ply+' / '+g.moves.length+'</span>'+b('rp-'+Math.min(g.moves.length,R.ply+1),'›')+b('rp-'+g.moves.length,'»')+b('rpclose','Закрыть')+'</div></div>'
 }
 function replayClick(x,v){
  if(x==='rp'){R.ply=+v;return true}
  if(x==='rpclose'){R.game=null;return true}
  return false
 }

 // ---------- Evolution Core ----------
 // gen: the generation shown on the tabs Поколения / Skill Arenas / Титулы; Live always shows the latest one.
 const C={tab:'live',gen:null,genOpen:false,overview:null,tournament:null,generation:null,liveT:null,bots:null,bot:null,match:null,timer:null,error:'',busy:false}
 async function loadCore(){
  C.overview=await Data.lab()
  await titlesCatalog()
  const gens=C.overview.generations||[]
  if(!C.gen||!gens.some(g=>g.id===C.gen))C.gen=gens.at(-1)?.id||null
  C.tournament=C.gen?await Data.tournament('T-'+C.gen).catch(()=>null):null
  C.generation=C.gen&&!C.overview.demo?await Data.generation(C.gen).catch(()=>null):null
  const latest=gens.at(-1)?.id
  C.liveT=!latest?null:latest===C.gen?C.tournament:await Data.tournament('T-'+latest).catch(()=>null)
  C.bots=(await Data.bots()).bots
 }
 function poll(){
  clearTimeout(C.timer)
  if(ui.current!=='core'||!C.overview?.running)return
  C.timer=setTimeout(async()=>{if(ui.current!=='core')return;try{await loadCore();drawCore()}catch{}poll()},2000)
 }
 Screens.register('core',{
  async open(){await loadCore();drawCore();poll()},
  leave(){clearTimeout(C.timer)},
  async click(x,v){
   if(replayClick(x,v))return drawCore()
   C.error=''
   try{
    switch(x){
     case 'tab':C.tab=v;C.bot=null;C.match=null;C.genOpen=false;break
     case 'gen':C.gen=v;C.tab='generations';C.genOpen=true;C.match=null;await loadCore();break
     case 'gens':C.genOpen=false;break
     case 'match':C.match=C.match===v?null:v;break
     case 'game':return openReplay(v,drawCore)
     case 'bot':C.bot=await Data.bot(v);C.tab='bots';break
     case 'back':C.bot=null;break
     case 'playbot':return ui.ctx.playBot({id:C.bot.id,name:C.bot.name})
     case 'start':{
      const size=+document.getElementById('labSize').value,nodes=+document.getElementById('labNodes').value,lives=document.getElementById('labLb3').checked?4:3
      const matchPairs=+document.getElementById('labPairs').value/2
      C.busy=true;drawCore()
      await Data.labStart({size,nodes,lives,matchPairs});C.gen=null;await loadCore();C.busy=false;poll();break
     }
     case 'resume':C.busy=true;drawCore();await Data.labStart({});await loadCore();C.busy=false;poll();break
     case 'pause':await Data.labPause();await loadCore();break
     case 'refresh':await loadCore();break
    }
   }catch(e){C.error=e.message;C.busy=false}
   drawCore();poll()
  }
 })
 // «G1-12 · ELARA»: number and name (label from the server; demo bots have only a name).
 const nameOf=id=>{const x=C.bots?.find(x=>x.id===id);return x?.label||x?.name||C.tournament?.names?.[id]||C.liveT?.names?.[id]||id}
 function controls(){
  const o=C.overview
  if(o.unavailable)return '<p class="lab-card">Сервер лаборатории недоступен: открыт сайт без Rust-сервера. Показаны демо-данные.</p>'
  const last=o.generations.at(-1)
  if(o.running){
   const p=o.progress,bar=(label,d,t)=>t?'<div>'+label+': '+d+' / '+t+'<div class="progress"><span style="width:'+Math.min(100,Math.round(100*d/t))+'%"></span></div></div>':''
   return '<div class="lab-card"><h3>Идёт '+esc(last.id)+' · '+esc(STAGES[p.stage]||p.stage)+(o.pausing?' · ставится на паузу…':'')+'</h3>'+
    bar('Матчи главного турнира (примерно)',p.matches.done,Math.max(p.matches.estimate,p.matches.done))+bar('Испытания арен',p.arenas.done,p.arenas.total)+bar('Recovery',p.recovery.done,p.recovery.total)+
    '<small>Сыграно партий: '+p.games+' · потоков: '+o.threads+'</small><div class="row">'+b('pause','Пауза')+'</div></div>'
  }
  if(last&&last.status!=='finished')return '<div class="lab-card"><h3>'+esc(last.id)+' на паузе · '+esc(STAGES[last.stage]||last.stage)+'</h3><p>Незаконченные матчи будут сыграны заново, законченные сохранены.</p>'+b('resume','Продолжить '+esc(last.id),'primary',C.busy?'disabled':'')+'</div>'
  const d=o.defaults
  return '<div class="lab-card"><h3>'+(last?'Следующее поколение: G'+(o.generations.length+1):'Первое поколение: G1')+'</h3>'+
   '<p>'+(last?'Состав соберётся из итогов '+esc(last.id)+': оригиналы лучших, специалисты, восстановленные, мутанты и потомки.':'16 ботов — мутации общей основы GENESIS-000, без заданных специализаций.')+'</p>'+
   '<label>Ботов <input id="labSize" type="number" min="4" max="64" value="'+d.size+'"></label> '+
   '<label>Узлов на ход <input id="labNodes" type="number" min="500" max="100000" step="500" value="'+d.nodes+'"></label> '+
   '<label>Партий в матче <select id="labPairs">'+[2,4,6].map(n=>'<option'+(n===2*(d.matchPairs||2)?' selected':'')+'>'+n+'</option>').join('')+'</select></label> '+
   '<label><input id="labLb3" type="checkbox"> Нижняя 3 (четвёртая жизнь)</label>'+
   '<p><small>Режим Lite. Задач для арен: '+o.puzzles+'. Всё считается '+(Backend.current()==='local'?'в этом браузере, на этом устройстве':'на сервере')+'; время зависит от устройства. Больше партий в матче — честнее результат, но дольше.</small></p>'+
   b('start','Запустить поколение','primary',C.busy?'disabled':'')+'</div>'
 }
 function bracketHtml(t){
  if(!t)return '<p>Турнир ещё не начат.</p>'
  const groups=BRACKETS.map(code=>[code,t.matches.filter(m=>shownBracket(m)===code)]).filter(([,list])=>list.length)
  return '<p>Формат: до '+(t.lives||3)+' поражений · лимит '+esc(t.limit)+' · '+(t.champion?'Альфа: <b>'+esc(nameOf(t.champion))+'</b>':'идёт')+'</p>'+
   groups.map(([code,list])=>'<div class="bracket-col"><h3>'+esc(bracketName(code))+' <small>'+code+'</small></h3>'+
    list.map((m,i)=>{
     const head=i===0||list[i-1].round!==m.round?'<h4>Раунд '+m.round+'</h4>':''
     const cls=id=>m.winner===id?'win':''
     const note=m.decidedBy==='seed'?' · по посеву (ничья после тай-брейков)':m.decidedBy==='tiebreak'?' · тай-брейк':''
     return head+'<div class="match">'+b('match-'+m.id,'<small>'+esc(m.id)+'</small> <span class="'+cls(m.a)+'">'+esc(nameOf(m.a))+'</span> '+(m.status==='finished'?num(m.points?.[0],1)+' : '+num(m.points?.[1],1):'—')+' <span class="'+cls(m.b)+'">'+esc(nameOf(m.b))+'</span><small>'+note+'</small>','')+
      (C.match===m.id?'<div class="row">'+m.games.map((g,i)=>b('game-'+g.id,'Партия '+(i+1)+': '+esc(g.result))).join('')+'</div>':'')+'</div>'
    }).join('')+'</div>').join('')
 }
 function recoveryHtml(g){
  if(!g?.recovery?.length)return ''
  const max=g.settings?.recoverySwissMax
  return '<h2>Recovery</h2><p>Каждый выбывший получил новую версию и сыграл матч со своим оригиналом. '+(max?'В швейцарку проходят до '+max+' лучших по этому матчу. ':'')+'Исходные результаты турнира не меняются.</p><table class="lab-table"><tr><th>Новая версия</th><th>Исходный бот</th><th>Диагностика</th><th class="num">Против оригинала</th><th class="num">Швейцарка</th></tr>'+
   g.recovery.map(r=>'<tr><td>'+b('bot-'+r.recovered,esc(r.recoveredName),'')+'</td><td>'+esc(r.originalName)+'</td><td><small>'+esc(r.diagnosis)+'</small></td><td class="num">'+num(r.vsOriginal,1)+(r.games?.length?' из '+r.games.length:'')+'</td><td class="num">'+(r.inSwiss===false?'не прошёл':num(r.swissPoints,1))+'</td></tr>').join('')+'</table>'
 }
 // Live: only what is happening now in the latest generation; the full results are on «Поколения».
 function matchLine(m){
  const score=m.status==='finished'?num(m.points?.[0],1)+' : '+num(m.points?.[1],1):'играют'
  return '<div class="match"><small>'+esc(bracketName(shownBracket(m)))+' · раунд '+m.round+'</small> <span class="'+(m.winner===m.a?'win':'')+'">'+esc(nameOf(m.a))+'</span> '+score+' <span class="'+(m.winner===m.b?'win':'')+'">'+esc(nameOf(m.b))+'</span></div>'
 }
 function liveHtml(){
  const o=C.overview,last=o.generations?.at(-1),t=C.liveT
  let html=controls()
  if(!last)return html
  if(last.status==='finished'){
   return html+'<div class="lab-card"><h3>'+esc(last.id)+' закончено</h3><p>Альфа: <b>'+esc(last.champion?nameOf(last.champion):'—')+'</b></p>'+b('gen-'+last.id,'Все итоги '+esc(last.id),'')+'</div>'
  }
  const now=(t?.matches||[]).filter(m=>m.status==='planned')
  const done=(t?.matches||[]).filter(m=>m.status==='finished').slice(-6).reverse()
  const stage=o.progress?.stage||last.stage
  html+='<div class="lab-card"><h3>Сейчас · '+esc(last.id)+' · '+esc(STAGES[stage]||stage||'')+'</h3>'
  if(stage==='tournament')html+=(now.length?'<p><small>Играют сейчас (раунд '+now[0].round+'):</small></p>'+now.map(matchLine).join(''):'<p><small>Готовится следующий раунд.</small></p>')+
   (done.length?'<p><small>Последние результаты:</small></p>'+done.map(matchLine).join(''):'')
  else html+='<p>Главный турнир окончен'+(t?.champion?', Альфа: <b>'+esc(nameOf(t.champion))+'</b>':'')+'. '+(stage==='arenas'?'Каждый бот проходит арены навыков.':stage==='recovery'?'Выбывшие получают новые версии и играют Recovery.':'')+'</p>'
  return html+b('gen-'+last.id,'Сетка и итоги '+esc(last.id),'')+'</div>'
 }
 function generationDetail(){
  const g=C.generation,t=C.tournament
  let html=b('gens','‹ Все поколения')+'<h2>'+esc(C.gen)+(g?' · '+esc(STAGES[g.summary.stage]||''):'')+'</h2>'
  if(g?.settings)html+='<p><small>'+g.settings.size+' ботов · '+2*(g.settings.matchPairs||1)+' партии в матче · '+g.settings.nodes+' узлов на ход</small></p>'
  if(g&&g.titles.length)html+='<div class="lab-card"><h3>Титулы '+esc(C.gen)+'</h3>'+g.titles.map(a=>chip(a)+' '+esc(nameOf(a.bot))).join('<br>')+'<p><small>'+g.titleNotes.map(esc).join('<br>')+'</small></p></div>'
  return html+bracketHtml(t)+recoveryHtml(g)
 }
 function generationsHtml(){
  const gens=C.overview.generations||[]
  if(!gens.length)return '<p>Поколений ещё нет. Запустите первое на вкладке Live.</p>'
  if(C.genOpen&&C.gen)return generationDetail()
  return '<table class="lab-table"><tr><th>Поколение</th><th>Статус</th><th class="num">Ботов</th><th>Чемпион</th><th>Лимит</th><th>Начато</th><th>Закончено</th></tr>'+
   gens.slice().reverse().map(g=>'<tr><td>'+b('gen-'+g.id,esc(g.id),'')+'</td><td>'+esc(st(g.status))+(g.stage&&g.status!=='finished'?' · '+esc(STAGES[g.stage]||g.stage):'')+'</td><td class="num">'+g.size+'</td><td>'+esc(g.champion?nameOf(g.champion):'—')+'</td><td>'+esc(g.limit||'')+'</td><td>'+esc((g.startedAt||'').slice(0,16).replace('T',' '))+'</td><td>'+esc((g.finishedAt||'—').slice(0,16).replace('T',' '))+'</td></tr>').join('')+'</table>'
 }
 function botCard(x){
  return '<div class="lab-card">'+b('bot-'+x.id,'<h3>'+(x.code?'<small>'+esc(x.code)+'</small> ':'')+esc(x.name)+'</h3>','')+'<small>'+esc(KIND_NAMES[x.kind]||x.kind||'')+' · '+esc(st(x.status))+(x.bracket?' · '+esc(x.bracket):'')+(x.generation?.born?' · рождён '+esc(x.generation.born):'')+'</small>'+
   (x.elo?'<p>Elo '+num(x.elo.value)+' <small>['+num(x.elo.interval[0])+'–'+num(x.elo.interval[1])+'], внутренний</small></p>':'')+
   '<div>'+(x.titles||[]).filter(t=>t.active!==false).map(chip).join('')+'</div></div>'
 }
 function genesTable(genes){
  return '<div class="genes">'+GENES.map(([key,label,parts])=>parts?parts.map((p,i)=>'<span>'+esc(label)+' · '+esc(p)+': <b>'+genes[key][i]+'</b></span>').join(''):'<span>'+esc(label)+': <b>'+genes[key]+'</b></span>').join('')+'</div>'
 }
 function botDetail(x){
  const link=id=>id?b('bot-'+id,esc(nameOf(id)),''):'—'
  return b('back','‹ Все боты')+'<div class="lab-card"><h2>'+(x.code?'<small>'+esc(x.code)+'</small> ':'')+esc(x.name)+'</h2>'+demoMark(x.demo)+
   '<p>'+esc(KIND_NAMES[x.kind]||x.kind||'')+' · '+esc(st(x.status))+(x.bracket?' · сетка '+esc(x.bracket):'')+(x.generation?.born?' · рождён в '+esc(x.generation.born):'')+(x.generation?.active?' · последнее поколение '+esc(x.generation.active):'')+'</p>'+
   (x.elo?'<p>Elo '+num(x.elo.value)+' ['+num(x.elo.interval[0])+'–'+num(x.elo.interval[1])+'] · '+esc(x.elo.kind==='internal'?'внутренний рейтинг движков, не Chess.com':x.elo.kind)+' · '+esc(x.elo.limit)+'</p>':'')+
   '<p>Родитель: '+link(x.parent)+(x.teachers?.length?' · учителя: '+x.teachers.map(link).join(', '):'')+'</p>'+
   ((x.titles||[]).length?'<h3>Титулы</h3>'+x.titles.map(t=>chip(t)+' <small>'+esc(t.generation)+(t.active?' · действующий':' · исторический')+(t.provisional?' · предварительно':'')+'</small>').join('<br>'):'')+
   ((x.skills||[]).length?'<h3>Навыки</h3><table class="lab-table"><tr><th>Навык</th><th class="num">Оценка</th><th class="num">Интервал 95%</th><th class="num">Испытаний</th></tr>'+x.skills.map(s=>'<tr><td>'+esc(SKILL_NAMES[s.code]||s.code)+'</td><td class="num">'+num(s.score)+'</td><td class="num">'+num(s.interval[0])+'–'+num(s.interval[1])+'</td><td class="num">'+s.n+'</td></tr>').join('')+'</table>':'')+
   ((x.mutations||[]).length?'<h3>Изменения</h3><ul>'+x.mutations.map(m=>'<li>'+esc(m)+'</li>').join('')+'</ul>':'')+
   ((x.notes||[]).length?'<p><small>'+x.notes.map(esc).join('<br>')+'</small></p>':'')+
   (x.genes?'<h3>Гены (оценка позиции)</h3>'+genesTable(x.genes):'')+
   (x.playable&&!x.demo?'<div class="row">'+b('playbot','Сыграть с этим ботом','primary')+'</div>':'')+'</div>'
 }
 function botsHtml(){
  if(C.bot)return botDetail(C.bot)
  const list=(C.bots||[]).filter(x=>x.kind!=='sandbox')
  const order={active:0,eliminated:1,genesis:2,archived:3}
  list.sort((a,b)=>(order[a.status]??4)-(order[b.status]??4)||(b.elo?.value||0)-(a.elo?.value||0))
  return '<div class="lab-grid">'+list.map(botCard).join('')+'</div>'
 }
 function skillsHtml(){
  const g=C.generation
  if(!g)return C.overview.demo?'<p>Демо: навыки ботов — на вкладке «Боты».</p>':'<p>Нет данных поколения.</p>'
  return '<p>Арены '+esc(g.arenasVersion)+': позиции задач Lichess, одинаковые для всех ботов, лимит '+esc(g.summary.limit)+'. Соперник в партиях — GENESIS-000.</p>'+
   g.arenas.map(a=>{
    const rows=g.participants.map(p=>({p,s:(p.skills||[]).find(s=>s.code===a.code)})).filter(r=>r.s).sort((x,y)=>y.s.score-x.s.score||y.s.interval[0]-x.s.interval[0])
    return '<div class="lab-card"><h3>'+esc(SKILL_NAMES[a.code]||a.code)+' <small>'+(a.mode==='tasks'?'задачи':'партии')+(a.available?' · '+a.n+' позиций':'')+'</small></h3>'+
     (a.available?(rows.length?'<table class="lab-table"><tr><th>#</th><th>Бот</th><th class="num">Оценка</th><th class="num">95%</th><th class="num">n</th></tr>'+rows.map((r,i)=>'<tr><td>'+(i+1)+'</td><td>'+b('bot-'+r.p.id,esc(nameOf(r.p.id)),'')+'</td><td class="num">'+num(r.s.score)+'</td><td class="num">'+num(r.s.interval[0])+'–'+num(r.s.interval[1])+'</td><td class="num">'+r.s.n+'</td></tr>').join('')+'</table>':'<p>Ещё не измерено.</p>'):'<p>Недоступна: '+esc(a.reason)+'</p>')+'</div>'
   }).join('')
 }
 function titlesHtml(){
  const holders=C.generation?.titles||[]
  const groups=[['single','Одиночные навыки'],['combined','Комбинированные'],['special','Особые']]
  return groups.map(([kind,label])=>'<h2>'+label+'</h2><div class="lab-grid">'+catalog.titles.filter(t=>t.kind===kind).map(t=>{
   const h=holders.filter(a=>a.code===t.code).sort((a,b)=>a.place-b.place)
   return '<div class="lab-card"><h3>'+esc(t.name)+(t.legendary?' <small>легендарный</small>':'')+'</h3><small>'+t.skills.map(s=>esc(SKILL_NAMES[s]||s)).join(' + ')+'</small>'+
    (h.length?'<p>'+h.map(a=>chip(a)+' '+esc(nameOf(a.bot))).join('<br>')+'</p>':'<p><small>Не присуждён в '+esc(C.gen||'—')+'</small></p>')+'</div>'
  }).join('')+'</div>').join('')
 }
 function drawCore(){
  if(ui.current!=='core'||!ui.root)return
  const tabs=[['live','Evolution Live'],['generations','Поколения'],['bots','Боты'],['skills','Skill Arenas'],['titles','Титулы']]
  const body={live:liveHtml,generations:generationsHtml,bots:botsHtml,skills:skillsHtml,titles:titlesHtml}[C.tab]()
  ui.root.innerHTML='<div class="screen core"><div class="screen-head"><h1>Evolution Core</h1>'+demoMark(C.overview?.demo)+'<div class="stats">'+(C.gen?'<span>Поколение '+esc(C.gen)+'</span>':'')+b('refresh','Обновить')+'</div></div>'+
   '<div class="lab-tabs">'+tabs.map(([k,l])=>b('tab-'+k,l,'option'+(C.tab===k?' on':''))).join('')+'</div>'+
   (C.error?'<p class="error" role="alert">'+esc(C.error)+'</p>':'')+replayHtml()+body+
   '<p><small>Боты пока различаются генами оценки позиции (до нейросети, этап 6). Elo — внутренний, якорь GENESIS-000 = 1500.</small></p></div>'
 }

 // ---------- Sandbox ----------
 const S={data:null,bots:null,error:'',message:'',timer:null,editor:null}
 async function loadSandbox(){
  S.data=await Data.sandbox()
  S.bots=(await Data.bots()).bots
 }
 function pollSandbox(){
  clearTimeout(S.timer)
  if(ui.current!=='sandbox'||!S.data?.running)return
  S.timer=setTimeout(async()=>{if(ui.current!=='sandbox')return;try{await loadSandbox();drawSandbox()}catch{}pollSandbox()},1500)
 }
 const val=id=>document.getElementById(id)?.value
 Screens.register('sandbox',{
  async open(){
   try{await loadSandbox()}catch(e){S.error=e.message;S.data=null}
   drawSandbox();pollSandbox()
  },
  leave(){clearTimeout(S.timer)},
  async click(x,v){
   if(replayClick(x,v))return drawSandbox()
   S.error='';S.message=''
   try{
    switch(x){
     case 'game':return openReplay(v,drawSandbox)
     case 'match':await Data.sandboxJob({kind:'match',bots:[val('sbA'),val('sbB')],gamesPerPair:+val('sbGames'),nodes:+val('sbNodes')});S.message='Матч поставлен в очередь';break
     case 'tour':{
      const bots=[...document.querySelectorAll('.sb-pick:checked')].map(i=>i.value)
      await Data.sandboxJob({kind:'tournament',bots,gamesPerPair:+val('sbTourGames'),nodes:+val('sbTourNodes')});S.message='Турнир поставлен в очередь';break
     }
     case 'stop':await Data.sandboxStop();break
     case 'edit':{const parent=S.bots.find(x=>x.id===val('sbParent'));S.editor={parent:parent.id,genes:structuredClone(parent.genes)};break}
     case 'create':{
      const genes=structuredClone(S.editor.genes)
      for(const input of document.querySelectorAll('[data-gene]')){
       const [k,i]=input.dataset.gene.split('.'),n=Math.round(Number(input.value))
       if(i===undefined)genes[k]=n;else genes[k][+i]=n
      }
      const r=await Data.sandboxBot({parent:S.editor.parent,name:val('sbName'),genes})
      S.editor=null;S.message='Бот создан: '+r.id;break
     }
     case 'cancel':S.editor=null;break
     case 'play':{const bot=S.bots.find(x=>x.id===(v||val('sbPlay')));if(bot)return ui.ctx.playBot({id:bot.id,name:bot.name});break}
    }
    await loadSandbox()
   }catch(e){S.error=e.message}
   drawSandbox();pollSandbox()
  },
  async change(e){
   if(e.target.id==='sbTraining'){
    try{await Data.sandboxSettings({trainingAllowed:e.target.checked});await loadSandbox()}catch(err){S.error=err.message}
    drawSandbox()
   }
  }
 })
 function editorHtml(){
  const g=S.editor.genes
  const lim={};for(const r of S.data?.geneRanges||[])lim[r.key+(r.index==null?'':'.'+r.index)]=r
  const num=(path,v)=>{const r=lim[path];return '<input type="number" data-gene="'+path+'" value="'+v+'"'+(r?' min="'+r.min+'" max="'+r.max+'" title="'+r.min+'…'+r.max+'"':'')+'>'}
  return '<div class="lab-card"><h3>Новый бот от '+esc(S.bots.find(x=>x.id===S.editor.parent)?.name)+'</h3><label>Имя <input id="sbName" maxlength="24" value="Мой бот"></label>'+
   '<div class="genes">'+GENES.map(([key,label,parts])=>parts?parts.map((p,i)=>'<label>'+esc(label)+' · '+esc(p)+' '+num(key+'.'+i,g[key][i])+'</label>').join(''):'<label>'+esc(label)+' '+num(key,g[key])+'</label>').join('')+'</div>'+
   '<p><small>Пределы каждого числа — в подсказке поля; сервер их проверит.</small></p><div class="row">'+b('create','Создать','primary')+b('cancel','Отмена')+'</div></div>'
 }
 function jobsHtml(){
  const nameOfBot=id=>{const x=S.bots.find(x=>x.id===id);return x?.label||x?.name||id}
  if(!S.data.jobs.length)return '<p>Заданий ещё не было.</p>'
  return S.data.jobs.map(j=>'<div class="lab-card"><h3>'+esc(j.id)+' · '+(j.kind==='match'?'матч':'турнир')+' · '+esc(st(j.status))+'</h3><small>'+j.gamesPerPair+' партий на пару · '+j.nodes+' узлов на ход · обучение: '+(j.trainingAllowed?'разрешено для проверки':'выключено')+'</small>'+
   (j.status==='running'?'<div class="progress"><span style="width:'+Math.round(100*j.progress.done/Math.max(1,j.progress.total))+'%"></span></div>':'')+
   '<table class="lab-table"><tr><th>Бот</th><th class="num">Очки</th><th class="num">Партий</th></tr>'+j.table.map(r=>'<tr><td>'+esc(r.name)+'</td><td class="num">'+num(r.points,1)+'</td><td class="num">'+r.games+'</td></tr>').join('')+'</table>'+
   j.pairs.map(p=>'<div class="row"><small>'+esc(nameOfBot(p.a))+' '+num(p.points[0],1)+' : '+num(p.points[1],1)+' '+esc(nameOfBot(p.b))+'</small>'+p.games.map((g,i)=>b('game-'+g,String(i+1))).join('')+'</div>').join('')+'</div>').join('')
 }
 function drawSandbox(){
  if(ui.current!=='sandbox'||!ui.root)return
  if(!S.data){ui.root.innerHTML='<div class="screen"><h1>Sandbox</h1><p class="lab-card">'+esc(S.error||'Sandbox работает только с Rust-сервером Chess.')+'</p></div>';return}
  const options=(sel)=>S.bots.map(x=>'<option value="'+esc(x.id)+'" '+(x.id===sel?'selected':'')+'>'+esc(x.label||x.name)+' · '+esc(KIND_NAMES[x.kind]||x.kind)+'</option>').join('')
  const mine=S.bots.filter(x=>x.kind==='sandbox')
  ui.root.innerHTML='<div class="screen sandbox"><div class="screen-head"><h1>Sandbox</h1><div class="stats"><span>'+(S.data.running?'идёт задание':'свободно')+'</span>'+(S.data.running?b('stop','Остановить'):'')+'</div></div>'+
   '<p>Экспериментальные боты, матчи и турниры. Результаты <b>не влияют</b> на рейтинг, места и титулы Evolution Core.</p>'+
   '<label class="lab-card"><input type="checkbox" id="sbTraining" '+(S.data.trainingAllowed?'checked':'')+'> Разрешить использование для обучения <small>(выключено по умолчанию: включение только разрешает отправить партии на обязательную проверку данных, автоматически в обучение они не попадают)</small></label>'+
   (S.error?'<p class="error" role="alert">'+esc(S.error)+'</p>':'')+(S.message?'<p role="status">'+esc(S.message)+'</p>':'')+replayHtml()+
   '<div class="lab-grid">'+
   '<div class="lab-card"><h3>Бот против бота</h3><label>Белые сначала <select id="sbA">'+options(mine[0]?.id||S.bots.find(x=>x.kind!=='genesis')?.id)+'</select></label><label>Соперник <select id="sbB">'+options('genesis-000')+'</select></label>'+
    '<label>Партий <input id="sbGames" type="number" min="2" max="20" step="2" value="4"></label><label>Узлов на ход <input id="sbNodes" type="number" min="500" max="50000" step="500" value="5000"></label>'+b('match','Запустить матч','primary')+'</div>'+
   '<div class="lab-card"><h3>Турнир (каждый с каждым)</h3><p><small>2–8 ботов</small></p><div class="pick">'+S.bots.slice(0,60).map(x=>'<label><input type="checkbox" class="sb-pick" value="'+esc(x.id)+'"> '+esc(x.label||x.name)+'</label>').join('<br>')+'</div>'+
    '<label>Партий на пару <select id="sbTourGames"><option>2</option><option>4</option></select></label><label>Узлов на ход <input id="sbTourNodes" type="number" min="500" max="50000" step="500" value="3000"></label>'+b('tour','Запустить турнир','primary')+'</div>'+
   '<div class="lab-card"><h3>Bot Laboratory</h3><p>Новый экспериментальный бот: копия любого бота с вашими генами.</p><label>Основа <select id="sbParent">'+options('genesis-000')+'</select></label>'+b('edit','Настроить гены')+
    '<h3>Сыграть самому</h3><label>Соперник <select id="sbPlay">'+options(mine[0]?.id||'genesis-000')+'</select></label>'+b('play','Играть','primary')+'</div>'+
   '</div>'+(S.editor?editorHtml():'')+
   (mine.length?'<h2>Мои боты</h2><div class="lab-grid">'+mine.map(x=>'<div class="lab-card"><h3>'+(x.code?'<small>'+esc(x.code)+'</small> ':'')+esc(x.name)+'</h3><small>от '+esc(S.bots.find(p=>p.id===x.parent)?.name||x.parent)+'</small><p>'+x.mutations.map(esc).join('<br>')+'</p>'+b('play-'+x.id,'Играть')+'</div>').join('')+'</div>':'')+
   '<h2>Задания</h2>'+jobsHtml()+'</div>'
 }
})()
