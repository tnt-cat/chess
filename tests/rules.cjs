const test=require('node:test'),assert=require('node:assert/strict'),{Chess}=require('../vendor/dist/cjs/chess.js')
test('Perft',()=>{
 assert.equal(new Chess().perft(3),8902)
 assert.equal(new Chess('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1').perft(2),2039)
})
test('Legal moves and PGN round trip',()=>{
 const b=new Chess();assert.throws(()=>b.move('e5'))
 for(const m of ['e4','a6','e5','d5','exd6','exd6','Nf3','Nf6','Be2','Be7','O-O'])b.move(m)
 const copy=new Chess();copy.loadPgn(b.pgn());assert.equal(copy.fen(),b.fen());assert.deepEqual(copy.history(),b.history())
})
test('Repetition and stalemate',()=>{
 const b=new Chess()
 for(const m of ['Nf3','Nf6','Ng1','Ng8','Nf3','Nf6','Ng1','Ng8'])b.move(m)
 assert.ok(b.isThreefoldRepetition())
 assert.ok(new Chess('7k/5K2/6Q1/8/8/8/8/8 b - - 0 1').isStalemate())
})
