const test=require('node:test')
const assert=require('node:assert/strict')
const stats=require('../web/profile.js')
test('Personal results respect side and exclude shared and imported games',()=>{
 const g={moves:[],mode:'bot',human:'b',score:'0-1'}
 const p=stats.summarize([g,{...g,human:'w'},{...g,score:'1/2-1/2'},
   {...g,mode:'local'},{...g,imported:true}])
 assert.equal(p.bot,3)
 assert.deepEqual([p.win,p.draw,p.loss],[1,1,1])
 assert.equal(p.winRate,33)
 assert.equal(p.local,1)
 assert.equal(p.imported,1)
 assert.equal(stats.summarize([]).winRate,null)
})
test('Time labels omit zero increment',()=>{
 assert.equal(stats.duration({initial:600000,inc:0}),'10 мин')
 assert.equal(stats.duration({initial:180000,inc:2000}),'3 мин · +2 сек за ход')
})
