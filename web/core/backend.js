// Where the site's /api/... requests go. Technical part (Claude), docs/api/chess-core.md.
// With the Rust server (Codespaces, own computer): to the server, as before.
// Without it (static hosting such as Cloudflare): to a Web Worker in this browser that runs
// the same Rust code compiled to WebAssembly (core/lab-worker.js + core/chess_lab.wasm).
// Either way the caller gets a fetch Response with the same JSON.
const Backend=(()=>{
 'use strict'
 // scripts/build-site.sh sets this to true in the static copy: no server to ask.
 const STATIC_SITE=false
 let mode=null,known=null,worker=null,seq=0
 const pending=new Map()

 // 'server' when our server answers /api/ready with JSON, otherwise 'local'.
 function detect(){
  return mode??=(async()=>{
   const found=await probe()
   known=found
   return found
  })()
 }
 async function probe(){
   if(STATIC_SITE||typeof location!=='undefined'&&location.protocol==='file:')return 'local'
   try{
    const response=await fetch('/api/ready',{cache:'no-store',signal:AbortSignal.timeout(4000)})
    if(response.ok&&(response.headers.get('content-type')||'').includes('application/json')){
     const data=await response.json()
     if(data&&typeof data.engine==='string'&&!data.local)return 'server'
    }
   }catch{}
   return 'local'
 }
 // The mode once known, else null (for texts drawn before the first request finishes).
 const current=()=>known

 function start(){
  const w=new Worker('core/lab-worker.js')
  w.onmessage=e=>{
   const {id,status,body}=e.data||{},p=pending.get(id)
   if(!p)return
   pending.delete(id)
   p.resolve(new Response(JSON.stringify(body??{}),{status:Number(status)||500,headers:{'Content-Type':'application/json'}}))
  }
  w.onerror=e=>{
   e.preventDefault?.()
   for(const p of pending.values())p.reject(new Error('Движок в браузере не запустился'))
   pending.clear();worker=null
  }
  return w
 }

 function local(path,init){
  worker??=start()
  return new Promise((resolve,reject)=>{
   const id=++seq,signal=init.signal
   if(signal?.aborted)return reject(signal.reason??new DOMException('Aborted','AbortError'))
   pending.set(id,{resolve,reject})
   signal?.addEventListener('abort',()=>{if(pending.delete(id))reject(signal.reason??new DOMException('Aborted','AbortError'))},{once:true})
   worker.postMessage({id,method:String(init.method||'GET').toUpperCase(),path:String(path),body:typeof init.body==='string'?init.body:''})
  })
 }

 // fetch-like: request('/api/move', {method:'POST', headers, body, signal}).
 async function request(path,init={}){
  if(await detect()==='server')return fetch(path,init)
  return local(path,init)
 }

 // After logging in or out: the lab in this browser saves to the cloud and starts again for the new account
 // (the owner's lab is in the cloud, other visitors have Sandbox only; core/lab-worker.js).
 async function restart(){
  if(!worker)return
  const old=worker
  try{await Promise.race([local('/local/close',{method:'POST',body:'{}'}),new Promise(r=>setTimeout(r,15000))])}catch{}
  old.terminate()
  if(worker===old)worker=null
  for(const p of pending.values())p.reject(new Error('Лаборатория перезапускается'))
  pending.clear()
 }
 if(typeof window!=='undefined'){
  detect()
  // A hidden page may be closed or frozen: the owner's lab saves to the cloud first.
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'&&worker)local('/local/flush',{method:'POST',body:'{}'}).catch(()=>{})})
 }
 // Starts the lab in this browser now (site without our server): the owner's devices compute together
 // whenever the site is open, not only after a lab screen was opened.
 async function wake(){if(await detect()==='local')worker??=start()}
 return {request,mode:detect,current,restart,wake}
})()
if(typeof module!=='undefined')module.exports=Backend
