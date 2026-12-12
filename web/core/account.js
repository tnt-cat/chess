// Accounts on the site (technical part, Claude): docs/api/accounts.md, the Worker is cloud/worker.mjs.
// Sign in with a private login; the public nick (unique) is set later; the id is given by the site.
// The password never leaves this device: only key = PBKDF2-SHA256(password, "chess:"+login in lower case,
// 600 000 rounds) is sent. These paths exist only on the site in the internet (Cloudflare); with our own
// server or a file:// page every call answers «Аккаунты работают только на сайте».
const Account=(()=>{
 'use strict'
 const ROUNDS=600000
 const NAME=/^[A-Za-z0-9А-Яа-яЁё_-]+$/
 const LOGIN_MIN=6,LOGIN_MAX=32,NICK_MIN=5,NICK_MAX=20
 const MIN_PASSWORD=8,MAX_PASSWORD=200
 let who=null   // last known {id, login, nick, role, totp} or {login:null}

 const hex=bytes=>[...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,'0')).join('')
 async function keyOf(login,password){
  const enc=new TextEncoder()
  const base=await crypto.subtle.importKey('raw',enc.encode(String(password).normalize('NFC')),'PBKDF2',false,['deriveBits'])
  return hex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:enc.encode('chess:'+login.toLowerCase()),iterations:ROUNDS},base,256))
 }
 const nameOk=(v,min,max)=>typeof v==='string'&&v.length>=min&&v.length<=max&&NAME.test(v)
 function checkLogin(login){
  if(!nameOk(login,LOGIN_MIN,LOGIN_MAX))throw new Error('Логин: '+LOGIN_MIN+'–'+LOGIN_MAX+' символов, буквы, цифры, _ и -')
  return login
 }
 function checkPassword(password){
  const p=String(password??'')
  if(p.length<MIN_PASSWORD)throw new Error('Пароль: не короче '+MIN_PASSWORD+' символов')
  if(p.length>MAX_PASSWORD)throw new Error('Пароль слишком длинный')
  return p
 }

 async function call(path,body){
  if(typeof location!=='undefined'&&location.protocol==='file:')throw Object.assign(new Error('Аккаунты работают только на сайте'),{status:0})
  // A hanging network must not leave the front door (core/gate.js) blank: give up after 15 s.
  const init={method:body?'POST':'GET',cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(15000)}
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
  if(data&&'login' in data){
   const before=who?.login
   who={id:data.id??null,login:data.login??null,nick:data.nick??null,role:data.role||'user',totp:!!data.totp}
   if(before!==who.login&&typeof document!=='undefined')document.dispatchEvent(new CustomEvent('chess-account',{detail:{...who}}))
  }
  return data
 }
 // The lab in this browser depends on the account (owner: the cloud lab; others: Sandbox only).
 const restartLab=async data=>{if(typeof Backend!=='undefined'){await Backend.restart();if(data?.role==='owner')Backend.wake()};return data}

 return {
  LOGIN_MIN,NICK_MIN,MIN_PASSWORD,
  // {id, login, nick, role, totp} or {login:null}; throws when accounts are not available here.
  me:async()=>remember(await call('/api/account/me')),
  known:()=>who,
  isOwner:()=>who?.role==='owner',
  // {captcha: site key of the «not a robot» check, or null}
  config:()=>call('/api/account/config'),
  register:async(login,password,captcha)=>{
   const body={login:checkLogin(login),key:await keyOf(login,checkPassword(password))}
   if(captcha)body.captcha=String(captcha)
   return restartLab(remember(await call('/api/account/register',body)))
  },
  // With codes from the app switched on, the first try without code fails with error.need==='totp'.
  login:async(login,password,code)=>{
   if(!nameOk(login,3,LOGIN_MAX))throw new Error('Неверный логин или пароль')
   const body={login,key:await keyOf(login,String(password??''))}
   if(code)body.code=String(code).trim()
   return restartLab(remember(await call('/api/account/login',body)))
  },
  // The lab saves and gives up the cloud first (that needs the session), and starts again as a visitor's after.
  logout:async()=>{if(typeof Backend!=='undefined')await Backend.restart();remember(await call('/api/account/logout',{}).then(()=>({login:null})));if(typeof Backend!=='undefined')await Backend.restart();return who},
  changePassword:async(old,next)=>{
   if(!who?.login)throw new Error('Сначала войдите')
   return remember(await call('/api/account/password',{key:await keyOf(who.login,String(old??'')),newKey:await keyOf(who.login,checkPassword(next))}))
  },
  // The public nick (unique; the owner may take any free one); the server checks the rules.
  setNick:async nick=>remember(await call('/api/account/nick',{nick:String(nick??'').trim()})),
  // The owner only: his own id, any free number.
  setId:async id=>remember(await call('/api/account/id',{id:Number(id)})),
  // Friends: {friends, incoming, outgoing} of [{id, nick}]; find: exact nick or id → {id, nick, state}
  // (state: friends | incoming | outgoing | none | me); add asks or accepts, remove ends/declines/takes back.
  friends:()=>call('/api/friends'),
  friendsFind:q=>call('/api/friends/find?'+new URLSearchParams({q:String(q??'').trim()})),
  friendAdd:id=>call('/api/friends/add',{id:Number(id)}),
  friendRemove:id=>call('/api/friends/remove',{id:Number(id)}),
  // Admin panel, the owner only: {users:[{id,nick,role,blocked,created}], more, total, blocked}.
  adminUsers:(q='',page=0)=>call('/api/admin/users?'+new URLSearchParams({q:String(q).trim(),page:String(page)})),
  adminBlock:(id,blocked)=>call('/api/admin/block',{id:Number(id),blocked:!!blocked}),
  totpStart:()=>call('/api/account/totp/start',{}),
  totpEnable:async code=>{const r=await call('/api/account/totp/enable',{code:String(code??'').trim()});if(who)who.totp=true;return r},
  totpDisable:async code=>{const r=await call('/api/account/totp/disable',{code:String(code??'').trim()});if(who)who.totp=false;return r},
  _keyOf:keyOf
 }
})()
if(typeof module!=='undefined')module.exports=Account
