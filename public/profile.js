// Existing games stay readable even when they predate identifiers and timestamps.
const PlayerStats=(()=>{
 function outcome(g){
  if(!g.score||g.score==='*')return 'unfinished'
  if(g.score==='1/2-1/2')return 'draw'
  if(g.mode!=='bot'||!['w','b'].includes(g.human))return 'unassigned'
  return (g.score==='1-0')===(g.human==='w')?'win':'loss'
 }
 function summarize(games){
  const stats={total:games.length,local:0,imported:0,bot:0,win:0,loss:0,draw:0,
   white:0,black:0,whiteWins:0,blackWins:0,draws:0,plies:0}
  for(const g of games){
   if(g.imported){stats.imported++;continue}
   stats.plies+=g.moves.length
   if(g.score==='1-0')stats.whiteWins++
   if(g.score==='0-1')stats.blackWins++
   if(g.score==='1/2-1/2')stats.draws++
   if(g.mode==='local'){stats.local++;continue}
   if(g.mode!=='bot')continue
   const result=outcome(g)
   if(!['win','loss','draw'].includes(result))continue
   stats.bot++;stats[result]++
   stats[g.human==='w'?'white':'black']++
  }
  stats.winRate=stats.bot?Math.round(100*stats.win/stats.bot):null
  return stats
 }
 function duration(g){
  if(!g.initial)return 'Без ограничения времени'
  const minutes=g.initial/60000,seconds=g.inc/1000
  return minutes+' мин'+(seconds?' · +'+seconds+' сек за ход':'')
 }
 return {outcome,summarize,duration}
})()
if(typeof module!=='undefined')module.exports=PlayerStats
