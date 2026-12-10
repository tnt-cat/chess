// The site's server inside the browser: a Web Worker running chess_lab.wasm (our Rust engine,
// Evolution Core and Sandbox). Technical part (Claude). Used by core/backend.js when the site
// is served without our server. Messages: {id, method, path, body} → {id, status, body}.
// Lab files are kept in this browser's IndexedDB ("chess-lab"); only one tab runs the lab.
'use strict'
const encoder=new TextEncoder(),decoder=new TextDecoder()
let wasm=null,lab='closed',labError='',timer=null,lastSave=0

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
 let module
 try{module=await WebAssembly.compileStreaming(response.clone())}catch{module=await WebAssembly.compile(await response.arrayBuffer())}
 wasm=(await WebAssembly.instantiate(module,{})).exports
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
 save()
 schedule()
}

// ---- the lab works between messages, one unit at a time
function schedule(){if(!timer&&lab==='open')timer=setTimeout(step,0)}
function step(){
 timer=null
 try{
  now()
  const busy=call('lab_tick\n1').busy
  if(Date.now()-lastSave>2000||!busy){lastSave=Date.now();save()}
  if(busy)schedule()
 }catch(e){labError=e.message}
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
  if(isLab(path)&&lab!=='open'){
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
