// Game review: Stockfish on the Chess server, or our own engine in this browser when the site
// runs without the server (core/backend.js). Technical part (Claude). Interface entry point:
// Analysis.analyse, see docs/api/chess-core.md. Scores are from White's point of view.
// The game is sent only to this site's server, or stays in the browser.
const Analysis=(()=>{
 'use strict'
 const Chess=()=>typeof ChessCore!=='undefined'?ChessCore.Chess:require('./chess-core.js').Chess

 // Expected score for White, 0..1: from win/draw/loss per mille (Stockfish), otherwise from the
 // score with the usual logistic curve (our engine reports no win/draw/loss).
 function expected(row){
  if(!row)return null
  if(row.wdl)return (row.wdl[0]+row.wdl[1]/2)/1000
  if(row.mate!=null)return row.mate>0?1:0
  if(row.cp!=null)return 1/(1+Math.exp(-0.00368208*row.cp))
  return null
 }

 // Classifies the move `played` (UCI) made by `turn` between two analysed positions.
 // Thresholds in expected-score points: 5 inaccuracy, 12 mistake, 25 blunder.
 function verdict(before,after,turn,played){
  if(!before||!after)return ''
  if(before.pv?.[0]===played)return 'Лучший ход'
  const a=expected(before),b=expected(after)
  if(a===null||b===null)return ''
  const loss=Math.max(0,(turn==='w'?1:-1)*(a-b))
  return (loss>=.25?'Зевок':loss>=.12?'Ошибка':loss>=.05?'Неточность':'Без большой потери')+' · −'+(loss*100).toFixed(1)+' п. п.'
 }

 async function request(start,moves,signal){
  const send=typeof Backend!=='undefined'?Backend.request:fetch
  const response=await send('/api/analyse',{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({start,moves}),signal,credentials:'same-origin'})
  if(response.status===503)throw new Error('Анализатор на сервере не установлен или занят.')
  if(!response.ok)throw new Error('Сервер не смог проанализировать позицию ('+response.status+').')
  return response.json()
 }

 // Analyses every position of a game. `moves` are SAN strings from `start`.
 // Calls progress(report) after each position; stops when `signal` aborts.
 async function analyse(start,moves,signal,progress){
  const board=new (Chess())(start),origin=board.fen(),played=[],report={version:'Stockfish',nodes:0,rows:[]}
  for(let i=0;i<=moves.length;i++){
   signal?.throwIfAborted()
   let row
   if(board.isGameOver()){
    const mate=board.isCheckmate(),whiteWins=board.turn()==='b'
    row={terminal:mate?'Мат':'Ничья',cp:mate?null:0,mate:mate?(whiteWins?1:-1):null,
     wdl:mate?(whiteWins?[1000,0,0]:[0,0,1000]):[0,1000,0],depth:0,pv:[],lines:[]}
   }else{
    const data=await request(origin,played,signal)
    report.version=data.engine;report.nodes=data.nodes
    row={cp:data.cp,mate:data.mate,wdl:data.wdl,depth:data.depth,pv:data.pv,
     lines:data.lines.map(l=>({san:l.san,cp:l.cp,mate:l.mate}))}
   }
   row.turn=board.turn()
   if(i)row.verdict=verdict(report.rows[i-1],row,report.rows[i-1].turn,played[i-1])
   report.rows.push(row)
   progress?.(report)
   if(i<moves.length)played.push(board.move(moves[i]).lan)
  }
  return report
 }

 return {analyse,verdict}
})()
if(typeof module!=='undefined')module.exports=Analysis
