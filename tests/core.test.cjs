// Checks the WebAssembly core (web/core/chess-core.js) against chess.js,
// an independent rules implementation kept only as a test reference.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const ChessCore=require('../web/core/chess-core.js')
const Reference=require('./reference/chess.js').Chess
const wasm=fs.readFileSync(path.join(__dirname,'../web/core/chess_core.wasm'))

test.before(()=>ChessCore.init(wasm))

const lan=m=>m.from+m.to+(m.promotion||'')
function random(seed){return()=>(seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32}

function compare(ours,ref,label){
 assert.equal(ours.fen(),ref.fen(),label)
 assert.deepEqual(ours.moves({verbose:true}).map(lan).sort(),ref.moves({verbose:true}).map(lan).sort(),label)
 assert.deepEqual(ours.moves().sort(),ref.moves().sort(),label)
 for(const f of ['inCheck','isCheckmate','isStalemate','isInsufficientMaterial','isThreefoldRepetition','isDraw','isGameOver','turn','moveNumber'])
  assert.equal(ours[f](),ref[f](),label+' '+f)
 assert.deepEqual(ours.board(),ref.board(),label)
}

test('Random games agree with chess.js move by move',()=>{
 const next=random(2026)
 const starts=[undefined,'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
  '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1','r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1',
  '4k3/8/8/8/8/8/8/4K2R w K - 0 1','7k/1P6/8/8/8/8/6p1/K7 w - - 0 1']
 let positions=0
 for(let g=0;g<180;g++){
  const start=starts[g%starts.length],ours=new ChessCore.Chess(start),ref=new Reference(start)
  for(let ply=0;ply<160&&!ref.isGameOver();ply++){
   compare(ours,ref,'game '+g+' ply '+ply)
   const moves=ref.moves({verbose:true}),pick=moves[Math.floor(next()*moves.length)]
   const a=ours.move(ply%2?pick.san:{from:pick.from,to:pick.to,promotion:pick.promotion}),b=ref.move(pick)
   for(const k of ['color','from','to','piece','captured','promotion','flags','san','lan','before','after'])assert.equal(a[k],b[k],'game '+g+' '+k)
   positions++
  }
  compare(ours,ref,'game '+g+' end')
  assert.deepEqual(ours.history(),ref.history())
  // Our PGN reads back in chess.js, and chess.js PGN reads back in ours.
  const fromOurs=new Reference();fromOurs.loadPgn(ours.pgn());assert.equal(fromOurs.fen(),ref.fen())
  const fromRef=new ChessCore.Chess();fromRef.loadPgn(ref.pgn());assert.equal(fromRef.fen(),ref.fen())
 }
 assert.ok(positions>10000,'positions checked: '+positions)
})

test('Draw rules and game end',()=>{
 const b=new ChessCore.Chess()
 for(const m of ['Nf3','Nf6','Ng1','Ng8','Nf3','Nf6','Ng1','Ng8'])b.move(m)
 assert.ok(b.isThreefoldRepetition()&&b.isDraw()&&b.isGameOver())
 assert.ok(new ChessCore.Chess('7k/5K2/6Q1/8/8/8/8/8 b - - 0 1').isStalemate())
 const mate=new ChessCore.Chess();for(const m of ['f3','e5','g4','Qh4#'])mate.move(m)
 assert.ok(mate.isCheckmate());assert.deepEqual(mate.moves(),[])
})

test('Bad input throws and leaves the game unchanged',()=>{
 const b=new ChessCore.Chess()
 assert.throws(()=>b.move('e5'));assert.throws(()=>b.move({from:'e2',to:'e5'}));assert.throws(()=>b.move('Qh5\npgn_read'))
 assert.equal(b.fen(),ChessCore.DEFAULT_POSITION)
 for(const fen of ['','8/8/8/8/8/8/8/8 w - - 0 1','rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1\nposition','x'.repeat(500)])
  assert.throws(()=>new ChessCore.Chess(fen),fen.slice(0,20))
 for(const pgn of ['1. e4 e4','1. e4 {','x'.repeat(300000)])assert.throws(()=>b.loadPgn(pgn))
 assert.throws(()=>b.setHeader('Bad Name','x'));assert.throws(()=>b.setHeader('FEN','x'))
 // Promotion needs the piece.
 const p=new ChessCore.Chess('7k/P7/8/8/8/8/8/K7 w - - 0 1')
 assert.throws(()=>p.move({from:'a7',to:'a8'}))
 assert.equal(p.move({from:'a7',to:'a8',promotion:'n'}).san,'a8=N')
})

test('PGN headers, comments and custom start',()=>{
 const b=new ChessCore.Chess()
 b.loadPgn('[White "Игрок"]\n[Black "Chess Engine"]\n\n1. e4 {хороший ход} e5 (1... c5) 2. Nf3 $1 *')
 assert.deepEqual(b.history(),['e4','e5','Nf3'])
 assert.equal(b.getHeaders().White,'Игрок')
 b.setHeader('Result','*')
 assert.match(b.pgn(),/^\[White "Игрок"\]\n\[Black "Chess Engine"\]\n\[Result "\*"\]\n\n1\. e4 e5 2\. Nf3 \*$/)
 const custom=new ChessCore.Chess('7k/P7/8/8/8/8/8/4K3 w - - 0 1');custom.move('a8=Q+')
 const back=new ChessCore.Chess();back.loadPgn(custom.pgn())
 assert.equal(back.history({verbose:true})[0].before,'7k/P7/8/8/8/8/8/4K3 w - - 0 1')
 assert.equal(back.fen(),custom.fen())
})

test('Long games stay fast enough for the interface',()=>{
 const ref=new Reference(),next=random(7)
 while(ref.history().length<300&&!ref.isGameOver()){const m=ref.moves();ref.move(m[Math.floor(next()*m.length)])}
 const sans=ref.history(),t=performance.now(),b=new ChessCore.Chess()
 for(const m of sans)b.move(m)
 const ms=performance.now()-t
 assert.equal(b.fen(),ref.fen())
 assert.ok(ms<1500,'replaying '+sans.length+' plies took '+ms.toFixed(0)+' ms')
 console.log('replay of',sans.length,'plies:',ms.toFixed(0),'ms')
})
