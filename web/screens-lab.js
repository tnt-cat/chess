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
 const C={tab:'live',gen:null,genOpen:false,overview:null,tournament:null,generation:null,liveT:null,bots:null,bot:null,match:null,timer:null,error:'',busy:false,
  hall:null,tree:null,treeAll:false,history:null,cmp:null,cmpA:null,cmpB:null,jobs:null,message:''}
 // Data of the history tabs, loaded when the tab opens.
 async function loadTab(){
  if(C.overview?.demo)return
  if(C.tab==='hall'||C.tab==='league')C.hall=await Data.hall()
  if(C.tab==='tree')C.tree=await Data.tree()
  if(C.tab==='time')C.history=await Data.history()
  if(C.tab==='league')C.jobs=(await Data.sandbox()).jobs.filter(j=>j.kind==='league')
 }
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
  C.timer=setTimeout(async()=>{if(ui.current!=='core')return;try{await loadCore();if(!['time','league'].includes(C.tab))drawCore()}catch{}poll()},2000)
 }
 Screens.register('core',{
  async open(){await loadCore();await loadTab().catch(e=>{C.error=e.message});drawCore();poll()},
  leave(){clearTimeout(C.timer)},
  async click(x,v){
   if(replayClick(x,v))return drawCore()
   C.error='';C.message=''
   try{
    switch(x){
     case 'tab':C.tab=v;C.bot=null;C.match=null;C.genOpen=false;C.message='';await loadTab();break
     case 'treeall':C.treeAll=!C.treeAll;break
     case 'compare':{
      C.cmpA=document.getElementById('cmpA').value;C.cmpB=document.getElementById('cmpB').value
      C.cmp=C.cmpA===C.cmpB?null:await Data.compare(C.cmpA,C.cmpB)
      if(!C.cmp)C.error='Выберите двух разных ботов';break
     }
     case 'cmpmatch':
      await Data.sandboxJob({kind:'match',bots:[C.cmpA,C.cmpB],gamesPerPair:+document.getElementById('cmpGames').value,nodes:+document.getElementById('cmpNodes').value})
      C.message='Матч поставлен в очередь Sandbox. Когда он закончится, нажмите «Сравнить» ещё раз — партии появятся в личных встречах.';break
     case 'league':{
      const challenger=document.getElementById('lgBot').value
      const others=[...new Set(C.hall.alphas.map(a=>a.bot))].filter(id=>id!==challenger).slice(0,8)
      await Data.sandboxJob({kind:'league',bots:[challenger,...others],gamesPerPair:+document.getElementById('lgGames').value,nodes:+document.getElementById('lgNodes').value})
      C.message='Alpha League поставлена в очередь. Идёт в фоне, как задания Sandbox; нажмите «Обновить», чтобы увидеть ход.';await loadTab();break
     }
     case 'control':{
      const n=id=>+document.getElementById(id).value
      const settings={size:n('ecSize'),nodes:n('ecNodes'),lives:n('ecLives'),matchPairs:n('ecGames')/2,tiebreakPairs:n('ecTiebreak'),arenaTasks:n('ecTasks'),
       arenaGames:n('ecArenaGames'),recoveryRounds:n('ecRounds'),recoverySwissMax:n('ecSwiss'),maxPlies:n('ecPlies'),arenaPlies:n('ecArenaPlies'),generations:n('ecCount')}
      C.busy=true;drawCore()
      await Data.labStart(settings);C.gen=null;await loadCore();C.busy=false;C.message='Запущено';break
     }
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
     case 'refresh':await loadCore();await loadTab();break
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
 const demoOnly='<p class="lab-card">Нужна настоящая лаборатория (сервер Chess или сайт с WebAssembly). Сейчас показаны демо-данные.</p>'
 const genLink=id=>b('gen-'+id,esc(id),'')
 const botLink=(id,text)=>b('bot-'+id,esc(text||nameOf(id)),'')

 // ---------- Hall of Fame + Legends (brief §10.4) ----------
 function hallHtml(){
  if(C.overview.demo)return demoOnly
  const h=C.hall
  if(!h)return '<p>Загрузка…</p>'
  const row=e=>'<tr><td>'+genLink(e.generation)+'</td><td>'+botLink(e.bot,e.label)+'</td><td class="num">'+num(e.elo)+'</td><td>'+(e.active?'действующая':'историческая')+'</td></tr>'
  let html='<p>Все, кто брал титулы. Исторический титул не значит действующий: действующие — только из последнего законченного поколения.</p>'
  html+='<h2>Альфы поколений</h2>'+(h.alphas.length?'<table class="lab-table"><tr><th>Поколение</th><th>Альфа</th><th class="num">Elo</th><th>Статус</th></tr>'+h.alphas.map(row).join('')+'</table>':'<p>Пока нет: ни одно поколение не закончено.</p>')
  html+='<h2>Legends</h2>'+(h.legends.length?'<div class="lab-grid">'+h.legends.map(e=>'<div class="lab-card"><h3>'+botLink(e.bot,e.label)+'</h3><small>Apex Sovereign · '+esc(e.generation)+'</small></div>').join('')+'</div>':
   '<p class="lab-card">Легенды — обладатели титула Apex Sovereign. Пока их нет: этот титул не выдаётся, протокол его проверки ещё не утверждён (бриф §10.1).</p>')
  const gens=[...new Set(h.titles.map(t=>t.generation))]
  html+='<h2>Титулы навыков и комбинированные</h2>'+(gens.length?gens.map(g=>'<div class="lab-card"><h3>'+genLink(g)+'</h3>'+h.titles.filter(t=>t.generation===g).map(t=>chip({code:t.title,place:t.place,provisional:t.provisional,generation:t.generation})+' '+botLink(t.bot,t.label)).join('<br>')+'</div>').join(''):'<p>Пока нет.</p>')
  return html
 }

 // ---------- Family Tree ----------
 function treeHtml(){
  if(C.overview.demo)return demoOnly
  const t=C.tree
  if(!t)return '<p>Загрузка…</p>'
  const nodes=t.nodes.filter(n=>n.kind!=='sandbox'),byId=new Map(nodes.map(n=>[n.id,n])),kids=new Map()
  for(const n of nodes)if(n.parent&&byId.has(n.parent)){if(!kids.has(n.parent))kids.set(n.parent,[]);kids.get(n.parent).push(n)}
  const roots=nodes.filter(n=>!n.parent||!byId.has(n.parent))
  const seen=new Set()
  const item=n=>{
   if(seen.has(n.id))return ''
   seen.add(n.id)
   const children=(kids.get(n.id)||[]).filter(c=>C.treeAll||c.lineAlive).sort((a,b)=>a.born-b.born||a.code.localeCompare(b.code,undefined,{numeric:true}))
   const mark=n.alive?' <b>в '+esc(t.latest)+'</b>':n.lineAlive?'':' <small>ветка вымерла</small>'
   const titles=n.titles.map(a=>chip({code:a.code,place:1,generation:a.generation})).join('')
   const teachers=n.teachers.length?' <small>учителя: '+n.teachers.map(id=>esc(byId.get(id)?.label||id)).join(', ')+'</small>':''
   return '<li>'+botLink(n.id,n.label)+' <small>'+esc(KIND_NAMES[n.kind]||n.kind)+(n.generations.length?' · '+n.generations.map(esc).join(', '):'')+'</small>'+mark+titles+teachers+
    (children.length?'<ul>'+children.map(item).join('')+'</ul>':'')+'</li>'
  }
  return '<p>Кто от кого произошёл: родитель — стрелка вниз, учителя — подписью. Вымершая ветка — у бота нет потомков в последнем поколении ('+esc(t.latest||'—')+').</p>'+
   b('treeall',C.treeAll?'Скрыть вымершие ветки':'Показать и вымершие ветки')+'<ul class="tree">'+roots.map(item).join('')+'</ul>'
 }

 // ---------- Time Machine ----------
 function geneName(g){
  const def=GENES.find(x=>x[0]===g.key)
  return def?def[1]+(g.index!=null&&def[2]?' · '+def[2][g.index]:''):g.path
 }
 function timeHtml(){
  if(C.overview.demo)return demoOnly
  const h=C.history
  if(!h)return '<p>Загрузка…</p>'
  let html='<h2>Поколения во времени</h2><p><small>Elo внутренний: у разных поколений общий только якорь GENESIS-000 = 1500, поэтому сравнивайте осторожно.</small></p>'
  html+=h.generations.length?'<table class="lab-table"><tr><th>Поколение</th><th class="num">Ботов</th><th class="num">Партий в матче</th><th>Альфа</th><th class="num">Elo Альфы</th><th class="num">Средний Elo</th><th>Матчи: партиями / тай-брейк / посев</th><th>Лучшие навыки</th></tr>'+
   h.generations.map(g=>'<tr><td>'+genLink(g.id)+(g.status!=='finished'?' <small>'+esc(st(g.status))+'</small>':'')+'</td><td class="num">'+g.size+'</td><td class="num">'+2*g.matchPairs+'</td><td>'+(g.champion?botLink(g.champion,g.championLabel):'—')+'</td><td class="num">'+num(g.championElo)+'</td><td class="num">'+num(g.meanElo)+'</td><td>'+
    (g.decidedBy.games||0)+' / '+(g.decidedBy.tiebreak||0)+' / '+(g.decidedBy.seed||0)+'</td><td><small>'+Object.entries(g.bestSkills).map(([k,v])=>esc(SKILL_NAMES[k]||k)+': '+esc(v.label)+' '+num(v.score)).join('<br>')+'</small></td></tr>').join('')+'</table>':'<p>Поколений ещё нет.</p>'
  const all=(C.bots||[]).slice().sort((a,b)=>(a.code||'').localeCompare(b.code||'',undefined,{numeric:true}))
  const options=sel=>all.map(x=>'<option value="'+esc(x.id)+'"'+(x.id===sel?' selected':'')+'>'+esc(x.label||x.name)+'</option>').join('')
  const champs=h.generations.filter(g=>g.champion).map(g=>g.champion)
  html+='<h2>Сравнить двух ботов</h2><div class="lab-card"><label>Бот A <select id="cmpA">'+options(C.cmpA||champs.at(-1)||'genesis-000')+'</select></label> '+
   '<label>Бот B <select id="cmpB">'+options(C.cmpB||champs.at(-2)||'genesis-000')+'</select></label> '+b('compare','Сравнить','primary')+'</div>'
  const c=C.cmp
  if(!c)return html
  const card=x=>'<div class="lab-card"><h3>'+botLink(x.id,x.label)+'</h3><small>'+esc(KIND_NAMES[x.kind]||x.kind)+(x.generation?.born?' · рождён '+esc(x.generation.born):'')+(x.generation?.active?' · последнее поколение '+esc(x.generation.active):'')+'</small>'+
   (x.elo?'<p>Elo '+num(x.elo.value)+' <small>['+num(x.elo.interval[0])+'–'+num(x.elo.interval[1])+'] в '+esc(x.generation.active)+'</small></p>':'')+'<div>'+(x.titles||[]).map(chip).join('')+'</div>'+
   ((x.skills||[]).length?'<p><small>'+x.skills.map(s=>esc(SKILL_NAMES[s.code]||s.code)+' '+num(s.score)).join(' · ')+'</small></p>':'')+'</div>'
  const hh=c.headToHead
  html+='<div class="lab-grid">'+card(c.a)+card(c.b)+'</div>'
  html+='<h3>Гены, которые отличаются ('+c.genes.length+' из 30)</h3>'+(c.genes.length?'<table class="lab-table"><tr><th>Ген</th><th class="num">'+esc(c.a.code||'A')+'</th><th class="num">'+esc(c.b.code||'B')+'</th></tr>'+c.genes.map(g=>'<tr><td>'+esc(geneName(g))+'</td><td class="num">'+g.a+'</td><td class="num">'+g.b+'</td></tr>').join('')+'</table>':'<p>Гены одинаковые.</p>')
  html+='<h3>Личные встречи</h3>'+(hh.games.length?'<p>'+esc(c.a.label)+' <b>'+num(hh.points[0],1)+' : '+num(hh.points[1],1)+'</b> '+esc(c.b.label)+' <small>('+hh.games.length+' партий, Evolution Core и Sandbox)</small></p><div class="row">'+hh.games.map((g,i)=>b('game-'+g.id,(i+1)+': '+esc(g.result))).join('')+'</div>':'<p>Друг с другом ещё не играли.</p>')
  html+='<div class="lab-card"><h3>Сыграть матч сейчас</h3><p><small>Равные условия для обоих: одинаковые дебюты и лимит узлов. Идёт в Sandbox — на рейтинг, места и титулы не влияет.</small></p>'+
   '<label>Партий <select id="cmpGames"><option>4</option><option selected>10</option><option>20</option></select></label> <label>Узлов на ход <input id="cmpNodes" type="number" min="500" max="50000" step="500" value="5000"></label> '+b('cmpmatch','Запустить матч','primary')+'</div>'
  return html
 }

 // ---------- Alpha League (brief §10.3) ----------
 function leagueHtml(){
  if(C.overview.demo)return demoOnly
  const h=C.hall
  if(!h)return '<p>Загрузка…</p>'
  const alphas=[];for(const a of h.alphas)if(!alphas.some(x=>x.bot===a.bot))alphas.push(a)
  let html='<p>Alpha League — Альфа против прежних Альф (до 8), одинаковые лимиты и дебюты. Пока это проверка для владельца: титул Absolute Alpha не выдаётся, протокол ещё не утверждён (бриф §10.3). На места и титулы поколений не влияет.</p>'
  html+='<h2>Альфы</h2>'+(alphas.length?'<table class="lab-table"><tr><th>Бот</th><th>Альфа в</th></tr>'+alphas.map(a=>'<tr><td>'+botLink(a.bot,a.label)+'</td><td>'+h.alphas.filter(x=>x.bot===a.bot).map(x=>genLink(x.generation)).join(', ')+'</td></tr>').join('')+'</table>':'<p>Пока нет ни одной Альфы.</p>')
  if(alphas.length<2)html+='<p class="lab-card">Для лиги нужны минимум две разные Альфы (разные боты). Сейчас: '+alphas.length+'. Проведите ещё поколения.</p>'
  else html+='<div class="lab-card"><h3>Провести Alpha League</h3><label>Претендент <select id="lgBot">'+alphas.map(a=>'<option value="'+esc(a.bot)+'">'+esc(a.label)+'</option>').join('')+'</select></label> '+
   '<label>Партий с каждой Альфой <select id="lgGames"><option>4</option><option>10</option><option selected>20</option></select></label> <label>Узлов на ход <input id="lgNodes" type="number" min="500" max="50000" step="500" value="5000"></label> '+b('league','Запустить','primary')+
   '<p><small>По брифу: 20 партий с каждой из 8 прежних Альф = 160 партий. 20 партий — первичная проверка, не доказательство небольшого превосходства.</small></p></div>'
  const jobs=C.jobs||[]
  html+='<h2>Проведённые лиги</h2>'+(jobs.length?jobs.map(j=>'<div class="lab-card"><h3>'+esc(j.id)+' · '+esc(nameOf(j.bots[0]))+' · '+esc(st(j.status))+'</h3><small>'+j.gamesPerPair+' партий с каждой · '+j.nodes+' узлов на ход</small>'+
   (j.status==='running'?'<div class="progress"><span style="width:'+Math.round(100*j.progress.done/Math.max(1,j.progress.total))+'%"></span></div>':'')+
   '<table class="lab-table"><tr><th>Соперник</th><th class="num">Претендент</th><th class="num">Соперник</th></tr>'+j.pairs.map(p=>'<tr><td>'+esc(nameOf(p.b))+'</td><td class="num">'+num(p.points[0],1)+'</td><td class="num">'+num(p.points[1],1)+'</td></tr>').join('')+'</table></div>').join(''):'<p>Ещё не проводились.</p>')
  return html
 }

 // ---------- Evolution Control (owner) ----------
 function controlHtml(){
  const o=C.overview
  if(o.demo)return demoOnly
  const d=o.defaults,last=o.generations.at(-1)
  const field=(id,label,min,max,value,step=1)=>'<label>'+label+' <input id="'+id+'" type="number" min="'+min+'" max="'+max+'" step="'+step+'" value="'+value+'"></label>'
  let html='<div class="lab-card"><h3>Состояние</h3><p>'+(o.running?'Идёт '+esc(last.id)+(o.pausing?' · ставится на паузу':'')+(o.series?' · потом ещё '+o.series+' пок.':''):last&&last.status!=='finished'?esc(last.id)+' на паузе':'Ничего не идёт')+'</p>'+
   '<p><small>Поколений: '+o.generations.length+' · ботов: '+(C.bots||[]).length+' · задач для арен: '+o.puzzles+' · потоков: '+o.threads+' · '+(Backend.current()==='local'?'лаборатория хранится в этом браузере (очистка данных сайта её удалит)':'лаборатория хранится на сервере')+'</small></p>'+
   (o.running?b('pause','Пауза (и отменить серию)'):last&&last.status!=='finished'?b('resume','Продолжить '+esc(last.id),'primary',C.busy?'disabled':''):'')+'</div>'
  if(o.running||(last&&last.status!=='finished'))return html+'<p>Новые настройки — когда текущее поколение закончится или его продолжат.</p>'
  html+='<div class="lab-card"><h3>Следующее поколение</h3><div class="genes">'+
   field('ecCount','Поколений подряд',1,20,1)+field('ecSize','Ботов',4,64,d.size)+field('ecNodes','Узлов на ход',500,100000,d.nodes,500)+
   '<label>Жизней <select id="ecLives"><option'+(d.lives===3?' selected':'')+'>3</option><option'+(d.lives===4?' selected':'')+'>4</option></select></label>'+
   '<label>Партий в матче <select id="ecGames">'+[2,4,6,8,10].map(n=>'<option'+(n===2*d.matchPairs?' selected':'')+'>'+n+'</option>').join('')+'</select></label>'+
   field('ecTiebreak','Пар тай-брейка',0,5,d.tiebreakPairs)+field('ecPlies','Лимит партии, полуходов',60,600,d.maxPlies,10)+
   field('ecTasks','Задач на арену',4,100,d.arenaTasks)+field('ecArenaGames','Партий на арену',2,40,d.arenaGames)+field('ecArenaPlies','Лимит партии арены',20,300,d.arenaPlies,10)+
   field('ecRounds','Туров швейцарки Recovery',1,9,d.recoveryRounds)+field('ecSwiss','Мест в швейцарке Recovery',2,64,d.recoverySwissMax)+
   '</div><p><small>Значения вне пределов лаборатория сама поправит до ближайших допустимых. Серия идёт, пока не закончится или пока не нажата «Пауза».</small></p>'+b('control','Запустить','primary',C.busy?'disabled':'')+'</div>'
  return html
 }

 function drawCore(){
  if(ui.current!=='core'||!ui.root)return
  const tabs=[['live','Evolution Live'],['generations','Поколения'],['bots','Боты'],['skills','Skill Arenas'],['titles','Титулы'],['hall','Hall of Fame'],['tree','Родословная'],['time','Машина времени'],['league','Alpha League'],['control','Управление']]
  const body={live:liveHtml,generations:generationsHtml,bots:botsHtml,skills:skillsHtml,titles:titlesHtml,hall:hallHtml,tree:treeHtml,time:timeHtml,league:leagueHtml,control:controlHtml}[C.tab]()
  ui.root.innerHTML='<div class="screen core"><div class="screen-head"><h1>Evolution Core</h1>'+demoMark(C.overview?.demo)+'<div class="stats">'+(C.gen?'<span>Поколение '+esc(C.gen)+'</span>':'')+b('refresh','Обновить')+'</div></div>'+
   '<div class="lab-tabs">'+tabs.map(([k,l])=>b('tab-'+k,l,'option'+(C.tab===k?' on':''))).join('')+'</div>'+
   (C.error?'<p class="error" role="alert">'+esc(C.error)+'</p>':'')+(C.message?'<p role="status">'+esc(C.message)+'</p>':'')+replayHtml()+body+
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
  return S.data.jobs.map(j=>'<div class="lab-card"><h3>'+esc(j.id)+' · '+({match:'матч',tournament:'турнир',league:'Alpha League'}[j.kind]||j.kind)+' · '+esc(st(j.status))+'</h3><small>'+j.gamesPerPair+' партий на пару · '+j.nodes+' узлов на ход · обучение: '+(j.trainingAllowed?'разрешено для проверки':'выключено')+'</small>'+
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
