/* Project the existing tournament results onto the two visual wings. */
const EvolutionBracket=(()=>{
 const nodes=[
  ['start-left','START','left','Старт','start',8,45],
  ['start-right','START','right','Старт','start',92,45],
  ['apex-left','UB','left','Apex','apex',26,27],
  ['apex-right','UB','right','Apex','apex',74,27],
  ['lower1-left','LB1','left','Рубеж','lower1',26,50],
  ['lower1-right','LB1','right','Рубеж','lower1',74,50],
  ['lower2-left','LB2','left','Глубина','lower2',26,72],
  ['lower2-right','LB2','right','Глубина','lower2',74,72],
  ['apex-middle','UB','shared','Apex','apex',50,31],
  ['rub-middle','LB1','shared','Рубеж','lower1',50,52],
  ['lower2-middle','LB2','shared','Глубина','lower2',50,72],
  ['final','FINAL','','Финал','alpha',50,10],
  ['recovery','REC','','Recovery','recovery',50,91.5]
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

 const routes=[
  ['start-apex-left','start-left','apex-left','upper','M80 180H145Q161 180 161 164V124Q161 108 177 108H260','win'],
  ['start-apex-right','start-right','apex-right','upper','M920 180H855Q839 180 839 164V124Q839 108 823 108H740','win'],
  ['start-rub-left','start-left','lower1-left','lower','M80 180H143Q164 180 164 200H260','loss'],
  ['start-rub-right','start-right','lower1-right','lower','M920 180H857Q836 180 836 200H740','loss'],
  ['apex-final-left','apex-left','final','upper','M260 108H367Q382 108 382 93V59Q382 40 400 40H500'],
  ['apex-final-right','apex-right','final','upper','M740 108H633Q618 108 618 93V59Q618 40 600 40H500'],
  ['apex-rub-left','apex-left','lower1-left','lower','M260 108V200'],
  ['apex-rub-right','apex-right','lower1-right','lower','M740 108V200'],
  ['rub-shared-left','lower1-left','rub-middle','lower','M260 200H389Q409 200 409 208H500'],
  ['rub-shared-right','lower1-right','rub-middle','lower','M740 200H611Q591 200 591 208H500'],
  ['rub-apex','rub-middle','apex-middle','upper','M500 208V124'],
  ['apex-final-middle','apex-middle','final','upper','M500 124V40'],
  ['rub-depth-left','lower1-left','lower2-left','lower','M260 200V288'],
  ['rub-depth-right','lower1-right','lower2-right','lower','M740 200V288'],
  ['depth-shared-left','lower2-left','lower2-middle','lower','M260 288H500'],
  ['depth-shared-right','lower2-right','lower2-middle','lower','M740 288H500'],
  ['depth-recovery','lower2-middle','recovery','recovery','M500 288V366']
 ].map(([id,from,to,tone,path,start])=>({id,from,to,tone,path,start}))
 function transitions(t,nodes){
  const byId=new Map(nodes.map(n=>[n.id,n])),matches=t?.matches||[]
  const index=new Map(matches.map((m,i)=>[m,i])),appears=(m,id)=>m.a===id||m.b===id
  return routes.map(edge=>{
   const from=byId.get(edge.from),to=byId.get(edge.to)
   const source=from.matches.filter(m=>m.status==='finished')
   const candidates=edge.start?source.map(m=>edge.start==='win'?m.winner:m.winner===m.a?m.b:m.winner===m.b?m.a:null):
    to.matches.flatMap(next=>[next.a,next.b].filter(id=>{
     if(id==null)return false
     const previous=matches.slice(0,index.get(next)).findLast(m=>m.status==='finished'&&appears(m,id))
     return source.includes(previous)
    }))
   return {...edge,fromNode:from,toNode:to,bots:[...new Set(candidates.filter(id=>id!=null))]}
  })
 }
 return {project,score,wingLabels,transitions}
})()
