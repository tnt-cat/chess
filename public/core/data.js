// Technical part (Claude). The one place the interface gets its data from.
// Today some answers come from demo files (web/demo/) and from this browser's saved games;
// later the same functions will call the server API and return the same shapes.
// Formats: docs/api/data-formats.md. Every answer object has `demo: true|false`.
const Data=(()=>{
 const Core=typeof ChessCore!=='undefined'?ChessCore:require('./chess-core.js')
 const KEY='vix.'
 const local=(k,d)=>{try{return JSON.parse(globalThis.localStorage?.getItem(KEY+k))??d}catch{return d}}
 const store=(k,v)=>{try{globalThis.localStorage?.setItem(KEY+k,JSON.stringify(v))}catch{}}
 const files={}
 // Loads a JSON file next to the page (browser) or from the web/ folder (tests).
 let loader=path=>fetch(path,{cache:'no-cache'}).then(r=>{if(!r.ok)throw Error('Не удалось загрузить '+path);return r.json()})
 async function file(path){
  files[path]??=loader(path).catch(e=>{delete files[path];throw e})
  return structuredClone(await files[path])
 }

 // --- Bot levels (real, matches POST /api/move) ---
 const LEVELS=[
  {level:1,name:'Новичок',kind:'human',description:'Часто не замечает ответ соперника и выбирает не лучший ход'},
  {level:2,name:'Любитель',kind:'human',description:'Иногда ошибается, как человек'},
  {level:3,name:'Опытный',kind:'search',description:'Считает на 2 полухода вперёд, не ошибается нарочно'},
  {level:4,name:'Сильный',kind:'search',description:'Считает примерно на 5 полуходов'},
  {level:5,name:'Максимум',kind:'search',description:'Самый сильный уровень нашего движка'}
 ]
 const levels=()=>({demo:false,levels:structuredClone(LEVELS)})

 // --- Catalogs (real) ---
 async function themes(){const d=await file('data/themes.json');return {demo:false,themes:d.themes}}
 async function titles(){const d=await file('data/titles.json');return {demo:false,skills:d.skills,titles:d.titles,brackets:d.brackets}}

 // --- Player statistics (real, from games saved in this browser) ---
 const category=g=>{
  if(!g.initial)return 'none'
  const minutes=(g.initial+40*(g.inc||0))/60000
  return minutes<3?'bullet':minutes<10?'blitz':minutes<=30?'rapid':'classical'
 }
 const dayOf=g=>{
  if(g.finishedAt)return new Date(g.finishedAt).toISOString().slice(0,10)
  const m=/^(\d{2})\.(\d{2})\.(\d{4})$/.exec(g.date||'')
  return m?m[3]+'-'+m[2]+'-'+m[1]:null
 }
 const resultOf=g=>{
  if(!g.score||g.score==='*')return null
  if(g.score==='1/2-1/2')return 'draw'
  if(g.mode!=='bot'||!['w','b'].includes(g.human))return null
  return (g.score==='1-0')===(g.human==='w')?'win':'loss'
 }
 const wdl=()=>({win:0,draw:0,loss:0})
 function playerStats(archive=local('archive',[])){
  const s={demo:false,
   games:{total:0,vsBot:0,local:0,imported:0},
   vsBots:{...wdl(),winRate:null,byColor:{w:wdl(),b:wdl()},byLevel:{},byCategory:{},streak:{current:null,bestWin:0}},
   timeline:[],recent:[],
   ratings:{bullet:null,blitz:null,rapid:null,classical:null},
   puzzles:puzzleProgress().summary}
  const days={},chronological=[]
  for(const g of archive){
   if(!g||!Array.isArray(g.moves))continue
   s.games.total++
   if(g.imported){s.games.imported++;continue}
   if(g.mode==='local'){s.games.local++;continue}
   if(g.mode!=='bot')continue
   s.games.vsBot++
   const r=resultOf(g);if(!r)continue
   const level=g.labBot?'lab':String(g.level||1),cat=category(g),day=dayOf(g)
   s.vsBots[r]++;s.vsBots.byColor[g.human][r]++
   ;(s.vsBots.byLevel[level]??=wdl())[r]++
   ;(s.vsBots.byCategory[cat]??=wdl())[r]++
   if(day)(days[day]??=wdl())[r]++
   chronological.push(r)
   if(s.recent.length<20)s.recent.push({id:g.id||null,date:day,opponent:g.labBot?{kind:'lab',level:null,name:g.labBot.name,id:g.labBot.id}:{kind:'bot',level:g.level||1,name:LEVELS[(g.level||1)-1]?.name||null},
    color:g.human,result:r,score:g.score,plies:g.moves.length,timeControl:{initial:g.initial||0,inc:g.inc||0,category:cat}})
  }
  const played=s.vsBots.win+s.vsBots.draw+s.vsBots.loss
  s.vsBots.winRate=played?Math.round(100*s.vsBots.win/played):null
  s.timeline=Object.keys(days).sort().map(date=>({date,...days[date]}))
  // The archive is newest first; streaks are counted from oldest to newest.
  let run=0,last=null
  for(const r of chronological.reverse()){
   run=r===last?run+1:1;last=r
   if(r==='win')s.vsBots.streak.bestWin=Math.max(s.vsBots.streak.bestWin,run)
  }
  s.vsBots.streak.current=last?{kind:last,length:run}:null
  return s
 }

 // --- Puzzles (Lichess puzzle set in data/puzzles, CC0; demo puzzles if the set is missing) ---
 const START_RATING=800,K=32,RECENT=200
 function puzzleProgress(){
  const p=local('puzzles',null)||{rating:START_RATING,solved:0,failed:0,history:[]}
  return {demo:false,...p,summary:{rating:p.rating,solved:p.solved,failed:p.failed}}
 }
 async function puzzleIndex(){
  try{return await file('data/puzzles/index.json')}catch{return null}
 }
 // About the puzzle set: size, source, licence, number of puzzles per theme.
 async function puzzleSet(){
  const index=await puzzleIndex()
  if(!index){const d=await file('demo/puzzles.json');const themes={};for(const p of d.puzzles)for(const t of p.themes)themes[t]=(themes[t]||0)+1
   return {demo:true,count:d.puzzles.length,source:'demo',license:null,themes}}
  return {demo:false,count:index.count,source:index.source,license:index.license,version:index.version,themes:index.themes}
 }
 // Puzzles near `rating`: the rating file of that rating first, then its neighbours.
 async function candidates(rating,theme,skip){
  const index=await puzzleIndex()
  if(!index){
   const d=await file('demo/puzzles.json')
   return {demo:true,list:d.puzzles.filter(p=>!theme||p.themes.includes(theme))}
  }
  const order=[...index.buckets].sort((a,b)=>Math.abs((a.min+a.max)/2-rating)-Math.abs((b.min+b.max)/2-rating))
  let list=[]
  for(const b of order){
   if(!/^r\d{4}\.json$/.test(b.file))continue
   const d=await file('data/puzzles/'+b.file)
   list=list.concat(d.puzzles.filter(p=>(!theme||p.themes.includes(theme))&&!skip.has(p.id)))
   if(list.length>=30)break
  }
  return {demo:false,list}
 }
 async function nextPuzzle({theme}={}){
  const progress=puzzleProgress()
  const done=new Set(progress.history.slice(-RECENT).map(h=>h.id))
  let {demo,list}=await candidates(progress.rating,theme,done)
  if(!list.length)({demo,list}=await candidates(progress.rating,theme,new Set()))
  if(!list.length)return null
  list.sort((a,b)=>Math.abs(a.rating-progress.rating)-Math.abs(b.rating-progress.rating)||(a.id<b.id?-1:1))
  // Some variety: one of the closest few.
  const p=list[Math.floor(Math.random()*Math.min(list.length,demo?1:12))]
  return {demo,...structuredClone(p),source:p.source||(demo?'demo':'lichess'),
   url:demo?null:'https://lichess.org/training/'+encodeURIComponent(p.id),
   color:new Core.Chess(p.fen).turn()==='w'?'b':'w',total:(p.moves.length/2)|0}
 }
 // Solved and failed puzzles per theme, from this browser's history.
 function puzzleThemes(){
  const stats={}
  for(const h of puzzleProgress().history)for(const t of h.themes||[]){const s=stats[t]??={solved:0,failed:0};s[h.solved?'solved':'failed']++}
  return {demo:false,themes:stats}
 }
 // Checks the player's move at `step` (1, 3, 5…). Any mating move counts on the last step.
 function checkPuzzleMove(puzzle,step,uci){
  if(!puzzle||step%2!==1||step>=puzzle.moves.length)return {correct:false,done:true,reply:null}
  const expected=puzzle.moves[step],last=step===puzzle.moves.length-1
  let correct=uci===expected
  if(!correct&&last){
   try{
    const board=new Core.Chess(puzzle.fen)
    for(const m of puzzle.moves.slice(0,step))board.move({from:m.slice(0,2),to:m.slice(2,4),promotion:m[4]})
    board.move({from:uci.slice(0,2),to:uci.slice(2,4),promotion:uci[4]})
    correct=board.isCheckmate()
   }catch{correct=false}
  }
  return {correct,expected,done:!correct||last,reply:correct&&!last?puzzle.moves[step+1]:null}
 }
 function submitPuzzle(puzzle,solved){
  const p=local('puzzles',null)||{rating:START_RATING,solved:0,failed:0,history:[]}
  const before=p.rating,expected=1/(1+10**((puzzle.rating-before)/400))
  p.rating=Math.max(100,Math.round(before+K*((solved?1:0)-expected)))
  p[solved?'solved':'failed']++
  p.history.push({id:puzzle.id,solved:!!solved,date:new Date().toISOString(),before,after:p.rating,puzzleRating:puzzle.rating,themes:(puzzle.themes||[]).slice(0,12)})
  if(p.history.length>500)p.history=p.history.slice(-500)
  store('puzzles',p)
  return {demo:false,solved:!!solved,rating:{before,after:p.rating}}
 }

 // --- Evolution Core and Sandbox (/api/lab, /api/sandbox: on the server or in this browser,
 // see core/backend.js; the demo only when neither works, e.g. the page opened as a file) ---
 async function api(path,body){
  const options=body===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}
  let response
  const send=typeof Backend!=='undefined'?Backend.request:fetch
  try{response=await send(path,options)}catch{throw Error('Нет связи с сервером Chess')}
  const data=await response.json().catch(()=>({}))
  if(!response.ok)throw Error(data.error||('Ошибка сервера '+response.status))
  return data
 }
 const evolution=()=>file('demo/evolution.json')
 // Demo data only when the lab cannot run at all.
 async function lab(){
  try{return await api('/api/lab')}catch{const d=await evolution();return {demo:true,running:false,generations:d.generations,sandbox:null,unavailable:true}}
 }
 async function bots(){
  try{return await api('/api/lab/bots')}catch{const d=await evolution();return {demo:d.demo,bots:d.bots}}
 }
 async function bot(id){
  try{return await api('/api/lab/bot/'+encodeURIComponent(id))}catch{const d=await evolution();const b=d.bots.find(x=>x.id===id);return b?{demo:d.demo,...b}:null}
 }
 async function generations(){
  const l=await lab();return {demo:l.demo,generations:l.generations}
 }
 async function generation(id){return api('/api/lab/generation/'+encodeURIComponent(id))}
 async function tournament(id){
  try{return await api('/api/lab/tournament/'+encodeURIComponent(id))}catch{const d=await evolution();const t=d.tournaments.find(x=>x.id===id);return t?{demo:d.demo,...t}:null}
 }
 const game=id=>api('/api/lab/game/'+encodeURIComponent(id))
 const labStart=(settings={})=>api('/api/lab/start',settings)
 const labPause=()=>api('/api/lab/pause',{})
 const sandbox=()=>api('/api/sandbox')
 const sandboxBot=({parent,name,genes})=>api('/api/sandbox/bot',genes?{parent,name,genes}:{parent,name})
 const sandboxJob=({kind,bots,gamesPerPair,nodes})=>api('/api/sandbox/job',{kind,bots,gamesPerPair,nodes})
 const sandboxStop=()=>api('/api/sandbox/stop',{})
 const sandboxSettings=({trainingAllowed})=>api('/api/sandbox/settings',{trainingAllowed:!!trainingAllowed})
 // History views (no demo data: an empty lab answers with empty lists).
 const hall=()=>api('/api/lab/hall')
 const tree=()=>api('/api/lab/tree')
 const history=()=>api('/api/lab/history')
 const compare=(a,b)=>api('/api/lab/compare/'+encodeURIComponent(a)+'/'+encodeURIComponent(b))
 // This device (site without our server only): threads for the lab and statistics. power({threads, name}) saves.
 const power=settings=>api('/local/power',settings)
 // The owner's lab runs on another device (Data.lab().access==='viewer'): move it to this one.
 const cloudTake=()=>api('/local/cloud',{take:true})

 return {levels,themes,titles,playerStats,puzzleProgress,puzzleSet,puzzleThemes,nextPuzzle,checkPuzzleMove,submitPuzzle,
  lab,bots,bot,generations,generation,tournament,game,labStart,labPause,sandbox,sandboxBot,sandboxJob,sandboxStop,sandboxSettings,
  hall,tree,history,compare,power,cloudTake,
  _setLoader(f){loader=f;for(const k in files)delete files[k]}}
})()
if(typeof module!=='undefined')module.exports=Data
