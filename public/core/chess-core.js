// Chess rules in the browser: the Rust chess-core compiled to WebAssembly.
// Technical part (Claude). The interface uses ChessCore.start, ChessCore.Chess
// and ChessCore.DEFAULT_POSITION, described in docs/api/chess-core.md.
// The Chess class keeps the method names the interface already used.
const ChessCore=(()=>{
 'use strict'
 const DEFAULT_POSITION='rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
 const HEADER_NAME=/^[A-Za-z0-9_]{1,64}$/
 const encoder=new TextEncoder(),decoder=new TextDecoder()
 let wasm=null,loading=null

 async function compile(source){
  let module
  if(source instanceof ArrayBuffer||ArrayBuffer.isView(source))module=await WebAssembly.compile(source)
  else{
   const response=await fetch(source,{credentials:'same-origin'})
   if(!response.ok)throw new Error('Файл ядра не найден ('+response.status+')')
   try{module=await WebAssembly.compileStreaming(response.clone())}
   catch{module=await WebAssembly.compile(await response.arrayBuffer())}
  }
  wasm=(await WebAssembly.instantiate(module,{})).exports
 }

 // Loads the core once. `source` is a URL, or the file bytes in tests.
 function init(source){return loading??=compile(source)}

 function call(request){
  if(!wasm)throw new Error('Шахматное ядро ещё не загружено')
  const bytes=encoder.encode(request),ptr=wasm.chess_alloc(bytes.length)
  try{
   new Uint8Array(wasm.memory.buffer,ptr,bytes.length).set(bytes)
   const at=wasm.chess_call(ptr,bytes.length),length=wasm.chess_result_len()
   const answer=JSON.parse(decoder.decode(new Uint8Array(wasm.memory.buffer,at,length)))
   if(!answer.ok)throw new Error(answer.error)
   return answer
  }finally{wasm.chess_free(ptr,bytes.length)}
 }

 const oneLine=v=>String(v??'').replace(/[\t\r\n]+/g,' ')

 class Chess{
  #start
  #moves=[]
  #headers={}
  #state

  constructor(fen){this.load(fen??DEFAULT_POSITION)}

  // Replaces the game with the position `fen`. Throws on an invalid FEN.
  load(fen){
   const state=call('position\n'+oneLine(fen).trim()+'\n')
   this.#start=state.fen;this.#moves=[];this.#headers={};this.#state=state
  }

  // Replaces the game with the first game of a PGN text. Throws on errors.
  loadPgn(text){
   const data=call('pgn_read\n'+String(text??''))
   this.load(data.start)
   for(const [name,value] of data.headers)if(name!=='FEN'&&name!=='SetUp')this.#headers[name]=value
   for(const lan of data.moves)this.move({from:lan.slice(0,2),to:lan.slice(2,4),promotion:lan[4]})
  }

  #lans(){return this.#moves.map(m=>m.lan).join(' ')}

  #find(m){
   const list=this.#state.moves
   if(typeof m==='string'){
    const text=m.trim(),bare=s=>s.replace(/[+#!?]+$/,'')
    let found=list.find(x=>x.san===text)||list.find(x=>bare(x.san)===bare(text))
    if(!found&&text.length<=16){
     try{const {uci}=call('move\n'+this.#start+'\n'+this.#lans()+'\n'+oneLine(text));found=list.find(x=>x.lan===uci)}catch{}
    }
    return found
   }
   if(m&&typeof m==='object')return list.find(x=>x.from===m.from&&x.to===m.to&&(x.promotion||'')===(m.promotion||''))
  }

  // Plays a move given as SAN ('Nf3') or {from,to,promotion}. Returns the move
  // with color, from, to, piece, captured, promotion, flags, san, lan, before, after.
  // Throws on an illegal move.
  move(m){
   const found=this.#find(m)
   if(!found)throw new Error('Недопустимый ход')
   const before=this.#state.fen,color=this.#state.turn,previous=this.#state
   this.#moves.push(found)
   try{this.#state=call('position\n'+this.#start+'\n'+this.#lans())}
   catch(e){this.#moves.pop();this.#state=previous;throw e}
   const played={color,from:found.from,to:found.to,piece:found.piece,flags:found.flags,san:found.san,lan:found.lan,before,after:this.#state.fen}
   if(found.captured)played.captured=found.captured
   if(found.promotion)played.promotion=found.promotion
   this.#moves[this.#moves.length-1]=played
   return {...played}
  }

  // Legal moves: SAN strings, or objects with {verbose:true}. {square:'e2'} filters by origin.
  moves({square,verbose}={}){
   const color=this.#state.turn,before=this.#state.fen
   const list=this.#state.moves.filter(m=>!square||m.from===square).map(m=>({color,...m,before}))
   return verbose?list:list.map(m=>m.san)
  }

  history({verbose}={}){return this.#moves.map(m=>verbose?{...m}:m.san)}

  get(square){
   const match=/^([a-h])([1-8])$/.exec(square||'')
   if(!match)return undefined
   const c=this.#state.board[(8-Number(match[2]))*8+match[1].charCodeAt(0)-97]
   return c==='.'?undefined:{type:c.toLowerCase(),color:c===c.toUpperCase()?'w':'b'}
  }

  // 8 rows from rank 8 to rank 1; each cell {square,type,color} or null.
  board(){
   return Array.from({length:8},(_,r)=>Array.from({length:8},(_,f)=>{
    const square='abcdefgh'[f]+(8-r),piece=this.get(square)
    return piece?{square,...piece}:null
   }))
  }

  fen(){return this.#state.fen}
  turn(){return this.#state.turn}
  moveNumber(){return this.#state.moveNumber}
  inCheck(){return this.#state.check}
  isCheck(){return this.#state.check}
  isCheckmate(){return this.#state.checkmate}
  isStalemate(){return this.#state.stalemate}
  isInsufficientMaterial(){return this.#state.insufficient}
  isThreefoldRepetition(){return this.#state.threefold}
  isDrawByFiftyMoves(){return this.#state.fifty}
  isDraw(){const s=this.#state;return s.stalemate||s.insufficient||s.threefold||s.fifty}
  isGameOver(){return this.#state.checkmate||this.isDraw()}

  setHeader(name,value){
   if(!HEADER_NAME.test(name)||name==='FEN'||name==='SetUp')throw new Error('Недопустимое имя заголовка PGN')
   this.#headers[name]=oneLine(value).slice(0,512)
   return this.getHeaders()
  }
  removeHeader(name){return delete this.#headers[name]}
  getHeaders(){return {...this.#headers}}

  pgn(){
   const headers=Object.entries(this.#headers).map(([k,v])=>k+'\t'+v).join('\n')
   return call('pgn_write\n'+this.#start+'\n'+this.#lans()+'\n'+headers).pgn
  }
 }

 // Loads the core, then runs `main`. Shows a message if the core cannot load.
 function start(main){
  init(new URL('core/chess_core.wasm',document.baseURI)).then(main,error=>{
   console.error(error)
   const note=document.createElement('p')
   note.setAttribute('role','alert')
   note.className='core-error'
   note.textContent='Не удалось загрузить шахматное ядро. Обнови страницу; если ошибка повторится, ядро нужно пересобрать (scripts/build.sh).'
   document.body.prepend(note)
  })
 }

 return {Chess,DEFAULT_POSITION,init,start}
})()
if(typeof module!=='undefined')module.exports=ChessCore
