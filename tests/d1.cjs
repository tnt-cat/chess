// Cloudflare D1's interface over Node's SQLite, with the tables of cloud/migrations — for tests of the
// accounts Worker (tests/cloud.test.cjs) and for the static test server (tests/static-server.cjs).
const fs=require('node:fs'),path=require('node:path')

function d1(){
 const {DatabaseSync}=require('node:sqlite')
 const db=new DatabaseSync(':memory:')
 db.exec('PRAGMA foreign_keys=ON')
 const dir=path.join(__dirname,'../cloud/migrations')
 for(const f of fs.readdirSync(dir).sort())db.exec(fs.readFileSync(path.join(dir,f),'utf8'))
 const statement=(sql,args=[])=>({
  bind:(...a)=>statement(sql,a),
  async first(){return db.prepare(sql).get(...args)??null},
  async all(){return {results:db.prepare(sql).all(...args)}},
  async run(){const r=db.prepare(sql).run(...args);return {meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}}},
  _run(){return db.prepare(sql).run(...args)}
 })
 return {
  raw:db,
  prepare:sql=>statement(sql),
  // As D1: one transaction, a result with meta.changes for each statement.
  async batch(list){
   const out=[]
   db.exec('BEGIN')
   try{for(const s of list){const r=s._run();out.push({meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}})};db.exec('COMMIT')}
   catch(e){db.exec('ROLLBACK');throw e}
   return out
  }
 }
}
module.exports={d1}
