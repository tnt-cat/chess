// Checks web/core/data.js and the data files it serves: catalogs, demo puzzles, demo Evolution Core
// data, player statistics and the puzzle rating.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const ChessCore=require('../web/core/chess-core.js')
const Data=require('../web/core/data.js')
const web=path.join(__dirname,'../web')
const read=p=>JSON.parse(fs.readFileSync(path.join(web,p),'utf8'))

test.before(async()=>{
 await ChessCore.init(fs.readFileSync(path.join(web,'core/chess_core.wasm')))
 Data._setLoader(async p=>read(p))
})
const memory=()=>{const m=new Map();globalThis.localStorage={getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)}}
const play=(fen,moves)=>{const c=new ChessCore.Chess(fen);for(const m of moves)c.move({from:m.slice(0,2),to:m.slice(2,4),promotion:m[4]});return c}

test('Catalogs are consistent',async()=>{
 const {skills,titles,brackets}=await Data.titles(),{themes}=await Data.themes()
 const skillCodes=new Set(skills.map(s=>s.code))
 assert.equal(skillCodes.size,skills.length)
 assert.equal(new Set(titles.map(t=>t.code)).size,titles.length)
 for(const t of titles)for(const s of t.skills)assert(skillCodes.has(s),t.code+' '+s)
 assert.deepEqual(brackets.map(b=>b.code),['START','UB','LB1','LB2','LB3','FINAL','REC'])
 assert.equal(brackets[1].name,'Apex · Высшая')
 assert.equal(new Set(themes.map(t=>t.code)).size,themes.length)
 assert.equal(Data.levels().levels.length,5)
})

test('Demo puzzles are legal and their solutions work',async()=>{
 const {puzzles,demo}=read('demo/puzzles.json'),{themes}=await Data.themes(),codes=new Set(themes.map(t=>t.code))
 assert.equal(demo,true)
 assert.equal(new Set(puzzles.map(p=>p.id)).size,puzzles.length)
 for(const p of puzzles){
  assert(p.moves.length%2===0,p.id+' ends with the player move')
  for(const t of p.themes)assert(codes.has(t),p.id+' theme '+t)
  const end=play(p.fen,p.moves)
  if(p.themes.includes('mate'))assert(end.isCheckmate(),p.id+' ends in mate')
  for(let step=1;step<p.moves.length;step+=2){
   const r=Data.checkPuzzleMove(p,step,p.moves[step])
   assert(r.correct,p.id+' step '+step)
   assert.equal(r.reply,p.moves[step+1]??null)
  }
  assert.equal(Data.checkPuzzleMove(p,1,'a1a1').correct,false)
 }
})

test('Any mating move counts on the last step',()=>{
 const p={id:'t',fen:'6k1/5ppp/8/8/8/8/8/RR4K1 b - - 0 1',moves:['g8h8','a1a8'],rating:600,themes:['mate']}
 assert(Data.checkPuzzleMove(p,1,'b1b8').correct)
 assert(!Data.checkPuzzleMove(p,1,'b1b7').correct)
})

test('Next puzzle comes from the Lichess set, follows the rating and skips solved ones',async()=>{
 memory()
 const first=await Data.nextPuzzle()
 assert.equal(first.demo,false);assert.equal(first.source,'lichess');assert(['w','b'].includes(first.color));assert(first.total>=1)
 assert(Math.abs(first.rating-800)<=250,'close to the start rating: '+first.rating)
 assert.equal(first.url,'https://lichess.org/training/'+first.id)
 play(first.fen,first.moves)
 const r=Data.submitPuzzle(first,true)
 assert(r.rating.after>r.rating.before)
 const second=await Data.nextPuzzle()
 assert.notEqual(second.id,first.id)
 const f=Data.submitPuzzle(second,false)
 assert(f.rating.after<f.rating.before)
 const progress=Data.puzzleProgress()
 assert.equal(progress.solved,1);assert.equal(progress.failed,1);assert.equal(progress.history.length,2)
 assert.equal((await Data.nextPuzzle({theme:'smotheredMate'})).themes.includes('smotheredMate'),true)
 assert.equal(await Data.nextPuzzle({theme:'no-such-theme'}),null)
 const stats=Data.puzzleThemes().themes
 for(const t of first.themes)assert(stats[t].solved>=1)
 const set=await Data.puzzleSet()
 assert.equal(set.demo,false);assert(set.count>3000);assert.equal(set.license,'CC0 1.0');assert(set.themes.fork>100)
 delete globalThis.localStorage
})

test('Without the Lichess set the trainer falls back to demo puzzles',async()=>{
 memory()
 Data._setLoader(async p=>{if(p.startsWith('data/puzzles/'))throw Error('missing');return read(p)})
 const p=await Data.nextPuzzle()
 assert.equal(p.demo,true);assert.equal(p.source,'demo')
 assert.equal((await Data.puzzleSet()).demo,true)
 Data._setLoader(async p=>read(p))
 delete globalThis.localStorage
})

test('Every puzzle in the Lichess set is legal for our core',()=>{
 const index=read('data/puzzles/index.json');let count=0
 for(const b of index.buckets){
  assert.match(b.file,/^r\d{4}\.json$/)
  for(const p of read('data/puzzles/'+b.file).puzzles){
   assert(p.rating>=b.min&&p.rating<=b.max,p.id)
   assert(p.moves.length>=2&&p.moves.length%2===0,p.id)
   play(p.fen,p.moves);count++
  }
 }
 assert.equal(count,index.count)
})

test('Player statistics from saved games',()=>{
 const g=(o)=>({mode:'bot',human:'w',level:2,scale:2,initial:300000,inc:0,moves:['e4','e5'],...o})
 const archive=[ // newest first, like the real archive
  g({score:'1-0',finishedAt:Date.UTC(2026,11,9,12)}),
  g({score:'1-0',human:'w',finishedAt:Date.UTC(2026,11,9,11)}),
  g({score:'1-0',human:'b',level:3,initial:60000,date:'08.12.2026'}),
  g({score:'1/2-1/2',human:'b',initial:0,date:'08.12.2026'}),
  {mode:'local',score:'0-1',moves:['f3']},
  {mode:'local',imported:true,score:'0-1',moves:[]},
  g({score:'*'})
 ]
 const s=Data.playerStats(archive)
 assert.deepEqual(s.games,{total:7,vsBot:5,local:1,imported:1})
 assert.equal(s.vsBots.win,2);assert.equal(s.vsBots.loss,1);assert.equal(s.vsBots.draw,1);assert.equal(s.vsBots.winRate,50)
 assert.deepEqual(s.vsBots.byColor,{w:{win:2,draw:0,loss:0},b:{win:0,draw:1,loss:1}})
 assert.deepEqual(s.vsBots.byLevel['3'],{win:0,draw:0,loss:1})
 assert.deepEqual(s.vsBots.byCategory.bullet,{win:0,draw:0,loss:1})
 assert.deepEqual(s.vsBots.byCategory.none,{win:0,draw:1,loss:0})
 assert.deepEqual(s.vsBots.byCategory.blitz,{win:2,draw:0,loss:0})
 assert.deepEqual(s.timeline,[{date:'2026-12-08',win:0,draw:1,loss:1},{date:'2026-12-09',win:2,draw:0,loss:0}])
 assert.deepEqual(s.vsBots.streak,{current:{kind:'win',length:2},bestWin:2})
 assert.equal(s.recent[0].opponent.name,'Любитель')
 assert.equal(s.ratings.blitz,null)
 assert.equal(Data.playerStats([]).vsBots.winRate,null)
})

test('Demo Evolution Core data is consistent',async()=>{
 const {bots}=await Data.bots(),{titles,skills,brackets}=await Data.titles()
 const ids=new Set(bots.map(b=>b.id)),titleCodes=new Set(titles.map(t=>t.code)),skillCodes=new Set(skills.map(s=>s.code))
 const lossesOf=Object.fromEntries(brackets.filter(b=>b.losses!==null).map(b=>[b.code,b.losses]))
 for(const b of bots){
  for(const t of b.titles){assert(titleCodes.has(t.code));assert([1,2,3].includes(t.place))}
  for(const s of b.skills){assert(skillCodes.has(s.code));assert(s.interval[0]<=s.score&&s.score<=s.interval[1])}
 }
 const {generations}=await Data.generations()
 const t=await Data.tournament(generations[0].tournament)
 assert.equal(t.demo,true)
 const losses=Object.fromEntries(t.participants.map(p=>[p,0]))
 for(const p of t.participants)assert(ids.has(p))
 for(const m of t.matches){
  // Both players are in the bracket that matches their number of losses before the match.
  assert.equal(losses[m.a],lossesOf[m.bracket],m.id);assert.equal(losses[m.b],lossesOf[m.bracket],m.id)
  if(m.status!=='finished')continue
  const points={[m.a]:0,[m.b]:0}
  for(const g of m.games){
   assert([m.a,m.b].includes(g.white)&&[m.a,m.b].includes(g.black)&&g.white!==g.black)
   const [w,b]=g.result.split('-').map(x=>x==='1/2'?0.5:Number(x));points[g.white]+=w;points[g.black]+=b
  }
  const loser=m.winner===m.a?m.b:m.a
  assert(points[m.winner]>points[loser],m.id+' winner has more points')
  losses[loser]++
 }
 for(const b of bots)if(b.status==='active')assert.equal(lossesOf[b.bracket],losses[b.id],b.id)
 assert.equal(await Data.bot('no-such-bot'),null)
})
