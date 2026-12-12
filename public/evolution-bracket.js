/* Project the existing tournament results onto the two visual wings. */
const EvolutionBracket=(()=>{
 const nodes=[
  ['start-left','START','left','Старт','start',8,45],
  ['start-right','START','right','Старт','start',92,45],
  ['apex-left','UB','left','Apex','apex',26,27],
  ['apex-right','UB','right','Apex','apex',74,27],
  ['lower1-left','LB1','left','Рубеж','lower1',26,50],
  ['lower1-right','LB1','right','Рубеж','lower1',74,50],
  ['lower2-left','LB2','left','Глубина','lower2',26,70],
  ['lower2-right','LB2','right','Глубина','lower2',74,70],
  ['apex-middle','UB','shared','Apex','apex',50,31],
  ['rub-middle','LB1','shared','Рубеж','lower1',50,52],
  ['lower2-middle','LB2','shared','Дно','lower2',50,75],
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


 // Route coordinates terminate outside the card, so the arrowheads remain visible.
 const paired=[
  ['start-apex','start','apex','win',[[147,168],[167,168],[167,108],[193,108]],true],
  ['start-rub','start','lower1','loss',[[147,192],[167,192],[167,200],[193,200]],true],
  ['apex-final','apex','final','win',[[260,82],[260,43],[420,43]]],
  ['apex-rub','apex','lower1','loss',[[260,134],[260,173]]],
  ['rub-apex-middle','lower1','apex-middle','win',[[327,195],[348,195],[410,130],[433,130]]],
  ['rub-depth','lower1','lower2','loss',[[260,226],[260,253]]],
  ['depth-rub-middle','lower2','rub-middle','win',[[327,273],[353,273],[410,216],[433,216]]],
  ['depth-bottom','lower2','lower2-middle','loss',[[327,290],[355,290],[403,305],[433,305]]]
 ]
 const centre=[
  ['apex-final-middle','apex-middle','final','win',[[512,98],[512,67]]],
  ['final-apex-middle','final','apex-middle','loss',[[488,66],[488,97]]],
  ['rub-apex','rub-middle','apex-middle','win',[[512,182],[512,151]]],
  ['apex-rub-middle','apex-middle','rub-middle','loss',[[488,150],[488,181]]],
  ['rub-depth-middle','rub-middle','lower2-middle','loss',[[488,234],[488,273]]],
  ['bottom-rub-middle','lower2-middle','rub-middle','win',[[512,274],[512,235]]],
  ['depth-recovery','lower2-middle','recovery','loss',[[500,326],[500,339]]]
 ]
 const focusPath=points=>{
  const at=(point,neighbor,distance)=>{
   const dx=neighbor[0]-point[0],dy=neighbor[1]-point[1],length=Math.hypot(dx,dy)
   const fraction=Math.min(.45,distance/length)
   return (point[0]+dx*fraction)+' '+(point[1]+dy*fraction)
  }
  let path='M'+points[0].join(' ')
  for(let i=1;i<points.length-1;i++){
   const p=points[i]
   path+='L'+at(p,points[i-1],10)+'Q'+p.join(' ')+' '+at(p,points[i+1],10)
  }
  return path+'L'+points.at(-1).join(' ')
 }
 const routes=[
  ...paired.flatMap(([key,from,to,kind,points,direct])=>['left','right'].map(side=>({
   id:key+'-'+side,from:from+'-'+side,to:['final','apex-middle','rub-middle','lower2-middle'].includes(to)?to:to+'-'+side,
   kind,direct,points:side==='left'?points:points.map(([x,y])=>[1000-x,y])
  }))),
  ...centre.map(([id,from,to,kind,points])=>({id,from,to,kind,points}))
 ]
 function transitions(t,nodes){
  const byId=new Map(nodes.map(n=>[n.id,n])),matches=t?.matches||[],before=new Map(),last=new Map()
  for(const match of matches){
   before.set(match,[last.get(match.a),last.get(match.b)])
   if(match.status==='finished'&&match.winner){
    last.set(match.a,match)
    last.set(match.b,match)
   }
  }
  const loser=m=>m.winner===m.a?m.b:m.winner===m.b?m.a:null
  return routes.map(edge=>{
   const fromNode=byId.get(edge.from),toNode=byId.get(edge.to)
   const previous=new Set(fromNode.matches.filter(m=>m.status==='finished'&&m.winner))
   const passed=edge.kind==='win'?(m,id)=>m.winner===id:(m,id)=>loser(m)===id
   const entrants=edge.direct?[...previous].map(m=>edge.kind==='win'?m.winner:loser(m)):
    toNode.matches.flatMap(next=>[next.a,next.b].filter((id,i)=>{
     const prior=before.get(next)?.[i]
     return id!=null&&previous.has(prior)&&passed(prior,id)
    }))
   return {...edge,path:focusPath(edge.points),fromNode,toNode,bots:[...new Set(entrants.filter(id=>id!=null))]}
  })
 }
 return {project,score,wingLabels,transitions}
})()
