// A plain static file server for tests, like static hosting (Cloudflare): serves a folder,
// adds the headers from its _headers file (only the "/*" block), 404 for anything else.
// /api/account|cloud|admin|friends/* go to the accounts Worker (cloud/worker.mjs) on a D1 stand-in in memory,
// as on Cloudflare. CHESS_TEST_OWNER=<login>: that login becomes the owner when it registers (only here; on the
// site the owner is set by .github/workflows/owner.yml).
//   node tests/static-server.cjs dist/site/public 3211
const http=require('node:http'),fs=require('node:fs'),path=require('node:path')
const root=path.resolve(process.argv[2]||'dist/site/public'),port=Number(process.argv[3]||3211)
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
 '.json':'application/json','.wasm':'application/wasm','.svg':'image/svg+xml','.png':'image/png'}
const headers={}
let block=false
for(const line of fs.readFileSync(path.join(root,'_headers'),'utf8').split('\n')){
 if(line.startsWith('#')||!line.trim())continue
 if(!line.startsWith(' ')){block=line.trim()==='/*';continue}
 if(block){const i=line.indexOf(':');headers[line.slice(0,i).trim()]=line.slice(i+1).trim()}
}
const {d1}=require('./d1.cjs')
const cloud={DB:d1(),PEPPER:require('node:crypto').randomBytes(32).toString('hex')}
const owner=process.env.CHESS_TEST_OWNER
if(owner){
 if(!/^[A-Za-z0-9А-Яа-яЁё_-]{3,20}$/.test(owner))throw new Error('CHESS_TEST_OWNER: a login')
 cloud.DB.raw.exec("CREATE TRIGGER test_owner AFTER INSERT ON users WHEN NEW.login_key='"+owner.toLowerCase()+"' BEGIN UPDATE users SET role='owner' WHERE id=NEW.id; END")
}

let worker=null
async function api(req,res){
 worker??=(await import('../cloud/worker.mjs')).default
 const chunks=[]
 for await(const c of req)chunks.push(c)
 const init={method:req.method,headers:{...req.headers,'cf-connecting-ip':'127.0.0.1'}}
 if(chunks.length)init.body=Buffer.concat(chunks)
 const r=await worker.fetch(new Request('http://'+req.headers.host+req.url,init),cloud)
 res.statusCode=r.status
 r.headers.forEach((v,k)=>res.setHeader(k,v))
 res.end(Buffer.from(await r.arrayBuffer()))
}
http.createServer((req,res)=>{
 if(/^\/api\/(account|cloud|admin|friends)([/?]|$)/.test(req.url))return api(req,res).catch(e=>{res.statusCode=500;res.end(String(e.message))})
 for(const [k,v] of Object.entries(headers))res.setHeader(k,v)
 let name=decodeURIComponent(new URL(req.url,'http://x').pathname)
 if(name.endsWith('/'))name+='index.html'
 const file=path.join(root,name)
 if(!file.startsWith(root+path.sep)||path.basename(file).startsWith('_')||req.method!=='GET'&&req.method!=='HEAD'){res.statusCode=404;return res.end('Not found')}
 fs.readFile(file,(err,data)=>{
  if(err){res.statusCode=404;return res.end('Not found')}
  res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream')
  res.end(data)
 })
}).listen(port,'127.0.0.1',()=>console.log('static http://127.0.0.1:'+port+' '+root))
