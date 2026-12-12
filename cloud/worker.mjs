// The site on Cloudflare (technical part, Claude): files of the site are served as they are; this
// Worker answers only /api/account/* (accounts) and /api/cloud/* (the owner's lab). Storage: D1 (env.DB),
// tables in cloud/migrations. Secret env.PEPPER (created by CI, never in the repository).
// Docs: docs/api/accounts.md.
//
// Passwords never reach this Worker: the browser sends key = PBKDF2-SHA256(password, "chess:"+login in lower case, 600 000 rounds)
// (web/core/account.js); here key is mixed with a random salt and the secret pepper (HMAC). A copy of the
// database alone gives nothing; with the pepper too, every guess still costs 600 000 rounds.

const DAY=86400
const SESSION_DAYS=30
const MAX_ACCOUNT_BODY=4096
const MAX_LAB_BODY=8*1024*1024
const MAX_LAB_FILE=1900000          // base64 of gzip; D1 keeps up to 2 MB in one value
const MAX_LAB_FILES=3000
const LEASE_SECONDS=45               // the lab's device renews every 15 s; gone — another takes over
const REGISTER_PER_DAY=300          // all addresses together: bots cannot fill the database
const TURNSTILE_VERIFY='https://challenges.cloudflare.com/turnstile/v0/siteverify'
// Login: private, only to sign in (6–32; accounts made before 2026-12-11 may have 3–5). Nick: public and unique,
// 5–20, no reserved words; the owner may take any free nick of 1–20 letters. id: random 8 digits.
const NAME=/^[A-Za-z0-9А-Яа-яЁё_-]+$/
const LOGIN_MIN=6,LOGIN_OLD_MIN=3,LOGIN_MAX=32,NICK_MIN=5,NICK_MAX=20
const KEY=/^[0-9a-f]{64}$/
const LAB_NAME=/^(bots|sandbox)\.json$|^G[1-9][0-9]{0,4}\.json$/
const DEVICE=/^[^\u0000-\u001f<>]{1,40}$/

export default {
 async fetch(request,env){
  const url=new URL(request.url)
  if(!/^\/api\/(account|cloud|admin|friends)(\/|$)/.test(url.pathname))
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
  case '/api/account/nick':return post(()=>changeNick(ctx))
  case '/api/account/id':return post(()=>changeId(ctx))
  case '/api/account/totp/start':return post(()=>totpStart(ctx))
  case '/api/account/totp/enable':return post(()=>totpEnable(ctx))
  case '/api/account/totp/disable':return post(()=>totpDisable(ctx))
  case '/api/friends':return get(()=>friendsList(ctx))
  case '/api/friends/find':return get(()=>friendsFind(ctx))
  case '/api/friends/add':return post(()=>friendsAdd(ctx))
  case '/api/friends/remove':return post(()=>friendsRemove(ctx))
  case '/api/admin/users':return get(()=>adminUsers(ctx))
  case '/api/admin/block':return post(()=>adminBlock(ctx))
  case '/api/cloud/lab':return get(()=>labList(ctx))
  case '/api/cloud/lab/files':return post(()=>labSave(ctx))
  case '/api/cloud/lab/lease':return post(()=>labLease(ctx))
  case '/api/cloud/lab/reset':return post(()=>labReset(ctx))
  case '/api/cloud/lab/sync':return post(()=>labSync(ctx))
  case '/api/cloud/lab/work':return post(()=>labWork(ctx))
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
const nameOk=(v,min,max)=>typeof v==='string'&&v.length>=min&&v.length<=max&&NAME.test(v)
const newLoginOf=v=>nameOk(v,LOGIN_MIN,LOGIN_MAX)?v:refuse(400,'Логин: '+LOGIN_MIN+'–'+LOGIN_MAX+' символов, буквы, цифры, _ и -')
const loginOf=v=>nameOk(v,LOGIN_OLD_MIN,LOGIN_MAX)?v:refuse(401,'Неверный логин или пароль')
// Names that pretend to be the site or its staff, also written with look-alike letters and digits.
const RESERVED_PART=['owner','admin','moder','support','official','staff','security','claude','chatgpt','openai','anthropic',
 'cloudflare','vladelec','vladelets','podderzhka','sistema']
const RESERVED_WHOLE=['root','system','chess','genesis','server','null','undefined','bot','robot','help','service','team']
const LOOK={'0':'o','1':'l','3':'e','4':'a','5':'s','7':'t','8':'b','а':'a','в':'v','е':'e','ё':'e','к':'k','м':'m','н':'n','о':'o',
 'р':'r','с':'s','т':'t','у':'u','х':'h','и':'i','й':'i','д':'d','л':'l','п':'p','з':'z','ж':'zh','г':'g','б':'b','ф':'f',
 'ц':'c','ч':'ch','ш':'sh','щ':'sh','ы':'y','э':'e','ю':'yu','я':'ya','ь':'','ъ':''}
export function reserved(nick){
 const plain=[...nick.toLowerCase()].map(c=>LOOK[c]??c).join('').replace(/[_-]/g,'')
 return RESERVED_PART.some(w=>plain.includes(w))||RESERVED_WHOLE.includes(plain)||/^(админ|модер|владел|поддерж)/.test(nick.toLowerCase())
}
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
// The time step the code belongs to (±30 s), or 0. A step not after `used` is refused: each code works once.
async function totpStep(secret,code,now,used=0){
 if(!/^[0-9]{6}$/.test(code||''))return 0
 const step=Math.floor(now/30)
 for(const s of [step-1,step,step+1])if(s>used&&same(await totp(secret,s),code))return s
 return 0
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
// Per account too: changing addresses does not help one account to search or spam more.
async function perUser(ctx,u,what,max){
 if(await overLimit(ctx,what+':user:'+u.id,max,600))refuse(429,'Слишком много попыток, подождите 10 минут',{'Retry-After':'600'})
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
 const row=token&&await ctx.db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND u.blocked=0')
  .bind(await sha256(token),ctx.now).first()
 if(!row&&required)refuse(401,'Нужно войти')
 return row||null
}
const view=u=>({id:u.public_id,login:u.login,nick:u.nick||null,role:u.role,totp:!!u.totp})
// A random 8-digit id nobody has yet.
async function freeId(ctx){
 for(let i=0;i<8;i++){
  const id=10000000+(new Uint32Array(random(4).buffer)[0]%90000000)
  if(!(await ctx.db.prepare('SELECT 1 FROM users WHERE public_id=?').bind(id).first()))return id
 }
 refuse(503,'Попробуйте ещё раз')
}

// ---------------------------------------------------------------- accounts

async function register(ctx){
 await guard(ctx,'register',10)
 const b=await body(ctx,MAX_ACCOUNT_BODY),login=newLoginOf(b.login),key=keyOf(b.key)
 await captcha(ctx,b.captcha)
 const taken=await ctx.db.prepare('SELECT id FROM users WHERE login_key=?').bind(login.toLowerCase()).first()
 if(taken)refuse(409,'Этот логин уже занят')
 if(await overLimit(ctx,'register:all',REGISTER_PER_DAY,DAY))refuse(429,'Регистрация на сегодня закрыта, попробуйте завтра')
 const salt=hex(random(16)),publicId=await freeId(ctx)
 const r=await ctx.db.prepare('INSERT INTO users(login,login_key,public_id,hash,salt,created_at) VALUES(?,?,?,?,?,?)')
  .bind(login,login.toLowerCase(),publicId,await passwordHash(ctx.env,salt,key),salt,ctx.now).run()
 const id=r.meta?.last_row_id
 return answer(200,{id:publicId,login,nick:null,role:'user',totp:false},{'Set-Cookie':await startSession(ctx,id)})
}

async function login(ctx){
 await guard(ctx,'login',20)
 const b=await body(ctx,MAX_ACCOUNT_BODY),login=loginOf(b.login),key=keyOf(b.key)
 const u=await ctx.db.prepare('SELECT * FROM users WHERE login_key=?').bind(login.toLowerCase()).first()
 // The same work for an unknown login: the answer time does not tell which logins exist.
 const hash=await passwordHash(ctx.env,u?.salt||'0'.repeat(32),key)
 if(u&&u.locked_until>ctx.now)refuse(429,'Слишком много неверных попыток, подождите 15 минут')
 if(!u||!same(hash,u.hash)){
  if(u)await failed(ctx,u)
  refuse(401,'Неверный логин или пароль')
 }
 // Told only to whoever knows the password.
 if(u.blocked)refuse(403,'Аккаунт заблокирован')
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
 if(code.length===6){
  const step=await totpStep(await unseal(ctx.env,u.totp),code,ctx.now,u.totp_step||0)
  if(!step)return false
  // Only if no other request took this step meanwhile.
  const r=await ctx.db.prepare('UPDATE users SET totp_step=? WHERE id=? AND totp_step<?').bind(step,u.id,step).run()
  return (r.meta?.changes??1)>0
 }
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
 return u?answer(200,view(u)):answer(200,{login:null})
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

// The public nick: unique, 5–20, no reserved words; the owner: any free nick of 1–20 letters.
async function changeNick(ctx){
 await guard(ctx,'nick',20)
 const u=await user(ctx),b=await body(ctx,MAX_ACCOUNT_BODY),owner=u.role==='owner'
 const nick=b.nick
 if(!nameOk(nick,owner?1:NICK_MIN,NICK_MAX))refuse(400,'Ник: '+(owner?1:NICK_MIN)+'–'+NICK_MAX+' символов, буквы, цифры, _ и -')
 if(!owner&&reserved(nick))refuse(400,'Этот ник нельзя занять')
 const other=await ctx.db.prepare('SELECT id FROM users WHERE nick_key=? AND id<>?').bind(nick.toLowerCase(),u.id).first()
 if(other)refuse(409,'Этот ник уже занят')
 try{await ctx.db.prepare('UPDATE users SET nick=?, nick_key=? WHERE id=?').bind(nick,nick.toLowerCase(),u.id).run()}
 catch{refuse(409,'Этот ник уже занят')}
 return answer(200,view({...u,nick}))
}
// Only the owner changes his id: any free number of 1–8 digits.
async function changeId(ctx){
 await guard(ctx,'nick',20)
 const u=await user(ctx),b=await body(ctx,MAX_ACCOUNT_BODY)
 if(u.role!=='owner')refuse(403,'id выдаёт система, его не изменить')
 const id=b.id
 if(!Number.isInteger(id)||id<1||id>99999999)refuse(400,'id: число от 1 до 99999999')
 if(await ctx.db.prepare('SELECT 1 FROM users WHERE public_id=? AND id<>?').bind(id,u.id).first())refuse(409,'Этот id уже занят')
 try{await ctx.db.prepare('UPDATE users SET public_id=? WHERE id=?').bind(id,u.id).run()}
 catch{refuse(409,'Этот id уже занят')}
 return answer(200,view({...u,public_id:id}))
}

async function totpStart(ctx){
 const u=await user(ctx)
 if(u.totp)refuse(409,'Коды уже включены')
 const secret=random(20)
 await ctx.db.prepare('UPDATE users SET totp_pending=? WHERE id=?').bind(await seal(ctx.env,secret),u.id).run()
 const key=base32(secret)
 return answer(200,{secret:key,uri:'otpauth://totp/Chess:'+encodeURIComponent(u.login)+'?secret='+key+'&issuer=Chess&digits=6&period=30'})
}
async function totpEnable(ctx){
 await guard(ctx,'totp',20)
 const u=await user(ctx),b=await body(ctx,MAX_ACCOUNT_BODY)
 if(!u.totp_pending)refuse(409,'Сначала начните подключение')
 const secret=await unseal(ctx.env,u.totp_pending)
 const step=await totpStep(secret,b.code,ctx.now)
 if(!step)refuse(400,'Неверный код')
 const codes=Array.from({length:8},()=>[...random(10)].map(x=>'abcdefghijkmnpqrstuvwxyz23456789'[x&31]).join(''))
 const hashes=await Promise.all(codes.map(c=>hmac(ctx.env.PEPPER,'recovery:'+c)))
 await ctx.db.prepare('UPDATE users SET totp=?, totp_pending=NULL, recovery=?, totp_step=? WHERE id=?').bind(u.totp_pending,JSON.stringify(hashes),step,u.id).run()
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

// ---------------------------------------------------------------- friends

const MAX_FRIENDS=500,MAX_ASKED=50
const idOf=v=>Number.isInteger(v)&&v>=1&&v<=99999999?v:refuse(400,'id: число от 1 до 99999999')
const publicView=u=>({id:u.public_id,nick:u.nick||null})
// {friends, incoming, outgoing}: [{id, nick}]; blocked accounts are left out.
async function friendsList(ctx){
 const u=await user(ctx)
 const {results}=await ctx.db.prepare('SELECT f.a,f.accepted,o.public_id,o.nick FROM friends f JOIN users o ON o.id=CASE WHEN f.a=? THEN f.b ELSE f.a END '+
  'WHERE (f.a=? OR f.b=?) AND o.blocked=0 ORDER BY f.created_at DESC LIMIT 1000').bind(u.id,u.id,u.id).all()
 const pick=fn=>results.filter(fn).map(publicView)
 return answer(200,{friends:pick(r=>r.accepted),incoming:pick(r=>!r.accepted&&r.a!==u.id),outgoing:pick(r=>!r.accepted&&r.a===u.id)})
}
// One account by its exact nick (any case) or id: {id, nick, state} — state: friends | incoming | outgoing | none | me.
// Exact only (no lists): nobody can page through all the accounts.
async function friendsFind(ctx){
 const u=await user(ctx)
 await guard(ctx,'find',60)
 await perUser(ctx,u,'find',100)
 const q=(ctx.url.searchParams.get('q')||'').trim()
 if(!q||q.length>NICK_MAX||!NAME.test(q))refuse(400,'Ищите по нику или id')
 const o=/^[0-9]{1,8}$/.test(q)
  ?await ctx.db.prepare('SELECT id,public_id,nick FROM users WHERE (public_id=? OR nick_key=?) AND blocked=0 ORDER BY public_id=? DESC').bind(Number(q),q.toLowerCase(),Number(q)).first()
  :await ctx.db.prepare('SELECT id,public_id,nick FROM users WHERE nick_key=? AND blocked=0').bind(q.toLowerCase()).first()
 if(!o)refuse(404,'Никого не нашлось')
 return answer(200,{...publicView(o),state:await friendState(ctx,u.id,o.id)})
}
async function friendState(ctx,me,other){
 if(me===other)return 'me'
 const r=await ctx.db.prepare('SELECT a,accepted FROM friends WHERE (a=? AND b=?) OR (a=? AND b=?)').bind(me,other,other,me).first()
 return !r?'none':r.accepted?'friends':r.a===me?'outgoing':'incoming'
}
// {id}: asks to be friends, or accepts when the other one has asked. {id, nick, state}.
async function friendsAdd(ctx){
 const u=await user(ctx)
 await guard(ctx,'friends',60)
 await perUser(ctx,u,'friends',100)
 const b=await body(ctx,MAX_ACCOUNT_BODY),id=idOf(b.id)
 const o=await ctx.db.prepare('SELECT id,public_id,nick FROM users WHERE public_id=? AND blocked=0').bind(id).first()
 if(!o)refuse(404,'Никого не нашлось')
 const state=await friendState(ctx,u.id,o.id)
 if(state==='me')refuse(400,'Это вы')
 if(state==='incoming'){
  await ctx.db.prepare('UPDATE friends SET accepted=1 WHERE a=? AND b=?').bind(o.id,u.id).run()
  return answer(200,{...publicView(o),state:'friends'})
 }
 if(state!=='none')return answer(200,{...publicView(o),state})
 const n=await ctx.db.prepare('SELECT SUM(accepted) AS friends, SUM(CASE WHEN accepted=0 AND a=? THEN 1 ELSE 0 END) AS asked FROM friends WHERE a=? OR b=?').bind(u.id,u.id,u.id).first()
 if((n?.friends||0)>=MAX_FRIENDS)refuse(409,'Не больше '+MAX_FRIENDS+' друзей')
 if((n?.asked||0)>=MAX_ASKED)refuse(409,'Слишком много заявок без ответа')
 const r=await ctx.db.prepare('INSERT OR IGNORE INTO friends(a,b,accepted,created_at) VALUES(?,?,0,?)').bind(u.id,o.id,ctx.now).run()
 if((r.meta?.changes??1)>0)return answer(200,{...publicView(o),state:'outgoing'})
 // The other one asked at the same moment (one row per pair): that is a yes from both.
 await ctx.db.prepare('UPDATE friends SET accepted=1 WHERE a=? AND b=?').bind(o.id,u.id).run()
 return answer(200,{...publicView(o),state:await friendState(ctx,u.id,o.id)})
}
// {id}: removes a friend, takes back a request or turns one down.
async function friendsRemove(ctx){
 const u=await user(ctx)
 await guard(ctx,'friends',60)
 await perUser(ctx,u,'friends',100)
 const b=await body(ctx,MAX_ACCOUNT_BODY),id=idOf(b.id)
 const o=await ctx.db.prepare('SELECT id FROM users WHERE public_id=?').bind(id).first()
 if(o)await ctx.db.prepare('DELETE FROM friends WHERE (a=? AND b=?) OR (a=? AND b=?)').bind(u.id,o.id,o.id,u.id).run()
 return answer(200,{id,state:'none'})
}

// ---------------------------------------------------------------- admin panel (the owner)

async function owner(ctx){
 const u=await user(ctx)
 if(u.role!=='owner')refuse(403,'Только для владельца')
 return u
}
const ADMIN_PAGE=50
// Accounts, newest first; q: an id (exact) or the start of a nick. Logins are private: not even here.
async function adminUsers(ctx){
 await owner(ctx)
 await guard(ctx,'admin',300)
 const q=(ctx.url.searchParams.get('q')||'').trim(),page=Number(ctx.url.searchParams.get('page')||0)
 if(q.length>NICK_MAX||(q&&!NAME.test(q)))refuse(400,'Ищите по id или нику')
 if(!Number.isInteger(page)||page<0||page>10000)refuse(400,'bad page')
 // A nick has only letters, digits, _ and -; _ is a LIKE wildcard, so it is escaped.
 const prefix=q.toLowerCase().replace(/_/g,'!_')+'%'
 let where='',args=[]
 if(/^[0-9]{1,8}$/.test(q)){where="WHERE public_id=? OR nick_key LIKE ? ESCAPE '!'";args=[Number(q),prefix]}
 else if(q){where="WHERE nick_key LIKE ? ESCAPE '!'";args=[prefix]}
 const {results}=await ctx.db.prepare('SELECT public_id,nick,role,blocked,created_at FROM users '+where+' ORDER BY id DESC LIMIT ? OFFSET ?')
  .bind(...args,ADMIN_PAGE+1,page*ADMIN_PAGE).all()
 const total=await ctx.db.prepare('SELECT COUNT(*) AS n, SUM(blocked) AS b FROM users').first()
 return answer(200,{users:results.slice(0,ADMIN_PAGE).map(r=>({...publicView(r),role:r.role,blocked:!!r.blocked,created:r.created_at})),
  more:results.length>ADMIN_PAGE,total:total?.n||0,blocked:total?.b||0})
}
// {id, blocked: true|false}. Owners are not blocked (the owner is set in .github/workflows/owner.yml).
async function adminBlock(ctx){
 const me=await owner(ctx)
 await guard(ctx,'admin',300)
 const b=await body(ctx,MAX_ACCOUNT_BODY)
 if(!Number.isInteger(b.id)||b.id<1||b.id>99999999||typeof b.blocked!=='boolean')refuse(400,'{id, blocked}')
 const u=await ctx.db.prepare('SELECT id,public_id,nick,role,blocked,created_at FROM users WHERE public_id=?').bind(b.id).first()
 if(!u)refuse(404,'Нет пользователя с таким id')
 if(u.role==='owner'||u.id===me.id)refuse(400,'Владельца не заблокировать')
 const steps=[ctx.db.prepare('UPDATE users SET blocked=? WHERE id=?').bind(b.blocked?1:0,u.id)]
 if(b.blocked)steps.push(ctx.db.prepare('DELETE FROM sessions WHERE user_id=?').bind(u.id))
 await ctx.db.batch(steps)
 return answer(200,{...publicView(u),role:u.role,blocked:b.blocked,created:u.created_at})
}

// ---------------------------------------------------------------- the owner's lab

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
// Only the device holding the lease writes; the others read. A lease that ran out but nobody took over is still
// its (another device taking it writes its own name there).
async function holds(ctx,u,device){
 const lease=await ctx.db.prepare('SELECT device FROM lab_lease WHERE user_id=?').bind(u.id).first()
 return !!lease&&lease.device===device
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
 const lease=await ctx.db.prepare('SELECT device,until,version FROM lab_lease WHERE user_id=?').bind(u.id).first()
 const busy=lease&&lease.until>ctx.now&&lease.device!==b.device
 if(b.take===false){
  if(lease&&lease.device===b.device)await ctx.db.prepare('DELETE FROM lab_lease WHERE user_id=?').bind(u.id).run()
  return answer(200,{lease:null})
 }
 if(busy&&b.force!==true)return answer(409,{error:'Лаборатория работает на устройстве «'+lease.device+'»',lease:{device:lease.device,until:lease.until}})
 const version=b.version===undefined&&lease?.device===b.device?lease.version:versionOf(b.version)
 const steps=[ctx.db.prepare('INSERT INTO lab_lease(user_id,device,until,version) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET device=excluded.device, until=excluded.until, version=excluded.version')
  .bind(u.id,b.device,ctx.now+LEASE_SECONDS,version)]
 // A new lab device starts the shared games over: the old chunks belong to a lab state it does not have.
 if(!lease||lease.device!==b.device||lease.until<=ctx.now)steps.push(ctx.db.prepare('DELETE FROM lab_chunks WHERE user_id=?').bind(u.id))
 await ctx.db.batch(steps)
 return answer(200,{lease:{device:b.device,until:ctx.now+LEASE_SECONDS}})
}
async function labReset(ctx){
 const u=await owner(ctx),b=await body(ctx,MAX_ACCOUNT_BODY)
 if(b.confirm!=='reset')refuse(400,'confirm: "reset"')
 await ctx.db.batch([ctx.db.prepare('DELETE FROM lab_files WHERE user_id=?').bind(u.id),ctx.db.prepare('DELETE FROM lab_lease WHERE user_id=?').bind(u.id),
  ctx.db.prepare('DELETE FROM lab_chunks WHERE user_id=?').bind(u.id)])
 return answer(200,{reset:true})
}

// ---------------------------------------------------------------- the lab on all the owner's devices

const CHUNK_ID=/^[0-9a-z]{1,16}$/
const VERSION=/^[0-9a-f]{0,16}$/
const MAX_CHUNK_JOBS=8,MAX_CHUNK_BYTES=160*1024,MAX_RESULTS_BYTES=600*1024,MAX_CHUNKS=256,DEVICE_GONE=45
const versionOf=v=>v===undefined?'':typeof v==='string'&&VERSION.test(v)?v:refuse(400,'bad version')
const deviceOf=v=>typeof v==='string'&&DEVICE.test(v)?v:refuse(400,'bad device')
const countOf=(v,max)=>v===undefined?0:Number.isInteger(v)&&v>=0&&v<=max?v:refuse(400,'bad count')
// [[key, job|result], …]: keys are strings; the lab's engine checks every job and result again.
function pairsOf(v,max,bytes,min=1){
 if(!Array.isArray(v)||v.length<min||v.length>max)refuse(400,'bad jobs')
 for(const p of v)if(!Array.isArray(p)||p.length!==2||typeof p[0]!=='string'||!p[0]||p[0].length>16384)refuse(400,'bad jobs')
 const text=JSON.stringify(v)
 if(text.length>bytes)refuse(413,'Слишком большой кусок работы')
 return text
}
// Devices that asked for work lately (not the lab's own).
async function helpersOf(ctx,u,except){
 const {results}=await ctx.db.prepare('SELECT device,threads,seen,done FROM lab_devices WHERE user_id=? AND seen>=? AND device<>? ORDER BY device').bind(u.id,ctx.now-DEVICE_GONE,except).all()
 return results.map(r=>({device:r.device,threads:r.threads,seen:r.seen,done:r.done}))
}
// The lab's device: keeps the lease, puts chunks (add), takes free ones back for itself (take),
// gets the played ones. A chunk of a device that is gone becomes free again.
async function labSync(ctx){
 const u=await owner(ctx),b=await body(ctx,MAX_LAB_BODY),device=deviceOf(b.device),version=versionOf(b.version)
 if(!(await holds(ctx,u,device)))refuse(409,'Лабораторией сейчас пользуется другое устройство')
 const take=countOf(b.take,64),add=b.add===undefined?[]:b.add
 if(!Array.isArray(add)||add.length>64)refuse(400,'bad add')
 const rows=add.map(c=>{
  if(!c||typeof c.id!=='string'||!CHUNK_ID.test(c.id))refuse(400,'bad chunk')
  return [c.id,pairsOf(c.jobs,MAX_CHUNK_JOBS,MAX_CHUNK_BYTES),c.jobs.length]
 })
 const count=b.clear===true?null:await ctx.db.prepare('SELECT COUNT(*) AS n FROM lab_chunks WHERE user_id=?').bind(u.id).first()
 if((count?.n||0)+rows.length>MAX_CHUNKS)refuse(413,'Слишком много работы в очереди')
 const steps=[
  // clear: the lab's device dropped what it had put (it plays alone again, or started over).
  ...(b.clear===true?[ctx.db.prepare('DELETE FROM lab_chunks WHERE user_id=?').bind(u.id)]:[]),
  ctx.db.prepare('UPDATE lab_lease SET until=?, version=? WHERE user_id=?').bind(ctx.now+LEASE_SECONDS,version,u.id),
  ctx.db.prepare('UPDATE lab_chunks SET device=NULL, claimed_at=0 WHERE user_id=? AND results IS NULL AND device IS NOT NULL AND device NOT IN '+
   '(SELECT device FROM lab_devices WHERE user_id=? AND seen>=?)').bind(u.id,u.id,ctx.now-DEVICE_GONE),
  ...rows.map(([cid,jobs,n])=>ctx.db.prepare('INSERT OR IGNORE INTO lab_chunks(user_id,cid,jobs,n,created_at) VALUES(?,?,?,?,?)').bind(u.id,cid,jobs,n,ctx.now))]
 await ctx.db.batch(steps)
 // Free chunks back to the lab's own helpers, newest first (the others take the oldest).
 const taken=[]
 if(take){
  const {results}=await ctx.db.prepare('SELECT cid,jobs FROM lab_chunks WHERE user_id=? AND device IS NULL AND results IS NULL ORDER BY created_at DESC, cid DESC LIMIT ?').bind(u.id,take).all()
  for(const r of results){
   const d=await ctx.db.prepare('DELETE FROM lab_chunks WHERE user_id=? AND cid=? AND device IS NULL').bind(u.id,r.cid).run()
   if((d.meta?.changes??1)>0)taken.push({id:r.cid,jobs:JSON.parse(r.jobs)})
  }
 }
 const {results:played}=await ctx.db.prepare('SELECT cid,results FROM lab_chunks WHERE user_id=? AND results IS NOT NULL LIMIT 16').bind(u.id).all()
 if(played.length)await ctx.db.batch(played.map(r=>ctx.db.prepare('DELETE FROM lab_chunks WHERE user_id=? AND cid=?').bind(u.id,r.cid)))
 const {results:alive}=await ctx.db.prepare('SELECT cid,device FROM lab_chunks WHERE user_id=?').bind(u.id).all()
 return answer(200,{taken,results:played.map(r=>({id:r.cid,results:JSON.parse(r.results)})),
  chunks:alive.map(r=>({id:r.cid,device:r.device||null})),devices:await helpersOf(ctx,u,device),until:ctx.now+LEASE_SECONDS})
}
// Another device of the owner: sends what it played, takes up to `want` free chunks.
// {lease: null} — the lab's device is gone: this one should take the lab over.
async function labWork(ctx){
 const u=await owner(ctx),b=await body(ctx,MAX_LAB_BODY),device=deviceOf(b.device),version=versionOf(b.version)
 const want=countOf(b.want,16),threads=countOf(b.threads,64)
 const sent=b.results===undefined?[]:b.results
 if(!Array.isArray(sent)||sent.length>16)refuse(400,'bad results')
 const rows=sent.map(c=>{
  if(!c||typeof c.id!=='string'||!CHUNK_ID.test(c.id))refuse(400,'bad chunk')
  // Empty: none of its games could be played there; the lab's device plays them itself.
  return [c.id,pairsOf(c.results,MAX_CHUNK_JOBS,MAX_RESULTS_BYTES,0),c.results.length]
 })
 const lease=await ctx.db.prepare('SELECT device,until,version FROM lab_lease WHERE user_id=?').bind(u.id).first()
 if(lease&&lease.until>ctx.now&&lease.device===device)refuse(409,'Это устройство ведёт лабораторию')
 // Only for chunks this device holds; the count of games it played goes to its line.
 const stored=rows.length?await ctx.db.batch(rows.map(([cid,results])=>ctx.db.prepare('UPDATE lab_chunks SET results=? WHERE user_id=? AND cid=? AND device=? AND results IS NULL').bind(results,u.id,cid,device))):[]
 const played=rows.reduce((n,r,i)=>n+((stored[i]?.meta?.changes??0)>0?r[2]:0),0)
 await ctx.db.batch([
  ctx.db.prepare('INSERT INTO lab_devices(user_id,device,threads,seen,done) VALUES(?,?,?,?,?) ON CONFLICT(user_id,device) DO UPDATE SET threads=excluded.threads, seen=excluded.seen, done=lab_devices.done+excluded.done')
   .bind(u.id,device,threads,ctx.now,played),
  ctx.db.prepare('DELETE FROM lab_devices WHERE user_id=? AND seen<?').bind(u.id,ctx.now-30*DAY)])
 if(!lease||lease.until<=ctx.now)return answer(200,{lease:null,chunks:[]})
 const view={device:lease.device,until:lease.until}
 if(lease.version!==version)return answer(200,{lease:view,chunks:[],version:lease.version})
 const chunks=[]
 if(want){
  const {results}=await ctx.db.prepare('SELECT cid,jobs FROM lab_chunks WHERE user_id=? AND device IS NULL AND results IS NULL ORDER BY created_at, cid LIMIT ?').bind(u.id,want).all()
  for(const r of results){
   const c=await ctx.db.prepare('UPDATE lab_chunks SET device=?, claimed_at=? WHERE user_id=? AND cid=? AND device IS NULL AND results IS NULL').bind(device,ctx.now,u.id,r.cid).run()
   if((c.meta?.changes??1)>0)chunks.push({id:r.cid,jobs:JSON.parse(r.jobs)})
  }
 }
 const free=await ctx.db.prepare('SELECT COUNT(*) AS n FROM lab_chunks WHERE user_id=? AND device IS NULL AND results IS NULL').bind(u.id).first()
 return answer(200,{lease:view,chunks,free:free?.n||0})
}
