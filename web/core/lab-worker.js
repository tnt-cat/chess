// The site's server inside the browser: a Web Worker running chess_lab.wasm (our Rust engine,
// Evolution Core and Sandbox). Technical part (Claude). Used by core/backend.js when the site
// is served without our server. Messages: {id, method, path, body} → {id, status, body}.
// Where the lab lives (docs/api/accounts.md): the owner's lab is in the cloud (/api/cloud/lab), one device runs it
// and the others watch («viewer»); everyone else has Sandbox only, kept in this browser's IndexedDB ("chess-sandbox").
// Only one tab of a browser runs the lab.
// With 2+ threads the games are played by helpers (core/lab-helper.js), one per thread.
// All the owner's devices compute together: the lab's device puts the games it cannot play itself into chunks in the
// cloud (/api/cloud/lab/sync), the other devices take chunks by their power (/api/cloud/lab/work) and send results;
// when the lab's device is gone (no sync for 45 s), another one takes the lab over from the last cloud save.
// Device power and statistics: GET/POST /local/power (kept in IndexedDB "chess-device").
'use strict'
const encoder=new TextEncoder(),decoder=new TextDecoder()
let wasm=null,module=null,lab='closed',labError='',timer=null,lastSave=0,VERSION=''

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
 const bytes=response.clone().arrayBuffer()
 try{module=await WebAssembly.compileStreaming(response)}catch{module=await WebAssembly.compile(await bytes)}
 wasm=(await WebAssembly.instantiate(module,{})).exports
 // Devices share games only with the same engine: its build is the version.
 VERSION=[...new Uint8Array(await crypto.subtle.digest('SHA-256',await bytes))].slice(0,8).map(x=>x.toString(16).padStart(2,'0')).join('')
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
// Games and puzzles other devices played for this lab: counted there, not here.
const elsewhereDone={game:0,task:0}
const kindOf=job=>job?.kind==='puzzle'?'task':'game'
function countDone(done){
 if(!done)return
 const d=day()
 for(const k of ['game','task','match','arena','sandbox']){
  let n=Number(done[k])||0
  if(k in elsewhereDone){const skip=Math.min(n,elsewhereDone[k]);elsewhereDone[k]-=skip;n-=skip}
  d[k]+=n
 }
}
// Computing time: only while this device really computes (a helper plays a game or the lab plays a unit itself),
// not while it waits for other devices or the cloud. A long silence of the 5 s timer means the browser stopped
// the page (sleep, background tab): a break, not computing time.
let lastBeat=0,statsDirty=false,active=0,busyFrom=0
function busyOn(){if(!active++)busyFrom=Date.now()}
function busyOff(){
 if(active<=0)return
 if(!--active){
  const gap=Date.now()-busyFrom
  if(gap<=BREAK_MS+5000)day().ms+=gap
  statsDirty=true
 }
}
// Cuts the open stretch, so a long one shows up and is saved.
function beat(working){
 const t=Date.now(),gap=lastBeat?t-lastBeat:0
 if((working||active)&&gap>BREAK_MS){stats.breaks.push({from:new Date(lastBeat).toISOString(),to:new Date(t).toISOString()});stats.breaks=stats.breaks.slice(-30)}
 if(active){if(gap<=BREAK_MS)day().ms+=t-busyFrom;busyFrom=t}
 lastBeat=working||active?t:0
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
const working=()=>(lab==='open'&&(busy||inFlight.size>0||cloudChunks.size>0))||(lab==='viewer'&&inFlight.size>0)
let busy=false
// Threads of the other devices helping the lab's device (from the last sync).
let remoteThreads=0
const localHelpers=()=>power.threads>1?power.threads:remoteThreads>0?1:0
function labHelpers(){if(lab==='open')call('lab_helpers\n'+Math.min(32,localHelpers()+remoteThreads))}
function stopHelpers(){
 for(const h of helpers)h.terminate()
 for(let i=inFlight.size;i>0;i--)busyOff()
 helpers=[];idle=[];queue=[];answers=[];inFlight=new Map()
}
// The lab's device: its own helpers; another device: helpers for the chunks it took.
function startHelpers(n=localHelpers()){
 stopHelpers()
 labHelpers()
 for(let i=0;i<n;i++){
  const h=new Worker('lab-helper.js')
  h.postMessage({module})
  h.onmessage=e=>{
   const {key,result,failed}=e.data||{},job=inFlight.get(key)
   if(!job||job.helper!==h)return
   inFlight.delete(key);busyOff()
   // A helper of another device does not retry: the lab's device gets the game back and plays it itself.
   if(lab==='viewer')workDone(key,result,failed)
   else if(job.copy){if(!failed)copyDone(job.copy,key,result)}
   else if(failed)queue.push([key,job.job])
   else answers.push([key,result??null])
   idle.push(h);pump()
   if(lab==='open')schedule(10)
  }
  h.onerror=e=>{e.preventDefault?.();labError='Помощник остановился';if(lab==='viewer')startWork();else{startHelpers();schedule()}}
  helpers.push(h);idle.push(h)
 }
}
function pump(){
 // Games not sent to the cloud yet go to an idle helper of this device first.
 while(idle.length>queue.length&&outgoing.length)queue.push(outgoing.shift())
 while(idle.length&&queue.length){
  const h=idle.pop(),[key,job]=queue.shift()
  inFlight.set(key,{helper:h,job});busyOn()
  h.postMessage({key,job})
 }
 copies()
}

// ---- IndexedDB: one store, file name → text. Visitors' Sandbox; the owner's lab before the cloud ("chess-lab")
// is not opened any more (the owner started over in the cloud).
const LOCAL_DB='chess-sandbox'
function db(){
 return new Promise((resolve,reject)=>{
  const r=indexedDB.open(LOCAL_DB,1)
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
// Copies what the lab changed to IndexedDB, or (owner) to the list for the next cloud save.
let saving=Promise.resolve()
function save(){
 if(lab!=='open')return
 const files=call('lab_changed').files
 if(!files.length)return
 if(access==='owner')for(const [name,text] of files)pendingCloud.set(name,text)
 else saving=saving.then(()=>writeFiles(files)).catch(e=>{labError='Не удалось сохранить: '+e.message})
}

// ---- the owner's lab in the cloud: files are gzip+base64, the device holding the lease writes
const CLOUD_EVERY=60000,VIEW_EVERY=30000
let access='visitor',elsewhere=null,cloudError='',savedAt=0,viewedAt=0,deviceId=''
const pendingCloud=new Map(),cloudTexts=new Map(),cloudTimes=new Map()
let cloudSaving=null
const cloudDevice=()=>(power.name.replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,33)||'Устройство')+' #'+deviceId
async function cloud(path,body){
 const init={method:body?'POST':'GET',cache:'no-store',credentials:'same-origin'}
 if(body){init.headers={'Content-Type':'application/json'};init.body=JSON.stringify(body)}
 const r=await fetch(path,init)
 let data={};try{data=await r.json()}catch{}
 return [r.status,data]
}
async function gzip64(text){
 const bytes=new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())
 let out='';for(let i=0;i<bytes.length;i+=0x8000)out+=String.fromCharCode.apply(null,bytes.subarray(i,i+0x8000))
 return btoa(out)
}
function gunzip64(data){
 const bin=atob(data),bytes=new Uint8Array(bin.length)
 for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i)
 return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
}
async function whoAmI(){
 try{const [s,d]=await cloud('/api/account/me');return s===200&&d?.role==='owner'?'owner':'visitor'}catch{return 'visitor'}
}
// The cloud files (only those changed since the last download are fetched again) and the lease holder.
async function cloudFiles(){
 const [s,list]=await cloud('/api/cloud/lab')
 if(s!==200)throw new Error(list.error||'облако: '+s)
 const names=(list.files||[]).map(f=>f.name)
 for(const name of [...cloudTexts.keys()])if(!names.includes(name)){cloudTexts.delete(name);cloudTimes.delete(name)}
 const stale=(list.files||[]).filter(f=>cloudTimes.get(f.name)!==f.updatedAt||!cloudTexts.has(f.name))
 for(let i=0;i<stale.length;i+=4)await Promise.all(stale.slice(i,i+4).map(async f=>{
  const [st,d]=await cloud('/api/cloud/lab/file/'+encodeURIComponent(f.name))
  if(st!==200)throw new Error(d.error||'облако: '+st)
  cloudTexts.set(f.name,await gunzip64(d.data));cloudTimes.set(f.name,d.updatedAt)
 }))
 return {files:Object.fromEntries(cloudTexts),lease:list.lease}
}
// null when this device holds the lease now, else the name of the device that does.
async function lease(force){
 const [s,d]=await cloud('/api/cloud/lab/lease',{device:cloudDevice(),version:VERSION,...(force?{force:true}:{})})
 if(s===200)return null
 if(s===409)return d.lease?.device||'другое устройство'
 throw new Error(d.error||'облако: '+s)
}
// Another device took the lab: this one stops and only watches; its unsaved changes are dropped.
// It then helps: takes chunks of games from the cloud.
function lost(device){
 access='viewer';elsewhere=device;lab='viewer';pendingCloud.clear();viewedAt=0
 clearTimeout(timer);timer=null;busy=false;beat(false)
 stopShare()
 startWork()
}
// Sends the changed files (at most 50 and ~6 MB per request); with nothing to send, keeps the lease.
function flushCloud(){
 if(access!=='owner'||lab!=='open')return Promise.resolve()
 return cloudSaving??=(async()=>{
  try{
   save()
   const batch=[...pendingCloud]
   if(!batch.length){const other=await lease(false);if(other)lost(other);return}
   let chunk=[],size=0
   const send=async()=>{
    if(!chunk.length)return true
    const [s,d]=await cloud('/api/cloud/lab/files',{device:cloudDevice(),files:chunk.map(([name,data])=>({name,data}))})
    if(s===409){lost(elsewhere||'другое устройство');return false}
    if(s!==200)throw new Error(d.error||'облако: '+s)
    chunk=[];size=0;return true
   }
   for(const [name,text] of batch){
    const data=await gzip64(text)
    if(data.length>1900000)throw new Error('файл '+name+' слишком большой для облака')
    if(chunk.length>=50||size+data.length>6000000)if(!(await send()))return
    chunk.push([name,data]);size+=data.length
   }
   if(!(await send()))return
   for(const [name,text] of batch)if(pendingCloud.get(name)===text)pendingCloud.delete(name)
   cloudError='';savedAt=Date.now()
  }catch(e){cloudError='Облако: '+e.message}
  finally{cloudSaving=null}
 })()
}
setInterval(()=>{if(access==='owner')flushCloud()},CLOUD_EVERY)

// ---- the lab's device shares games with the owner's other devices
const SYNC_EVERY=15000,CHUNK=4
let devices=[],cloudChunks=new Map(),cloudKeys=new Set(),outgoing=[],syncAt=0,syncing=null,shareError='',shareClear=false
const chunkId=()=>(Date.now().toString(36)+Math.random().toString(36).slice(2,8)).slice(0,16)
function stopShare(){
 devices=[];cloudChunks=new Map();cloudKeys=new Set();outgoing=[];remoteThreads=0;elsewhereDone.game=elsewhereDone.task=0;shareError='';shareClear=true
}
// More games than this device's helpers can start soon: the rest waits for the cloud.
function share(){
 if(lab!=='open'||access!=='owner'||!remoteThreads)return
 const keep=Math.max(2,localHelpers()*2)
 while(queue.length>keep)outgoing.unshift(queue.pop())
 if(outgoing.length>=CHUNK||(outgoing.length&&Date.now()-syncAt>3000))syncLab()
}
function back(chunk){for(const k of chunk.keys)cloudKeys.delete(k)}
// Games put back for this device: not those it already played or is playing as a copy.
function requeue(mine,front){
 const jobs=mine.jobs.filter(([k])=>!mine.answered?.has(k)&&!inFlight.has(k))
 if(front)queue.unshift(...jobs);else queue.push(...jobs)
}
// Nothing left for this device's idle helpers while another device holds games for a while (slow, asleep):
// they play copies of those games; the first result counts, the later one is dropped.
const COPY_AFTER=5000
let copied=0
function copies(){
 if(lab!=='open'||!idle.length||queue.length||outgoing.length||!cloudChunks.size)return
 const now=Date.now()
 for(const [id,mine] of cloudChunks){
  if(!mine.since||now-mine.since<COPY_AFTER)continue
  for(const [key,job] of mine.jobs){
   if(!idle.length)return
   if(mine.answered?.has(key)||inFlight.has(key))continue
   const h=idle.pop()
   inFlight.set(key,{helper:h,job,copy:id});busyOn()
   h.postMessage({key,job})
  }
 }
}
function copyDone(id,key,result){
 const mine=cloudChunks.get(id)
 if(!mine)return
 ;(mine.answered??=new Set()).add(key)
 answers.push([key,result??null]);copied++
 if(mine.keys.every(k=>mine.answered.has(k))){cloudChunks.delete(id);back(mine)}
}
function syncLab(){
 if(access!=='owner'||lab!=='open')return Promise.resolve()
 return syncing??=(async()=>{
  const out=outgoing.splice(0,64*CHUNK)
  let placed=false
  try{
   const add=[]
   for(let i=0;i<out.length;i+=CHUNK){const jobs=out.slice(i,i+CHUNK);add.push({id:chunkId(),jobs})}
   const take=!queue.length&&idle.length?Math.min(64,Math.ceil(idle.length/CHUNK)):0
   const clear=shareClear
   const [s,d]=await cloud('/api/cloud/lab/sync',{device:cloudDevice(),version:VERSION,add,take,...(clear?{clear:true}:{})})
   syncAt=Date.now()
   if(s===409){lost(elsewhere||'другое устройство');return}
   if(s!==200)throw new Error(d.error||'облако: '+s)
   if(clear)shareClear=false
   for(const c of add){cloudChunks.set(c.id,{keys:c.jobs.map(j=>j[0]),jobs:c.jobs});for(const j of c.jobs)cloudKeys.add(j[0])}
   placed=true
   // Results only for the games this device put there; a missing one is played again.
   for(const c of Array.isArray(d.results)?d.results:[]){
    const mine=cloudChunks.get(c?.id)
    if(!mine)continue
    cloudChunks.delete(c.id);back(mine)
    const got=new Map((Array.isArray(c.results)?c.results:[]).filter(r=>Array.isArray(r)&&typeof r[0]==='string').map(r=>[r[0],r[1]??null]))
    for(const [key,job] of mine.jobs){
     if(mine.answered?.has(key))continue
     if(got.has(key)){answers.push([key,got.get(key)]);elsewhereDone[kindOf(job)]++}else if(!inFlight.has(key))queue.push([key,job])
    }
   }
   for(const c of Array.isArray(d.taken)?d.taken:[]){
    const mine=cloudChunks.get(c?.id)
    if(!mine)continue
    cloudChunks.delete(c.id);back(mine);requeue(mine,true)
   }
   const alive=new Map((Array.isArray(d.chunks)?d.chunks:[]).map(c=>[c?.id,c?.device]))
   for(const [id,mine] of cloudChunks){
    if(!alive.has(id)){cloudChunks.delete(id);back(mine);requeue(mine);continue}
    // Since when the same device holds it.
    const by=alive.get(id)
    if(by!==mine.by){mine.by=by;mine.since=typeof by==='string'&&by?Date.now():0}
   }
   devices=(Array.isArray(d.devices)?d.devices:[]).filter(x=>x&&typeof x.device==='string').slice(0,32)
   const threads=Math.min(31,devices.reduce((n,x)=>n+Math.max(0,Math.min(64,Number(x.threads)||0)),0))
   if(threads!==remoteThreads){
    const before=localHelpers()
    remoteThreads=threads
    if(!threads){outgoing=[];for(const [,mine] of cloudChunks)requeue(mine);cloudChunks=new Map();cloudKeys=new Set();shareClear=true}
    if(localHelpers()!==before)startHelpers();else labHelpers()
   }
   shareError=''
  }catch(e){if(!placed&&lab==='open')queue.push(...out);shareError='Общий расчёт: '+e.message}
  finally{syncing=null;pump();schedule()}
 })()
}
// Every 5 s while games are out, otherwise every 15 s: this also keeps the lease.
setInterval(()=>{if(access==='owner'&&lab==='open'&&(outgoing.length||cloudChunks.size||Date.now()-syncAt>=SYNC_EVERY))syncLab()},5000)

// ---- another device of the owner helps: takes chunks, plays them with its helpers, sends the results
const work={chunks:new Map(),finished:[],timer:null,running:false}
function stopWork(){
 clearTimeout(work.timer);work.timer=null
 work.chunks=new Map();work.finished=[]
 stopHelpers()
}
function startWork(){
 stopWork()
 startHelpers(Math.max(1,power.threads))
 workSoon(0)
}
function workSoon(delay){if(lab==='viewer'){clearTimeout(work.timer);work.timer=setTimeout(workRound,delay)}}
async function workRound(){
 work.timer=null
 if(lab!=='viewer'||work.running)return
 work.running=true
 let next=15000,results=[]
 try{
  results=work.finished.splice(0,16)
  const inHand=[...work.chunks.values()].reduce((n,c)=>n+c.pending.size,0)
  const want=Math.max(0,Math.min(16,Math.ceil((helpers.length*2-inHand)/CHUNK)))
  const [s,d]=await cloud('/api/cloud/lab/work',{device:cloudDevice(),version:VERSION,threads:helpers.length,want,results})
  if(s!==200)throw new Error(d.error||'облако: '+s)
  results=[]
  // The lab's device is gone: this one takes the lab over (from the last cloud save).
  if(!d.lease){
   work.running=false;stopWork()
   try{await openCloud(false)}catch(e){cloudError='Облако: '+e.message;if(lab==='viewer')startWork()}
   return
  }
  elsewhere=String(d.lease.device||'');cloudError=d.version!==undefined&&d.version!==VERSION?'Версия сайта на «'+elsewhere+'» другая — обновите страницу на обоих устройствах':''
  for(const c of Array.isArray(d.chunks)?d.chunks:[]){
   if(typeof c?.id!=='string'||!Array.isArray(c.jobs)||work.chunks.has(c.id))continue
   const pending=new Map()
   for(const j of c.jobs)if(Array.isArray(j)&&typeof j[0]==='string'&&j[1]&&typeof j[1]==='object'){pending.set(j[0],j[1].kind==='puzzle'?'task':'game');queue.push([c.id+'\n'+j[0],j[1]])}
   work.chunks.set(c.id,{pending,results:[]})
  }
  pump()
  // Heartbeat every 10 s while holding chunks (a quiet device loses them after 45 s); soon again when more wait.
  next=work.finished.length?0:work.chunks.size?10000:d.free>0?2000:15000
 }catch(e){
  // Not sent (no network, cloud error): sent again with the next round, sooner than the usual pause.
  if(lab==='viewer'&&results.length){work.finished.unshift(...results);next=5000}
  cloudError='Облако: '+e.message
 }
 finally{work.running=false;if(lab==='viewer'&&!work.timer)workSoon(next)}
}
function workDone(k,result,failed){
 const i=k.indexOf('\n'),id=k.slice(0,i),key=k.slice(i+1),c=work.chunks.get(id)
 if(!c||!c.pending.has(key))return
 if(!failed){day()[c.pending.get(key)]++;c.results.push([key,result??null])}
 c.pending.delete(key)
 if(!c.pending.size){work.chunks.delete(id);work.finished.push({id,results:c.results});workSoon(0)}
}

// ---- only one tab may run the lab (Web Locks); the lock is held while this worker lives
async function lock(){
 // A tab that has just restarted its lab (after logging in) may still hold the lock for a moment.
 for(let i=0;i<8;i++){if(await tryLock())return true;await new Promise(r=>setTimeout(r,250))}
 return false
}
function tryLock(){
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
 labData={puzzles,evals}
 access=await whoAmI()
 if(access==='owner'){
  deviceId=await deviceGet('id')
  if(typeof deviceId!=='string'||!/^[0-9a-f]{4}$/.test(deviceId)){deviceId=[...crypto.getRandomValues(new Uint8Array(2))].map(x=>x.toString(16).padStart(2,'0')).join('');await devicePut('id',deviceId)}
  await openCloud(false)
 }else{
  now()
  call('lab_open\n'+JSON.stringify({files:await readFiles(),...labData}))
  run()
 }
}
let labData=null
function run(){lab='open';stopShare();startHelpers();save();schedule()}
// The owner's lab: runs here when the lease is free (or taken with force), otherwise opens to watch.
async function openCloud(force){
 const other=await lease(force)
 const {files}=await cloudFiles()
 now()
 call('lab_open\n'+JSON.stringify({files,...labData}))
 viewedAt=Date.now();cloudError=''
 if(other){lost(other);return}
 // The running lab keeps its files itself; the copy is needed only to watch.
 cloudTexts.clear();cloudTimes.clear();stopWork()
 access='owner';elsewhere=null;pendingCloud.clear()
 run()
}
// Watching: the latest saved state, at most every 30 s.
async function refreshView(){
 if(lab!=='viewer'||Date.now()-viewedAt<VIEW_EVERY)return
 viewedAt=Date.now()
 try{
  const {files,lease:held}=await cloudFiles()
  now();call('lab_open\n'+JSON.stringify({files,...labData}))
  if(held)elsewhere=held.device;cloudError=''
 }catch(e){cloudError='Облако: '+e.message}
}

// ---- the lab works between messages: one unit at a time, or handing games to the helpers
function schedule(delay=0){if(!timer&&lab==='open')timer=setTimeout(step,delay)}
function step(){
 timer=null
 try{
  now()
  if(answers.length){call('lab_answer\n'+JSON.stringify(answers));answers=[]}
  busyOn()
  let r
  try{r=call('lab_tick\n1')}finally{busyOff()}
  busy=r.busy
  countDone(r.done)
  if(!busy){queue=[];beat(false)}else if(!lastBeat)beat(true)
  for(const j of r.jobs||[])if(!inFlight.has(j[0])&&!cloudKeys.has(j[0])&&!queue.some(q=>q[0]===j[0])&&!outgoing.some(q=>q[0]===j[0]))queue.push(j)
  pump();share()
  if(Date.now()-lastSave>2000||!busy){lastSave=Date.now();save();if(!busy&&pendingCloud.size)flushCloud()}
  // With helpers: wait for their answers, unless the tick moved on without asking for games.
  if(busy&&(!helpers.length||(!r.jobs?.length&&!inFlight.size&&!queue.length&&!cloudChunks.size&&!outgoing.length)))schedule()
 }catch(e){labError=e.message}
}

async function local(method,path,body){
 // Before the page restarts this worker (logging in or out) and when the page is hidden: save to the cloud now.
 if(path==='/local/flush'&&method==='POST'){await flushCloud();return [200,{saved:!pendingCloud.size}]}
 if(path==='/local/close'&&method==='POST'){
  await flushCloud()
  if(access==='owner'&&lab==='open')await cloud('/api/cloud/lab/lease',{device:cloudDevice(),take:false}).catch(()=>{})
  if(lab==='viewer')stopWork()
  lab='closed';return [200,{closed:true}]
 }
 // The owner moves the running lab to this device.
 if(path==='/local/cloud'&&method==='POST'){
  if(access!=='viewer')return [409,{error:'Лаборатория уже работает здесь'}]
  try{await openCloud(true)}catch(e){return [502,{error:'Облако: '+e.message}]}
  return [200,{access}]
 }
 if(path!=='/local/power')return [404,{error:'not found'}]
 if(method==='POST'){
  let data={};try{data=JSON.parse(body||'{}')}catch{return [400,{error:'bad json'}]}
  if(data.threads!==undefined){
   const t=Number(data.threads)
   if(!Number.isInteger(t)||t<1||t>CORES)return [400,{error:'threads: 1–'+CORES}]
   if(t!==power.threads){power.threads=t;if(lab==='open'){startHelpers();schedule()}else if(lab==='viewer')startWork()}
  }
  if(data.name!==undefined){
   const n=String(data.name).replace(/\s+/g,' ').trim()
   if(!n||n.length>40)return [400,{error:'name: 1–40'}]
   power.name=n
  }
  await devicePut('power',power)
 }
 return [200,{threads:power.threads,cores:CORES,name:power.name,helpers:helpers.length,queue:queue.length,inFlight:inFlight.size,working:working(),stats,
  share:{lab,chunks:cloudChunks.size,held:[...cloudChunks.values()].filter(c=>c.by).length,copied,outgoing:outgoing.length,remoteThreads,devices}}]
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
  }else if(isLab(path)&&lab==='viewer'&&method!=='GET'){
   status=409;answer={error:'Лаборатория работает на устройстве «'+elsewhere+'»',elsewhere}
  }else if(isLab(path)&&access==='visitor'&&method==='POST'&&/^\/api\/lab\//.test(path)){
   status=403;answer={error:'Evolution Core — только для владельца'}
  }else if(isLab(path)&&lab!=='open'&&lab!=='viewer'){
   status=503
   answer={error:lab==='busy'?'Лаборатория уже открыта в другой вкладке этого браузера':'Лаборатория не открылась'+(labError?': '+labError:'')}
  }else{
   if(lab==='viewer'&&isLab(path))await refreshView()
   now()
   const r=call('api\n'+String(method).replace(/\s/g,'')+'\n'+path.replace(/\s/g,'')+'\n'+body)
   status=r.status;answer=r.body
   if(path==='/api/ready'&&answer&&typeof answer==='object'){answer.labState=lab;if(labError)answer.labError=labError}
   if(path.split('?')[0]==='/api/lab'&&answer&&typeof answer==='object'){
    answer.access=access
    if(access!=='visitor')answer.cloud={device:elsewhere,error:cloudError||shareError||null,savedAt:savedAt||null,unsaved:pendingCloud.size,
     // Who computes together: the lab's device sees the helpers; a helper, its own share.
     helpers:access==='owner'?devices.map(x=>({device:x.device,threads:x.threads,done:x.done})):[],
     helping:lab==='viewer'?{threads:helpers.length,games:inFlight.size+queue.length}:null}
   }
   if(isLab(path)&&method==='POST'){save();schedule();if(access==='owner')flushCloud()}
  }
 }catch(err){answer={error:String(err?.message||err)}}
 self.postMessage({id,status,body:answer})
}
