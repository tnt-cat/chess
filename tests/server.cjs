const test=require('node:test'),assert=require('node:assert/strict')
const {Chess}=require('../vendor/dist/cjs/chess.js')
const base='http://127.0.0.1:3210'
function post(data,origin=base){
 return fetch(base+'/api/move',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(data)})
}
test('Only public assets and same-origin structured moves are accepted',async()=>{
 for(const path of ['/.git/config','/engine/src/main.rs','/server.cjs','/.env'])assert.equal((await fetch(base+path)).status,404)
 assert.equal((await post({moves:[],level:1},'https://example.org')).status,403)
 assert.equal((await post({moves:['e2e4\nquit'],level:1})).status,400)
 assert.equal((await post({moves:['e2e5'],level:1})).status,422)
 assert.equal((await post({moves:[],level:99})).status,400)
 const r=await post({moves:['e2e4'],level:1})
 assert.equal(r.status,200)
 const board=new Chess();board.move('e4');board.move((await r.json()).move)
})
test('Compare Rust legal moves with chess.js across seeded games',async()=>{
 const child=require('node:child_process').spawn('engine/target/release/chess-engine')
 const lines=require('node:readline').createInterface({input:child.stdout})[Symbol.asyncIterator]()
 let seed=73
 try{
  for(let g=0;g<16;g++){
   const b=new Chess()
   for(let i=0;i<100&&!b.isGameOver();i++){
    child.stdin.write('position fen '+b.fen()+'\nlegal\n')
    const actual=(await lines.next()).value
    const expected=b.moves({verbose:true}).map(m=>m.from+m.to+(m.promotion||'')).sort()
    assert.deepEqual(actual.split(' ').slice(1).sort(),expected,b.fen())
    seed=(Math.imul(seed,1664525)+1013904223)>>>0
    b.move(expected[seed%expected.length])
   }
  }
 }finally{child.kill()}
})
