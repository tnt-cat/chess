const test=require('node:test'),assert=require('node:assert/strict')
const {Chess}=require('../vendor/dist/cjs/chess.js')
const Fish=require('../engine/stockfish.js')
test('Stockfish normalizes scores and WDL to White',()=>{
 const p=Fish.parse('info depth 10 multipv 1 score cp 140 wdl 800 180 20 nodes 900 pv e7e5 g1f3','b')
 assert.equal(p.cp,-140);assert.deepEqual(p.wdl,[20,180,800])
 assert.equal(Fish.parse('info depth 4 score mate 2 pv d8h4','b').mate,-2)
 assert.match(Fish.verdict(p,{wdl:[800,180,20]},'b','a7a6'),/Зевок/)
 assert.equal(Fish.verdict(p,p,'b','e7e5'),'Лучший ход')
})
test('UCI handshake and bestmove',async()=>{
 const child=require('node:child_process').spawn('engine/target/release/chess-engine',[])
 const timer=setTimeout(()=>child.kill(),15000)
 try{
  child.stdin.write('uci\nisready\nposition startpos moves e2e4\ngo nodes 200\n')
  let output=''
  for await(const chunk of child.stdout){
   output+=chunk
   if(output.includes('bestmove '))break
  }
  assert.match(output,/uciok/);assert.match(output,/readyok/)
  const b=new Chess();b.move('e4');b.move(output.match(/bestmove (\S+)/)[1])
 }finally{clearTimeout(timer);child.kill()}
})
