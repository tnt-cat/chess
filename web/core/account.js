// Accounts on the site (technical part, Claude): docs/api/accounts.md, the Worker is cloud/worker.mjs.
// The password never leaves this device: only key = PBKDF2-SHA256(password, "chess:"+nick in lower case,
// 600 000 rounds) is sent. These paths exist only on the site in the internet (Cloudflare); with our own
// server or a file:// page every call answers «Аккаунты работают только на сайте».
const Account=(()=>{
 'use strict'
 const ROUNDS=600000
 const NICK=/^[A-Za-z0-9А-Яа-яЁё_-]{3,20}$/
 const MIN_PASSWORD=8,MAX_PASSWORD=200
 let who=null   // last known {nick, role, totp} or {nick:null}

 const hex=bytes=>[...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,'0')).join('')
 async function keyOf(nick,password){
  const enc=new TextEncoder()
  const base=await crypto.subtle.importKey('raw',enc.encode(String(password).normalize('NFC')),'PBKDF2',false,['deriveBits'])
  return hex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:enc.encode('chess:'+nick.toLowerCase()),iterations:ROUNDS},base,256))
 }
 function checkNick(nick){
  if(!NICK.test(nick))throw new Error('Ник: 3–20 символов, буквы, цифры, _ и -')
  return nick
 }
 function checkPassword(password){
  const p=String(password??'')
  if(p.length<MIN_PASSWORD)throw new Error('Пароль: не короче '+MIN_PASSWORD+' символов')
  if(p.length>MAX_PASSWORD)throw new Error('Пароль слишком длинный')
  return p
 }

 async function call(path,body){
  if(typeof location!=='undefined'&&location.protocol==='file:')throw Object.assign(new Error('Аккаунты работают только на сайте'),{status:0})
  const init={method:body?'POST':'GET',cache:'no-store',credentials:'same-origin'}
  if(body){init.headers={'Content-Type':'application/json'};init.body=JSON.stringify(body)}
  let response
  try{response=await fetch(path,init)}catch{throw Object.assign(new Error('Нет связи с сайтом'),{status:0})}
  let data=null
  if((response.headers.get('content-type')||'').includes('application/json'))try{data=await response.json()}catch{}
  if(!data||response.status===404)throw Object.assign(new Error('Аккаунты работают только на сайте'),{status:response.status})
  if(!response.ok)throw Object.assign(new Error(typeof data.error==='string'?data.error:'Ошибка '+response.status),{status:response.status,need:data.need})
  return data
 }
 // Every change of who is logged in is announced as the event "chess-account" (core/gate.js listens).
 const remember=data=>{
  if(data&&'nick' in data){
   const before=who?.nick
   who={nick:data.nick??null,role:data.role||'user',totp:!!data.totp}
   if(before!==who.nick&&typeof document!=='undefined')document.dispatchEvent(new CustomEvent('chess-account',{detail:{...who}}))
  }
  return data
 }
 // The lab in this browser depends on the account (owner: the cloud lab; others: Sandbox only).
 const restartLab=async data=>{if(typeof Backend!=='undefined')await Backend.restart();return data}

 return {
  NICK,MIN_PASSWORD,
  // {nick, role, totp} or {nick:null}; throws when accounts are not available here.
  me:async()=>remember(await call('/api/account/me')),
  known:()=>who,
  isOwner:()=>who?.role==='owner',
  // {captcha: site key of the «not a robot» check, or null}
  config:()=>call('/api/account/config'),
  register:async(nick,password,captcha)=>{
   const body={nick:checkNick(nick),key:await keyOf(nick,checkPassword(password))}
   if(captcha)body.captcha=String(captcha)
   return restartLab(remember(await call('/api/account/register',body)))
  },
  // With codes from the app switched on, the first try without code fails with error.need==='totp'.
  login:async(nick,password,code)=>{
   checkNick(nick)
   const body={nick,key:await keyOf(nick,String(password??''))}
   if(code)body.code=String(code).trim()
   return restartLab(remember(await call('/api/account/login',body)))
  },
  // The lab saves and gives up the cloud first (that needs the session), and starts again as a visitor's after.
  logout:async()=>{if(typeof Backend!=='undefined')await Backend.restart();remember(await call('/api/account/logout',{}).then(()=>({nick:null})));if(typeof Backend!=='undefined')await Backend.restart();return who},
  changePassword:async(old,next)=>{
   if(!who?.nick)throw new Error('Сначала войдите')
   return remember(await call('/api/account/password',{key:await keyOf(who.nick,String(old??'')),newKey:await keyOf(who.nick,checkPassword(next))}))
  },
  totpStart:()=>call('/api/account/totp/start',{}),
  totpEnable:async code=>{const r=await call('/api/account/totp/enable',{code:String(code??'').trim()});if(who)who.totp=true;return r},
  totpDisable:async code=>{const r=await call('/api/account/totp/disable',{code:String(code??'').trim()});if(who)who.totp=false;return r},
  _keyOf:keyOf
 }
})()
if(typeof module!=='undefined')module.exports=Account
