// The site on Cloudflare (technical part, Claude): files of the site are served as they are; this
// Worker answers only /api/account/* (accounts) and /api/cloud/* (the owner's lab). Storage: D1 (env.DB),
// tables in cloud/migrations. Secret env.PEPPER (created by CI, never in the repository).
// Docs: docs/api/accounts.md.
//
// Passwords never reach this Worker: the browser sends key = PBKDF2-SHA256(password, "chess:"+nick in lower case, 600 000 rounds)
// (web/core/account.js); here key is mixed with a random salt and the secret pepper (HMAC). A copy of the
// database alone gives nothing; with the pepper too, every guess still costs 600 000 rounds.

const DAY=86400
const SESSION_DAYS=30
const MAX_ACCOUNT_BODY=4096
const MAX_LAB_BODY=8*1024*1024
const MAX_LAB_FILE=1900000          // base64 of gzip; D1 keeps up to 2 MB in one value
const MAX_LAB_FILES=3000
const LEASE_SECONDS=180
const REGISTER_PER_DAY=300          // all addresses together: bots cannot fill the database
const TURNSTILE_VERIFY='https://challenges.cloudflare.com/turnstile/v0/siteverify'
const NICK=/^[A-Za-z0-9А-Яа-яЁё_-]{3,20}$/
const KEY=/^[0-9a-f]{64}$/
const LAB_NAME=/^(bots|sandbox)\.json$|^G[1-9][0-9]{0,4}\.json$/
const DEVICE=/^[^\u0000-\u001f<>]{1,40}$/

export default {
 async fetch(request,env){
  const url=new URL(request.url)
  if(!url.pathname.startsWith('/api/account/')&&!url.pathname.startsWith('/api/cloud/'))
   return env.ASSETS?env.ASSETS.fetch(request):answer(404,{error:'not found'})
  try{return await route(request,env,url)}
  catch(e){
   if(e instanceof Refusal)return answer(e.status,{error:e.message},e.headers)
   console.error('worker error',e?.message)
   return answer(500,{error:'Ошибка сервера'})
  }
 }
}

class Refusal extends Error{constructor(status,message,headers){super(message);this.status=status;this.headers=headers}}
const refuse=(status,message,headers)=>{throw new Refusal(status,message,headers)}

function answer(status,body,headers={}){
 return new Response(JSON.stringify(body),{status,headers:{
  'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",...headers}})
}

async function route(request,env,url){
 if(!env.DB||!env.PEPPER||env.PEPPER.length<32)refuse(503,'Облако ещё не настроено')
 const method=request.method,path=url.pathname
 if(method!=='GET'&&method!=='POST')refuse(405,'method not allowed')
 // Requests that change something come only from the site itself (with SameSite=Strict cookies: no CSRF).
 if(method==='POST'&&request.headers.get('Origin')!==url.origin)refuse(403,'Запрос не с сайта Chess')
 const ip=request.headers.get('CF-Connecting-IP')||'local'
 const now=Math.floor(Date.now()/1000)
 const ctx={request,env,url,ip,now,db:env.DB}
 const post=fn=>method==='POST'?fn():refuse(405,'POST only')
 const get=fn=>method==='GET'?fn():refuse(405,'GET only')
 switch(path){
  case '/api/account/config':return get(()=>answer(200,{captcha:typeof env.TURNSTILE_SITEKEY==='string'&&env.TURNSTILE_SITEKEY||null}))
  case '/api/account/register':return post(()=>register(ctx))
  case '/api/account/login':return post(()=>login(ctx))
  case '/api/account/logout':return post(()=>logout(ctx))
  case '/api/account/me':return get(()=>me(ctx))
  case '/api/account/password':return post(()=>changePassword(ctx))
  case '/api/account/totp/start':return post(()=>totpStart(ctx))
  case '/api/account/totp/enable':return post(()=>totpEnable(ctx))
  case '/api/account/totp/disable':return post(()=>totpDisable(ctx))
  case '/api/cloud/lab':return get(()=>labList(ctx))
  case '/api/cloud/lab/files':return post(()=>labSave(ctx))
  case '/api/cloud/lab/lease':return post(()=>labLease(ctx))
  case '/api/cloud/lab/reset':return post(()=>labReset(ctx))
 }
 const file=path.match(/^\/api\/cloud\/lab\/file\/([A-Za-z0-9.]{1,20})$/)
 if(file)return get(()=>labFile(ctx,file[1]))
 refuse(404,'not found')
}

// ---------------------------------------------------------------- input

async function body(ctx,limit){
 const type=ctx.request.headers.get('Content-Type')||''
 if(!type.startsWith('application/json'))refuse(415,'JSON only')
 const declared=Number(ctx.request.headers.get('Content-Length')||0)
 if(declared>limit)refuse(413,'Слишком большой запрос')
 const text=await ctx.request.text()
 if(text.length>limit)refuse(413,'Слишком большой запрос')
 try{const v=JSON.parse(text);if(v&&typeof v==='object'&&!Array.isArray(v))return v}catch{}
 refuse(400,'bad json')
}
const nickOf=v=>typeof v==='string'&&NICK.test(v)?v:refuse(400,'Ник: 3–20 символов, буквы, цифры, _ и -')
const keyOf=v=>typeof v==='string'&&KEY.test(v)?v:refuse(400,'bad key')
const codeOf=v=>typeof v==='string'&&/^[0-9]{6}$|^[a-z0-9]{10}$/.test(v)?v:null

// ---------------------------------------------------------------- crypto

const enc=new TextEncoder()
const hex=bytes=>[...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,'0')).join('')
const random=n=>crypto.getRandomValues(new Uint8Array(n))
async function hmac(keyText,data){
 const key=await crypto.subtle.importKey('raw',enc.encode(keyText),{name:'HMAC',hash:'SHA-256'},false,['sign'])
 return hex(await crypto.subtle.sign('HMAC',key,enc.encode(data)))
}
const sha256=async text=>hex(await crypto.subtle.digest('SHA-256',enc.encode(text)))
function same(a,b){
 if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false
 let d=0
 for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i)
 return d===0
}
const passwordHash=(env,salt,key)=>hmac(env.PEPPER,'password:'+salt+':'+key)

// Secrets of the authenticator app are kept encrypted with a key made from the pepper.
async function secretKey(env){
 const raw=await crypto.subtle.digest('SHA-256',enc.encode('totp-key:'+env.PEPPER))
 return crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt'])
}
async function seal(env,bytes){
 const iv=random(12),data=await crypto.subtle.encrypt({name:'AES-GCM',iv},await secretKey(env),bytes)
 return hex(iv)+'.'+hex(data)
}
async function unseal(env,text){
 const [iv,data]=String(text).split('.')
 const bytes=s=>new Uint8Array(s.match(/../g).map(h=>parseInt(h,16)))
 return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(iv)},await secretKey(env),bytes(data)))
}

const BASE32='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
export function base32(bytes){
 let bits=0,value=0,out=''
 for(const b of bytes){value=(value<<8)|b;bits+=8;while(bits>=5){out+=BASE32[(value>>>(bits-5))&31];bits-=5}}
 if(bits>0)out+=BASE32[(value<<(5-bits))&31]
 return out
}
// RFC 6238: 6 digits, 30 seconds, HMAC-SHA1 (what authenticator apps use by default).
export async function totp(secret,step){
 const counter=new Uint8Array(8)
 let c=step
 for(let i=7;i>=0;i--){counter[i]=c&255;c=Math.floor(c/256)}
 const key=await crypto.subtle.importKey('raw',secret,{name:'HMAC',hash:'SHA-1'},false,['sign'])
 const h=new Uint8Array(await crypto.subtle.sign('HMAC',key,counter)),o=h[19]&15
 const n=((h[o]&127)<<24)|(h[o+1]<<16)|(h[o+2]<<8)|h[o+3]
 return String(n%1000000).padStart(6,'0')
}
async function totpOk(secret,code,now){
 if(!/^[0-9]{6}$/.test(code||''))return false
 const step=Math.floor(now/30)
 for(const s of [step-1,step,step+1])if(same(await totp(secret,s),code))return true
 return false
}

// ---------------------------------------------------------------- limits

// Counts an attempt for `key` in the current window; true when over `max`.
async function overLimit(ctx,key,max,windowSeconds){
 const win=ctx.now-ctx.now%windowSeconds
 await ctx.db.prepare('INSERT INTO rate(key,win,n) VALUES(?,?,1) ON CONFLICT(key,win) DO UPDATE SET n=n+1').bind(key,win).run()
 const row=await ctx.db.prepare('SELECT n FROM rate WHERE key=? AND win=?').bind(key,win).first()
 return (row?.n||0)>max
}
// Cloudflare Turnstile («я не робот»), when both its keys are set (scripts/site/deploy.sh): the page shows the check
// only with the site key, so without it registration must not demand one. The token is checked once.
async function captcha(ctx,token){
 const secret=ctx.env.TURNSTILE_SECRET
 if(!secret||!ctx.env.TURNSTILE_SITEKEY)return
 if(typeof token!=='string'||!token||token.length>2048)refuse(400,'Пройдите проверку «я не робот»')
 const form=new FormData()
 form.append('secret',secret);form.append('response',token);form.append('remoteip',ctx.ip)
 let ok=false
 try{
  const r=await fetch(TURNSTILE_VERIFY,{method:'POST',body:form})
  const d=await r.json()
  ok=d?.success===true&&(!d.hostname||d.hostname===ctx.url.hostname)
 }catch{}
 if(!ok)refuse(400,'Проверка «я не робот» не пройдена, попробуйте ещё раз')
}
async function guard(ctx,what,max){
 if(await overLimit(ctx,what+':ip:'+ctx.ip,max,600))refuse(429,'Слишком много попыток, подождите 10 минут',{'Retry-After':'600'})
}

// ---------------------------------------------------------------- sessions

const COOKIE='__Host-sid'
function cookieOf(request){
 const m=(request.headers.get('Cookie')||'').match(/(?:^|;\s*)__Host-sid=([0-9a-f]{64})(?:;|$)/)
 return m?m[1]:null
}
async function startSession(ctx,userId){
 const token=hex(random(32))
 await ctx.db.prepare('INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)')
  .bind(await sha256(token),userId,ctx.now,ctx.now+SESSION_DAYS*DAY).run()
 await ctx.db.prepare('DELETE FROM sessions WHERE expires_at<?').bind(ctx.now).run()
 await ctx.db.prepare('DELETE FROM rate WHERE win<?').bind(ctx.now-DAY).run()
 return COOKIE+'='+token+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age='+SESSION_DAYS*DAY
}
async function user(ctx,required=true){
 const token=cookieOf(ctx.request)
 const row=token&&await ctx.db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?')
  .bind(await sha256(token),ctx.now).first()
 if(!row&&required)refuse(401,'Нужно войти')
 return row||null
}
const view=u=>({nick:u.nick,role:u.role,totp:!!u.totp})

// ---------------------------------------------------------------- accounts

async function register(ctx){
 await guard(ctx,'register',10)
 const b=await body(ctx,MAX_ACCOUNT_BODY),nick=nickOf(b.nick),key=keyOf(b.key)
 await captcha(ctx,b.captcha)
 const taken=await ctx.db.prepare('SELECT id FROM users WHERE nick_key=?').bind(nick.toLowerCase()).first()
 if(taken)refuse(409,'Этот ник уже занят')
 if(await overLimit(ctx,'register:all',REGISTER_PER_DAY,DAY))refuse(429,'Регистрация на сегодня закрыта, попробуйте завтра')
 const salt=hex(random(16))
 const r=await ctx.db.prepare('INSERT INTO users(nick,nick_key,hash,salt,created_at) VALUES(?,?,?,?,?)')
  .bind(nick,nick.toLowerCase(),await passwordHash(ctx.env,salt,key),salt,ctx.now).run()
 const id=r.meta?.last_row_id
 return answer(200,{nick,role:'user',totp:false},{'Set-Cookie':await startSession(ctx,id)})
}

async function login(ctx){
 await guard(ctx,'login',20)
 const b=await body(ctx,MAX_ACCOUNT_BODY),nick=nickOf(b.nick),key=keyOf(b.key)
 const u=await ctx.db.prepare('SELECT * FROM users WHERE nick_key=?').bind(nick.toLowerCase()).first()
 // The same work for an unknown nick: the answer time does not tell which nicks exist.
 const hash=await passwordHash(ctx.env,u?.salt||'0'.repeat(32),key)
 if(u&&u.locked_until>ctx.now)refuse(429,'Слишком много неверных попыток, подождите 15 минут')
 if(!u||!same(hash,u.hash)){
  if(u)await failed(ctx,u)
  refuse(401,'Неверный ник или пароль')
 }
 if(u.totp){
  const code=codeOf(b.code)
  if(!code)return answer(401,{error:'Нужен код из приложения',need:'totp'})
  if(!(await secondStep(ctx,u,code))){await failed(ctx,u);refuse(401,'Неверный код')}
 }
 await ctx.db.prepare('UPDATE users SET failed=0 WHERE id=?').bind(u.id).run()
 return answer(200,view(u),{'Set-Cookie':await startSession(ctx,u.id)})
}
async function failed(ctx,u){
 const n=u.failed+1
 await ctx.db.prepare('UPDATE users SET failed=?, locked_until=? WHERE id=?').bind(n>=10?0:n,n>=10?ctx.now+900:u.locked_until,u.id).run()
}
// A 6-digit code from the app, or a one-time recovery code (used up).
async function secondStep(ctx,u,code){
 if(code.length===6)return totpOk(await unseal(ctx.env,u.totp),code,ctx.now)
 const list=JSON.parse(u.recovery||'[]'),h=await hmac(ctx.env.PEPPER,'recovery:'+code)
 const i=list.findIndex(x=>same(x,h))
 if(i<0)return false
 list.splice(i,1)
 await ctx.db.prepare('UPDATE users SET recovery=? WHERE id=?').bind(JSON.stringify(list),u.id).run()
 return true
}

async function logout(ctx){
 const token=cookieOf(ctx.request)
 if(token)await ctx.db.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sha256(token)).run()
 return answer(200,{ok:true},{'Set-Cookie':COOKIE+'=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0'})
}

async function me(ctx){
 const u=await user(ctx,false)
 return u?answer(200,view(u)):answer(200,{nick:null})
}

async function changePassword(ctx){
 await guard(ctx,'password',10)
 const u=await user(ctx),b=await body(ctx,MAX_ACCOUNT_BODY),key=keyOf(b.key),next=keyOf(b.newKey)
 if(!same(await passwordHash(ctx.env,u.salt,key),u.hash)){await failed(ctx,u);refuse(401,'Неверный пароль')}
 const salt=hex(random(16))
 await ctx.db.batch([
  ctx.db.prepare('UPDATE users SET hash=?, salt=?, failed=0 WHERE id=?').bind(await passwordHash(ctx.env,salt,next),salt,u.id),
  ctx.db.prepare('DELETE FROM sessions WHERE user_id=?').bind(u.id)])
 return answer(200,view(u),{'Set-Cookie':await startSession(ctx,u.id)})
}

async function totpStart(ctx){
 const u=await user(ctx)
 if(u.totp)refuse(409,'Коды уже включены')
 const secret=random(20)
 await ctx.db.prepare('UPDATE users SET totp_pending=? WHERE id=?').bind(await seal(ctx.env,secret),u.id).run()
 const key=base32(secret)
 return answer(200,{secret:key,uri:'otpauth://totp/Chess:'+encodeURIComponent(u.nick)+'?secret='+key+'&issuer=Chess&digits=6&period=30'})
}
async function totpEnable(ctx){
 await guard(ctx,'totp',20)
 const u=await user(ctx),b=await body(ctx,MAX_ACCOUNT_BODY)
 if(!u.totp_pending)refuse(409,'Сначала начните подключение')
 const secret=await unseal(ctx.env,u.totp_pending)
 if(!(await totpOk(secret,b.code,ctx.now)))refuse(400,'Неверный код')
 const codes=Array.from({length:8},()=>[...random(10)].map(x=>'abcdefghijkmnpqrstuvwxyz23456789'[x&31]).join(''))
 const hashes=await Promise.all(codes.map(c=>hmac(ctx.env.PEPPER,'recovery:'+c)))
 await ctx.db.prepare('UPDATE users SET totp=?, totp_pending=NULL, recovery=? WHERE id=?').bind(u.totp_pending,JSON.stringify(hashes),u.id).run()
 return answer(200,{totp:true,recovery:codes})
}
async function totpDisable(ctx){
 await guard(ctx,'totp',20)
 const u=await user(ctx),b=await body(ctx,MAX_ACCOUNT_BODY)
 if(!u.totp)refuse(409,'Коды не включены')
 const code=codeOf(b.code)
 if(!code||!(await secondStep(ctx,u,code)))refuse(400,'Неверный код')
 await ctx.db.prepare('UPDATE users SET totp=NULL, totp_pending=NULL, recovery=NULL WHERE id=?').bind(u.id).run()
 return answer(200,{totp:false})
}

// ---------------------------------------------------------------- the owner's lab

async function owner(ctx){
 const u=await user(ctx)
 if(u.role!=='owner')refuse(403,'Только для владельца')
 return u
}
async function labList(ctx){
 const u=await owner(ctx)
 const {results}=await ctx.db.prepare('SELECT name,size,updated_at FROM lab_files WHERE user_id=? ORDER BY name').bind(u.id).all()
 const lease=await ctx.db.prepare('SELECT device,until FROM lab_lease WHERE user_id=?').bind(u.id).first()
 return answer(200,{files:results.map(r=>({name:r.name,size:r.size,updatedAt:r.updated_at})),
  lease:lease&&lease.until>ctx.now?{device:lease.device,until:lease.until}:null})
}
async function labFile(ctx,name){
 const u=await owner(ctx)
 if(!LAB_NAME.test(name))refuse(400,'bad name')
 const row=await ctx.db.prepare('SELECT data,updated_at FROM lab_files WHERE user_id=? AND name=?').bind(u.id,name).first()
 if(!row)refuse(404,'нет файла')
 return answer(200,{name,data:row.data,updatedAt:row.updated_at})
}
// Only the device holding the lease writes; the others read.
async function holds(ctx,u,device){
 const lease=await ctx.db.prepare('SELECT device,until FROM lab_lease WHERE user_id=?').bind(u.id).first()
 return lease&&lease.until>ctx.now&&lease.device===device
}
async function labSave(ctx){
 const u=await owner(ctx),b=await body(ctx,MAX_LAB_BODY)
 if(typeof b.device!=='string'||!DEVICE.test(b.device))refuse(400,'bad device')
 if(!(await holds(ctx,u,b.device)))refuse(409,'Лабораторией сейчас пользуется другое устройство')
 if(!Array.isArray(b.files)||b.files.length>50)refuse(400,'bad files')
 for(const f of b.files)
  if(!f||!LAB_NAME.test(f.name)||typeof f.data!=='string'||f.data.length>MAX_LAB_FILE||!/^[A-Za-z0-9+/=]*$/.test(f.data))refuse(400,'bad file')
 const count=await ctx.db.prepare('SELECT COUNT(*) AS n FROM lab_files WHERE user_id=?').bind(u.id).first()
 if((count?.n||0)+b.files.length>MAX_LAB_FILES)refuse(413,'Слишком много файлов')
 const statements=b.files.map(f=>ctx.db.prepare('INSERT INTO lab_files(user_id,name,data,size,updated_at) VALUES(?,?,?,?,?) '+
  'ON CONFLICT(user_id,name) DO UPDATE SET data=excluded.data, size=excluded.size, updated_at=excluded.updated_at').bind(u.id,f.name,f.data,f.data.length,ctx.now))
 statements.push(ctx.db.prepare('UPDATE lab_lease SET until=? WHERE user_id=?').bind(ctx.now+LEASE_SECONDS,u.id))
 await ctx.db.batch(statements)
 return answer(200,{saved:b.files.length})
}
// take: true — this device runs the lab from now on (another one, if any, loses it); false — let go.
async function labLease(ctx){
 const u=await owner(ctx),b=await body(ctx,MAX_ACCOUNT_BODY)
 if(typeof b.device!=='string'||!DEVICE.test(b.device))refuse(400,'bad device')
 const lease=await ctx.db.prepare('SELECT device,until FROM lab_lease WHERE user_id=?').bind(u.id).first()
 const busy=lease&&lease.until>ctx.now&&lease.device!==b.device
 if(b.take===false){
  if(lease&&lease.device===b.device)await ctx.db.prepare('DELETE FROM lab_lease WHERE user_id=?').bind(u.id).run()
  return answer(200,{lease:null})
 }
 if(busy&&b.force!==true)return answer(409,{error:'Лаборатория работает на устройстве «'+lease.device+'»',lease:{device:lease.device,until:lease.until}})
 await ctx.db.prepare('INSERT INTO lab_lease(user_id,device,until) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET device=excluded.device, until=excluded.until')
  .bind(u.id,b.device,ctx.now+LEASE_SECONDS).run()
 return answer(200,{lease:{device:b.device,until:ctx.now+LEASE_SECONDS}})
}
async function labReset(ctx){
 const u=await owner(ctx),b=await body(ctx,MAX_ACCOUNT_BODY)
 if(b.confirm!=='reset')refuse(400,'confirm: "reset"')
 await ctx.db.batch([ctx.db.prepare('DELETE FROM lab_files WHERE user_id=?').bind(u.id),ctx.db.prepare('DELETE FROM lab_lease WHERE user_id=?').bind(u.id)])
 return answer(200,{reset:true})
}
