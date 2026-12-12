// Evolution Core and Sandbox screens (technical part, Claude): working logic and a plain first layout.
// ChatGPT restyles them (docs/agents/FRONTEND_TASKS.md); keep the Data.* calls.
;(()=>{
 const {esc,b,demoMark,boardHtml,play}=Screens._ui
 const ui=Screens._ui
 const bracketName=code=>({LB1:'Рубеж',LB2:'Глубина'}[code]||catalog?.brackets.find(x=>x.code===code)?.name||code)
 const ROMAN=['','I','II','III']
 const SKILL_NAMES={attack:'Атака',defense:'Защита',positional:'Стратегия',endgame:'Эндшпиль',opening:'Дебюты',conversion:'Реализация',survival:'Выживание',tactical:'Тактика',creativity:'Креативность',human:'Имитация человека',speed:'Скорость'}
 const ROLE_NAMES={original:'оригинал',specialist:'специалист',recovered:'восстановленный',mutant:'мутант',descendant:'потомок'}
 const KIND_NAMES={genesis:'основа',descendant:'потомок',mutant:'мутант',recovered:'восстановленный',sandbox:'Sandbox'}
 const STAGES={tournament:'главный турнир',arenas:'арены навыков',recovery:'Recovery',done:'готово'}
 // «nodes:5000» from the lab → «5000 узлов».
 const limitText=l=>String(l??'').replace(/^nodes:(\d+)$/,'$1 узлов')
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
 const chip=a=>{
  const scope=a.scope==='absolute'?'Абсолютный зачёт':a.active===false?'Исторический':'Титул поколения'
  const note=(a.provisional?'Предварительный · ':'')+scope+(a.generation?' · '+a.generation:'')
  return '<span class="title-chip p'+esc(a.place)+'" title="'+esc(note)+'">'+rankedTitle(a.code,a.place)+'<span>'+esc(titleName({...a,place:a.place===1?1:0}))+
   (ROMAN[a.place]?' <b class="place-mark">'+ROMAN[a.place]+'</b>':'')+(a.provisional?' <small>предв.</small>':'')+(a.active===false?' <small>архив</small>':'')+'</span></span>'
 }
 const bracketLabel=code=>{
  const description=catalog?.brackets.find(x=>x.code===code)?.description,name=esc(bracketName(code))
  return code==='START'||!description?'<h3>'+name+'</h3>':'<details class="bracket-help"><summary>'+ChessInsignia.bracket(code)+'<span>'+name+'</span></summary><p>'+esc(description)+'</p></details>'
 }
 const botAvatar=(x,alpha=false)=>{
  const titles=(x.titles||[]).filter(t=>t.active!==false)
  const champion=alpha||(C.overview?.generations||[]).some(g=>g.champion===x.id)
  const kind=x.kind==='genesis'||x.id==='genesis-000'?'king':champion?'alpha':titles.some(t=>t.place===1)?'rook':titles.length?'bishop':'pawn'
  return '<span class="lab-bot-avatar '+kind+'" aria-hidden="true">'+ui.ctx.piece({king:'k',alpha:'q',rook:'r',bishop:'b',pawn:'p'}[kind],'w')+'</span>'
 }
 const titleArt=code=>catalog?.titles.some(t=>t.code===code)?ChessInsignia.illustratedTitle(code)||'<img class="title-art" alt="" aria-hidden="true" src="assets/titles/'+esc(code)+'.webp">':''

 const rankedTitle=(code,place)=>'<span class="ranked-title rank-'+(Number(place)||0)+'">'+titleArt(code)+'</span>'
 const skillIcons={attack:'hunter',defense:'guardian',positional:'architect',endgame:'finisher',opening:'pioneer',conversion:'dominator',survival:'phoenix',tactical:'oracle',creativity:'chaos'}
 const skillArt=code=>skillIcons[code]?titleArt(skillIcons[code]):pcIcon(code==='human'?'skill-human':'rapid')

 // ---------- Replay of a recorded bot game ----------
 const R={load:0,game:null,ply:0,insideBracket:false,origin:null,moves:[],timer:null,report:null,job:null,error:''}
 function stopReplay(){clearInterval(R.timer);R.timer=null}
 function resetReplay(){R.load++;stopReplay();R.job?.abort();R.job=null;R.game=null;R.insideBracket=false}
 async function openReplay(id,redraw,insideBracket=false){
  resetReplay()
  const load=R.load
  try{
   const game=await Data.game(id)
   if(R.load!==load)return
   const board=new ChessCore.Chess(game.start==='startpos'?undefined:game.start),origin=board.fen()
   const moves=[...(game.prelude||[]),...game.moves].map(move=>play(board,move).san)
   const report=game.report?.rows?.length===moves.length+1?game.report:null
   Object.assign(R,{game,origin,moves,ply:moves.length,insideBracket,report,error:''})
  }catch(e){if(R.load!==load)return;alert(e.message)}
  redraw()
  if(R.game)ui.root.querySelector('.lab-game-replay')?.scrollIntoView({block:'start',behavior:'instant'})
 }
 function replayHtml(){
  const g=R.game
  if(!g)return ''
  const chess=new ChessCore.Chess(R.origin)
  let last=null
  for(const move of R.moves.slice(0,R.ply))last=chess.move(move)
  const turns=[],first=R.origin.split(' '),offset=first[1]==='b'?1:0
  R.moves.forEach((move,index)=>{
   const n=offset+index,round=Math.floor(n/2),ply=index+1
   const mark=/^(Зевок|Ошибка|Неточность|Лучший ход)/.exec(R.report?.rows?.[ply]?.verdict||'')?.[1]
   const symbol=mark?pcIcon({Зевок:'blunder',Ошибка:'mistake',Неточность:'inaccuracy','Лучший ход':'best'}[mark]):''
   const label=String(Number(first[5]||1)+round)+(n%2?'…':'.')
   const turn=turns[round]??={label,moves:[]}
   turn.moves.push(b('rp-'+ply,esc(move)+symbol,'replay-move'+(R.ply===ply?' current':''),'aria-current="'+(R.ply===ply?'step':'false')+'"'+(mark?' title="'+mark+'"':'')))
  })
  const detail=R.report?.rows?.[R.ply],cp=detail?.mate!=null?'Мат '+Math.abs(detail.mate):detail?.cp!=null?(detail.cp/100).toFixed(2):''
  const evaluation=detail?'<div class="replay-report"><strong>'+esc(R.report.version)+'</strong><p>'+esc(detail.verdict||detail.terminal||'Оценка позиции')+(cp?' · '+cp:'')+'</p>'+
   (detail.lines?.[0]?.san?'<small>Лучший вариант: '+esc(detail.lines[0].san)+'</small>':'')+'</div>':''
  const incomplete=!R.report||R.report.rows.length<=R.moves.length
  const reviewAction=R.job?'<div class="replay-analysis-progress"><p role="status">'+Math.max(0,(R.report?.rows?.length||1)-1)+' / '+R.moves.length+' ходов</p>'+
   b('rpcancel','Отменить','option')+'</div>':incomplete&&R.moves.length?b('rpanalyse',pcIcon('analysis')+'Разобрать партию','option'):''
  const arrow=(part,ply,label,disabled)=>b('rp-'+ply,pcIcon('arrow'),'replay-arrow '+part,'aria-label="'+label+'" title="'+label+'"'+(disabled?' disabled':''))
  const moves='<div class="replay-strip">'+arrow('previous',Math.max(0,R.ply-1),'Предыдущий ход',R.ply===0)+
   '<div class="replay-moves" aria-label="Ходы партии">'+turns.map(turn=>'<span class="replay-turn"><small>'+turn.label+'</small>'+turn.moves.join('')+'</span>').join('')+'</div>'+
   arrow('next',Math.min(R.moves.length,R.ply+1),'Следующий ход',R.ply>=R.moves.length)+'</div>'
  return '<div class="lab-card replay lab-game-replay"><div class="lab-replay-heading"><div><h3>'+esc(g.whiteName)+' — '+esc(g.blackName)+'</h3><small>'+esc(g.result)+' · '+esc(REASONS[g.reason]||g.reason)+'</small></div>'+b('rpclose','Закрыть','option')+'</div>'+
   '<div class="replay-grid"><section class="replay-board-column" aria-label="Доска и ходы">'+boardHtml(chess,{flipped:false,last})+moves+
   '<div class="replay-actions">'+b('rpplay',pcIcon(R.timer?'ellipsis':'play')+(R.timer?'Пауза':'Воспроизвести'),'option')+
   b('rp-0','К началу','option')+'<small>'+R.ply+' / '+R.moves.length+'</small></div></section>'+
   '<aside class="replay-analysis"><h4>'+pcIcon('analysis')+'Разбор партии</h4>'+reviewAction+evaluation+
   (R.error?'<p class="error" role="alert">'+esc(R.error)+'</p>':'')+'</aside></div></div>'
 }
 function redrawReplay(){if(ui.current==='core')drawCore();else if(ui.current==='sandbox')drawSandbox()}
 function syncReplayPosition(){
  const list=ui.root?.querySelector('.replay-moves'),item=list?.querySelector('.current')
  if(!list||!item)return
  const cell=item.getBoundingClientRect(),track=list.getBoundingClientRect()
  if(cell.left<track.left||cell.right>track.right)list.scrollLeft+=cell.left-track.left-(track.width-cell.width)/2
 }
 async function analyseReplay(){
  if(!R.game||R.job)return
  stopReplay();R.error='';R.report=null
  const job=R.job=new AbortController()
  redrawReplay()
  try{
   const report=await Analysis.analyse(R.origin,R.moves,job.signal,r=>{if(R.job===job){R.report=r;redrawReplay()}})
   if(R.job===job)R.report=report
  }catch(e){if(R.job===job)R.error=e.message}
  finally{if(R.job===job){R.job=null;redrawReplay()}}
 }
 function replayClick(x,v){
  if(x==='rp'){stopReplay();R.ply=Math.min(R.moves.length,Math.max(0,Number(v)||0));return true}
  if(x==='rpclose'){resetReplay();return true}
  if(x==='rpcancel'){R.job?.abort();R.job=null;return true}
  if(x==='rpanalyse'){void analyseReplay();return true}
  if(x==='rpplay'){
   if(R.timer){stopReplay();return true}
   if(!R.game||!R.moves.length)return true
   if(R.ply>=R.moves.length)R.ply=0
   R.timer=setInterval(()=>{
    if(!R.game||!ui.root?.querySelector('.lab-game-replay')){stopReplay();return}
    R.ply++
    if(R.ply>=R.moves.length)stopReplay()
    redrawReplay()
   },720)
   return true
  }
  return false
 }

 // ---------- Evolution Core ----------
 // gen: the generation shown on the tabs Поколения / Skill Arenas / Титулы; Live always shows the latest one.
 const tabIcons={"live":"network","generations":"history","bots":"robot","skills":"evo-tactic","titles":"win","hall":"evo-alpha","tree":"evo-recovery","time":"rapid","league":"evo-cross","control":"sliders-horizontal"}
 const C={hallSelection:null,hallPage:0,hallView:'titles',tab:'live',gen:null,genOpen:false,overview:null,tournament:null,generation:null,liveT:null,bots:null,bot:null,match:null,timer:null,error:'',busy:false,
  hall:null,tree:null,treeAll:false,history:null,cmp:null,cmpA:null,cmpB:null,jobs:null,message:'',power:null,powerError:'',
  bracketNode:null,route:null,example:null,exampleNames:null,showExample:false}
 // Data of the history tabs, loaded when the tab opens.
 async function loadTab(){
  if(C.overview?.demo)return
  if(C.tab==='hall'||C.tab==='league')C.hall=await Data.hall()
  if(C.tab==='tree')C.tree=await Data.tree()
  if(C.tab==='control'&&Backend.current()==='local'&&Data.power){
   C.power=null;C.powerError=''
   try{C.power=await Data.power()}catch(e){C.powerError=e.message}
  }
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
 // Keep the screen on while a generation runs and this screen is open (owner's choice, this device).
 let wakeLock=null
 async function keepAwake(){
  const want=localStorage.getItem('chess.wake')==='1'&&ui.current==='core'&&!!C.overview?.running&&document.visibilityState==='visible'
  if(want&&!wakeLock&&navigator.wakeLock){
   try{wakeLock=await navigator.wakeLock.request('screen');wakeLock.addEventListener('release',()=>{wakeLock=null})}catch{}
  }else if(!want&&wakeLock){wakeLock.release().catch(()=>{});wakeLock=null}
 }
 document.addEventListener('visibilitychange',keepAwake)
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
  C.timer=setTimeout(async()=>{if(ui.current!=='core')return;try{await loadCore();if(!['time','league','control','hall'].includes(C.tab))drawCore();else keepAwake()}catch{}poll()},2000)
 }
 Screens.register('core',{
  async open(){await loadCore();await loadTab().catch(e=>{C.error=e.message});drawCore();poll()},
  leave(){clearTimeout(C.timer);resetReplay();keepAwake()},
  async click(x,v){
   if(replayClick(x,v))return drawCore()
   C.error='';C.message=''
   try{
    switch(x){
     case 'tab':C.tab=v;C.bot=null;C.match=null;C.bracketNode=null;C.route=null;C.genOpen=false;C.message='';resetReplay();await loadTab();break
     case 'treeall':C.treeAll=!C.treeAll;break
     case 'hallAlpha':
     case 'hallLegend':
     case 'hallTitle':return selectHall(x,v)
     case 'hallView':C.hallView=v;C.hallPage=0;C.hallSelection=null;resetHall();break
     case 'hallPage':C.hallPage=Math.max(0,Number(v)||0);resetHall();break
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
     case 'power':
      C.power=await Data.power({threads:+document.getElementById('pwThreads').value,name:document.getElementById('pwName').value})
      C.message='Настройки устройства сохранены';break
     case 'wake':localStorage.setItem('chess.wake',document.getElementById('pwWake').checked?'1':'0');break
     case 'control':{
      const n=id=>+document.getElementById(id).value
      const settings={size:n('ecSize'),nodes:n('ecNodes'),lives:n('ecLives'),matchPairs:n('ecGames')/2,tiebreakPairs:n('ecTiebreak'),arenaTasks:n('ecTasks'),
       arenaGames:n('ecArenaGames'),recoveryRounds:n('ecRounds'),recoverySwissMax:n('ecSwiss'),maxPlies:n('ecPlies'),arenaPlies:n('ecArenaPlies'),generations:n('ecCount')}
      C.busy=true;drawCore()
      await Data.labStart(settings);C.gen=null;await loadCore();C.busy=false;C.message='Запущено';break
     }
     case 'gen':C.gen=v;C.tab='generations';C.genOpen=true;C.match=null;C.bracketNode=null;C.route=null;resetReplay();await loadCore();break
     case 'gens':C.genOpen=false;break
     case 'route':C.route=C.route===v?null:v;C.bracketNode=null;C.match=null;resetReplay();break
     case 'routeclose':C.route=null;break
     case 'bracket':C.route=null;C.bracketNode=v;C.match=null;resetReplay();break
     case 'bracketDemo':{
      if(!C.example){
       const demo=await Data.tournament('T-G1')
       if(!demo?.demo)throw Error('Демо-сетка сейчас недоступна.')
       C.example=demo
       const found=await Promise.all((demo.participants||[]).map(async id=>[id,await Data.bot(id).catch(()=>null)]))
       C.exampleNames=Object.fromEntries(found.map(([id,bot])=>[id,bot?.label||bot?.name||id.replace(/^bot-/,'').toUpperCase()]))
      }
      C.showExample=true;C.bracketNode='start-left';C.route=null;C.match=null;resetReplay();break
     }
     case 'bracketLive':C.showExample=false;C.bracketNode=null;C.route=null;C.match=null;resetReplay();break
     case 'match':C.match=C.match===v?null:v;resetReplay();break
     case 'game':return openReplay(v,drawCore,!!C.match&&!!C.bracketNode&&(C.tab==='live'||C.tab==='generations'))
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
     case 'cloudtake':C.busy=true;drawCore();try{await Data.cloudTake()}finally{C.busy=false};await loadCore();await loadTab().catch(()=>{});break
    }
   }catch(e){C.error=e.message;C.busy=false}
   drawCore();poll()
   if(x==='bracket'||x==='route'&&C.route){
    ui.root.querySelector(x==='bracket'?'.evo-detail':'.evo-route-popover')?.scrollIntoView({block:'nearest'})
   }
  }
 })
 // «G1-12 · ELARA»: number and name (label from the server; demo bots have only a name).
 function outcomeSide(label,outcome){
  return '<span class="match-side '+(outcome==='win'?'evo-winner':outcome==='loss'?'lost':'')+'">'+
   (outcome?'<span role="img" aria-label="'+(outcome==='win'?'Победа':'Поражение')+'">'+pcIcon(outcome)+'</span>':'')+
   '<span>'+esc(label??'—')+'</span></span>'
 }
 const nameOf=id=>{const x=C.bots?.find(x=>x.id===id);return x?.label||x?.name||C.tournament?.names?.[id]||C.liveT?.names?.[id]||id}
 const cloudNote=o=>o.cloud?.error?'<p class="error">'+esc(o.cloud.error)+'</p>':''
 const threadsWord=n=>n%10===1&&n%100!==11?'поток':n%10>=2&&n%10<=4&&(n%100<10||n%100>=20)?'потока':'потоков'
 // The owner's other devices computing with this one.
 const helpersNote=o=>o.cloud?.helpers?.length?'<ul class="lab-helpers">'+o.cloud.helpers.map(h=>'<li>'+esc(h.device)+' · '+esc(h.threads)+' '+threadsWord(h.threads)+' · '+esc(h.done)+' партий</li>').join('')+'</ul>':''
 function controls(){
  const o=C.overview
  if(o.unavailable)return '<p class="lab-card">Сервер лаборатории недоступен: открыт сайт без Rust-сервера. Показаны демо-данные.</p>'
  if(o.access==='visitor')return '<p class="lab-card">Evolution Core — только для владельца.</p>'
  if(o.access==='viewer')return '<div class="lab-card lab-shared"><h3>Ведёт «'+esc(o.cloud?.device||'')+'»</h3>'+
   (o.cloud?.helping?'<p class="lab-helping">Это устройство помогает: '+esc(o.cloud.helping.threads)+' '+threadsWord(o.cloud.helping.threads)+'</p>':'')+
   b('cloudtake','Перенести сюда','option',C.busy?'disabled':'')+cloudNote(o)+'</div>'
  const last=o.generations.at(-1)
  if(o.running){
   const p=o.progress,bar=(label,d,t)=>t?'<div>'+label+': '+d+' / '+t+'<div class="progress"><span style="width:'+Math.min(100,Math.round(100*d/t))+'%"></span></div></div>':''
   return '<div class="lab-card"><h3>Идёт '+esc(last.id)+' · '+esc(STAGES[p.stage]||p.stage)+(o.pausing?' · ставится на паузу…':'')+'</h3>'+
    bar('Матчи главного турнира (примерно)',p.matches.done,Math.max(p.matches.estimate,p.matches.done))+bar('Испытания арен',p.arenas.done,p.arenas.total)+bar('Recovery',p.recovery.done,p.recovery.total)+
    '<small>Сыграно партий: '+p.games+' · потоков: '+o.threads+'</small>'+helpersNote(o)+cloudNote(o)+'<div class="row">'+b('pause','Пауза')+'</div></div>'
  }
  if(last&&last.status!=='finished')return '<div class="lab-card"><h3>'+esc(last.id)+' на паузе · '+esc(STAGES[last.stage]||last.stage)+'</h3>'+b('resume','Продолжить '+esc(last.id),'primary',C.busy?'disabled':'')+'</div>'
  const d=o.defaults
  return '<div class="lab-card"><h3>'+(last?'Следующее поколение: G'+(o.generations.length+1):'Первое поколение: G1')+'</h3>'+
   '<label>Ботов <input id="labSize" type="number" min="4" max="64" value="'+d.size+'"></label> '+
   '<label>Узлов <input id="labNodes" type="number" min="500" max="100000" step="500" value="'+d.nodes+'"></label> '+
   '<label>Партий в матче <select id="labPairs">'+[2,4,6].map(n=>'<option'+(n===2*(d.matchPairs||2)?' selected':'')+'>'+n+'</option>').join('')+'</select></label> '+
   '<label><input id="labLb3" type="checkbox"> Нижняя 3 (четвёртая жизнь)</label>'+
   b('start','Запустить поколение','primary',C.busy?'disabled':'')+'</div>'
 }
 function bracketHtml(t,g,live=false,latest=null){
  const nodes=EvolutionBracket.project(t),selected=nodes.find(n=>n.id===C.bracketNode)
  const bracketNames={START:'Старт',UB:'Apex · Высшая',LB1:'Рубеж',LB2:'Глубина',LB3:'Нижняя 3',FINAL:'Финал',REC:'Recovery'}
  const paths=EvolutionBracket.transitions(t,nodes)
  const route=paths.find(edge=>edge.id===C.route)
  const nodeTitle=node=>node.id==='apex-middle'?'Apex · центр':(node.id==='lower2-middle'?node.label:bracketNames[node.code])+(node.side?' · '+EvolutionBracket.wingLabels[node.side]:'')
  const botName=id=>t?.demo?(C.exampleNames?.[id]||nameOf(id)):nameOf(id)
  const edgeLabel=edge=>edge.fromNode.label+' → '+edge.toNode.label

  const routeName=edge=>edge.kind==='win'?'Победа':'Поражение'
  const routeLabel=edge=>routeName(edge)+': '+edgeLabel(edge)+(edge.fromNode.side==='left'?' · слева':edge.fromNode.side==='right'?' · справа':'')
  const arrows='<defs>'+['win','loss'].map(kind=>
   '<marker id="evo-arrow-'+kind+'" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto"><path class="arrow-'+kind+'" d="M1 1 9 5 1 9Z"/></marker>'
  ).join('')+'</defs>'
  const edges='<svg class="evo-routes" role="group" aria-label="Переходы между этапами" viewBox="0 0 1000 400" preserveAspectRatio="none">'+arrows+
   paths.map(edge=>'<g class="route-'+edge.kind+'" data-x="route-'+edge.id+'" role="button" tabindex="0" aria-label="'+
    esc(routeLabel(edge))+
    '" aria-pressed="'+String(route===edge)+'"><path class="evo-route-line" marker-end="url(#evo-arrow-'+edge.kind+')" d="'+edge.path+'"/><path class="evo-route-hit" d="'+edge.path+'"/></g>').join('')+'</svg>'
  const legend='<div class="evo-legend" aria-label="Обозначения переходов"><span class="route-win"><i aria-hidden="true"></i>Победа</span><span class="route-loss"><i aria-hidden="true"></i>Поражение</span></div>'
  const mobileRoutes='<details class="mobile-bracket-routes"'+(route?' open':'')+'><summary>'+pcIcon('evo-cross')+'Переходы</summary><div>'+
   paths.map(edge=>b('route-'+edge.id,pcIcon(edge.kind)+'<span>'+esc(routeLabel(edge))+'</span>','option',
    'aria-pressed="'+String(route===edge)+'"')).join('')+'</div></details>'
  const routeDetails=route?'<section class="evo-route-popover route-'+route.kind+'" aria-label="Участники перехода"><div><h3>'+esc(edgeLabel(route))+
   ' <small>'+routeName(route)+'</small></h3>'+b('routeclose','Закрыть','option')+'</div>'+
   (route.bots.length?'<ul>'+route.bots.map(id=>'<li>'+esc(botName(id)||id)+'</li>').join('')+'</ul>':'<p>Переходов пока нет.</p>')+'</section>':''
  const total=node=>node.code==='REC'?(g?.recovery?.length||node.matches.length):node.matches.length
  const count=node=>node.code==='REC'?total(node):node.matches.filter(m=>m.status==='finished').length
  const nodeButton=node=>b('bracket-'+node.id,
   pcIcon('evo-'+node.icon)+'<strong>'+esc(node.label)+'</strong>'+
   (node.code==='FINAL'&&t?.champion?'<small>'+esc(botName(t.champion))+'</small>':total(node)?'<small>'+count(node)+' / '+total(node)+'</small>':''),
   'evo-node evo-'+node.icon+(selected===node?' selected':''),
   'aria-pressed="'+String(selected===node)+'" aria-label="'+esc(nodeTitle(node)+(total(node)?' · '+count(node)+' из '+total(node):''))+'"'+
   (node.x==null?'':' style="--x:'+node.x+'%;--y:'+node.y+'%"'))
  const stage=(t?.demo?'Демо':t?.generation||'')+(t?.champion?' · Альфа: '+botName(t.champion):'')
  return '<section class="evo-bracket" aria-label="Турнирная сетка"><div class="evo-heading"><div><h2>Турнирная сетка</h2>'+
   (stage?'<p>'+esc(stage)+'</p>':'')+'</div>'+
   '<div class="evo-heading-actions">'+(live&&latest?b('gen-'+latest.id,'Полные итоги '+esc(latest.id),'option'):'')+
   (live&&C.showExample?b('bracketLive','К текущему турниру','option'):live&&!t?b('bracketDemo','Показать демо','option'):'')+'</div></div>'+
   '<div class="evo-bracket-frame" aria-label="Схема турнира"><div class="evo-stage">'+edges+
   '<span class="evo-wing-label left">Левое крыло</span><span class="evo-wing-label right">Правое крыло</span>'+
   nodes.filter(n=>n.x!=null).map(nodeButton).join('')+'</div></div>'+legend+mobileRoutes+routeDetails+
   (nodes.some(n=>n.code==='LB3')?'<div class="evo-extra">'+nodeButton(nodes.find(n=>n.code==='LB3'))+'</div>':'')+
   (selected?bracketMatches(selected,t,g,botName,nodeTitle(selected)):'')+'</section>'
 }
 function bracketMatches(node,t,g,botName,title){
  const description=node.id==='lower2-middle'?'Победители выходят в центральный Рубеж, проигравшие переходят в Recovery.':node.id==='apex-middle'?'Победители выходят в финал, проигравшие переходят в центральный Рубеж.':catalog?.brackets.find(x=>x.code===node.code)?.description
  let body=''
  if(node.code==='REC'&&g?.recovery?.length)body+=recoveryHtml(g,false)
  if(!t)body+='<p class="evo-empty">Матчей пока нет.</p>'
  else if(!node.matches.length&&!body)body+='<p class="evo-empty">'+(node.code==='FINAL'?'Финальный матч ещё не сыгран.':node.code==='REC'?'Отбор Recovery ещё не начался.':'Для этой части сетки пока нет матчей.')+'</p>'
  const groups=new Map()
  for(const m of node.matches){
   const label=(node.side==='shared'?bracketName(m.bracket)+' · ':'')+'Раунд '+m.round
   if(!groups.has(label))groups.set(label,[])
   groups.get(label).push(m)
  }
  for(const [label,matches] of groups){
   body+='<h4>'+esc(label)+'</h4><div class="evo-matches">'+matches.map(m=>{
    const points=EvolutionBracket.score(m),open=C.match===m.id
    const result=m.status==='finished'&&points?points.map(v=>num(v,1).replace(/\.0$/,'')).join(' : '):'—'
    const resolution=m.decidedBy==='seed'?'По посеву':m.decidedBy==='tiebreak'?'Тай-брейк':''
    const hint=resolution||({finished:'Завершён',planned:'Запланирован',running:'Идёт'}[m.status]||st(m.status)||'')
    const matchResult=id=>m.status==='finished'&&m.winner?(m.winner===id?'win':'loss'):null
    const row=b('match-'+m.id,outcomeSide(botName(m.a),matchResult(m.a))+'<strong>'+esc(result)+'</strong>'+
     outcomeSide(botName(m.b),matchResult(m.b))+'<small>'+esc(hint)+'</small>', 'evo-match', 'aria-expanded="'+String(open)+'"')
    if(!open)return '<div>'+row+'</div>'
    const games=(m.games||[]).map((game,i)=>{
     const result=game.result==='1-0'?['win','loss']:game.result==='0-1'?['loss','win']:[null,null]
     const detail='<span>Партия '+(i+1)+'</span><small class="game-pair">'+outcomeSide(botName(game.white),result[0])+
      outcomeSide(botName(game.black),result[1])+'</small><strong>'+esc(game.result)+'</strong>'
     return game.id?b('game-'+game.id,detail,'evo-game option'):'<div class="evo-game">'+detail+'</div>'
    }).join('')
    return '<div>'+row+'<div class="evo-games">'+(games||'<p class="evo-empty">У этого матча пока нет сыгранных партий.</p>')+
     (R.insideBracket?replayHtml():'')+'</div></div>'
   }).join('')+'</div>'
  }
  return '<section class="evo-detail" aria-label="Матчи выбранного узла"><div class="evo-detail-title">'+pcIcon('evo-'+node.icon)+'<h3>'+esc(title)+'</h3></div>'+
   (description?'<p class="evo-node-description">'+esc(description)+'</p>':'')+body+'</section>'
 }
 function recoveryHtml(g,heading=true){
  if(!g?.recovery?.length)return ''
  const max=g.settings?.recoverySwissMax
  return '<section class="recovery-box">'+(heading?bracketLabel('REC'):'')+'<p>Каждый выбывший получил новую версию и сыграл матч со своим оригиналом. '+(max?'В швейцарку проходят до '+max+' лучших по этому матчу. ':'')+'Исходные результаты турнира не меняются.</p><table class="lab-table"><tr><th>Новая версия</th><th>Исходный бот</th><th>Диагностика</th><th class="num">Против оригинала</th><th class="num">Швейцарка</th></tr>'+
   g.recovery.map(r=>'<tr><td>'+b('bot-'+r.recovered,esc(r.recoveredName),'')+'</td><td>'+esc(r.originalName)+'</td><td><small>'+esc(r.diagnosis)+'</small></td><td class="num">'+num(r.vsOriginal,1)+(r.games?.length?' из '+r.games.length:'')+'</td><td class="num">'+(r.inSwiss===false?'не прошёл':num(r.swissPoints,1))+'</td></tr>').join('')+'</table></section>'
 }
 function liveHtml(){
  const o=C.overview,last=o.generations?.at(-1)
  const tournament=C.showExample?C.example:C.liveT
  const generation=!C.showExample&&C.gen===last?.id?C.generation:null
  return bracketHtml(tournament,generation,true,last)+controls()
 }

 function labMetric(icon,label,value,attributes=''){
  return '<div><dt '+attributes+'>'+pcIcon(icon)+esc(label)+'</dt><dd>'+value+'</dd></div>'
 }
 const genDate=value=>value?value.slice(0,16).replace('T',' '):'—'
 function generationDetail(){
  const g=C.generation,t=C.tournament
  const gen=C.overview.generations.find(item=>item.id===C.gen)
  let html=b('gens','‹ Все поколения','option')+
   '<section class="lab-card generation-card generation-feature"><div class="generation-header"><span class="generation-mark">'+pcIcon('evo-start')+'</span><div><h2>'+esc(C.gen)+'</h2>'+
   '<small>'+esc([st(gen?.status),STAGES[g?.summary?.stage]].filter(Boolean).join(' · '))+'</small></div></div>'
  if(g?.settings)html+='<dl class="bot-metrics">'+labMetric('friends','Боты',g.settings.size)+labMetric('local','Партий в матче',2*(g.settings.matchPairs||1))+
   labMetric('rapid','Узлов',g.settings.nodes)+labMetric('history','Старт',esc(genDate(gen?.startedAt)))+'</dl>'
  html+='</section>'
  if(g&&g.titles.length)html+='<div class="lab-card generation-honors"><h3>'+pcIcon('win')+'Титулы '+esc(C.gen)+'</h3>'+g.titles.map(a=>chip(a)+' '+esc(nameOf(a.bot))).join('<br>')+'<p><small>'+g.titleNotes.map(esc).join('<br>')+'</small></p></div>'
  return html+bracketHtml(t,g)
 }
 function generationsHtml(){
  const gens=C.overview.generations||[]
  if(!gens.length)return '<p>Поколений ещё нет. Запустите первое на вкладке Live.</p>'
  if(C.genOpen&&C.gen)return generationDetail()
  return '<div class="generation-grid">'+gens.slice().reverse().map(g=>
   '<article class="lab-card generation-card"><div class="generation-header"><span class="generation-mark">'+pcIcon(g.champion?'evo-alpha':'evo-start')+'</span><div><h2>'+esc(g.id)+'</h2>'+
   '<small>'+esc([st(g.status),g.status!=='finished'?STAGES[g.stage]||g.stage:''].filter(Boolean).join(' · '))+'</small></div></div>'+
   '<dl class="bot-metrics">'+labMetric('friends','Боты',g.size)+labMetric('evo-alpha','Альфа',g.champion?esc(nameOf(g.champion)):'—')+
   labMetric('rapid','Лимит',esc(limitText(g.limit)||'—'))+labMetric('history','Старт',esc(genDate(g.startedAt)))+
   (g.finishedAt?labMetric('win','Финиш',esc(genDate(g.finishedAt))):'')+'</dl>'+b('gen-'+g.id,'Открыть '+esc(g.id),'option')+'</article>').join('')+'</div>'
 }
 function botIdentity(x,alpha=false){
  return botAvatar(x,alpha)+'<span class="bot-ident-text"><strong>'+esc(x.name||x.label||x.id)+'</strong>'+
   '<small>'+esc(x.code||x.label||KIND_NAMES[x.kind]||'')+'</small></span>'
 }

 const botElo=(x,measured=x.elo?.value)=>measured??(x.id==='genesis-000'?1500:null)
 function botMetrics(x){
  const bracketIcon={START:'start',UB:'apex',UB2:'apex',LB1:'lower1',LB2:'lower2',LB3:'lower3',REC:'recovery',FINAL:'alpha'}[x.bracket]
  return '<dl class="bot-metrics bot-summary">'+labMetric('analysis','Elo',num(botElo(x)),'title="Внутренний Elo"')+
   labMetric('evo-start','Рождён',esc(x.generation?.born||'—'))+
   labMetric('local','Участие',esc(x.generation?.active||'—'))+
   (x.bracket?labMetric(bracketIcon?'evo-'+bracketIcon:'network','Сетка',esc(bracketName(x.bracket))):'')+'</dl>'
 }
 function botBadges(x){
  const kind=KIND_NAMES[x.kind]||x.kind
  const status=st(x.status)
  const symbols={genesis:'evo-alpha',descendant:'evo-recovery',mutant:'flask-conical',recovered:'evo-cross',sandbox:'lab'}
  const indicators={active:'play',eliminated:'loss',archived:'history',running:'play',finished:'win'}
  return '<div class="bot-badges">'+
   (kind?'<span>'+pcIcon(symbols[x.kind]||'robot')+esc(kind)+'</span>':'')+
   (status&&status!==kind?'<span class="'+(x.status==='active'?'active':'')+'">'+pcIcon(indicators[x.status]||'history')+esc(status)+'</span>':'')+'</div>'
 }
 function botTitles(awards,expanded=false){
  if(!awards.length)return '<div class="bot-awards empty">'+pcIcon('win')+'<span>Титулов пока нет</span></div>'
  return '<div class="bot-awards">'+awards.map(a=>'<div class="bot-award">'+chip(a)+
   (expanded&&a.generation?'<small>'+esc(a.generation)+'</small>':'')+'</div>').join('')+'</div>'
 }
 function botCard(x){
  const awards=(x.titles||[]).filter(t=>t.active!==false)
  return '<article class="lab-card bot-card">'+b('bot-'+x.id,botIdentity(x),'bot-ident')+botBadges(x)+botMetrics(x)+botTitles(awards)+'</article>'
 }
 function botSection(icon,label,body){
  return '<section class="bot-panel"><h3>'+pcIcon(icon)+esc(label)+'</h3>'+body+'</section>'
 }
 function genesTable(genes){
  const icons={materialMg:'local',materialEg:'evo-start',placement:'evo-tactic',mobility:'blitz',rookOpen:'evo-cross',rookHalfOpen:'evo-lower2',
   bishopPair:'evo-pin',doubled:'evo-fork',isolated:'evo-lower1',passed:'evo-next',tempo:'rapid'}
  return '<div class="gene-grid">'+GENES.map(([key,label,parts])=>{
   const value=genes[key]
   if(value==null)return ''
   const fields=parts?parts.map((p,i)=>'<div><dt>'+esc(p)+'</dt><dd>'+esc(value[i]??'—')+'</dd></div>').join(''):''
   return '<article class="gene-group"><h4>'+pcIcon(icons[key])+esc(label)+'</h4>'+
    (fields?'<dl>'+fields+'</dl>':'<strong>'+esc(value)+'</strong>')+'</article>'
  }).join('')+'</div>'
 }
 function botDetail(x){
  const link=id=>id?b('bot-'+id,esc(nameOf(id)),'option'):'—'
  const awards=x.titles||[],mutations=x.mutations||[],skills=x.skills||[]
  const elo=x.elo?.interval
  const context='<div class="bot-context"><div>'+pcIcon('evo-recovery')+'<span>Родитель</span> '+link(x.parent)+'</div>'+
   (x.teachers?.length?'<div>'+pcIcon('book-open')+'<span>Учителя</span> '+x.teachers.map(link).join(' ')+'</div>':'')+
   (elo?'<div>'+pcIcon('analysis')+'<span>Интервал Elo</span><strong>'+num(elo[0])+'–'+num(elo[1])+'</strong>'+esc(limitText(x.elo.limit))+'</div>':'')+'</div>'
  const actions=x.playable&&!x.demo?b('playbot','Сыграть с этим ботом','primary'):''
  return b('back','‹ Все боты')+'<article class="lab-card bot-detail"><div class="bot-detail-top"><div class="bot-ident bot-feature">'+botIdentity(x)+'</div>'+
   botBadges(x)+actions+'</div>'+demoMark(x.demo)+botMetrics(x)+context+
   (x.version?'<p class="bot-caption">Версия '+esc(x.version)+'</p>':'')+
   botSection('win','Титулы',botTitles(awards,true))+
   (skills.length?botSection('evo-tactic','Навыки','<div class="bot-skills">'+skills.map(s=>'<article>'+skillArt(s.code)+
    '<div><h4>'+esc(SKILL_NAMES[s.code]||s.code)+'</h4><small>95%: '+num(s.interval[0])+'–'+num(s.interval[1])+' · испытаний: '+esc(s.n)+'</small></div><strong>'+num(s.score)+'</strong></article>').join('')+'</div>'):'')+
   (mutations.length?botSection('flask-conical','Изменения','<ul class="bot-mutations">'+mutations.map(m=>'<li>'+pcIcon('evo-cross')+esc(m)+'</li>').join('')+'</ul>'):'')+
   (x.genes?botSection('sliders-horizontal','Гены',genesTable(x.genes)):'')+
   ((x.notes||[]).length?'<p class="bot-caption">'+x.notes.map(esc).join('<br>')+'</p>':'')+'</article>'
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
  if(!g)return C.overview.demo?'<p>Демо-данные.</p>':'<p>Нет данных поколения.</p>'
  return '<div class="skill-arenas">'+g.arenas.filter(a=>a.available).map(a=>{
    const rows=g.participants.map(p=>({p,s:(p.skills||[]).find(s=>s.code===a.code)})).filter(r=>r.s).sort((x,y)=>y.s.score-x.s.score||y.s.interval[0]-x.s.interval[0])
    return '<article class="lab-card skill-arena"><div class="skill-header"><span class="skill-mark">'+skillArt(a.code)+'</span><div><h3>'+
     esc(SKILL_NAMES[a.code]||a.code)+'</h3><small>'+(a.mode==='tasks'?'Задачи':'Партии')+(a.available?' · '+a.n+' позиций':'')+'</small></div></div>'+
     (a.available?(rows.length?'<table class="lab-table"><tr><th>#</th><th>Бот</th><th class="num">Оценка</th><th class="num">95%</th><th class="num">n</th></tr>'+rows.map((r,i)=>'<tr><td>'+(i+1)+'</td><td>'+b('bot-'+r.p.id,esc(nameOf(r.p.id)),'')+'</td><td class="num">'+num(r.s.score)+'</td><td class="num">'+num(r.s.interval[0])+'–'+num(r.s.interval[1])+'</td><td class="num">'+r.s.n+'</td></tr>').join('')+'</table>':'<p>Ещё не измерено.</p>'):'<p>Недоступна: '+esc(a.reason)+'</p>')+'</article>'
   }).join('')+'</div>'
 }
 function titlesHtml(){
  const holders=C.generation?.titles||[]
  const groups=[['single','Одиночные навыки'],['combined','Комбинированные'],['special','Особые']]
  return (C.overview?.demo?'<p class="demo-mark">Демо · титулы ещё не присуждались</p>':'')+groups.map(([kind,label])=>'<h2>'+label+'</h2><div class="lab-grid">'+catalog.titles.filter(t=>t.kind===kind).map(t=>{
   const h=holders.filter(a=>a.code===t.code).sort((a,b)=>a.place-b.place)
   return '<div class="lab-card title-card">'+titleArt(t.code)+'<h3>'+esc(t.name)+(t.legendary?' <small>легендарный</small>':'')+'</h3><small>'+t.skills.map(s=>esc(SKILL_NAMES[s]||s)).join(' + ')+'</small>'+
    (h.length?'<p>'+h.map(a=>chip(a)+' '+esc(nameOf(a.bot))).join('<br>')+'</p>':'<p><small>Не присуждён в '+esc(C.gen||'—')+'</small></p>')+'</div>'
  }).join('')+'</div>').join('')
 }
 const demoOnly='<p class="lab-card">Нужна настоящая лаборатория (сервер Chess или сайт с WebAssembly). Сейчас показаны демо-данные.</p>'
 const genLink=id=>b('gen-'+id,esc(id),'')
 const botLink=(id,text)=>b('bot-'+id,esc(text||nameOf(id)),'')

 // ---------- Hall of Fame + Legends (brief §10.4) ----------
 function hallExhibit(h){
  const selected=C.hallSelection
  if(!selected)return '<p class="hall-caption">Выберите статуэтку, чтобы открыть титул и его обладателей.</p>'
  if(selected.kind==='title'){
   const t=catalog.titles.find(t=>t.code===selected.code)
   const owners=h.titles.filter(x=>x.title===t.code)
   return '<section class="hall-detail"><div class="hall-detail-heading">'+titleArt(t.code)+'<div><h3>'+esc(t.name)+'</h3>'+
    '<p>'+esc(t.skills.map(k=>SKILL_NAMES[k]||k).join(' · ')||(t.legendary?'Легендарный титул':'Особый титул'))+'</p></div></div>'+
    (owners.length?'<div class="hall-owners">'+owners.map(e=>b('bot-'+e.bot,esc(e.label)+' · '+esc(e.generation),'option')).join('')+'</div>':'<p>Титул пока не присуждён.</p>')+'</section>'
  }
  const e=selected.entry,bot=C.bots.find(x=>x.id===e.bot)||{id:e.bot,name:e.label}
  return '<section class="hall-detail"><div class="hall-detail-heading">'+botAvatar(bot,true)+'<div><h3>'+esc(e.label)+'</h3>'+
   '<p>'+(selected.kind==='legend'?'Apex Sovereign':'Альфа поколения')+' · '+esc(e.generation)+'</p></div></div><dl class="bot-metrics"><div><dt>Внутренний Elo</dt><dd>'+num(e.elo)+'</dd></div>'+
   '<div><dt>Статус</dt><dd>'+(e.active?'Действующая':'Историческая')+'</dd></div></dl>'+b('bot-'+e.bot,'Карточка бота','option')+'</section>'
 }


 // Only the scene transform changes on pointer moves.
 const hallCamera={x:0,y:0,zoom:1,focus:null}
 function paintHall(room){
  const scene=room.querySelector('.hall-scene')
  const {x,y,zoom}=hallCamera
  scene.style.transform='translate3d('+x+'%,'+y+'%,0) scale('+zoom+')'
 }
 function markHall(room){
  for(const el of room.querySelectorAll('.hall-exhibit'))el.setAttribute('aria-pressed',String(el.dataset.x===hallCamera.focus))
  room.classList.toggle('has-focus',!!hallCamera.focus)
 }
 function resetHall(room){
  Object.assign(hallCamera,{x:0,y:0,zoom:1,focus:null})
  if(room){paintHall(room);markHall(room)}
 }
 function selectHall(x,v){
  const h=C.hall
  if(!h)return
  if(x==='hallTitle'){
   if(!catalog.titles.some(t=>t.code===v))return
   C.hallSelection={kind:'title',code:v}
  }else{
   const kind=x==='hallLegend'?'legend':'alpha'
   const entry=(kind==='legend'?h.legends:h.alphas)[Number(v)]
   if(!entry)return
   C.hallSelection={kind,entry}
  }
  const room=ui.root.querySelector('.hall-room')
  const info=ui.root.querySelector('#hall-disclosure')
  if(info)info.innerHTML=hallExhibit(h)
  if(!room)return
  const key=x+'-'+v
  const target=[...room.querySelectorAll('.hall-exhibit')].find(el=>el.dataset.x===key)
  const figure=target?.querySelector('.hall-figure')
  if(!figure){resetHall(room);return}
  // Offset coordinates exclude the scene transform, even when another exhibit is in focus.
  const width=room.clientWidth,height=room.clientHeight
  const figureX=target.offsetLeft-target.offsetWidth/2+figure.offsetLeft+figure.offsetWidth/2
  const figureY=target.offsetTop-target.offsetHeight+figure.offsetTop+figure.offsetHeight*.5
  const zoom=Math.max(1.5,Math.min(3.35,height*.49/figure.offsetHeight))
  Object.assign(hallCamera,{
   focus:key,
   x:(.5-figureX/width)*100*zoom,
   y:(.5-figureY/height)*100*zoom-3,
   zoom
  })
  paintHall(room);markHall(room)
 }
 function bindHall(room){
  if(!room)return
  paintHall(room);markHall(room)
  const reset=()=>resetHall(room)
  room.querySelector('.hall-reset').addEventListener('click',reset)
  room.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();reset()}})
 }
 function hallHtml(){
  if(C.overview.demo)return demoOnly
  const h=C.hall
  if(!h)return '<p>Загрузка…</p>'
  const titles=['phoenix','oracle','guardian','hunter','absolute-alpha','alpha-prime','main-champion','sovereign']
  const leftSlots=[[7.5,85],[16.5,82],[25.5,80.5],[34.5,79]]
  const slots=[...leftSlots,...leftSlots.slice().reverse().map(([x,foot])=>[100-x,foot])]
  const hasAlphas=!!h.alphas.length,showAlphas=hasAlphas&&C.hallView==='alphas'
  const lastPage=Math.max(0,Math.ceil(h.alphas.length/slots.length)-1),page=Math.min(lastPage,C.hallPage)
  const exhibit=(id,name,art,[x,foot],hero=false)=>{
   const plaque=art==='main-champion'?'Main Champion':name
   const label='<span class="hall-plaque">'+esc(plaque)+'</span>'
   const figure='<img class="hall-figure" src="assets/hall/'+art+'.webp" alt="" draggable="false" decoding="async">'
   return b(id,figure+'<span class="hall-stand" aria-hidden="true">'+label+'</span>',
    'hall-exhibit'+(hero?' hall-sovereign':art==='sovereign'?' hall-skill-sovereign':''),'style="--x:'+x+'%;--foot:'+foot+'%" aria-label="'+esc(name)+'" aria-controls="hall-disclosure"')
  }
  const wings=showAlphas
   ? h.alphas.slice(page*slots.length,(page+1)*slots.length).map((e,i)=>{
    const slot=i%2===0?slots[i/2]:slots[slots.length-1-(i-1)/2]
    return exhibit('hallAlpha-'+(page*slots.length+i),e.generation+' · '+e.label,'alpha',slot)
   }).join('')
   : titles.map((code,i)=>{
    const title=catalog.titles.find(item=>item.code===code)
    return title?exhibit('hallTitle-'+title.code,title.name,title.code,slots[i]):''
   }).join('')
  const browse=hasAlphas?'<div class="hall-collections">'+b('hallView-titles','Титулы','option','aria-pressed="'+!showAlphas+'"')+
   b('hallView-alphas','Альфы поколений','option','aria-pressed="'+showAlphas+'"')+'</div>':''
  const hallShortcut=(action,label,emblem)=>b(action,emblem+esc(label),'option','aria-controls="hall-disclosure"')
  const mobileExhibits=(showAlphas?h.alphas.slice(page*slots.length,(page+1)*slots.length).map((e,i)=>
   hallShortcut('hallAlpha-'+(page*slots.length+i),e.generation+' · '+e.label,pcIcon('evo-alpha'))):
   ['apex-sovereign',...titles].map(code=>{
    const title=catalog.titles.find(item=>item.code===code)
    return title?hallShortcut('hallTitle-'+code,title.name,titleArt(code)):''
   })).join('')
  const pagination=showAlphas&&lastPage?'<div class="hall-pages">'+(page?b('hallPage-'+(page-1),'Предыдущие','option'):'')+
   '<span>'+(page+1)+' / '+(lastPage+1)+'</span>'+(page<lastPage?b('hallPage-'+(page+1),'Следующие','option'):'')+'</div>':''
  return '<section class="hall-room" aria-label="Зал славы"><div class="hall-scene"><div class="hall-backdrop" aria-hidden="true"></div>'+
   '<h2 class="hall-room-name">Hall of Fame</h2>'+wings+exhibit('hallTitle-apex-sovereign','Apex Sovereign','apex-sovereign',[50,94],true)+'</div>'+
   '<button class="hall-reset" type="button" title="Вернуться к общему виду (Esc)">Общий вид</button></section>'+
   browse+pagination+'<div class="mobile-hall-titles" aria-label="Экспонаты">'+mobileExhibits+'</div>'+
   '<div id="hall-disclosure" aria-live="polite">'+hallExhibit(h)+'</div>'+
   (h.legends.length?'<div class="hall-owners"><strong>Legends</strong>'+h.legends.map((e,i)=>b('hallLegend-'+i,esc(e.label),'option')).join('')+'</div>':'')
 }

 function treeHtml(){
  if(C.overview.demo)return demoOnly
  if(!C.tree)return '<p>Загрузка…</p>'
  const nodes=C.tree.nodes.filter(n=>n.kind!=='sandbox'),index=new Map(nodes.map(n=>[n.id,n]))
  const bots=new Map((C.bots||[]).map(n=>[n.id,n])),children=new Map(),roots=[]
  const order=(a,b)=>a.born-b.born||String(a.code).localeCompare(String(b.code),undefined,{numeric:true})
  for(const node of nodes){
   if(node.parent&&index.has(node.parent)){
    if(!children.has(node.parent))children.set(node.parent,[])
    children.get(node.parent).push(node)
   }else roots.push(node)
  }
  const seen=new Set()
  function branch(node,root=false){
   if(seen.has(node.id))return ''
   seen.add(node.id)
   const bot=bots.get(node.id)||{id:node.id,kind:node.kind,name:node.label}
   const gen=node.generations?.at(-1)||bot.generation?.active||bot.generation?.born||(Number.isFinite(node.born)?'G'+node.born:'—')
   const label=bot.name||node.label
   const rating=num(botElo(bot,bot.elo?.value??node.elo?.value??node.elo))
   const self=b('bot-'+node.id,botAvatar(bot)+'<span><strong>'+esc(label)+'</strong><small>'+esc(gen)+' · Elo '+rating+'</small></span>',
    'family-card'+(!node.lineAlive?' retired':''),'title="'+esc(node.label)+'"')
   const group=(children.get(node.id)||[]).filter(child=>C.treeAll||child.lineAlive).sort(order)
   if(!group.length)return '<li>'+self+'</li>'
   const list='<ul class="family-descendants">'+group.map(child=>branch(child)).join('')+'</ul>'
   const title=pcIcon('evo-recovery')+'<span>Потомки '+(root?esc(label):'')+'</span><b>'+group.length+'</b>'
   return '<li>'+self+(root?'<div class="family-branch"><div class="family-branch-label">'+title+'</div>'+list+'</div>':
    '<details class="family-branch"><summary class="family-branch-label">'+title+'</summary>'+list+'</details>')+'</li>'
  }
  return '<div class="family-heading"><h2>Родословная</h2>'+b('treeall',C.treeAll?'Только живые ветки':'Показать вымершие ветки','option')+'</div>'+
   (roots.length?'<div class="family-map tree" aria-label="Дерево ботов"><ul class="family-roots">'+roots.sort(order).map(node=>branch(node,true)).join('')+'</ul></div>':'<p>Потомков пока нет.</p>')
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
  const timeline=h.generations.slice().reverse().map(g=>{
   const best=Object.entries(g.bestSkills||{})
   const metrics=labMetric('friends','Боты',g.size)+labMetric('local','Партий в матче',2*g.matchPairs)+
    labMetric('analysis','Elo Альфы',num(g.championElo))+labMetric('chart-no-axes-combined','Средний Elo',num(g.meanElo))
   const decided=g.decidedBy||{}
   return '<article class="timeline-card lab-card"><div class="timeline-card-head">'+generationBadge(g.id)+
    (g.champion?'<div class="timeline-champion">'+pcIcon('evo-alpha')+botLink(g.champion,g.championLabel)+'</div>':'<small>'+esc(st(g.status))+'</small>')+
    b('gen-'+g.id,'Открыть','option','aria-label="Открыть '+esc(g.id)+'"')+'</div>'+
    '<dl class="bot-metrics">'+metrics+'</dl>'+
    (decided.games||decided.tiebreak||decided.seed?'<div class="timeline-counts"><span>Решено партиями <b>'+(decided.games||0)+'</b></span><span>Тай-брейком <b>'+(decided.tiebreak||0)+'</b></span><span>Посевом <b>'+(decided.seed||0)+'</b></span></div>':'')+
    (best.length?'<div class="timeline-skills">'+best.map(([code,value])=>'<span title="'+esc(SKILL_NAMES[code]||code)+'">'+skillArt(code)+esc(value.label)+' <b>'+num(value.score)+'</b></span>').join('')+'</div>':'')+'</article>'
  }).join('')
  const all=(C.bots||[]).slice().sort((a,b)=>(a.code||'').localeCompare(b.code||'',undefined,{numeric:true}))
  const options=sel=>all.map(x=>'<option value="'+esc(x.id)+'"'+(x.id===sel?' selected':'')+'>'+esc(x.label||x.name)+'</option>').join('')
  const champs=h.generations.filter(g=>g.champion).map(g=>g.champion)
  let html='<section class="timeline"><h2>Поколения во времени</h2>'+(timeline||'<p>Поколений ещё нет.</p>')+'</section>'+
   '<section class="lab-card timeline-compare"><h2>'+pcIcon('evo-cross')+'Сравнить ботов</h2><div class="match-form">'+
   '<label>Первый бот<select id="cmpA">'+options(C.cmpA||champs.at(-1)||'genesis-000')+'</select></label>'+
   '<label>Второй бот<select id="cmpB">'+options(C.cmpB||champs.at(-2)||'genesis-000')+'</select></label>'+b('compare','Сравнить','primary')+'</div></section>'
  const c=C.cmp
  if(!c)return html
  const compareCard=x=>'<article class="lab-card timeline-compare-bot">'+b('bot-'+x.id,botIdentity(x),'bot-ident')+botBadges(x)+botMetrics(x)+
   (x.elo?.interval?'<p>Интервал Elo <strong>'+num(x.elo.interval[0])+'–'+num(x.elo.interval[1])+'</strong></p>':'')+
   botTitles(x.titles||[],true)+
   ((x.skills||[]).length?'<div class="timeline-skills">'+x.skills.map(s=>'<span>'+skillArt(s.code)+esc(SKILL_NAMES[s.code]||s.code)+' <b>'+num(s.score)+'</b></span>').join('')+'</div>':'')+'</article>'
  const hh=c.headToHead
  html+='<div class="timeline-bots">'+compareCard(c.a)+compareCard(c.b)+'</div>'
  html+=botSection('flask-conical','Различия в генах · '+c.genes.length+' / 30',c.genes.length?
   '<div class="gene-grid">'+c.genes.map(g=>'<article class="gene-group"><h4>'+esc(geneName(g))+'</h4><dl><div><dt>'+esc(c.a.code||'Первый бот')+'</dt><dd>'+esc(g.a)+'</dd></div><div><dt>'+esc(c.b.code||'Второй бот')+'</dt><dd>'+esc(g.b)+'</dd></div></dl></article>').join('')+'</div>':'<p>Гены совпадают.</p>')
  html+=botSection('local','Личные встречи',hh.games.length?'<div class="match-result"><span>'+esc(c.a.label)+'</span><strong>'+num(hh.points[0],1)+' : '+num(hh.points[1],1)+'</strong><span>'+esc(c.b.label)+'</span></div><div class="row">'+
   hh.games.map((g,i)=>b('game-'+g.id,'Партия '+(i+1)+' · '+esc(g.result),'option')).join('')+'</div>':'<p>Личных встреч пока нет.</p>')
  html+=botSection('lab','Сыграть матч в Sandbox','<div class="match-form"><label>Партий<select id="cmpGames"><option>4</option><option selected>10</option><option>20</option></select></label>'+
   '<label>Узлов<input id="cmpNodes" type="number" min="500" max="50000" step="500" value="5000"></label>'+b('cmpmatch','Запустить матч','primary')+'</div>')
  return html
 }

 // ---------- Alpha League (brief §10.3) ----------


 function leagueScore(job,pair){
  const first=pair.points?.[0],second=pair.points?.[1]
  const measured=Number.isFinite(first)&&Number.isFinite(second)
  const complete=measured&&(job.status==='finished'||(job.gamesPerPair>0&&pair.games?.length>=job.gamesPerPair))
  const draw=complete&&first===second
  const result=point=>complete&&!draw?(point===Math.max(first,second)?'win':'loss'):null
  const bot=(id,point)=>{
   const x=C.bots.find(entry=>entry.id===id)||{id,name:nameOf(id)}
   return b('bot-'+id,botAvatar(x,true)+outcomeSide(nameOf(id),result(point)),'league-score-bot')
  }
  return '<div class="league-score">'+bot(pair.a||job.bots[0],first)+
   '<span class="league-score-result"><strong>'+(measured?num(first,1)+' : '+num(second,1):'—')+'</strong>'+
   (draw?'<span aria-label="Ничья" title="Ничья">'+pcIcon('draw')+'</span>':'')+'</span>'+bot(pair.b,second)+'</div>'
 }
 function leagueHtml(){
  if(C.overview.demo)return demoOnly
  const h=C.hall
  if(!h)return '<p>Загрузка…</p>'
  const alphas=[...new Map(h.alphas.map(a=>[a.bot,a])).values()]
  const field=alphas.length?'<div class="league-roster">'+alphas.map(a=>{
   const bot=C.bots.find(x=>x.id===a.bot)||{id:a.bot,name:a.label}
   const generations=h.alphas.filter(x=>x.bot===a.bot).map(x=>genLink(x.generation)).join('')
   return '<article>'+b('bot-'+a.bot,botAvatar(bot,true)+'<strong>'+esc(a.label)+'</strong>','league-bot')+
    '<div class="league-gens">'+generations+'</div></article>'
  }).join('')+'</div>':''
  const form=alphas.length<2?'<p class="league-ready">Для старта нужны две Альфы <b>'+alphas.length+' / 2</b></p>':
   '<div class="match-form"><label>Претендент<select id="lgBot">'+alphas.map(a=>'<option value="'+esc(a.bot)+'">'+esc(a.label)+'</option>').join('')+'</select></label>'+
   '<label>Партий на соперника<select id="lgGames"><option>4</option><option>10</option><option selected>20</option></select></label>'+
   '<label>Узлов<input id="lgNodes" type="number" min="500" max="50000" step="500" value="5000"></label>'+b('league','Запустить лигу','primary')+'</div>'
  let html='<section class="league-stage"><div class="league-body"><div class="league-heading">'+titleArt('absolute-alpha')+
   '<h2>Alpha League</h2></div>'+field+form+'</div></section>'
  const jobs=C.jobs||[]
  html+='<section class="league-history"><h2>Проведённые лиги</h2>'+(jobs.length?jobs.map(j=>{
   const total=Math.max(1,j.progress?.total||0),done=j.progress?.done||0
   return '<article class="lab-card league-report"><div class="league-report-head"><strong>'+esc(nameOf(j.bots[0]))+'</strong><span>'+esc(j.id)+' · '+esc(st(j.status))+'</span></div>'+
    '<div class="timeline-counts"><span>Партий на соперника <b>'+esc(j.gamesPerPair)+'</b></span><span>Узлов <b>'+esc(j.nodes)+'</b></span></div>'+
    (j.status==='running'?'<progress value="'+done+'" max="'+total+'" aria-label="Ход лиги"></progress>':'')+
    '<div class="league-pairs">'+j.pairs.map(pair=>leagueScore(j,pair)).join('')+'</div></article>'
  }).join(''):'<p>Лиг пока нет.</p>')+'</section>'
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
  html+=powerHtml()
  if(o.running||(last&&last.status!=='finished'))return html
  const select=(id,label,values,current)=>'<label>'+label+' <select id="'+id+'">'+values.map(n=>'<option'+(n===current?' selected':'')+'>'+n+'</option>').join('')+'</select></label>'
  const group=(icon,title,fields)=>'<fieldset class="gen-fieldset"><legend>'+pcIcon(icon)+title+'</legend><div>'+fields+'</div></fieldset>'
  html+='<section class="lab-card next-generation"><h3>Следующее поколение</h3><div class="gen-config">'+
   group('evo-start','Состав',field('ecCount','Поколений подряд',1,20,1)+field('ecSize','Ботов',4,64,d.size)+select('ecLives','Жизней',[3,4],d.lives))+
   group('local','Матчи',field('ecNodes','Узлов',500,100000,d.nodes,500)+select('ecGames','Партий в матче',[2,4,6,8,10],2*d.matchPairs)+
    field('ecTiebreak','Пар тай-брейка',0,5,d.tiebreakPairs)+field('ecPlies','Лимит партии, полуходов',60,600,d.maxPlies,10))+
   group('evo-tactic','Skill Arenas',field('ecTasks','Задач на арену',4,100,d.arenaTasks)+field('ecArenaGames','Партий на арену',2,40,d.arenaGames)+field('ecArenaPlies','Лимит партии арены',20,300,d.arenaPlies,10))+
   group('evo-recovery','Recovery',field('ecRounds','Туров швейцарки',1,9,d.recoveryRounds)+field('ecSwiss','Мест в швейцарке',2,64,d.recoverySwissMax))+
   '</div><div class="generation-submit">'+b('control','Запустить','primary',C.busy?'disabled':'')+'</div></section>'
  return html
 }


 function powerHtml(){
  const p=C.power
  if(Backend.current()!=='local')return ''
  if(!p)return C.powerError?'<p class="error">Статистика устройства недоступна · '+esc(C.powerError)+'</p>':''
  const duration=ms=>{const m=Math.round(ms/60000);return Math.floor(m/60)+' ч '+String(m%60).padStart(2,'0')+' мин'}
  const days=Object.entries(p.stats.days).sort(([a],[b])=>b.localeCompare(a)).slice(0,14)
  const when=t=>new Date(t).toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})
  const counters=[['rapid','Время',v=>duration(v.ms)],['local','Партии',v=>v.game],['puzzle','Задачи',v=>v.task],
   ['evo-start','Матчи',v=>v.match],['evo-tactic','Арены',v=>v.arena],['lab','Sandbox',v=>v.sandbox]]
  return '<section class="lab-card device-power"><div class="generation-header"><span class="generation-mark">'+pcIcon('settings')+'</span>'+
   '<div><h3>Мощность устройства</h3><small>'+esc(p.threads)+' из '+esc(p.cores)+' потоков</small></div></div>'+
   '<div class="device-form"><label>Имя устройства<input id="pwName" maxlength="40" value="'+esc(p.name)+'"></label>'+
   '<label>Потоков<select id="pwThreads">'+Array.from({length:p.cores},(_,i)=>i+1).map(n=>'<option'+(n===p.threads?' selected':'')+'>'+n+'</option>').join('')+'</select></label>'+
   b('power','Сохранить','option')+'</div>'+
   '<label class="device-wake"><input type="checkbox" id="pwWake" data-x="wake"'+(localStorage.getItem('chess.wake')==='1'?' checked':'')+'> Не гасить экран во время расчёта</label></section>'+
   '<section class="lab-card device-power"><div class="generation-header"><span class="generation-mark">'+pcIcon('analysis')+'</span><h3>Статистика устройства</h3></div>'+
   (days.length?'<div class="device-days"><table class="lab-table"><thead><tr><th>Дата</th>'+counters.map(([icon,label])=>'<th><span>'+pcIcon(icon)+esc(label)+'</span></th>').join('')+
    '</tr></thead><tbody>'+days.map(([day,value])=>'<tr><th scope="row">'+esc(day)+'</th>'+counters.map(([, , read])=>'<td>'+esc(read(value))+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>':'<p>Данные появятся после первого расчёта.</p>')+
   (p.stats.breaks.length?'<details class="device-breaks"><summary>Перерывы</summary><ul>'+p.stats.breaks.slice(-10).reverse().map(x=>'<li>'+esc(when(x.from)+' — '+when(x.to)+' · '+duration(new Date(x.to)-new Date(x.from)))+'</li>').join('')+'</ul></details>':'')+
   '</section>'
 }

 function generationBadge(id){
  const index=Number(String(id).match(/^G(\d+)$/)?.[1]||0)
  const tones=['seed','jade','copper','slate']
  const icons=['evo-alpha','evo-start','evo-recovery','network']
  const style=index%tones.length
  return '<span class="generation-badge '+tones[style]+'" aria-label="Поколение '+esc(id)+'">'+pcIcon(icons[style])+'<b>'+esc(id)+'</b></span>'
 }
 function bindLabTabs(strip){
  strip.addEventListener('wheel',event=>{
   if(event.ctrlKey)return
   event.preventDefault()
   const movement=Math.abs(event.deltaX)>Math.abs(event.deltaY)?event.deltaX:event.deltaY
   const scale=event.deltaMode===1?24:event.deltaMode===2?strip.clientWidth:1
   strip.scrollLeft+=movement*scale
  },{passive:false})
 }
 function drawCore(){
  if(ui.current!=='core'||!ui.root)return
  const offsets=Object.fromEntries(['.lab-tabs'].map(k=>[k,ui.root.querySelector(k)?.scrollLeft||0]))
  const previousFocus=document.activeElement
  const action=previousFocus?.closest('.evo-bracket [data-x]')?.dataset.x
  const fromRouteList=!!previousFocus?.closest('.mobile-bracket-routes')
  const tabs=[['live','Evolution Live'],['generations','Поколения'],['bots','Боты'],['skills','Skill Arenas'],['titles','Титулы'],['hall','Hall of Fame'],['tree','Родословная'],['time','Машина времени'],['league','Alpha League'],['control','Управление']]
  const body={live:liveHtml,generations:generationsHtml,bots:botsHtml,skills:skillsHtml,titles:titlesHtml,hall:hallHtml,tree:treeHtml,time:timeHtml,league:leagueHtml,control:controlHtml}[C.tab]()
  ui.root.innerHTML='<div class="screen core"><div class="screen-head"><h1>Evolution Core</h1>'+demoMark(C.overview?.demo)+'<div class="stats">'+(C.gen?generationBadge(C.gen):'')+b('refresh','Обновить','option','title="Загрузить актуальные данные текущего экрана"')+'</div></div>'+
   '<div class="lab-tabs" tabindex="0" aria-label="Вкладки Evolution Core">'+tabs.map(([k,l])=>b('tab-'+k,pcIcon(tabIcons[k])+l,'option'+(C.tab===k?' on':''))).join('')+'</div>'+
   (C.error?'<p class="error" role="alert">'+esc(C.error)+'</p>':'')+(C.message?'<p role="status">'+esc(C.message)+'</p>':'')+(R.insideBracket?'':replayHtml())+body+'</div>'
  bindHall(ui.root.querySelector('.hall-room'))
  bindLabTabs(ui.root.querySelector('.lab-tabs'))
  const stage=ui.root.querySelector('.evo-bracket-frame')
  if(stage){
   stage.addEventListener('keydown',event=>{
    const line=event.target.closest('.evo-routes [data-x]')
    if(!line||(event.key!=='Enter'&&event.key!==' '))return
    event.preventDefault()
    line.dispatchEvent(new MouseEvent('click',{bubbles:true}))
   })
  }
  for(const [selector,offset] of Object.entries(offsets)){const el=ui.root.querySelector(selector);if(el)el.scrollLeft=offset}
  syncReplayPosition()
  keepAwake()
  if(action)[...ui.root.querySelectorAll(fromRouteList?'.mobile-bracket-routes [data-x]':'.evo-bracket [data-x]')].find(el=>el.dataset.x===action)?.focus({preventScroll:true})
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
  leave(){clearTimeout(S.timer);resetReplay()},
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
  const num=(path,v)=>{
   const r=lim[path]
   const bounds=r?' min="'+r.min+'" max="'+r.max+'"':''
   return '<span class="gene-pair">'+(r?'<input type="range" aria-label="Значение гена, ползунок" step="1" value="'+v+'"'+bounds+'>':'')+
    '<input type="number" aria-label="Значение гена" data-gene="'+path+'" value="'+v+'"'+bounds+'></span>'
  }
  return '<div class="lab-card"><h3>Новый бот от '+esc(S.bots.find(x=>x.id===S.editor.parent)?.name)+'</h3><label>Имя <input id="sbName" maxlength="24" value="Мой бот"></label>'+
   '<div class="genes">'+GENES.map(([key,label,parts])=>parts?parts.map((p,i)=>'<label>'+esc(label)+' · '+esc(p)+' '+num(key+'.'+i,g[key][i])+'</label>').join(''):'<label>'+esc(label)+' '+num(key,g[key])+'</label>').join('')+'</div>'+
   '<p><small>Пределы каждого числа — в подсказке поля; сервер их проверит.</small></p><div class="row">'+b('create','Создать','primary')+b('cancel','Отмена')+'</div></div>'
 }
 document.addEventListener('input',event=>{
  if(ui.current!=='sandbox'||!ui.root?.contains(event.target))return
  const pair=event.target.closest('.gene-pair')
  if(!pair)return
  const value=pair.querySelector('[data-gene]'),slider=pair.querySelector('input[type="range"]')
  if(!slider)return
  if(event.target===slider)value.value=slider.value
  else if(value.validity.valid&&value.value!=='')slider.value=value.value
 })
 function jobsHtml(){
  const nameOfBot=id=>{const x=S.bots.find(x=>x.id===id);return x?.label||x?.name||id}
  if(!S.data.jobs.length)return '<p>Заданий ещё не было.</p>'
  return S.data.jobs.map(j=>'<div class="lab-card"><h3>'+esc(j.id)+' · '+({match:'матч',tournament:'турнир',league:'Alpha League'}[j.kind]||j.kind)+' · '+esc(st(j.status))+'</h3><small>'+j.gamesPerPair+' партий на пару · '+j.nodes+' узлов · обучение: '+(j.trainingAllowed?'разрешено для проверки':'выключено')+'</small>'+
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
   '<label class="lab-card sandbox-permission"><input type="checkbox" id="sbTraining" '+(S.data.trainingAllowed?'checked':'')+'> Разрешить использование для обучения</label>'+
   (S.error?'<p class="error" role="alert">'+esc(S.error)+'</p>':'')+(S.message?'<p role="status">'+esc(S.message)+'</p>':'')+replayHtml()+
   '<div class="lab-grid">'+
   '<div class="lab-card"><h3>'+pcIcon('evo-cross')+'Бот против бота</h3><label>Белые сначала <select id="sbA">'+options(mine[0]?.id||S.bots.find(x=>x.kind!=='genesis')?.id)+'</select></label><label>Соперник <select id="sbB">'+options('genesis-000')+'</select></label>'+
    '<label>Партий <input id="sbGames" type="number" min="2" max="20" step="2" value="4"></label><label>Узлов <input id="sbNodes" type="number" min="500" max="50000" step="500" value="5000"></label>'+b('match','Запустить матч','primary')+'</div>'+
   '<div class="lab-card"><h3>'+pcIcon('evo-alpha')+'Турнир (каждый с каждым)</h3><p><small>2–8 ботов</small></p><div class="pick">'+S.bots.slice(0,60).map(x=>'<label><input type="checkbox" class="sb-pick" value="'+esc(x.id)+'"> '+esc(x.label||x.name)+'</label>').join('<br>')+'</div>'+
    '<label>Партий на пару <select id="sbTourGames"><option>2</option><option>4</option></select></label><label>Узлов <input id="sbTourNodes" type="number" min="500" max="50000" step="500" value="3000"></label>'+b('tour','Запустить турнир','primary')+'</div>'+
   '<div class="lab-card"><h3>'+pcIcon('flask-conical')+'Bot Laboratory</h3><p>Новый экспериментальный бот: копия любого бота с вашими генами.</p><label>Основа <select id="sbParent">'+options('genesis-000')+'</select></label>'+b('edit','Настроить гены')+
    '<h3>'+pcIcon('play')+'Сыграть самому</h3><label>Соперник <select id="sbPlay">'+options(mine[0]?.id||'genesis-000')+'</select></label>'+b('play','Играть','primary')+'</div>'+
   '</div>'+(S.editor?editorHtml():'')+
   (mine.length?'<h2>Мои боты</h2><div class="lab-grid">'+mine.map(x=>'<div class="lab-card"><h3>'+(x.code?'<small>'+esc(x.code)+'</small> ':'')+esc(x.name)+'</h3><small>от '+esc(S.bots.find(p=>p.id===x.parent)?.name||x.parent)+'</small><p>'+x.mutations.map(esc).join('<br>')+'</p>'+b('play-'+x.id,'Играть')+'</div>').join('')+'</div>':'')+
   '<section class="sandbox-jobs"><h2>Задания</h2>'+jobsHtml()+'</section></div>'
  syncReplayPosition()
 }
})()
