// Checks the puzzle files made by select.py with our own core (Rust chess-core in WebAssembly):
// the position parses and every move in `moves` is legal. Bad puzzles are removed and the index
// is rewritten. Exit code 1 if nothing is left or a file is malformed.
// Usage: node scripts/puzzles/check.cjs web/data/puzzles
const fs=require('node:fs'),path=require('node:path')
const ChessCore=require('../../web/core/chess-core.js')
const dir=process.argv[2]
if(!dir){console.error('usage: check.cjs <puzzle dir>');process.exit(2)}
const UCI=/^[a-h][1-8][a-h][1-8][qrbn]?$/

function legal(p){
 try{
  if(typeof p.id!=='string'||typeof p.fen!=='string'||!Array.isArray(p.moves)||!Number.isInteger(p.rating))return false
  if(p.moves.length<2||p.moves.length%2||!p.moves.every(m=>UCI.test(m)))return false
  const board=new ChessCore.Chess(p.fen)
  if(board.isGameOver())return false
  for(const m of p.moves)board.move({from:m.slice(0,2),to:m.slice(2,4),promotion:m[4]})
  return true
 }catch{return false}
}

;(async()=>{
 await ChessCore.init(fs.readFileSync(path.join(__dirname,'../../web/core/chess_core.wasm')))
 const indexFile=path.join(dir,'index.json'),index=JSON.parse(fs.readFileSync(indexFile,'utf8'))
 let kept=0,dropped=0
 const themes={}
 for(const b of index.buckets){
  if(!/^r\d{4}\.json$/.test(b.file))throw Error('bad file name '+b.file)
  const file=path.join(dir,b.file),data=JSON.parse(fs.readFileSync(file,'utf8'))
  const good=data.puzzles.filter(legal)
  dropped+=data.puzzles.length-good.length;kept+=good.length
  for(const p of good){p.source='lichess';for(const t of p.themes)themes[t]=(themes[t]||0)+1}
  b.count=good.length
  fs.writeFileSync(file,JSON.stringify({version:data.version,puzzles:good})+'\n')
 }
 index.buckets=index.buckets.filter(b=>b.count>0)
 index.count=kept;index.checked={by:'scripts/puzzles/check.cjs',dropped}
 index.themes=Object.fromEntries(Object.entries(themes).sort())
 fs.writeFileSync(indexFile,JSON.stringify(index,null,1)+'\n')
 console.log('checked: kept',kept,'dropped',dropped)
 if(!kept)process.exit(1)
})().catch(e=>{console.error(e);process.exit(1)})
