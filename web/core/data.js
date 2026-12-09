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
   const level=String(g.level||1),cat=category(g),day=dayOf(g)
   s.vsBots[r]++;s.vsBots.byColor[g.human][r]++
   ;(s.vsBots.byLevel[level]??=wdl())[r]++
   ;(s.vsBots.byCategory[cat]??=wdl())[r]++
   if(day)(days[day]??=wdl())[r]++
   chronological.push(r)
   if(s.recent.length<20)s.recent.push({id:g.id||null,date:day,opponent:{kind:'bot',level:g.level||1,name:LEVELS[(g.level||1)-1]?.name||null},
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

 // --- Puzzles (demo puzzles today; Lichess puzzles later) ---
 const START_RATING=800,K=32
 function puzzleProgress(){
  const p=local('puzzles',null)||{rating:START_RATING,solved:0,failed:0,history:[]}
  return {demo:false,...p,summary:{rating:p.rating,solved:p.solved,failed:p.failed}}
 }
 async function nextPuzzle({theme}={}){
  const d=await file('demo/puzzles.json'),progress=puzzleProgress()
  const done=new Set(progress.history.slice(-50).map(h=>h.id))
  let list=d.puzzles.filter(p=>!theme||p.themes.includes(theme))
  if(!list.length)return null
  const fresh=list.filter(p=>!done.has(p.id))
  if(fresh.length)list=fresh
  list.sort((a,b)=>Math.abs(a.rating-progress.rating)-Math.abs(b.rating-progress.rating))
  const p=list[0]
  return {demo:d.demo,...p,color:new Core.Chess(p.fen).turn()==='w'?'b':'w',total:(p.moves.length/2)|0}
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
  p.history.push({id:puzzle.id,solved:!!solved,date:new Date().toISOString(),before,after:p.rating})
  if(p.history.length>500)p.history=p.history.slice(-500)
  store('puzzles',p)
  return {demo:false,solved:!!solved,rating:{before,after:p.rating}}
 }

 // --- Evolution Core (demo until arenas and evolution exist) ---
 const evolution=()=>file('demo/evolution.json')
 async function bots(){const d=await evolution();return {demo:d.demo,bots:d.bots}}
 async function bot(id){const d=await evolution();const b=d.bots.find(x=>x.id===id);return b?{demo:d.demo,...b}:null}
 async function generations(){const d=await evolution();return {demo:d.demo,generations:d.generations}}
 async function tournament(id){const d=await evolution();const t=d.tournaments.find(x=>x.id===id);return t?{demo:d.demo,...t}:null}

 return {levels,themes,titles,playerStats,puzzleProgress,nextPuzzle,checkPuzzleMove,submitPuzzle,bots,bot,generations,tournament,
  _setLoader(f){loader=f;for(const k in files)delete files[k]}}
})()
if(typeof module!=='undefined')module.exports=Data
