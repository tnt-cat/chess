// The front door (owner, 2026-12-11): on the site in the internet nobody gets in without an account —
// only login and registration are shown (the account screen, screens.js). Technical part (Claude).
// No gate where there are no accounts: our own Rust server (Codespaces, own computer) and file:// pages.
// The data is protected by the server (cloud/worker.mjs answers nothing without a session); the gate
// keeps the site itself closed.
const Gate=(()=>{
 'use strict'
 let closed=false,ready=false
 const gate=()=>document.getElementById('gate')
 function close(){
  closed=true
  document.body.classList.add('gated')
  gate().hidden=false
  Screens.leave()
  Screens.show('account',gate(),{})
 }
 function open(){
  const was=closed
  closed=false
  document.body.classList.remove('gated')
  gate().hidden=true
  gate().replaceChildren()
  // The app (app.js) goes back to its main menu.
  if(was){Screens.leave();document.dispatchEvent(new CustomEvent('chess-gate',{detail:{open:true}}))}
 }
 async function check(){
  try{
   if(location.protocol==='file:'||await Backend.mode()!=='local')return open()
   let who=null,failed=null
   try{who=await Account.me()}catch(e){failed=e}
   // 404: this hosting has no accounts at all (not the site on Cloudflare).
   if(failed&&(failed.status===404||failed.status===0&&/только на сайте/.test(failed.message)))return open()
   who?.login?open():close()
   // The owner's device takes part in the lab right away (leads it or helps).
   if(who?.role==='owner')Backend.wake()
  }finally{
   ready=true
   document.body.classList.remove('gating')
  }
 }
 document.addEventListener('chess-account',e=>{if(!ready)return;e.detail?.login?open():close()})
 check()
 return {get closed(){return closed}}
})()
