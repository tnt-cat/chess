// The user explicitly starts the download. No game data goes into the URL.
const Fish=(()=>{
 const url='https://cdn.jsdelivr.net/npm/stockfish@18.0.8/bin/stockfish-18-asm.js'
 const nodes=12000
 let source
 function parse(line,turn){
  const score=line.match(/\bscore (cp|mate) (-?\d+)/),pv=line.match(/\bpv (.+)/)
  if(!score||!pv||/lowerbound|upperbound/.test(line))return
  const sign=turn==='w'?1:-1,n=Number(score[2])*sign
  const w=line.match(/\bwdl (\d+) (\d+) (\d+)/)
  let wdl=w?w.slice(1).map(Number):null
  if(wdl&&sign<0)wdl.reverse()
  return {cp:score[1]==='cp'?n:null,mate:score[1]==='mate'?n:null,wdl,
   depth:Number(line.match(/\bdepth (\d+)/)?.[1]||0),pv:pv[1].trim().split(/\s+/).slice(0,8)}
 }
 function expected(p){return p?.wdl?(p.wdl[0]+p.wdl[1]/2)/1000:null}
 function verdict(before,after,turn,played){
  if(!before||!after)return ''
  if(before.pv[0]===played)return 'Лучший ход'
  const a=expected(before),b=expected(after)
  if(a===null||b===null)return ''
  const loss=Math.max(0,(turn==='w'?1:-1)*(a-b))
  return (loss>=.25?'Зевок':loss>=.12?'Ошибка':loss>=.05?'Неточность':'Без большой потери')+' · −'+(loss*100).toFixed(1)+' п. п.'
 }
 async function analyse(Chess,start,moves,signal,progress){
  if(!source){
   const response=await fetch(url,{signal,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'})
   if(!response.ok)throw Error('Загрузка Stockfish не удалась ('+response.status+')')
   source=await response.text()
  }
  signal.throwIfAborted()
  const address=URL.createObjectURL(new Blob([source],{type:'text/javascript'}))
  let worker,pending,timer,version='Stockfish 18',failure
  const send=s=>worker.postMessage(s)
  function fail(e){failure=e;pending?.reject(e)}
  const abort=()=>fail(new Error('Разбор остановлен'))
  function wait(command,accept){
   if(failure)return Promise.reject(failure)
   return new Promise((resolve,reject)=>{
    pending={accept,resolve,reject}
    timer=setTimeout(()=>fail(Error('Stockfish не ответил за 90 секунд')),90000)
    send(command)
   }).finally(()=>{clearTimeout(timer);pending=null})
  }
  try{
   worker=new Worker(address)
   signal.addEventListener('abort',abort)
   worker.onerror=()=>fail(Error('Не удалось запустить Stockfish в этом браузере'))
   worker.onmessage=e=>{
    for(const line of String(e.data).split(/\r?\n/)){
     if(line.startsWith('id name '))version=line.slice(8).replace(/[^a-zA-Z0-9 ._-]/g,'')
     if(pending?.accept(line.trim()))pending.resolve()
    }
   }
   await wait('uci',s=>s==='uciok')
   send('setoption name Hash value 16')
   send('setoption name UCI_ShowWDL value true')
   send('setoption name MultiPV value 2')
   send('ucinewgame')
   await wait('isready',s=>s==='readyok')
   const b=new Chess(start),history=[],report={version,nodes,rows:[]}
   for(let i=0;i<=moves.length;i++){
    signal.throwIfAborted()
    let row
    if(b.isGameOver()){
     const mate=b.isCheckmate(),whiteWins=b.turn()==='b'
     row={terminal:mate?'Мат':'Ничья',cp:mate?null:0,mate:mate?(whiteWins?1:-1):null,wdl:mate?(whiteWins?[1000,0,0]:[0,0,1000]):[0,1000,0],pv:[],lines:[]}
    }else{
     const variants=[]
     send('position fen '+start+(history.length?' moves '+history.join(' '):''))
     await wait('go nodes '+nodes,line=>{
      const p=parse(line,b.turn())
      if(p)variants[Number(line.match(/\bmultipv (\d+)/)?.[1]||1)-1]=p
      return line.startsWith('bestmove ')
     })
     if(!variants[0])throw Error('Stockfish не вернул оценку позиции')
     const lines=variants.filter(Boolean).map(p=>{
      const copy=new Chess(b.fen()),san=[]
      for(const move of p.pv){try{san.push(copy.move(move).san)}catch{break}}
      return {san:san.join(' '),cp:p.cp,mate:p.mate}
     })
     row={...variants[0],lines}
    }
    row.turn=b.turn()
    if(i)row.verdict=verdict(report.rows[i-1],row,report.rows[i-1].turn,history[i-1])
    report.rows.push(row)
    progress(report)
    if(i<moves.length){
     const m=b.move(moves[i]);history.push(m.from+m.to+(m.promotion||''))
    }
   }
   return report
  }finally{
   signal.removeEventListener('abort',abort);clearTimeout(timer);worker?.terminate();URL.revokeObjectURL(address)
  }
 }
 return {analyse,parse,verdict,nodes}
})()
if(typeof module!=='undefined')module.exports=Fish
