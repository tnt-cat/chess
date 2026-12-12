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

test('Admin panel: the owner lists and blocks accounts; a blocked one cannot sign in',async()=>{
 const e=env(),boss=site(e),bob=site(e),bob2=site(e)
 await boss.call('POST','/api/account/register',{login:'boss_login',key:key('a')},{ip:'5.0.0.1'})
 await bob.call('POST','/api/account/register',{login:'bob_login',key:key('b')},{ip:'5.0.0.2'})
 await bob.call('POST','/api/account/nick',{nick:'Bob_the_pawn'},{ip:'5.0.0.2'})
 assert.equal((await bob.call('GET','/api/admin/users')).status,403,'not for users')
 assert.equal((await site(e).call('GET','/api/admin/users')).status,401)
 e.DB.raw.prepare("UPDATE users SET role='owner' WHERE login='boss_login'").run()
 const list=(await boss.call('GET','/api/admin/users')).body
 assert.equal(list.total,2);assert.equal(list.users.length,2);assert.equal(list.more,false)
 assert.equal(list.users[0].nick,'Bob_the_pawn','newest first')
 assert(!JSON.stringify(list).includes('login'),'logins stay private even for the owner')
 const bobId=list.users[0].id,bossId=list.users[1].id
 assert.equal((await boss.call('GET','/api/admin/users?q=bob_')).body.users.length,1,'by the start of a nick')
 assert.equal((await boss.call('GET','/api/admin/users?q=b_b')).body.users.length,0,'_ is not a wildcard')
 assert.equal((await boss.call('GET','/api/admin/users?q='+bobId)).body.users[0].id,bobId,'by id')
 assert.equal((await boss.call('GET','/api/admin/users?q=%25')).status,400)
 assert.equal((await boss.call('POST','/api/admin/block',{id:bossId,blocked:true})).status,400,'not the owner')
 assert.equal((await boss.call('POST','/api/admin/block',{id:'1',blocked:true})).status,400)
 assert.equal((await boss.call('POST','/api/admin/block',{id:99999999,blocked:true})).status,404)
 assert.equal((await bob.call('POST','/api/admin/block',{id:bossId,blocked:true})).status,403)
 const r=await boss.call('POST','/api/admin/block',{id:bobId,blocked:true})
 assert.equal(r.status,200);assert.equal(r.body.blocked,true)
 assert.equal((await bob.call('GET','/api/account/me')).body.login,null,'the session is over')
 assert.equal((await bob2.call('POST','/api/account/login',{login:'bob_login',key:key('c')},{ip:'5.0.0.3'})).status,401,'a wrong password tells nothing')
 const no=await bob2.call('POST','/api/account/login',{login:'bob_login',key:key('b')},{ip:'5.0.0.3'})
 assert.equal(no.status,403);assert.match(no.body.error,/заблокирован/);assert.equal(no.set,null)
 assert.equal((await site(e).call('POST','/api/account/nick',{nick:'bob_the_pawn'},{ip:'5.0.0.4'})).status,401)
 const carol=site(e);await carol.call('POST','/api/account/register',{login:'carol_login',key:key('d')},{ip:'5.0.0.5'})
 assert.equal((await carol.call('POST','/api/account/nick',{nick:'bob_the_pawn'},{ip:'5.0.0.5'})).status,409,'a blocked nick stays taken')
 assert.equal((await boss.call('GET','/api/admin/users')).body.blocked,1)
 assert.equal((await boss.call('POST','/api/admin/block',{id:bobId,blocked:false})).status,200)
 assert.equal((await bob2.call('POST','/api/account/login',{login:'bob_login',key:key('b')},{ip:'5.0.0.3'})).status,200,'unblocked')
})

test('Friends: found by exact nick or id, a request, accepted, removed; blocked accounts disappear',async()=>{
 const e=env(),ann=site(e),ben=site(e),cid=site(e)
 await ann.call('POST','/api/account/register',{login:'ann_login',key:key('a')},{ip:'6.0.0.1'})
 await ben.call('POST','/api/account/register',{login:'ben_login',key:key('b')},{ip:'6.0.0.2'})
 await cid.call('POST','/api/account/register',{login:'cid_login',key:key('c')},{ip:'6.0.0.3'})
 await ben.call('POST','/api/account/nick',{nick:'Benny'},{ip:'6.0.0.2'})
 const id=s=>e.DB.raw.prepare('SELECT public_id FROM users WHERE login=?').get(s).public_id
 const annId=id('ann_login'),benId=id('ben_login'),cidId=id('cid_login')
 assert.equal((await site(e).call('GET','/api/friends')).status,401)
 assert.equal((await site(e).call('GET','/api/friends/find?q=benny')).status,401,'only for those signed in')
 const found=(await ann.call('GET','/api/friends/find?q=BENNY')).body
 assert.deepEqual(found,{id:benId,nick:'Benny',state:'none'})
 assert.equal((await ann.call('GET','/api/friends/find?q=benn')).status,404,'exact only, no lists')
 assert.equal((await ann.call('GET','/api/friends/find?q=ben_login')).status,404,'logins are not searched')
 assert.deepEqual((await ann.call('GET','/api/friends/find?q='+cidId)).body,{id:cidId,nick:null,state:'none'},'without a nick — by id')
 assert.equal((await ann.call('GET','/api/friends/find?q='+annId)).body.state,'me')
 assert.equal((await ann.call('GET','/api/friends/find?q=%3Cb%3E')).status,400)
 assert.equal((await ann.call('POST','/api/friends/add',{id:annId})).status,400)
 assert.equal((await ann.call('POST','/api/friends/add',{id:String(benId)})).status,400)
 assert.equal((await ann.call('POST','/api/friends/add',{id:benId})).body.state,'outgoing')
 assert.equal((await ann.call('POST','/api/friends/add',{id:benId})).body.state,'outgoing','twice is still one request')
 assert.deepEqual((await ben.call('GET','/api/friends')).body,{friends:[],incoming:[{id:annId,nick:null}],outgoing:[]})
 assert.equal((await ben.call('POST','/api/friends/add',{id:annId})).body.state,'friends','accepted')
 assert.deepEqual((await ann.call('GET','/api/friends')).body,{friends:[{id:benId,nick:'Benny'}],incoming:[],outgoing:[]})
 assert(!JSON.stringify((await ann.call('GET','/api/friends')).body).includes('login'))
 // Turned down / removed.
 await cid.call('POST','/api/friends/add',{id:annId})
 assert.equal((await ann.call('POST','/api/friends/remove',{id:cidId})).status,200)
 assert.deepEqual((await cid.call('GET','/api/friends')).body.outgoing,[])
 // Blocked: gone from lists and search.
 e.DB.raw.prepare("UPDATE users SET blocked=1 WHERE login='ben_login'").run()
 assert.deepEqual((await ann.call('GET','/api/friends')).body.friends,[])
 assert.equal((await ann.call('GET','/api/friends/find?q=Benny')).status,404)
 e.DB.raw.prepare("UPDATE users SET blocked=0 WHERE login='ben_login'").run()
 assert.equal((await ann.call('POST','/api/friends/remove',{id:benId})).status,200)
 assert.deepEqual((await ann.call('GET','/api/friends')).body.friends,[])
 // Too many open requests.
 const add=e.DB.raw.prepare("INSERT INTO users(login,login_key,public_id,hash,salt,created_at) VALUES(?,?,?,'h','s',0)")
 for(let i=1;i<=51;i++)add.run('x'+i,'x'+i,1000+i)
 for(let i=1;i<=50;i++)assert.equal((await ann.call('POST','/api/friends/add',{id:1000+i},{ip:'7.0.0.'+i})).status,200)
 assert.equal((await ann.call('POST','/api/friends/add',{id:1051},{ip:'7.0.1.1'})).status,409)
})

test('Attacks on friends and the admin panel are refused',async()=>{
 const e=env(),ann=site(e),ben=site(e),eve=site(e)
 for(const [s,l,ip] of [[ann,'ann_login','8.0.0.1'],[ben,'ben_login','8.0.0.2'],[eve,'eve_login','8.0.0.3']])
  assert.equal((await s.call('POST','/api/account/register',{login:l,key:key(l[0])},{ip})).status,200)
 const id=s=>e.DB.raw.prepare('SELECT public_id FROM users WHERE login=?').get(s).public_id
 const annId=id('ann_login'),benId=id('ben_login'),eveId=id('eve_login')
 await ann.call('POST','/api/friends/add',{id:benId});await ben.call('POST','/api/friends/add',{id:annId})
 // Requests from another site (CSRF) or without Origin.
 for(const origin of ['https://evil.example','null',''])
  for(const [p,b] of [['/api/friends/add',{id:eveId}],['/api/friends/remove',{id:benId}],['/api/admin/block',{id:benId,blocked:true}]])
   assert.equal((await ann.call('POST',p,b,{Origin:origin})).status,403,p+' from '+origin)
 // Wrong methods.
 assert.equal((await ann.call('POST','/api/friends',{})).status,405)
 assert.equal((await ann.call('GET','/api/friends/add')).status,405)
 assert.equal((await ann.call('GET','/api/admin/block')).status,405)
 // Someone else's friendship: eve can only touch rows with herself.
 assert.equal((await eve.call('POST','/api/friends/remove',{id:benId})).status,200)
 assert.deepEqual((await ann.call('GET','/api/friends')).body.friends.map(f=>f.id),[benId],'eve did not break ann and ben')
 // Not the owner: no admin, whatever is sent.
 for(const s of [eve,site(e)]){
  assert.notEqual((await s.call('GET','/api/admin/users')).status,200)
  assert.notEqual((await s.call('POST','/api/admin/block',{id:benId,blocked:true})).status,200)
 }
 e.DB.raw.prepare("UPDATE users SET role='owner' WHERE login='ann_login'").run()
 // A role in the body changes nothing.
 assert.equal((await eve.call('POST','/api/account/nick',{nick:'Eve_the_spy',role:'owner'},{ip:'8.0.0.3'})).body.role,'user')
 assert.equal((await eve.call('GET','/api/admin/users')).status,403)
 // Bad input: no crash, no SQL.
 for(const q of ["' OR 1=1 --",'%','a%','x'.repeat(21),'<script>','1;DROP TABLE users'])
  assert.equal((await ann.call('GET','/api/admin/users?q='+encodeURIComponent(q))).status,400,q)
 assert.deepEqual((await ann.call('GET','/api/admin/users?q=_')).body.users,[],'_ matches only _, not everyone')
 for(const q of ["' OR 1=1 --",'%','<img src=x>','x'.repeat(21)])
  assert.equal((await eve.call('GET','/api/friends/find?q='+encodeURIComponent(q))).status,400,q)
 for(const page of ['-1','1.5','abc','100001','1e9'])assert.equal((await ann.call('GET','/api/admin/users?page='+page)).status,400,page)
 for(const bad of [{id:-1},{id:0},{id:1e9},{id:1.5},{id:'1'},{id:null},{},{id:[benId]}]){
  assert.equal((await eve.call('POST','/api/friends/add',bad,{ip:'8.1.0.1'})).status,400,JSON.stringify(bad))
  assert.equal((await ann.call('POST','/api/admin/block',{...bad,blocked:true})).status,400,JSON.stringify(bad))
 }
 assert.equal((await ann.call('POST','/api/admin/block',{id:benId,blocked:'yes'})).status,400)
 assert.equal((await eve.call('POST','/api/friends/add','{"id":',{ip:'8.1.0.2'})).status,400,'broken JSON')
 assert.equal((await eve.call('POST','/api/friends/add',{id:benId,pad:'x'.repeat(5000)},{ip:'8.1.0.3'})).status,413)
 assert.equal((await eve.call('POST','/api/friends/add','id='+benId,{ip:'8.1.0.4','Content-Type':'application/x-www-form-urlencoded'})).status,415)
 assert.equal(e.DB.raw.prepare('SELECT COUNT(*) AS n FROM users').get().n,3,'the table is whole')
 // Two people asking each other at the same moment become friends, with one row.
 const [x,y]=await Promise.all([eve.call('POST','/api/friends/add',{id:benId},{ip:'8.2.0.1'}),ben.call('POST','/api/friends/add',{id:eveId},{ip:'8.2.0.2'})])
 assert.equal(e.DB.raw.prepare('SELECT COUNT(*) AS n FROM friends WHERE (a=(SELECT id FROM users WHERE login=\'eve_login\') OR b=(SELECT id FROM users WHERE login=\'eve_login\'))').get().n,1)
 assert(x.body.state==='friends'||y.body.state==='friends')
 assert.deepEqual((await eve.call('GET','/api/friends')).body.friends.map(f=>f.id),[benId])
 // Searching through ids: the limit stops it (per address and per account).
 let last=0
 for(let i=0;i<101;i++)last=(await eve.call('GET','/api/friends/find?q='+(10000000+i),undefined,{ip:'9.0.'+Math.floor(i/50)+'.'+i})).status
 assert.equal(last,429,'one account, many addresses: still limited')
 // A blocked owner's session cannot be faked: a blocked account is out everywhere.
 e.DB.raw.prepare("UPDATE users SET blocked=1 WHERE login='ben_login'").run()
 assert.equal((await ben.call('GET','/api/friends')).status,401)
 assert.equal((await ben.call('POST','/api/friends/add',{id:annId},{ip:'8.3.0.1'})).status,401)
 assert.equal((await eve.call('POST','/api/friends/add',{id:benId},{ip:'8.3.0.2'})).status,404,'nobody reaches a blocked one')
})

test('The lab on all the owner\'s devices: chunks, helpers, versions, takeover; refused to others',async()=>{
 const e=env(),a=site(e),bdev=site(e),stranger=site(e)
 await a.call('POST','/api/account/register',{login:'boss_share',key:key('a')},{ip:'10.0.0.1'})
 assert.equal((await stranger.call('POST','/api/account/register',{login:'not_boss',key:key('b')},{ip:'10.0.0.2'})).status,200)
 e.DB.raw.prepare("UPDATE users SET role='owner' WHERE login='boss_share'").run()
 bdev.cookie=a.cookie                               // the same owner on another device
 const A={device:'PC #aaaa',version:'0123456789abcdef'},B={device:'Phone #bbbb',version:'0123456789abcdef'}
 const job=i=>[`k${i}`,{kind:'game',n:i}]
 for(const p of ['/api/cloud/lab/sync','/api/cloud/lab/work']){
  assert.equal((await stranger.call('POST',p,{...A,want:1})).status,403,'not the owner: '+p)
  assert.equal((await site(e).call('POST',p,{...A,want:1})).status,401)
  assert.equal((await a.call('POST',p,{...A},{Origin:'https://evil.example'})).status,403,'CSRF: '+p)
 }
 assert.equal((await a.call('POST','/api/cloud/lab/lease',A)).status,200)
 assert.equal((await bdev.call('POST','/api/cloud/lab/sync',{...B,add:[]})).status,409,'only the lab\'s device puts work')
 assert.equal((await a.call('POST','/api/cloud/lab/work',{...A,want:1})).status,409,'the lab\'s device does not take its own')
 let w=(await bdev.call('POST','/api/cloud/lab/work',{...B,threads:4,want:2})).body
 assert.deepEqual(w,{lease:{device:A.device,until:w.lease.until},chunks:[],free:0})
 // Bad work is refused.
 for(const bad of [{add:[{id:'BAD!',jobs:[job(1)]}]},{add:[{id:'c1',jobs:[]}]},{add:[{id:'c1',jobs:Array.from({length:9},(_,i)=>job(i))}]},
  {add:[{id:'c1',jobs:[[1,{}]]}]},{add:[{id:'c1',jobs:[['k',{pad:'x'.repeat(170000)}]]}]},{add:'x'},{take:-1},{take:65},{version:'XYZ'}]){
  const r=await a.call('POST','/api/cloud/lab/sync',{...A,...bad})
  assert([400,413].includes(r.status),JSON.stringify(bad).slice(0,80)+' → '+r.status)
 }
 let s=(await a.call('POST','/api/cloud/lab/sync',{...A,add:[{id:'c1',jobs:[job(1),job(2)]},{id:'c2',jobs:[job(3)]}]})).body
 assert.deepEqual(s.chunks.map(c=>c.id).sort(),['c1','c2']);assert.deepEqual(s.devices.map(d=>d.device),[B.device],'the phone helps')
 // Another version of the site: no work for it.
 w=(await bdev.call('POST','/api/cloud/lab/work',{...B,version:'ffffffffffffffff',threads:4,want:2})).body
 assert.deepEqual([w.chunks,w.version],[[],A.version])
 w=(await bdev.call('POST','/api/cloud/lab/work',{...B,threads:4,want:1})).body
 assert.deepEqual(w.chunks,[{id:'c1',jobs:[job(1),job(2)]}],'the oldest first');assert.equal(w.free,1)
 // Results only for a chunk this device holds.
 await bdev.call('POST','/api/cloud/lab/work',{...B,device:'Other #cccc',threads:1,results:[{id:'c1',results:[['k1','fake']]}]})
 await bdev.call('POST','/api/cloud/lab/work',{...B,threads:4,results:[{id:'c2',results:[['k3','fake']]}]})
 s=(await a.call('POST','/api/cloud/lab/sync',A)).body
 assert.deepEqual(s.results,[],'nobody answered for c1 but its holder; c2 was not taken')
 await bdev.call('POST','/api/cloud/lab/work',{...B,threads:4,results:[{id:'c1',results:[['k1',{r:1}],['k2',{r:2}]]}]})
 s=(await a.call('POST','/api/cloud/lab/sync',{...A,take:1})).body
 assert.deepEqual(s.results,[{id:'c1',results:[['k1',{r:1}],['k2',{r:2}]]}])
 assert.deepEqual(s.taken,[{id:'c2',jobs:[job(3)]}],'a free chunk comes back to the lab\'s device')
 assert.deepEqual(s.chunks,[]);assert.deepEqual(s.devices.map(d=>[d.device,d.done]),[['Other #cccc',0],[B.device,2]],'played games counted only when taken')
 // A chunk none of whose games could be played comes back empty: the lab's device plays them itself.
 await a.call('POST','/api/cloud/lab/sync',{...A,add:[{id:'e1',jobs:[job(9)]}]})
 assert.deepEqual((await bdev.call('POST','/api/cloud/lab/work',{...B,threads:4,want:1})).body.chunks.map(c=>c.id),['e1'])
 assert.equal((await bdev.call('POST','/api/cloud/lab/work',{...B,threads:4,results:[{id:'e1',results:[]}]})).status,200)
 assert.deepEqual((await a.call('POST','/api/cloud/lab/sync',A)).body.results,[{id:'e1',results:[]}])
 // A helper that went quiet loses its chunk.
 await a.call('POST','/api/cloud/lab/sync',{...A,add:[{id:'c3',jobs:[job(4)]}]})
 assert.equal((await bdev.call('POST','/api/cloud/lab/work',{...B,threads:4,want:1})).body.chunks.length,1)
 e.DB.raw.prepare('UPDATE lab_devices SET seen=seen-100').run()
 s=(await a.call('POST','/api/cloud/lab/sync',A)).body
 assert.deepEqual(s.chunks,[{id:'c3',device:null}]);assert.deepEqual(s.devices,[])
 // The lab's device ran out of time, nobody took over: it goes on. clear drops its chunks.
 e.DB.raw.prepare('UPDATE lab_lease SET until=0').run()
 s=(await a.call('POST','/api/cloud/lab/sync',{...A,clear:true})).body
 assert.deepEqual(s.chunks,[])
 // Gone for real: the helper sees no lease and takes the lab; the old device is told so.
 await a.call('POST','/api/cloud/lab/sync',{...A,add:[{id:'c4',jobs:[job(5)]}]})
 e.DB.raw.prepare('UPDATE lab_lease SET until=0').run()
 assert.deepEqual((await bdev.call('POST','/api/cloud/lab/work',{...B,threads:4,want:1})).body,{lease:null,chunks:[]})
 assert.equal((await bdev.call('POST','/api/cloud/lab/lease',B)).status,200)
 assert.equal((await a.call('POST','/api/cloud/lab/sync',A)).status,409)
 assert.equal((await a.call('POST','/api/cloud/lab/files',{device:A.device,files:[]})).status,409)
 assert.deepEqual((await bdev.call('POST','/api/cloud/lab/sync',B)).body.chunks,[],'old chunks are dropped with the old lab')
 // A lease call without a version keeps it.
 await bdev.call('POST','/api/cloud/lab/lease',{device:B.device})
 assert.equal(e.DB.raw.prepare('SELECT version FROM lab_lease').get().version,B.version)
 // Too much work at once.
 const many=Array.from({length:64},(_,i)=>({id:'m'+i,jobs:[job(i)]}))
 for(let i=0;i<4;i++)assert.equal((await bdev.call('POST','/api/cloud/lab/sync',{...B,add:many.map(c=>({...c,id:c.id+'x'+i}))})).status,200)
 assert.equal((await bdev.call('POST','/api/cloud/lab/sync',{...B,add:[{id:'one',jobs:[job(1)]}]})).status,413)
})
