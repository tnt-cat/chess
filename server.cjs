'use strict'
const http=require('node:http'),fs=require('node:fs'),path=require('node:path')
const {spawn}=require('node:child_process')
const root=__dirname,port=Number(process.env.PORT||3210)
const binary=path.join(root,'engine','target','release','chess-engine'+(process.platform==='win32'?'.exe':''))
const files=new Set(['index.html','style.css','layout.css','bridge.js','app.js','art.js','profile.js','effects.js','engine/stockfish.js','vendor/dist/cjs/chess.js'])
const hosts=new Set(['127.0.0.1:'+port,'localhost:'+port])
const forwarded=process.env.CODESPACE_NAME&&process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN
 ? process.env.CODESPACE_NAME+'-'+port+'.'+process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:null
if(forwarded)hosts.add(forwarded)
const move=/^[a-h][1-8][a-h][1-8][qrbn]?$/
let busy=0
function reply(res,status,data,type='application/json; charset=utf-8'){
 if(res.destroyed||res.writableEnded)return
 res.writeHead(status,{'Content-Type':type})
 res.end(Buffer.isBuffer(data)?data:JSON.stringify(data))
}
function run(res,moves,level){
 if(busy>=2)return reply(res,429,{error:'busy'})
 busy++
 const child=spawn(binary,[],{shell:false,windowsHide:true,stdio:['pipe','pipe','ignore'],env:{}})
 let done=false,buffer='',stage=0
 const timeout=setTimeout(()=>end(504,{error:'timeout'}),9000)
 function end(status,data){
  if(done)return
  done=true;clearTimeout(timeout);child.kill();reply(res,status,data)
 }
 child.once('close',()=>{busy--;end(503,{error:'engine'})})
 child.once('error',()=>end(503,{error:'engine'}))
 child.stdin.on('error',()=>end(503,{error:'engine'}))
 res.once('close',()=>end(499,{}))
 child.stdout.setEncoding('utf8')
 child.stdout.on('data',chunk=>{
  buffer+=chunk
  if(buffer.length>65536)return end(502,{error:'protocol'})
  const lines=buffer.split('\n');buffer=lines.pop()
  for(const raw of lines){
   const line=raw.trim()
   if(done)return
   if(line.startsWith('info string Invalid position'))return end(422,{error:'illegal'})
   if(stage===0&&line==='uciok'){
    stage=1
    child.stdin.write('ucinewgame\nposition startpos'+(moves.length?' moves '+moves.join(' '):'')+'\nisready\n')
   }else if(stage===1&&line==='readyok'){
    stage=2
    const [depth,nodes,ms]=[[2,1200,350],[4,25000,1200],[7,180000,3500]][level-1]
    child.stdin.write('go depth '+depth+' nodes '+nodes+' movetime '+ms+'\n')
   }else if(stage===2&&line.startsWith('bestmove ')){
    const best=line.split(' ')[1]
    if(!move.test(best))return end(409,{error:'no move'})
    end(200,{move:best})
   }
  }
 })
 child.stdin.write('uci\n')
}
const server=http.createServer(async(req,res)=>{
 res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https://cdn.jsdelivr.net; worker-src blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
 res.setHeader('X-Content-Type-Options','nosniff')
 res.setHeader('Referrer-Policy','no-referrer')
 res.setHeader('Cross-Origin-Resource-Policy','same-origin')
 res.setHeader('Cache-Control','no-store')
 if(!hosts.has(req.headers.host))return reply(res,403,{})
 if(req.method==='GET'){
  if(req.url==='/api/ready')return reply(res,fs.existsSync(binary)?200:503,{engine:'rust'})
  const file=req.url==='/'?'index.html':req.url.slice(1)
  if(!files.has(file))return reply(res,404,{})
  const type=file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'
  return fs.readFile(path.join(root,file),(err,data)=>err?reply(res,404,{}):reply(res,200,data,type+'; charset=utf-8'))
 }
 if(req.method!=='POST'||req.url!=='/api/move')return reply(res,404,{})
 const allowedOrigin=req.headers.origin==='http://'+req.headers.host||(forwarded&&req.headers.origin==='https://'+forwarded)
 if(!allowedOrigin||req.headers['content-type']!=='application/json')return reply(res,403,{})
 try{
  let body=''
  for await(const chunk of req){body+=chunk;if(body.length>16384)return reply(res,413,{})}
  const {moves,level}=JSON.parse(body)
  if(![1,2,3].includes(level)||!Array.isArray(moves)||moves.length>1500||
    moves.some(m=>typeof m!=='string'||m.length>5||!move.test(m)))return reply(res,400,{})
  run(res,moves,level)
 }catch{reply(res,400,{})}
})
server.requestTimeout=10000
server.headersTimeout=8000
server.listen(port,'127.0.0.1',()=>console.log('Chess · http://127.0.0.1:'+port))
