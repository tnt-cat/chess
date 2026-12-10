// Checks the files made by scripts/evals/select.py with our own core (Rust chess-core in WebAssembly):
// the position parses, the game is not over and the best move is legal. Bad positions are removed and
// the index is rewritten. Exit code 1 if a category is left empty or a file is malformed.
// Usage: node scripts/evals/check.cjs web/data/evals
const fs=require('node:fs'),path=require('node:path')
const ChessCore=require('../../web/core/chess-core.js')
const dir=process.argv[2]
if(!dir){console.error('usage: check.cjs <evals dir>');process.exit(2)}
const UCI=/^[a-h][1-8][a-h][1-8][qrbn]?$/,ID=/^E[0-9a-f]{10}$/

function legal(p){
 try{
  if(!ID.test(p.id)||typeof p.fen!=='string'||!Number.isInteger(p.cp)||!Number.isInteger(p.depth)||!UCI.test(p.best))return false
  const board=new ChessCore.Chess(p.fen)
  if(board.isGameOver())return false
  board.move({from:p.best.slice(0,2),to:p.best.slice(2,4),promotion:p.best[4]})
  return true
 }catch{return false}
}

;(async()=>{
 await ChessCore.init(fs.readFileSync(path.join(__dirname,'../../web/core/chess_core.wasm')))
 const indexFile=path.join(dir,'index.json'),index=JSON.parse(fs.readFileSync(indexFile,'utf8'))
 let kept=0,dropped=0
 for(const f of index.files){
  if(!/^(positional|conversion|survival)\.json$/.test(f.file))throw Error('bad file name '+f.file)
  const file=path.join(dir,f.file),data=JSON.parse(fs.readFileSync(file,'utf8'))
  const good=data.positions.filter(legal)
  dropped+=data.positions.length-good.length;kept+=good.length
  f.count=good.length
  fs.writeFileSync(file,JSON.stringify({version:data.version,category:data.category,positions:good})+'\n')
  if(!good.length){console.error('empty: '+f.file);process.exitCode=1}
 }
 index.checked={by:'scripts/evals/check.cjs',dropped}
 fs.writeFileSync(indexFile,JSON.stringify(index,null,1)+'\n')
 console.log('checked: kept',kept,'dropped',dropped)
})().catch(e=>{console.error(e);process.exit(1)})
