// The site's server inside the browser: a Web Worker running chess_lab.wasm (our Rust engine,
// Evolution Core and Sandbox). Technical part (Claude). Used by core/backend.js when the site
// is served without our server. Messages: {id, method, path, body} → {id, status, body}.
// Lab files are kept in this browser's IndexedDB ("chess-lab"); only one tab runs the lab.
// With 2+ threads the games are played by helpers (core/lab-helper.js), one per thread.
// Device power and statistics: GET/POST /local/power (kept in IndexedDB "chess-device").
'use strict'
const encoder=new TextEncoder(),decoder=new TextDecoder()
let wasm=null,module=null,lab='closed',labError='',timer=null,lastSave=0

function call(request){
 const bytes=encoder.encode(request),ptr=wasm.chess_alloc(bytes.length)
 try{
  new Uint8Array(wasm.memory.buffer,ptr,bytes.length).set(bytes)
  const at=wasm.chess_call(ptr,bytes.length),length=wasm.chess_result_len()
  const answer=JSON.parse(decoder.decode(new Uint8Array(wasm.memory.buffer,at,length)))
  if(!answer.ok)throw new Error(answer.error)
  return answer
 }finally{wasm.chess_free(ptr,bytes.length)}
}
const now=()=>call('clock\n'+Date.now())

async function load(){
 const response=await fetch('chess_lab.wasm',{credentials:'same-origin'})
 if(!response.ok)throw new Error('chess_lab.wasm: '+response.status)
 try{module=await WebAssembly.compileStreaming(response.clone())}catch{module=await WebAssembly.compile(await response.arrayBuffer())}
 wasm=(await WebAssembly.instantiate(module,{})).exports
}

// ---- this device: threads and statistics (not part of the lab files)
const CORES=Math.max(1,Math.min(32,Number(self.navigator?.hardwareConcurrency)||1))
const BREAK_MS=30000,DAYS=60
let power={threads:Math.max(1,Math.floor(CORES/2)),name:deviceName()}
let stats={days:{},breaks:[]}
function deviceName(){
 const ua=String(self.navigator?.userAgent||'')
 const os=/Android/.test(ua)?'Android':/iPhone|iPad/.test(ua)?'iPhone/iPad':/Windows/.test(ua)?'Windows':/Mac OS/.test(ua)?'Mac':/Linux/.test(ua)?'Linux':'Устройство'
 const browser=/Edg\//.test(ua)?'Edge':/Firefox\//.test(ua)?'Firefox':/Chrome\//.test(ua)?'Chrome':/Safari\//.test(ua)?'Safari':''
 return (os+(browser?' · '+browser:'')).slice(0,40)
}
let deviceDb=null
function device(){
 return deviceDb??=new Promise((resolve,reject)=>{
  const r=indexedDB.open('chess-device',1)
  r.onupgradeneeded=()=>r.result.createObjectStore('kv')
  r.onsuccess=()=>resolve(r.result)
  r.onerror=()=>reject(r.error)
 })
}
async function deviceGet(key){
 const d=await device()
 return new Promise(resolve=>{const r=d.transaction('kv','readonly').objectStore('kv').get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>resolve(undefined)})
}
async function devicePut(key,value){
 const d=await device()
 return new Promise(resolve=>{const tx=d.transaction('kv','readwrite');tx.objectStore('kv').put(value,key);tx.oncomplete=resolve;tx.onerror=()=>resolve()})
}
async function loadDevice(){
 try{
  const p=await deviceGet('power'),st=await deviceGet('stats')
  if(p&&Number.isInteger(p.threads))power.threads=Math.max(1,Math.min(CORES,p.threads))
  if(p&&typeof p.name==='string'&&p.name.trim())power.name=p.name.trim().slice(0,40)
  if(st&&typeof st==='object'&&st.days&&Array.isArray(st.breaks))stats=st
 }catch{}
}
const today=()=>new Date().toISOString().slice(0,10)
function day(){
 const d=stats.days[today()]??={ms:0,game:0,task:0,match:0,arena:0,sandbox:0}
 return d
}
function countDone(done){
 if(!done)return
 const d=day()
 for(const k of ['game','task','match','arena','sandbox'])d[k]+=Number(done[k])||0
}
// Computing time: a beat every 5 s while the lab works; a long silence means the browser stopped it.
let lastBeat=0,statsDirty=false
function beat(working){
 const t=Date.now()
 if(working){
  if(lastBeat){
   const gap=t-lastBeat
   if(gap>BREAK_MS){stats.breaks.push({from:new Date(lastBeat).toISOString(),to:new Date(t).toISOString()});stats.breaks=stats.breaks.slice(-30)}
   else day().ms+=gap
  }
  lastBeat=t
 }else lastBeat=0
 statsDirty=true
}
function saveStats(){
 if(!statsDirty)return
 statsDirty=false
 const keys=Object.keys(stats.days).sort()
 for(const k of keys.slice(0,Math.max(0,keys.length-DAYS)))delete stats.days[k]
 devicePut('stats',stats)
}
setInterval(()=>{beat(working());saveStats()},5000)

// ---- helpers: one per thread when there are 2+ threads
let helpers=[],idle=[],queue=[],answers=[],inFlight=new Map()
const working=()=>lab==='open'&&(busy||inFlight.size>0)
let busy=false
function startHelpers(){
 for(const h of helpers)h.terminate()
 helpers=[];idle=[];queue=[];answers=[];inFlight=new Map()
 const n=power.threads>1?power.threads:0
 if(lab==='open')call('lab_helpers\n'+n)
 for(let i=0;i<n;i++){
  const h=new Worker('lab-helper.js')
  h.postMessage({module})
  h.onmessage=e=>{
   const {key,result,failed}=e.data||{},job=inFlight.get(key)
   if(!job||job.helper!==h)return
   inFlight.delete(key)
   if(failed)queue.push([key,job.job]);else answers.push([key,result??null])
   idle.push(h);pump();schedule(10)
  }
  h.onerror=e=>{e.preventDefault?.();labError='Помощник остановился';startHelpers();schedule()}
  helpers.push(h);idle.push(h)
 }
}
function pump(){
 while(idle.length&&queue.length){
  const h=idle.pop(),[key,job]=queue.shift()
  inFlight.set(key,{helper:h,job})
  h.postMessage({key,job})
 }
}

// ---- IndexedDB: one store, file name → text
function db(){
 return new Promise((resolve,reject)=>{
  const r=indexedDB.open('chess-lab',1)
  r.onupgradeneeded=()=>r.result.createObjectStore('files')
  r.onsuccess=()=>resolve(r.result)
  r.onerror=()=>reject(r.error)
 })
}
let dbPromise=null
async function readFiles(){
 const d=await (dbPromise??=db())
 return new Promise((resolve,reject)=>{
  const files={},tx=d.transaction('files','readonly'),cursor=tx.objectStore('files').openCursor()
  cursor.onsuccess=()=>{const c=cursor.result;if(c){if(typeof c.value==='string')files[String(c.key)]=c.value;c.continue()}}
  tx.oncomplete=()=>resolve(files)
  tx.onerror=()=>reject(tx.error)
 })
}
async function writeFiles(list){
 if(!list.length)return
 const d=await (dbPromise??=db())
 await new Promise((resolve,reject)=>{
  const tx=d.transaction('files','readwrite'),store=tx.objectStore('files')
  for(const [name,text] of list)store.put(text,name)
  tx.oncomplete=resolve
  tx.onerror=()=>reject(tx.error)
 })
}
// Copies what the lab changed to IndexedDB; a save is in flight at most once.
let saving=Promise.resolve()
function save(){
 if(lab!=='open')return
 const files=call('lab_changed').files
 if(files.length)saving=saving.then(()=>writeFiles(files)).catch(e=>{labError='Не удалось сохранить: '+e.message})
}

// ---- only one tab may run the lab (Web Locks); the lock is held while this worker lives
function lock(){
 if(!self.navigator?.locks)return Promise.resolve(true)
 return new Promise(resolve=>{
  navigator.locks.request('chess-lab',{ifAvailable:true},held=>{
   resolve(!!held)
   return held?new Promise(()=>{}):undefined
  }).catch(()=>resolve(false))
 })
}

async function openLab(){
 if(!(await lock())){lab='busy';return}
 await loadDevice()
 const index=await (await fetch('../data/puzzles/index.json')).json()
 const puzzles={'index.json':JSON.stringify(index)}
 const names=(index.buckets||[]).map(b=>b.file).filter(f=>/^r\d{4}\.json$/.test(f))
 await Promise.all(names.map(async f=>{const r=await fetch('../data/puzzles/'+f);if(r.ok)puzzles[f]=await r.text()}))
 // Start positions of the arenas Positional, Conversion and Survival (may be missing: those arenas then say so).
 const evals={}
 const evalIndex=await fetch('../data/evals/index.json').then(r=>r.ok?r.text():null).catch(()=>null)
 if(evalIndex){
  evals['index.json']=evalIndex
  let list=[];try{list=JSON.parse(evalIndex).files.map(f=>f.file).filter(f=>/^(positional|conversion|survival)\.json$/.test(f))}catch{}
  await Promise.all(list.map(async f=>{const r=await fetch('../data/evals/'+f);if(r.ok)evals[f]=await r.text()}))
 }
 const files=await readFiles()
 now()
 call('lab_open\n'+JSON.stringify({files,puzzles,evals}))
 lab='open'
 startHelpers()
 save()
 schedule()
}

// ---- the lab works between messages: one unit at a time, or handing games to the helpers
function schedule(delay=0){if(!timer&&lab==='open')timer=setTimeout(step,delay)}
function step(){
 timer=null
 try{
  now()
  if(answers.length){call('lab_answer\n'+JSON.stringify(answers));answers=[]}
  const r=call('lab_tick\n1')
  busy=r.busy
  countDone(r.done)
  if(!busy){queue=[];beat(false)}else if(!lastBeat)beat(true)
  for(const j of r.jobs||[])if(!inFlight.has(j[0])&&!queue.some(q=>q[0]===j[0]))queue.push(j)
  pump()
  if(Date.now()-lastSave>2000||!busy){lastSave=Date.now();save()}
  // With helpers: wait for their answers, unless the tick moved on without asking for games.
  if(busy&&(!helpers.length||(!r.jobs?.length&&!inFlight.size&&!queue.length)))schedule()
 }catch(e){labError=e.message}
}

async function local(method,path,body){
 if(path!=='/local/power')return [404,{error:'not found'}]
 if(method==='POST'){
  let data={};try{data=JSON.parse(body||'{}')}catch{return [400,{error:'bad json'}]}
  if(data.threads!==undefined){
   const t=Number(data.threads)
   if(!Number.isInteger(t)||t<1||t>CORES)return [400,{error:'threads: 1–'+CORES}]
   if(t!==power.threads){power.threads=t;if(lab==='open'){startHelpers();schedule()}}
  }
  if(data.name!==undefined){
   const n=String(data.name).replace(/\s+/g,' ').trim()
   if(!n||n.length>40)return [400,{error:'name: 1–40'}]
   power.name=n
  }
  await devicePut('power',power)
 }
 return [200,{threads:power.threads,cores:CORES,name:power.name,helpers:helpers.length,queue:queue.length,inFlight:inFlight.size,working:working(),stats}]
}

// Moves and review need only the module; the lab also needs puzzles and saved files.
const loaded=load()
const ready=loaded.then(async()=>{
 now()
 try{await openLab()}catch(e){lab='failed';labError=e.message}
})

const isLab=path=>/^\/api\/(lab|sandbox)(\/|$|\?)/.test(path)

self.onmessage=async e=>{
 const {id,method,path,body}=e.data||{}
 let status=500,answer={error:'Движок в браузере не запустился'}
 try{
  await loaded
  if(isLab(String(path)))await ready
  if(typeof path!=='string'||path.length>512||typeof body!=='string')throw new Error('bad request')
  if(path.startsWith('/local/')){
   await ready
   ;[status,answer]=await local(method,path,body)
  }else if(isLab(path)&&lab!=='open'){
   status=503
   answer={error:lab==='busy'?'Лаборатория уже открыта в другой вкладке этого браузера':'Лаборатория не открылась'+(labError?': '+labError:'')}
  }else{
   now()
   const r=call('api\n'+String(method).replace(/\s/g,'')+'\n'+path.replace(/\s/g,'')+'\n'+body)
   status=r.status;answer=r.body
   if(path==='/api/ready'&&answer&&typeof answer==='object'){answer.labState=lab;if(labError)answer.labError=labError}
   if(isLab(path)&&method==='POST'){save();schedule()}
  }
 }catch(err){answer={error:String(err?.message||err)}}
 self.postMessage({id,status,body:answer})
}
