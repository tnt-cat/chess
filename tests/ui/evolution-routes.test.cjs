const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const vm=require('node:vm')
const test=require('node:test')
const file=process.env.CHESS_ROUTE_SOURCE||path.resolve(__dirname,'../../web/evolution-bracket.js')
const context=vm.createContext({})
vm.runInContext(fs.readFileSync(file,'utf8')+'\nthis.bracket=EvolutionBracket',context)
const {project,transitions}=context.bracket
const m=(bracket,round,a,b,winner,status='finished')=>({bracket,round,a,b,winner,status})
const matchFixture=[
 m('UB',1,'a','b','a'),m('UB',1,'c','d','c'),m('UB',1,'e','f','e'),m('UB',1,'g','h',null,'running'),
 m('UB',2,'a','c','a'),m('LB1',1,'b','f','b'),m('UB',2,'a','f','a'),m('LB2',1,'c','d','d'),
 m('FINAL',1,'a','d',null,'planned')
]
const find=(fixture,id)=>{
 const model={matches:fixture}
 return transitions(model,project(model)).find(edge=>edge.id===id)
}
const bots=(fixture,id)=>Array.from(find(fixture,id).bots)
test('For the first upper and lower paths, only resolved start matches contribute',()=>{
 assert.deepEqual(bots(matchFixture,'start-apex-left'),['a','c'])
 assert.deepEqual(bots(matchFixture,'start-apex-right'),['e'])
 assert.deepEqual(bots(matchFixture,'start-rub-right'),['f'])
})
test('Final transitions use the latest recorded stage for each finalist',()=>{
 assert.deepEqual(bots(matchFixture,'apex-final-left'),[])
 assert.deepEqual(bots(matchFixture,'apex-final-middle'),['a'])
 assert.deepEqual(bots(matchFixture,'apex-final-right'),[])
 assert.deepEqual(bots(matchFixture.slice(0,-1),'apex-final-middle'),[])
})
test('Central lower transition and the Recovery edge remain within the visual frame',()=>{
 const n=project({matches:matchFixture})
 assert.equal(n.find(node=>node.id==='rub-middle').code,'LB1')
 assert(n.find(node=>node.id==='recovery').y<100)
 assert.equal(find(matchFixture,'depth-recovery').fromNode.code,'LB2')
 assert.equal(find(matchFixture,'depth-recovery').toNode.code,'REC')
})
