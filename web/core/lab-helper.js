// A helper of the browser lab (technical part, Claude): one more processor core for Evolution Core.
// Started by core/lab-worker.js, which sends the compiled chess_lab.wasm once and then jobs
// (a game or a puzzle, see crates/evolution/src/remote.rs). Answers {key, result, ms}, or {key, failed}.
'use strict'
const encoder=new TextEncoder(),decoder=new TextDecoder()
let wasm=null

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

let ready=null
self.onmessage=async e=>{
 const data=e.data||{}
 if(data.module instanceof WebAssembly.Module){
  ready=WebAssembly.instantiate(data.module,{}).then(i=>{wasm=i.exports})
  return
 }
 const {key,job}=data
 if(typeof key!=='string')return
 // No module was sent (should not happen): load it here.
 ready??=WebAssembly.compileStreaming(fetch('chess_lab.wasm')).then(m=>WebAssembly.instantiate(m,{})).then(i=>{wasm=i.exports})
 const started=performance.now()
 try{
  await ready
  const result=call('job_run\n'+JSON.stringify(job)).result
  self.postMessage({key,result,ms:Math.round(performance.now()-started)})
 }catch{self.postMessage({key,failed:true})}
}
