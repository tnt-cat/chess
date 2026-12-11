/* Project the existing tournament results onto the two visual wings. */
const EvolutionBracket=(()=>{
 const nodes=[
  ['start-left','START','left','Старт','start',8,45],
  ['start-right','START','right','Старт','start',92,45],
  ['apex-left','UB','left','Apex','apex',26,27],
  ['apex-right','UB','right','Apex','apex',74,27],
  ['lower1-left','LB1','left','Рубеж','lower1',26,50],
  ['lower1-right','LB1','right','Рубеж','lower1',74,50],
  ['lower2-left','LB2','left','Глубина','lower2',26,73],
  ['lower2-right','LB2','right','Глубина','lower2',74,73],
  ['apex-middle','LB1','shared','Apex','apex',50,32],
  ['cross','CROSS','shared','Стыки','cross',50,51],
  ['lower2-middle','LB2','shared','Глубина','lower2',50,72],
  ['final','FINAL','','Финал за Альфу','alpha',50,11],
  ['recovery','REC','','Recovery','recovery',50,89]
 ].map(([id,code,side,label,icon,x,y])=>({id,code,side,label,icon,x,y}))
 const extra={id:'lower3',code:'LB3',side:'',label:'Нижняя 3',icon:'lower3'}
 const wingLabels={left:'левое крыло',right:'правое крыло',shared:'между крыльями'}
 const bracketOf=m=>m.bracket==='UB'&&Number(m.round)===1?'START':m.bracket
 function project(t){
  const matches=t?.matches||[],start=matches.filter(m=>bracketOf(m)==='START')
  const wings=new Map(),middle=Math.ceil(start.length/2)
  start.forEach((m,i)=>{
   const wing=i<middle?'left':'right'
   for(const id of [m.a,m.b])if(id!=null&&!wings.has(id))wings.set(id,wing)
  })
  const wing=m=>{
   const first=wings.get(m.a),second=wings.get(m.b)
   return first&&first===second?first:'shared'
  }
  const shape=t?.lives===4||matches.some(m=>m.bracket==='LB3')?[...nodes,extra]:nodes
  return shape.map(node=>({...node,matches:matches.filter(m=>{
   const code=bracketOf(m)
   if(node.code==='CROSS')return code==='UB'&&wing(m)==='shared'
   return code===node.code&&(!node.side||wing(m)===node.side)
  })}))
 }
 function score(m){
  if(m.points?.length>=2&&m.points.slice(0,2).every(Number.isFinite))return m.points.slice(0,2)
  if(!m.games?.length)return null
  const result=[0,0]
  for(const g of m.games){
   if(g.result==='1/2-1/2'){result[0]+=.5;result[1]+=.5;continue}
   const winner=g.result==='1-0'?g.white:g.result==='0-1'?g.black:null
   if(winner!=null&&winner===m.a)result[0]++
   if(winner!=null&&winner===m.b)result[1]++
  }
  return result
 }
 const routes='<svg class="evo-routes" aria-hidden="true" viewBox="0 0 1000 400" preserveAspectRatio="none">'+
  '<g class="route-upper"><path d="M80 180H145Q161 180 161 164V124Q161 108 177 108H260H367Q382 108 382 93V59Q382 44 397 44H500"/>'+
  '<path d="M920 180H855Q839 180 839 164V124Q839 108 823 108H740H633Q618 108 618 93V59Q618 44 603 44H500"/></g>'+
  '<g class="route-lower"><path d="M80 180H145Q162 180 162 200H260V292H500"/>'+
  '<path d="M920 180H855Q838 180 838 200H740V292H500"/>'+
  '<path d="M260 108V200H340Q356 200 356 184V144Q356 128 372 128H500"/>'+
  '<path d="M740 108V200H660Q644 200 644 184V144Q644 128 628 128H500"/>'+
  '<path d="M500 128V44"/></g>'+
  '<g class="route-cross"><path d="M260 108H300Q316 108 316 124V188Q316 204 332 204H500"/>'+
  '<path d="M740 108H700Q684 108 684 124V188Q684 204 668 204H500"/></g>'+
  '<g class="route-recovery"><path d="M500 288V356"/></g></svg>'
 return {project,score,wingLabels,routes}
})()
