ChessCore.start(()=>{
const $=s=>document.querySelector(s), Chess=ChessCore.Chess, dialog=$('dialog')
const read=(k,d)=>{try{return JSON.parse(localStorage.getItem('vix.'+k))??d}catch{return d}}
function save(k,v){try{localStorage.setItem('vix.'+k,JSON.stringify(v))}catch{$('#warning').textContent='Не удалось сохранить данные в браузере.'}}
const prefs=read('prefs',{coords:true,hints:true,theme:0}), archive=read('archive',[])
let game=read('game',null), board=new Chess(), cursor=game?.moves.length||0, flipped=game?.human==='b', selected='',drag,botTimer
let mode='bot',side='w',time=15,customMinutes=20,draggedMove=false
const names={w:'Белые',b:'Чёрные'}, other=c=>c==='w'?'b':'w'
const btn=(a,label,cls='',attr='')=>'<button data-a="'+a+'" class="'+cls+'" '+attr+'>'+label+'</button>'
const opt=(a,label,on,title='')=>btn(a,label,'option'+(on?' on':''),'aria-pressed="'+on+'" title="'+title+'"')
const avatar=bot=>'<span class="avatar '+(bot?'bot':'')+'">'+icon(bot?'bot':'user')+'</span>'
prefs.speed??=180;prefs.sound??=true;prefs.botPause??=true;prefs.adaptive??=true
// Bot levels (API 1-5). Games saved before levels 1-2 existed used 1-3 for today's 3-5.
const levels=['Новичок','Любитель','Опытный','Сильный','Максимум'],levelName=l=>levels[(l||1)-1]||levels[0]
for(const g of [game,...archive])if(g&&g.mode==='bot'&&!g.scale){g.level=Math.min(5,(g.level||1)+2);g.scale=2}
let level=Math.min(5,Math.max(1,prefs.level||2))
$('#brand').innerHTML=piece('n','w')+'<span>Chess</span>'
for(const event of ['pointerdown','keydown'])document.addEventListener(event,()=>{if(prefs.sound)Effects.unlock()},{passive:true})
document.querySelectorAll('nav button').forEach(b=>b.insertAdjacentHTML('afterbegin',icon(b.dataset.a)))
$('aside').insertAdjacentHTML('beforeend','<p id="warning" role="status"></p>')
$('#panel').insertAdjacentHTML('afterend','<section id="analysis"></section>')
$('#tools').innerHTML=btn('flip',icon('flip')+'Развернуть')+btn('io',icon('file')+'PGN / FEN')+btn('settings',icon('gear')+'Настройки')
function modal(title,body){$('article').innerHTML='<h2>'+title+'</h2>'+body;if(!dialog.open)dialog.showModal()}
function rebuild(){board=new Chess(game?.start);for(const m of game?.moves.slice(0,cursor)||[])board.move(m);selected=''}
function live(){return game&&!game.result&&cursor===game.moves.length}
function isBot(c){return (game?.mode||mode)==='bot'&&c!==(game?.human||(side==='b'?'b':'w'))}
function player(c){
 const bot=isBot(c), label=bot?(game?.labBot?escapeText(game.labBot.name):'Chess Engine'):(game?.mode||mode)==='bot'?escapeText(me.name):names[c]
 return avatar(bot)+'<div><strong>'+label+'</strong><small>'+ (bot?(game?.labBot?'Бот лаборатории · гены':'Свой движок · '+levelName(game.level)):names[c]+' фигуры')+'</small></div><span class="timer" id="clock'+c+'"></span>'
}
function draw(){
 const last=board.history({verbose:true}).at(-1), legal=selected&&prefs.hints?board.moves({square:selected,verbose:true}):[]
 let html=''
 for(let i=0;i<64;i++){
  const n=flipped?63-i:i,f=n%8,r=8-Math.floor(n/8),s='abcdefgh'[f]+r,p=board.get(s)
  const cls=['sq',(f+r)%2?'d':'',last&&[last.from,last.to].includes(s)?'last':'',selected===s?'sel':'',legal.some(m=>m.to===s)?'hint':'',p?.type==='k'&&p.color===board.turn()&&board.inCheck()?'check':''].join(' ')
  html+='<button class="'+cls+'" data-s="'+s+'" aria-label="'+s+(p?' '+names[p.color]+' '+({p:'пешка',n:'конь',b:'слон',r:'ладья',q:'ферзь',k:'король'})[p.type]:'')+'">'+(p?piece(p.type,p.color):'')+(prefs.coords&&i%8===0?'<i>'+r+'</i>':'')+(prefs.coords&&i>=56?'<u>'+s[0]+'</u>':'')+'</button>'
 }
 $('#board').innerHTML=html
}
function setup(){
 const choices=(label,values)=>'<h3>'+label+'</h3><div class="row">'+values.map(n=>opt('time-'+n,n+' мин',time===n)).join('')+'</div>'
 return '<h2>Новая партия</h2><div class="row">'+opt('mode-bot',icon('bot')+'С ботом',mode==='bot')+opt('mode-local',icon('people')+'Вдвоём',mode==='local')+'</div>'+
 (mode==='bot'&&labBot?'<div class="info">'+avatar(true)+'<div><b>'+escapeText(labBot.name)+'</b><small>Бот лаборатории (Evolution Core / Sandbox)</small></div></div>'+btn('unbot','Выбрать обычный уровень','option'):mode==='bot'?'<div class="info">'+avatar(true)+'<div><b>Chess Engine</b><small>Rust · наш движок</small></div></div><h3>Уровень бота</h3>'+[[0,2],[2,5]].map(([a,b])=>'<div class="row">'+levels.slice(a,b).map((t,i)=>opt('level-'+(a+i+1),t,level===a+i+1)).join('')+'</div>').join('')+'<div class="row">'+opt('adaptive','Подстраиваться под мои результаты',!!prefs.adaptive,'После победы уровень растёт, после поражения — снижается')+'</div>':'<p>Играйте по очереди на одном устройстве.</p>')+
 '<p>У каждого игрока свой запас времени. Секунды после хода не добавляются.</p>'+
 choices('Пуля',[1,2])+choices('Блиц',[3,5])+choices('Рапид',[10,15,30])+
 '<div class="row extra">'+opt('time-0','Без времени',time===0)+opt('custom','Своё время',time===-1)+'</div>'+
 (time===-1?'<label>Минут на игрока<input id="minutes" type="number" min="1" max="720" step="1" value="'+customMinutes+'"></label>':'')+
 '<h3>'+(mode==='bot'?'Ваш цвет':'Сторона доски')+'</h3><div class="row colors">'+opt('side-w',piece('k','w'),side==='w','Белые')+opt('side-r','<span class="split"></span>',side==='r','Случайно')+opt('side-b',piece('k','b'),side==='b','Чёрные')+'</div><p id="setupError" role="alert"></p>'+btn('start','Начать партию '+icon('arrow'),'primary')
}
let screen='menu',showResult=false
$('#brand').dataset.a='home'
$('#brand').tabIndex=0
$('#brand').setAttribute('role','button')
$('#brand').onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();$('#brand').click()}}
const escapeText=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const me=read('player',{name:'Игрок',country:'',avatar:'n',created:new Date().toLocaleDateString('ru')})
save('player',me)
const face=()=>'<span class="face">'+piece(me.avatar,'w')+'</span>'
function records(limit=archive.length){
 return archive.slice(0,limit).map((g,i)=>btn('record-'+i,'<span>'+icon(g.mode==='bot'?'bot':'people')+'</span><span><strong>'+escapeText(g.imported?'Импорт':g.mode==='bot'?'С ботом':'Локальная партия')+'</strong><small>'+escapeText(g.date)+' · '+escapeText(PlayerStats.duration(g))+'</small></span><b>'+escapeText(g.score)+'</b>','choice record')).join('')||'<p>Сыграй первую партию, и её можно будет открыть здесь для разбора.</p>'
}
function menu(){
 const choice=(a,k,title,detail)=>btn(a,icon(k)+'<span><strong>'+title+'</strong><small>'+detail+'</small></span>'+icon('arrow'),'choice')
 return '<div class="welcome">'+btn('profile',face()+'<span>'+escapeText(me.name)+'<small>Личный профиль</small></span>')+btn('archive',archive.length+' '+(archive.length===1?'партия':'в истории'))+'</div>'+
 (game&&!game.result?choice('resume','clock','Продолжить партию',game.mode==='bot'?'Против Chess Engine':'На одном устройстве'):'')+
 '<div class="hero"><div><small>CHESS</small><h1>Начать партию</h1>'+btn('choose-bot','Играть с ботом '+icon('arrow'),'primary')+'</div>'+piece('n','w')+'</div>'+
 '<div class="choices">'+choice('online','online','Играть по сети','Подбор соперника · позже')+
 choice('friends','friends','Играть с другом','Приглашение · позже')+
 choice('choose-local','local','Играть локально','Вдвоём за одной доской')+
 choice('io','position','Из позиции','Открыть FEN или PGN')+'</div>'+
 '<section class="recent"><div><h2>Последние партии</h2>'+btn('archive','Вся история '+icon('arrow'))+'</div>'+records(4)+'</section>'
}
function ribbon(){
 const first=new Chess(game.start),offset=first.turn()==='b'?1:0
 const moves=game.moves.map((m,i)=>{
  const n=i+offset,number=first.moveNumber()+Math.floor(n/2)
  const prefix=n%2===0?number+'. ':i===0?number+'… ':''
  return btn('go-'+(i+1),prefix+m,cursor===i+1?'current':'',cursor===i+1?'aria-current="step"':'')
 }).join('')
 const arrow=(n,label,title,disabled)=>btn('go-'+Math.max(0,n),label,'step','aria-label="'+title+'" '+(disabled?'disabled':''))
 const end=game.moves.length
 $('#ribbon').innerHTML=arrow(cursor-1,'‹','Предыдущий ход',!cursor)+
 '<div class="track" aria-label="Ходы партии">'+btn('go-0','Старт',cursor===0?'current':'')+(moves||'<small>Здесь появятся ходы</small>')+(game.score?'<b>'+game.score+'</b>':'')+'</div>'+
 arrow(cursor+1,'›','Следующий ход',cursor===end)+arrow(end,'»','К последнему ходу',cursor===end)
 const track=$('.track'),current=$('.track .current')
 track.scrollLeft=cursor===end?track.scrollWidth:current.offsetLeft-(track.clientWidth-current.offsetWidth)/2
 track.onwheel=e=>{
  if(Math.abs(e.deltaY)<=Math.abs(e.deltaX))return
  const before=track.scrollLeft
  track.scrollLeft+=e.deltaY
  if(track.scrollLeft!==before)e.preventDefault()
 }
}
function match(){
 const reviewing=cursor!==game.moves.length,mate=board.isCheckmate()
 const status=reviewing?'Просмотр позиции':game.result?(mate?'Мат! ':'')+game.result.replace(/ · мат$/,''):
 (board.inCheck()?'Шах! ':'')+(isBot(board.turn())?(botError?'Ход бота':'Бот думает…'):'Ход '+(board.turn()==='w'?'белых':'чёрных'))
 const winner=game.score==='1-0'?'Белые победили':'Чёрные победили'
 $('#celebration').innerHTML=game.result&&showResult&&!reviewing?
 '<div class="result">'+piece('k',game.score==='1-0'?'w':'b')+'<strong>'+(mate?'Мат!':'Партия окончена')+'</strong><span>'+(mate?winner:game.result)+' · '+game.score+'</span>'+(game.levelNote?'<small>'+game.levelNote+'</small>':'')+btn('review','Разобрать партию')+btn('dismiss','Посмотреть позицию')+'</div>':''
 return '<div class="status" role="status">'+status+'</div><div class="actions">'+
 (reviewing?btn('go-'+game.moves.length,'К последнему ходу','option'):game.result?btn('result',game.score,'option'):btn('draw','Ничья','option')+btn('resign','Сдаться','option'))+
 btn('new','Новая партия','option')+btn('home','Меню','option')+'</div>'
}
// Screens from screens.js (trainer, learning, Evolution Core, Sandbox): shown once per visit.
const navOf={puzzles:'puzzles',learn:'learn',core:'core',sandbox:'lab'}
let shownScreen=null
const screenContext={piece,icon,go:(name,opts)=>{screen=name;shownScreen=name;Screens.show(name,$('#lobby'),screenContext,opts);render()},
 playBot:bot=>{dialog.close();mode='bot';labBot=bot;screen='setup';shownScreen=null;Screens.leave();render()}}
let labBot=null
function render(){
 document.querySelector('.profile').innerHTML=face()+escapeText(me.name)
 document.querySelectorAll('nav button').forEach(b=>b.classList.toggle('current',b.dataset.a===(screen==='menu'?'home':navOf[screen]||'playmenu')))
 document.body.classList.toggle('noMotion',!prefs.speed)
 const playing=screen==='play'&&!!game
 if(playing&&shownScreen){shownScreen=null;Screens.leave()}
 $('#lobby').hidden=playing
 $('main').hidden=!playing
 if(!playing){
  if(Screens.has(screen)){
   if(shownScreen!==screen){shownScreen=screen;Screens.show(screen,$('#lobby'),screenContext)}
   schedule()
   return
  }
  if(shownScreen){shownScreen=null;Screens.leave()}
  $('#lobby').innerHTML=screen==='setup'?'<div class="config">'+btn('home','‹  В меню')+setup()+'</div>':menu()
  schedule()
  return
 }
 $('#top').innerHTML=player(flipped?'w':'b');$('#bottom').innerHTML=player(flipped?'b':'w')
 $('#lobby').replaceChildren()
 $('#panel').innerHTML=match()+(botError&&!game.result?'<p class="error">'+botError+'</p>'+btn('retryBot','Повторить','option'):'')
 analysisPanel(); ribbon();draw();clocks();schedule()
}
function clocks(){
 if(screen!=='play'||!game)return
 for(const c of ['w','b']){
  const el=$('#clock'+c),active=game&&!game.result&&game.turn===c
  let ms=game[c]-(active&&game.since?Date.now()-game.since:0)
  let s=Math.max(0,Math.ceil(ms/1000))
  el.textContent=game.initial?String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0'):'∞'
  el.classList.toggle('active',!!active)
 }
}
function adapt(score){
 if(game.mode!=='bot'||game.imported||game.labBot||!prefs.adaptive||score==='1/2-1/2')return
 const won=(score==='1-0')===(game.human==='w'),next=Math.min(5,Math.max(1,(game.level||1)+(won?1:-1)))
 if(next===game.level)return
 level=prefs.level=next;save('prefs',prefs)
 game.levelNote='Следующая партия: уровень «'+levelName(next)+'»'
}
function finish(label,score){
 if(prefs.sound)Effects.sound('end')
 adapt(score)
 showResult=true;screen='play';cursor=game.moves.length;rebuild()
 game.result=label;game.score=score;game.since=0;game.date=new Date().toLocaleDateString('ru')
 game.id=crypto.randomUUID();game.finishedAt=Date.now()
 archive.unshift(structuredClone(game));save('archive',archive);save('game',game);selected='';dialog.close();render()
}
function tick(){
 if(!game||game.result||!game.initial||!game.since)return true
 const c=game.turn
 if(Date.now()-game.since<game[c])return true
 game[c]=0
 const end=full()
 
 const bare=end.board().flat().filter(p=>p?.color===other(c)).length===1
 if(bare||end.isInsufficientMaterial())finish('Ничья по времени','1/2-1/2')
 else win(other(c),'время')
 return false
}
setInterval(()=>{tick();clocks()},200)
function win(c,why){finish(names[c]+' победили · '+why,c==='w'?'1-0':'0-1')}
function adjudicate(){
 if(board.isCheckmate())win(other(board.turn()),'мат')
 else if(board.isDraw())finish('Ничья · '+(board.isStalemate()?'пат':board.isThreefoldRepetition()?'повторение':board.isInsufficientMaterial()?'материал':'50 ходов'),'1/2-1/2')
 else{save('game',game);render()}
}
function begin(source){
 botError=''
 cancelAnalysis();reviewOpen=false;original=null;save('original',null)
 screen='play';showResult=false
 const human=side==='r'?(Math.random()<.5?'w':'b'):side,initial=source?0:(time===-1?customMinutes:time)*60000
 const moves=source?.history()||[],start=source?.history({verbose:true})[0]?.before||source?.fen()||ChessCore.DEFAULT_POSITION
 game={level,scale:2,labBot:!source&&mode==='bot'&&labBot?{...labBot}:null,imported:!!source,mode:source?'local':mode,human:source?'w':human,start,moves,initial,w:initial,b:initial,inc:0,since:0,turn:source?.turn()||'w'}
 cursor=moves.length;flipped=game.human==='b';rebuild();adjudicate()
}
function move(m){
 if(!live()||!tick())return
 if(game.imported){cancelAnalysis();delete game.report;reviewOpen=false}
 const c=board.turn(),now=Date.now(),played=board.move(m)
 if(game.initial){game[c]+=game.inc-(game.since?now-game.since:0);game.since=now}
 game.moves.push(played.san);game.turn=board.turn();cursor++;selected='';adjudicate()
 if(screen==='play'){Effects.animate(played,prefs.speed,draggedMove);if(prefs.sound&&!game.result)Effects.sound(board.inCheck()?'check':played.captured?'capture':'move')}
}
let botJob=null,analysisJob=null,partial=null,analysisError='',reviewOpen=false,original=read('original',null)
let botError=''
async function ready(){
 if(location.protocol==='file:')return false
 try{return (await Backend.request('/api/ready',{signal:AbortSignal.timeout(15000)})).ok}catch{return false}
}
// The bot answers in milliseconds; a short human-like pause reads better (can be turned off).
function thinkTime(){
 if(!prefs.botPause)return 0
 const ms=game.moves.length<6?300+Math.random()*500:600+Math.random()*1400
 const left=game.initial?game[game.turn]:Infinity
 return Math.min(ms,left/40)
}
function pause(ms,signal){
 return new Promise(done=>{
  if(ms<=0||signal.aborted)return done()
  const t=setTimeout(done,ms)
  signal.addEventListener('abort',()=>{clearTimeout(t);done()},{once:true})
 })
}
async function schedule(){
 if(botJob&&botJob.game===game&&!game.result&&botJob.ply===game.moves.length)return
 botJob?.controller.abort();botJob=null
 if(!game||game.result||!isBot(game.turn)||botError)return
 const job=botJob={game,ply:game.moves.length,controller:new AbortController()}
 const timer=setTimeout(()=>job.controller.abort(),12000),started=performance.now()
 try{
  const moves=full().history({verbose:true}).map(m=>m.from+m.to+(m.promotion||''))
  const response=await Backend.request('/api/move',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({start:game.start||ChessCore.DEFAULT_POSITION,moves,...(game.labBot?{bot:game.labBot.id}:{level:game.level||1})}),signal:job.controller.signal})
  if(!response.ok)throw Error('engine')
  const data=await response.json()
  clearTimeout(timer)
  await pause(thinkTime()-(performance.now()-started),job.controller.signal)
  if(botJob!==job||game.result)return
  const reviewing=cursor<game.moves.length?cursor:null
  cursor=game.moves.length;rebuild()
  const legal=board.moves({verbose:true}).find(m=>m.from+m.to+(m.promotion||'')===data.move)
  if(!legal)throw Error('illegal')
  move(legal)
  if(reviewing!==null&&!game.result){cursor=reviewing;rebuild();render()}
 }catch{
  if(botJob!==job)return
  botError='Нет ответа от движка Chess. Повтори ход.'
  botJob=null;render()
 }finally{clearTimeout(timer)}
}
function cancelAnalysis(){
 analysisJob?.abort();analysisJob=null;partial=null;analysisError=''
}
function scoreText(p){
 if(p.terminal)return p.terminal
 if(p.mate!==null)return (p.mate>0?'Белые':'Чёрные')+' ставят мат в '+Math.abs(p.mate)
 return (p.cp>0?'+':'')+(p.cp/100).toFixed(2)
}
function analysisPanel(){
 const box=$('#analysis')
 $('main').classList.toggle('analysing',reviewOpen)
 box.replaceChildren()
 if(original)box.innerHTML=btn('restore','Вернуться к разбору','option')
 if(!game.result&&!game.imported)return
 if(!reviewOpen){box.innerHTML+=btn('review','Разбор партии','primary');return}
 const report=partial||game.report
 let html='<h2>Разбор партии</h2>'
 if(analysisJob)html+='<p>Анализ позиций · '+(partial?.rows.length||0)+' / '+(game.moves.length+1)+'</p>'+btn('cancel','Остановить','option')
 else if(!report)html+=(Backend.current()==='local'?'<p>Разбор выполнит наш движок прямо в этом браузере (без сервера он слабее Stockfish). Партия никуда не отправляется.</p>':'<p>Разбор выполнит Stockfish на сервере Chess. Ходы партии отправляются только на этот сервер.</p>')+btn('analyse','Начать разбор','primary')
 if(report){
  const rows=report.rows,p=rows[cursor],prev=rows[cursor-1]
  html+='<small>'+report.version+' · '+report.nodes+' узлов на позицию · оценка за белых</small>'
  html+='<div class="plot" aria-label="Оценка по ходам">'+rows.map((r,i)=>{
   const v=r.mate!==null?Math.sign(r.mate):Math.tanh(r.cp/450)
   return btn('go-'+i,'<i style="height:'+Math.max(2,Math.abs(v)*49)+'%;'+(v>=0?'bottom':'top')+':50%"></i>',(i===cursor?'here ':'')+(v<0?'negative':''),'title="'+(i?game.moves[i-1]:'Старт')+' · '+scoreText(r)+'"')
  }).join('')+'</div>'
  if(p){
   html+='<h3>'+scoreText(p)+(p.depth?' · глубина '+p.depth:'')+'</h3>'
   if(p.wdl)html+='<small>Белые / ничья / чёрные · '+p.wdl.map(n=>(n/10).toFixed(1)+'%').join(' / ')+'</small>'
   if(cursor&&prev?.lines.length)html+='<p><b>'+game.moves[cursor-1]+'</b> '+(p.verdict||'')+'<br>До хода движок предлагал '+prev.lines[0].san+'</p>'
   if(p.lines.length)html+='<h3>Продолжения</h3>'+p.lines.map(l=>'<p><b>'+scoreText(l)+'</b> '+l.san+'</p>').join('')
   if(cursor&&!original)html+=btn('retry','Переиграть с предыдущего хода','option')
  }
  const errors=rows.map((r,i)=>r.verdict&&/^(Зевок|Ошибка|Неточность)/.test(r.verdict)?btn('go-'+i,i+'. '+game.moves[i-1]+' · '+r.verdict,'entry'):'').join('')
  if(errors)html+='<h3>Где потеряна оценка</h3>'+errors
  html+='<p><small>Потеря указана в процентных пунктах ожидаемого результата. Пороги Chess — 5, 12 и 25 п. п. Оценка зависит от глубины поиска.</small></p>'
 }
 box.innerHTML+=html+btn('hideReview','Свернуть разбор','option')
 if(analysisError){const error=document.createElement('p');error.className='error';error.textContent=analysisError;box.append(error)}
 const plot=box.querySelector('.plot'),here=plot?.querySelector('.here')
 if(here)plot.scrollLeft=here.offsetLeft-plot.clientWidth/2
}
async function analyse(){
 cancelAnalysis()
 const job=analysisJob=new AbortController(),target=game
 analysisPanel()
 try{
  const report=await Analysis.analyse(target.start,target.moves.slice(),job.signal,r=>{
   if(job===analysisJob){partial=r;analysisPanel()}
  })
  if(job===analysisJob&&target===game){
   game.report=report;save('game',game)
   const record=archive.find(g=>g.id&&g.id===game.id)
   if(record){record.report=report;save('archive',archive)}
  }
 }catch(e){if(job===analysisJob)analysisError='Разбор не завершён. '+e.message}
 finally{if(job===analysisJob){analysisJob=null;partial=null;analysisPanel()}}
}
function square(s){
 if(!game||screen!=='play')return
 if(!live()||isBot(board.turn()))return
 const choices=selected?board.moves({square:selected,verbose:true}).filter(m=>m.to===s):[]
 if(choices.length>1){modal('Превращение пешки','<div class="row colors">'+choices.map(m=>btn('promote-'+m.promotion,piece(m.promotion,m.color),'option')).join('')+'</div>');dialog.dataset.to=s;return}
 if(choices.length)return move(choices[0])
 selected=selected!==s&&board.get(s)?.color===board.turn()?s:'';draw()
}
const surface=$('#board')
surface.onpointerdown=e=>{
 const s=e.target.closest('[data-s]')?.dataset.s
 if(!s||e.button!==0)return
 drag={s,x:e.clientX,y:e.clientY,id:e.pointerId};surface.setPointerCapture(e.pointerId)
}
surface.onpointermove=e=>{
 if(!drag||drag.id!==e.pointerId)return
 const p=board.get(drag.s)
 if(!live()||isBot(board.turn())||p?.color!==board.turn()||Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<6&&!drag.el)return
 if(!drag.el){drag.source=surface.querySelector('[data-s="'+drag.s+'"] svg');if(drag.source)drag.source.style.opacity='.16';drag.el=document.createElement('div');drag.el.className='ghost';drag.el.innerHTML=piece(p.type,p.color);document.body.append(drag.el)}
 const size=surface.clientWidth/8+'px';Object.assign(drag.el.style,{left:e.clientX+'px',top:e.clientY+'px',width:size,height:size})
}
surface.onpointercancel=()=>{drag?.el?.remove();if(drag?.source)drag.source.style.opacity='';drag=null}
surface.onpointerup=e=>{
 if(!drag)return
 const {s,el}=drag;surface.onpointercancel()
 const dest=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-s]')?.dataset.s
 if(!dest)return
 if(el&&dest!==s){selected='';square(s);if(selected===s){draggedMove=true;try{square(dest)}finally{draggedMove=false}}}else square(dest)
}
surface.onlostpointercapture=surface.onpointercancel
surface.onclick=e=>{if(e.detail===0&&e.target.dataset.s)square(e.target.dataset.s)}
function full(){
 const b=new Chess(game?.start)
 for(const m of game?.moves||[])b.move(m)
 b.setHeader('Result',game?.score||'*')
 return b
}
const themes=[['#e7e9d9','#76968a'],['#f1daba','#ad7957'],['#e0e8f0','#718ba8']]
function theme(){['--light','--dark'].forEach((k,i)=>document.documentElement.style.setProperty(k,themes[prefs.theme][i]))}
function profile(){
 const p=PlayerStats.summarize(archive)
 const byColor=c=>{
  const games=archive.filter(g=>!g.imported&&g.mode==='bot'&&g.human===c)
  return games.length?Math.round(100*games.filter(g=>PlayerStats.outcome(g)==='win').length/games.length)+'%':'—'
 }
 modal('Мой профиль','<div class="welcome">'+face()+'<div><b>'+escapeText(me.name)+'</b><small>'+escapeText(me.country||'Страна не указана')+' · локальный профиль с '+escapeText(me.created)+'</small></div>'+btn('edit','Изменить')+'</div>'+
 '<h3>Партии с людьми · Elo</h3><div class="ratings">'+['Пуля','Блиц','Рапид'].map(t=>'<span>'+t+'<b>—</b></span>').join('')+'</div>'+
 '<p>Рейтинг и график появятся после первых рейтинговых партий по сети. Локальные игры на Elo не влияют.</p>'+
 '<h3>Против ботов · '+p.bot+'</h3><div class="ratings"><span>Победы<b>'+p.win+'</b></span><span>Ничьи<b>'+p.draw+'</b></span><span>Поражения<b>'+p.loss+'</b></span></div>'+
 '<p>Рейтинг против ботов пока не рассчитан.</p>'+
 '<label><input type="checkbox" id="privateColors" '+(prefs.privateColors?'checked':'')+'> Показывать мне победы по цвету</label>'+
 (prefs.privateColors?'<p>Белыми — '+byColor('w')+' · чёрными — '+byColor('b')+'<br><small>Только в твоём профиле</small></p>':'')+
 '<h3>Всего в истории · '+p.total+'</h3><p>Локальные — '+p.local+' · импортированные — '+p.imported+'</p>'+btn('archive','Вся история партий','primary'))
}
function editProfile(){
 modal('Изменить профиль','<label>Никнейм<input id="nickname" maxlength="28" value="'+escapeText(me.name)+'"></label><label>Страна<input id="country" maxlength="48" value="'+escapeText(me.country)+'"></label><label>Аватар<select id="avatar">'+Object.entries({n:'Конь',q:'Ферзь',k:'Король',r:'Ладья',b:'Слон',p:'Пешка'}).map(([k,v])=>'<option value="'+k+'" '+(me.avatar===k?'selected':'')+'>'+v+'</option>').join('')+'</select></label>'+btn('saveProfile','Сохранить','primary'))
}
function settings(){
 const select=(key,label,options)=>'<label>'+label+'<select id="'+key+'">'+options.map(([v,t])=>'<option value="'+v+'" '+(Number(prefs[key])===v?'selected':'')+'>'+t+'</option>').join('')+'</select></label>'
 modal('Настройки',select('theme','Цвет доски',[[0,'Шалфей'],[1,'Орех'],[2,'Сланец']])+select('speed','Перемещение фигур',[[0,'Без анимации'],[100,'Быстро'],[180,'Обычно'],[320,'Медленно']])+
 [['coords','Координаты'],['hints','Возможные ходы'],['sound','Звуки ходов и результата'],['botPause','Бот делает паузу, будто думает']].map(([k,t])=>'<div><label><input type="checkbox" id="'+k+'" '+(prefs[k]?'checked':'')+'> '+t+'</label></div>').join(''))
}
function historyDialog(){modal('История партий',records())}
function replaceGame(fn){
 if(game&&!game.result&&game.moves.length&&!confirm('Заменить текущую партию? Несохранённые ходы будут потеряны.'))return
 dialog.close();fn()
}
document.addEventListener('click',async e=>{
 const a=e.target.closest('[data-a]')?.dataset.a
 if(!a)return
 const [key,v]=a.split('-')
 if(key!=='menu'){document.querySelector('header').classList.remove('open');$('#hamburger').setAttribute('aria-expanded','false')}
 switch(key){
 case 'menu':{
  const open=document.querySelector('header').classList.toggle('open')
  $('#hamburger').setAttribute('aria-expanded',String(open));return
 }
 case 'home':screen='menu';break
 case 'playmenu':screen='menu';break
 case 'friends':return modal('Игра с другом','<p>Сетевые приглашения появятся позже. Можно будет выбрать друга, отправить ссылку или поделиться кодом.</p>'+btn('local','Сыграть на одном устройстве','primary'))
 case 'learn':dialog.close();screen='learn';break
 case 'puzzles':dialog.close();screen='puzzles';break
 case 'analysis':dialog.close();if(game&&(game.result||game.imported)){screen='play';showResult=false;reviewOpen=true;break}return modal('Анализ','<p>Открой завершённую партию или загрузи запись для разбора.</p>'+btn('archive','Из истории','option')+btn('io','PGN / FEN','option'))
 case 'edit':return editProfile()
 case 'saveProfile':me.name=$('#nickname').value.trim()||'Игрок';me.country=$('#country').value.trim();me.avatar=$('#avatar').value;save('player',me);render();return profile()
 case 'custom':time=-1;break
 case 'unbot':labBot=null;break
 case 'retryBot':botError='';break
 case 'resume':screen='play';cursor=game.moves.length;reviewOpen=!!game.result;showResult=false;rebuild();break
 case 'level':level=prefs.level=+v;save('prefs',prefs);break
 case 'adaptive':prefs.adaptive=!prefs.adaptive;save('prefs',prefs);break
 case 'review':showResult=false;reviewOpen=true;render();$('#analysis').scrollIntoView({block:'nearest'});return
 case 'hideReview':cancelAnalysis();reviewOpen=false;break
 case 'analyse':return analyse()
 case 'cancel':cancelAnalysis();break
 case 'retry':{
  if(!cursor||original)return
  const saved={game,cursor,flipped},b=new Chess(game.start)
  for(const m of game.moves.slice(0,cursor-1))b.move(m)
  begin(new Chess(b.fen()))
  original=saved;save('original',original);flipped=saved.flipped;render();return
 }
 case 'restore':
  if(!original)return
  cancelAnalysis();game=original.game;cursor=original.cursor;flipped=original.flipped
  original=null;save('original',null);save('game',game);reviewOpen=true;showResult=false;rebuild();break
 case 'choose':mode=v;screen='setup';break
 case 'online':return modal('Игра онлайн','<p>Для игры по сети нужен сервер. Пока можно сыграть с человеком на одном устройстве.</p>'+btn('local','Играть локально','primary'))
 case 'local':dialog.close();mode='local';screen='setup';break
 case 'dismiss':showResult=false;break
 case 'result':showResult=true;break
 case 'mode':mode=v;break
 case 'side':side=v;break
 case 'time':time=+v;break
 case 'start':{
  if(time===-1){const input=$('#minutes');if(!input.value||!input.reportValidity())return;customMinutes=Number(input.value)}
  const button=e.target.closest('button');button.disabled=true
  const available=mode!=='bot'||await ready()
  if(!button.isConnected||screen!=='setup')return
  button.disabled=false
  if(!available){$('#setupError').textContent='Для игры с ботом открой Chess через приватный сервер с Rust. Локальная игра доступна без сервера.';return}
  return replaceGame(()=>begin())
 }
 case 'flip':flipped=!flipped;break
 case 'go':showResult=false;cursor=+v;rebuild();break
 case 'new':screen='setup';mode=game.mode;break
 case 'promote':dialog.close();return move({from:selected,to:dialog.dataset.to,promotion:v})
 case 'resign':if(confirm('Сдаться и завершить партию?')&&tick())win(other(game.mode==='bot'?game.human:game.turn),'сдача');return
 case 'draw':if(confirm('Завершить партию вничью по соглашению?')&&tick())finish('Ничья по соглашению','1/2-1/2');return
 case 'core':dialog.close();screen='core';break
 case 'lab':dialog.close();screen='sandbox';break
 case 'profile':return profile()
 case 'archive':return historyDialog()
 case 'record':return replaceGame(()=>{
  cancelAnalysis();original=null;save('original',null)
  const record=archive[Number(v)]
  if(!record.id){record.id=crypto.randomUUID();save('archive',archive)}
  game=structuredClone(record);cursor=game.moves.length;flipped=game.human==='b'
  screen='play';showResult=false;reviewOpen=false;save('game',game);rebuild();render()
 })
 case 'settings':return settings()
 case 'io':modal('PGN / FEN','<p>PGN содержит всю партию, FEN — позицию на доске. Для импорта вставьте текст в поле. Откроется локальная партия без часов.</p><div class="row">'+btn('pgn','Показать PGN','option')+btn('fen','Показать FEN','option')+'</div><textarea aria-label="Данные партии" spellcheck="false"></textarea><div class="row">'+btn('copy','Копировать','option')+btn('download','Скачать','option')+'</div><p id="msg" role="status"></p>'+btn('import','Открыть на доске','primary'));$('textarea').value=full().pgn();return
 case 'pgn':case 'fen':$('textarea').value=key==='fen'?board.fen():full().pgn();$('#msg').textContent='';return
 case 'copy':$('textarea').select();$('#msg').textContent=document.execCommand('copy')?'Скопировано':'Нажмите Ctrl+C';return
 case 'download':{
  const data=$('textarea').value,link=document.createElement('a')
  link.href=URL.createObjectURL(new Blob([data],{type:'text/plain'}));link.download='Chess.'+(looksFen(data)?'fen':'pgn');link.click();setTimeout(()=>URL.revokeObjectURL(link.href),2000);return
 }
 case 'import':{
  try{
   const raw=$('textarea').value.trim(),b=new Chess();if(raw.length>100000)throw Error()
   if(looksFen(raw))b.load(raw)
   else{b.loadPgn(raw);if(!b.history().length&&!raw.startsWith('['))throw Error()}
   replaceGame(()=>begin(b))
  }catch{$('#msg').textContent='Не удалось прочитать позицию или партию. Проверьте формат и ходы.'}
  return
 }
 }
 render()
})
function looksFen(s){return s.trim().split(/\s/)[0].split('/').length===8}
document.addEventListener('input',e=>{if(e.target.id==='minutes'&&e.target.validity.valid&&e.target.value)customMinutes=Number(e.target.value)})
dialog.onchange=e=>{
 const k=e.target.id
 if(!['theme','speed','coords','hints','sound','privateColors','botPause'].includes(k))return
 prefs[k]=['theme','speed'].includes(k)?Number(e.target.value):e.target.checked
 save('prefs',prefs);theme();document.body.classList.toggle('noMotion',!prefs.speed)
 if(k==='privateColors')profile()
 if(k==='sound'&&prefs.sound){Effects.unlock();Effects.sound('move')}
 if(screen==='play')draw()
}
theme();rebuild();render()


})
