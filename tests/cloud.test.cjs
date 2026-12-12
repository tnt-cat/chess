// The Cloudflare Worker of accounts and the owner's lab (cloud/worker.mjs), on a D1 stand-in made of
// Node's SQLite with the same tables (cloud/migrations). Checks passwords, sessions, limits, codes
// of the authenticator app, recovery codes and the lab storage.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path')
const {webcrypto}=require('node:crypto')
const ORIGIN='https://chess.example'

const {d1}=require('./d1.cjs')

let worker
test.before(async()=>{worker=(await import('../cloud/worker.mjs'))})

function site(env){
 let cookie=''
 async function call(method,p,body,headers={}){
  const init={method,headers:{'CF-Connecting-IP':headers.ip||'1.2.3.4',...(cookie?{Cookie:cookie}:{}),...headers}}
  delete init.headers.ip
  if(body!==undefined){init.body=typeof body==='string'?body:JSON.stringify(body);init.headers['Content-Type']??='application/json'}
  if(method==='POST')init.headers.Origin??=ORIGIN
  const r=await worker.default.fetch(new Request(ORIGIN+p,init),env)
  const set=r.headers.get('Set-Cookie')
  if(set)cookie=set.split(';')[0].endsWith('=')?'':set.split(';')[0]
  return {status:r.status,body:await r.json(),headers:r.headers,set}
 }
 return {call,get cookie(){return cookie},set cookie(v){cookie=v}}
}
const key=c=>c.repeat(64)
const env=()=>({DB:d1(),PEPPER:'p'.repeat(64),ASSETS:{fetch:()=>new Response('file')}})

test('Registration, login, sessions and logout',async()=>{
 const e=env(),a=site(e)
 assert.equal((await worker.default.fetch(new Request(ORIGIN+'/index.html'),e)).status,200,'site files go to the assets')
 assert.equal((await a.call('GET','/api/account/me')).body.login,null)
 const r=await a.call('POST','/api/account/register',{login:'Ферзь_1',key:key('a')})
 assert.equal(r.status,200,JSON.stringify(r.body))
 assert.match(r.set,/^__Host-sid=[0-9a-f]{64}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000$/)
 const mine=(await a.call('GET','/api/account/me')).body
 assert.deepEqual({...mine,id:0},{id:0,login:'Ферзь_1',nick:null,role:'user',totp:false})
 assert(Number.isInteger(mine.id)&&mine.id>=10000000&&mine.id<=99999999,'a random 8-digit id')
 // Stored: no key, no password; only a salted HMAC.
 const row=e.DB.raw.prepare('SELECT * FROM users').get()
 assert.notEqual(row.hash,key('a'));assert.match(row.hash,/^[0-9a-f]{64}$/);assert.match(row.salt,/^[0-9a-f]{32}$/)
 const tokens=e.DB.raw.prepare('SELECT token_hash FROM sessions').all().map(x=>x.token_hash)
 assert(!tokens.includes(a.cookie.split('=')[1]),'the session token is stored hashed')
 assert.equal((await site(e).call('POST','/api/account/register',{login:'ферзь_1',key:key('b')})).status,409,'login taken, any case')
 assert.equal((await a.call('POST','/api/account/logout',{})).status,200)
 assert.equal(a.cookie,'')
 assert.equal((await a.call('GET','/api/account/me')).body.login,null)
 const b=site(e)
 assert.equal((await b.call('POST','/api/account/login',{login:'ФЕРЗЬ_1',key:key('c')})).status,401)
 const ok=await b.call('POST','/api/account/login',{login:'ФЕРЗЬ_1',key:key('a')})
 assert.equal(ok.status,200);assert.equal(ok.body.login,'Ферзь_1')
 // A stolen old cookie stops working after logout.
 b.cookie='__Host-sid='+'0'.repeat(64)
 assert.equal((await b.call('GET','/api/cloud/lab')).status,401)
})

test('Bad requests are refused',async()=>{
 const e=env(),a=site(e)
 assert.equal((await a.call('POST','/api/account/register',{login:'abcde',key:key('a')})).status,400,'a login of 5 is too short')
 assert.equal((await a.call('POST','/api/account/register',{login:'<script>',key:key('a')})).status,400)
 assert.equal((await a.call('POST','/api/account/register',{login:'player1',key:'password'})).status,400,'only a derived key')
 assert.equal((await a.call('POST','/api/account/register',{login:'player1',key:key('a')},{Origin:'https://evil.example'})).status,403,'other sites')
 assert.equal((await a.call('POST','/api/account/register','x'.repeat(5000))).status,413)
 assert.equal((await a.call('POST','/api/account/register','[1]')).status,400)
 assert.equal((await a.call('POST','/api/account/register',{login:'player1',key:key('a')},{'Content-Type':'text/plain'})).status,415)
 assert.equal((await a.call('GET','/api/account/nothing')).status,404)
 assert.equal((await a.call('GET','/api/account/register')).status,405)
 const off=await worker.default.fetch(new Request(ORIGIN+'/api/account/me'),{ASSETS:{fetch:()=>new Response('')}})
 assert.equal(off.status,503,'no database or pepper: a clear refusal')
})

test('Guessing is limited per address and per account',async()=>{
 const e=env(),a=site(e)
 await a.call('POST','/api/account/register',{login:'target1',key:key('a')})
 let last
 for(let i=0;i<10;i++)last=await site(e).call('POST','/api/account/login',{login:'target1',key:key('b')},{ip:'10.0.0.'+i})
 assert.equal(last.status,401)
 const locked=await site(e).call('POST','/api/account/login',{login:'target1',key:key('a')},{ip:'10.0.1.1'})
 assert.equal(locked.status,429,'ten wrong passwords lock the account for 15 minutes, even with the right one')
 const b=site(e)
 for(let i=0;i<20;i++)await b.call('POST','/api/account/login',{login:'nobody'+i,key:key('b')},{ip:'9.9.9.9'})
 assert.equal((await b.call('POST','/api/account/login',{login:'nobody',key:key('b')},{ip:'9.9.9.9'})).status,429,'20 tries per address in 10 minutes')
})

test('Authenticator app codes and recovery codes',async()=>{
 const e=env(),a=site(e)
 await a.call('POST','/api/account/register',{login:'boss_1',key:key('a')})
 const start=await a.call('POST','/api/account/totp/start',{})
 assert.match(start.body.secret,/^[A-Z2-7]{32}$/)
 assert.match(start.body.uri,/^otpauth:\/\/totp\/Chess:boss_1\?secret=[A-Z2-7]{32}&issuer=Chess/)
 const secret=decode(start.body.secret),step=Math.floor(Date.now()/30000)
 assert.equal((await a.call('POST','/api/account/totp/enable',{code:'000000'===await worker.totp(secret,step)?'111111':'000000'})).status,400)
 // Codes of the previous, current and next 30 s are accepted, each only once (enable — previous, login — current,
 // turning off — next).
 const on=await a.call('POST','/api/account/totp/enable',{code:await worker.totp(secret,step-1)})
 assert.equal(on.status,200);assert.equal(on.body.recovery.length,8)
 assert(!JSON.stringify(e.DB.raw.prepare('SELECT * FROM users').get()).includes(start.body.secret),'the secret is stored encrypted')
 const b=site(e)
 const need=await b.call('POST','/api/account/login',{login:'boss_1',key:key('a')})
 assert.equal(need.status,401);assert.equal(need.body.need,'totp');assert.equal(need.set,null,'no session without the code')
 assert.equal((await b.call('POST','/api/account/login',{login:'boss_1',key:key('a'),code:'123456'===await worker.totp(secret,step)?'654321':'123456'})).status,401)
 assert.equal((await b.call('POST','/api/account/login',{login:'boss_1',key:key('a'),code:await worker.totp(secret,step-1)})).status,401,'a used code')
 assert.equal((await b.call('POST','/api/account/login',{login:'boss_1',key:key('a'),code:await worker.totp(secret,step)})).status,200)
 assert.equal((await site(e).call('POST','/api/account/login',{login:'boss_1',key:key('a'),code:await worker.totp(secret,step)})).status,401,'seen by someone else: no second login')
 // A recovery code works once.
 const r=on.body.recovery[0]
 assert.equal((await site(e).call('POST','/api/account/login',{login:'boss_1',key:key('a'),code:r})).status,200)
 assert.equal((await site(e).call('POST','/api/account/login',{login:'boss_1',key:key('a'),code:r})).status,401)
 // Known answer of RFC 6238 (SHA-1, 8 digits there; the last 6 here): 59 s → 94287082.
 assert.equal(await worker.totp(new TextEncoder().encode('12345678901234567890'),1),'287082')
 assert.equal((await b.call('POST','/api/account/totp/disable',{code:await worker.totp(secret,step+1)})).status,200)
 assert.equal((await b.call('GET','/api/account/me')).body.totp,false)
})

test('Password change ends the other sessions',async()=>{
 const e=env(),a=site(e),b=site(e)
 await a.call('POST','/api/account/register',{login:'player1',key:key('a')})
 await b.call('POST','/api/account/login',{login:'player1',key:key('a')})
 assert.equal((await a.call('POST','/api/account/password',{key:key('c'),newKey:key('d')})).status,401)
 assert.equal((await a.call('POST','/api/account/password',{key:key('a'),newKey:key('d')})).status,200)
 assert.equal((await b.call('GET','/api/account/me')).body.login,null)
 assert.equal((await a.call('GET','/api/account/me')).body.login,'player1')
 assert.equal((await site(e).call('POST','/api/account/login',{login:'player1',key:key('d')})).status,200)
})

test('The lab in the cloud: owner only, one device writes',async()=>{
 const e=env(),a=site(e),u=site(e)
 await a.call('POST','/api/account/register',{login:'boss_2',key:key('a')})
 await u.call('POST','/api/account/register',{login:'guest_1',key:key('a')})
 assert.equal((await a.call('GET','/api/cloud/lab')).status,403,'not the owner yet')
 e.DB.raw.prepare("UPDATE users SET role='owner' WHERE login='boss_2'").run()
 assert.deepEqual((await a.call('GET','/api/cloud/lab')).body,{files:[],lease:null})
 assert.equal((await u.call('GET','/api/cloud/lab')).status,403)
 const file={name:'G1.json',data:Buffer.from('gzip bytes').toString('base64')}
 assert.equal((await a.call('POST','/api/cloud/lab/files',{device:'ПК',files:[file]})).status,409,'no lease, no writing')
 assert.equal((await a.call('POST','/api/cloud/lab/lease',{device:'ПК'})).status,200)
 assert.equal((await a.call('POST','/api/cloud/lab/lease',{device:'Телефон'})).status,409,'the PC runs the lab')
 assert.equal((await a.call('POST','/api/cloud/lab/files',{device:'ПК',files:[file]})).status,200)
 assert.equal((await a.call('POST','/api/cloud/lab/files',{device:'ПК',files:[{name:'../x',data:''}]})).status,400)
 assert.equal((await a.call('POST','/api/cloud/lab/files',{device:'ПК',files:[{name:'G2.json',data:'<x>'}]})).status,400)
 const list=(await a.call('GET','/api/cloud/lab')).body
 assert.equal(list.files[0].name,'G1.json');assert.equal(list.lease.device,'ПК')
 assert.equal((await a.call('GET','/api/cloud/lab/file/G1.json')).body.data,file.data)
 assert.equal((await a.call('GET','/api/cloud/lab/file/G9.json')).status,404)
 assert.equal((await a.call('POST','/api/cloud/lab/lease',{device:'Телефон',force:true})).status,200,'take over on purpose')
 assert.equal((await a.call('POST','/api/cloud/lab/files',{device:'ПК',files:[file]})).status,409,'the PC lost it')
 assert.equal((await a.call('POST','/api/cloud/lab/reset',{})).status,400)
 assert.equal((await a.call('POST','/api/cloud/lab/reset',{confirm:'reset'})).status,200)
 assert.deepEqual((await a.call('GET','/api/cloud/lab')).body,{files:[],lease:null})
})

function decode(text){
 const A='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',out=[];let bits=0,value=0
 for(const c of text){value=(value<<5)|A.indexOf(c);bits+=5;if(bits>=8){out.push((value>>>(bits-8))&255);bits-=8}}
 return new Uint8Array(out)
}

test('Cloudflare settings: the Worker runs only for /api/*, other paths are files',async()=>{
 const text=fs.readFileSync(path.join(__dirname,'../scripts/site/wrangler.jsonc'),'utf8').replace(/^\s*\/\/.*$/mg,'')
 const c=JSON.parse(text)
 assert.equal(c.main,'worker.mjs')
 assert.deepEqual(c.assets.run_worker_first,['/api/*'])
 assert.equal(c.assets.binding,'ASSETS')
 assert.equal(c.d1_databases,undefined,'the database is added by scripts/site/deploy.sh')
 const r=await worker.default.fetch(new Request(ORIGIN+'/api/ready'),env())
 assert.equal(await r.text(),'file')
 const build=fs.readFileSync(path.join(__dirname,'../scripts/build-site.sh'),'utf8')
 assert.match(build,/cloud\/worker\.mjs dist\/site\/worker\.mjs/)
 assert.match(build,/cloud\/migrations\/\*\.sql/)
})

test('The browser sends PBKDF2-SHA256 of the password, never the password',async()=>{
 const Account=require('../web/core/account.js')
 const key=await Account._keyOf('Тестер','пароль-123')
 const expected=require('node:crypto').pbkdf2Sync(Buffer.from('пароль-123'.normalize('NFC')),Buffer.from('chess:тестер'),600000,32,'sha256').toString('hex')
 assert.equal(key,expected)
 assert.match(key,/^[0-9a-f]{64}$/)
 await assert.rejects(Account.register('Тестер','short'),/не короче 8/)
 await assert.rejects(Account.register('a b c d','long enough'),/Логин/)
})

test('Registration: the «not a robot» check and a daily limit for all addresses',async()=>{
 const e={...env(),TURNSTILE_SECRET:'secret-x',TURNSTILE_SITEKEY:'0x4AAA'},a=site(e)
 assert.deepEqual((await a.call('GET','/api/account/config')).body,{captcha:'0x4AAA'})
 assert.deepEqual((await site(env()).call('GET','/api/account/config')).body,{captcha:null})
 const real=globalThis.fetch,seen=[]
 globalThis.fetch=async(url,init)=>{
  seen.push([String(url),init.body.get('secret'),init.body.get('response'),init.body.get('remoteip')])
  return new Response(JSON.stringify({success:init.body.get('response')==='good',hostname:'chess.example'}))
 }
 try{
  assert.equal((await a.call('POST','/api/account/register',{login:'robot_1',key:key('a')})).status,400,'no token')
  assert.equal((await a.call('POST','/api/account/register',{login:'robot_1',key:key('a'),captcha:'bad'})).status,400)
  const ok=await a.call('POST','/api/account/register',{login:'human_1',key:key('a'),captcha:'good'})
  assert.equal(ok.status,200,JSON.stringify(ok.body))
  assert.deepEqual(seen.at(-1),['https://challenges.cloudflare.com/turnstile/v0/siteverify','secret-x','good','1.2.3.4'])
 }finally{globalThis.fetch=real}
 // A secret without the site key (the page shows no check): registration does not demand it.
 assert.equal((await site({...env(),TURNSTILE_SECRET:'s'}).call('POST','/api/account/register',{login:'nokey_1',key:key('a')})).status,200)
 // 300 a day from all addresses together; then the next one is refused.
 const f=env()
 for(let i=0;i<300;i++)assert.equal((await site(f).call('POST','/api/account/register',{login:'user__'+i,key:key('a')},{ip:'10.1.'+(i>>8)+'.'+(i&255)})).status,200)
 const late=await site(f).call('POST','/api/account/register',{login:'late_1',key:key('a')},{ip:'10.9.9.9'})
 assert.equal(late.status,429);assert.match(late.body.error,/завтра/)
})

test('Nick: public and unique, set later; reserved words; the id is the site\'s, the owner may change his',async()=>{
 const e=env(),a=site(e),b=site(e)
 await a.call('POST','/api/account/register',{login:'alice_login',key:key('a')})
 await b.call('POST','/api/account/register',{login:'bob_login',key:key('a')})
 // Each change from its own address: 20 changes in 10 minutes from one address is the limit.
 let k=0
 const set=n=>a.call('POST','/api/account/nick',{nick:n},{ip:'7.7.7.'+(k++)})
 assert.equal((await set('Abcd')).status,400,'shorter than 5')
 for(const n of ['owner','Owner_1','0wn3r','admin_x','Админ','владелец','m0derator','support','chess','Claude_AI','sistema'])
  assert.equal((await set(n)).status,400,'reserved: '+n)
 const ok=await set('Ферзь')
 assert.equal(ok.status,200,JSON.stringify(ok.body));assert.equal(ok.body.nick,'Ферзь');assert.equal(ok.body.login,'alice_login')
 assert.equal((await b.call('POST','/api/account/nick',{nick:'ферзь'})).status,409,'unique, any case')
 assert.equal((await set('<b>bad</b>')).status,400)
 assert.equal((await set('Ладья')).body.nick,'Ладья','can change it')
 assert.equal((await b.call('POST','/api/account/nick',{nick:'Ферзь'})).status,200,'the old nick is free again')
 // The id: only the owner, any free number.
 const idOf=async s=>(await s.call('GET','/api/account/me')).body.id
 assert.equal((await a.call('POST','/api/account/id',{id:1},{ip:'8.8.8.'+(k++)})).status,403)
 e.DB.raw.prepare("UPDATE users SET role='owner' WHERE login='alice_login'").run()
 assert.equal((await a.call('POST','/api/account/id',{id:1},{ip:'8.8.8.'+(k++)})).body.id,1)
 assert.equal((await b.call('POST','/api/account/id',{id:2})).status,403)
 assert.equal((await a.call('POST','/api/account/id',{id:await idOf(b)},{ip:'8.8.8.'+(k++)})).status,409,'taken')
 assert.equal((await a.call('POST','/api/account/id',{id:0},{ip:'8.8.8.'+(k++)})).status,400)
 assert.equal((await a.call('POST','/api/account/id',{id:'5'},{ip:'8.8.8.'+(k++)})).status,400)
 // The owner: any free nick, short and reserved ones too.
 assert.equal((await set('Owner')).body.nick,'Owner')
 assert.equal((await set('Я')).body.nick,'Я')
 assert.equal((await set('ферзь')).status,409,'taken by bob')
 // Accounts made before the login existed sign in with their old nick (3–5 letters) as the login.
 e.DB.raw.prepare("INSERT INTO users(login,login_key,public_id,hash,salt,created_at) VALUES('Abc','abc',77777777,'x','y',1)").run()
 assert.equal((await site(e).call('POST','/api/account/login',{login:'abc',key:key('a')})).status,401,'checked, not refused as too short')
})

test('The old tables are upgraded: nick becomes the login, everyone gets an id',async()=>{
 const {DatabaseSync}=require('node:sqlite'),db=new DatabaseSync(':memory:')
 db.exec(fs.readFileSync(path.join(__dirname,'../cloud/migrations/0001_init.sql'),'utf8'))
 db.prepare("INSERT INTO users(nick,nick_key,hash,salt,created_at) VALUES('Abc','abc','h','s',1),('Def_1','def_1','h','s',1)").run()
 db.exec(fs.readFileSync(path.join(__dirname,'../cloud/migrations/0002_login_nick_id.sql'),'utf8'))
 const rows=db.prepare('SELECT login,login_key,nick,public_id FROM users ORDER BY id').all()
 assert.deepEqual(rows.map(r=>[r.login,r.login_key,r.nick]),[['Abc','abc',null],['Def_1','def_1',null]])
 assert(rows.every(r=>r.public_id>=10000000&&r.public_id<=99999999)&&rows[0].public_id!==rows[1].public_id)
})
