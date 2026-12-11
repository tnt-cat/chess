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
 assert.equal((await a.call('GET','/api/account/me')).body.nick,null)
 const r=await a.call('POST','/api/account/register',{nick:'Ферзь_1',key:key('a')})
 assert.equal(r.status,200,JSON.stringify(r.body))
 assert.match(r.set,/^__Host-sid=[0-9a-f]{64}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000$/)
 assert.deepEqual((await a.call('GET','/api/account/me')).body,{nick:'Ферзь_1',role:'user',totp:false})
 // Stored: no key, no password; only a salted HMAC.
 const row=e.DB.raw.prepare('SELECT * FROM users').get()
 assert.notEqual(row.hash,key('a'));assert.match(row.hash,/^[0-9a-f]{64}$/);assert.match(row.salt,/^[0-9a-f]{32}$/)
 const tokens=e.DB.raw.prepare('SELECT token_hash FROM sessions').all().map(x=>x.token_hash)
 assert(!tokens.includes(a.cookie.split('=')[1]),'the session token is stored hashed')
 assert.equal((await site(e).call('POST','/api/account/register',{nick:'ферзь_1',key:key('b')})).status,409,'nick taken, any case')
 assert.equal((await a.call('POST','/api/account/logout',{})).status,200)
 assert.equal(a.cookie,'')
 assert.equal((await a.call('GET','/api/account/me')).body.nick,null)
 const b=site(e)
 assert.equal((await b.call('POST','/api/account/login',{nick:'ФЕРЗЬ_1',key:key('c')})).status,401)
 const ok=await b.call('POST','/api/account/login',{nick:'ФЕРЗЬ_1',key:key('a')})
 assert.equal(ok.status,200);assert.equal(ok.body.nick,'Ферзь_1')
 // A stolen old cookie stops working after logout.
 b.cookie='__Host-sid='+'0'.repeat(64)
 assert.equal((await b.call('GET','/api/cloud/lab')).status,401)
})

test('Bad requests are refused',async()=>{
 const e=env(),a=site(e)
 assert.equal((await a.call('POST','/api/account/register',{nick:'ab',key:key('a')})).status,400,'short nick')
 assert.equal((await a.call('POST','/api/account/register',{nick:'<script>',key:key('a')})).status,400)
 assert.equal((await a.call('POST','/api/account/register',{nick:'player',key:'password'})).status,400,'only a derived key')
 assert.equal((await a.call('POST','/api/account/register',{nick:'player',key:key('a')},{Origin:'https://evil.example'})).status,403,'other sites')
 assert.equal((await a.call('POST','/api/account/register','x'.repeat(5000))).status,413)
 assert.equal((await a.call('POST','/api/account/register','[1]')).status,400)
 assert.equal((await a.call('POST','/api/account/register',{nick:'player',key:key('a')},{'Content-Type':'text/plain'})).status,415)
 assert.equal((await a.call('GET','/api/account/nothing')).status,404)
 assert.equal((await a.call('GET','/api/account/register')).status,405)
 const off=await worker.default.fetch(new Request(ORIGIN+'/api/account/me'),{ASSETS:{fetch:()=>new Response('')}})
 assert.equal(off.status,503,'no database or pepper: a clear refusal')
})

test('Guessing is limited per address and per account',async()=>{
 const e=env(),a=site(e)
 await a.call('POST','/api/account/register',{nick:'target',key:key('a')})
 let last
 for(let i=0;i<10;i++)last=await site(e).call('POST','/api/account/login',{nick:'target',key:key('b')},{ip:'10.0.0.'+i})
 assert.equal(last.status,401)
 const locked=await site(e).call('POST','/api/account/login',{nick:'target',key:key('a')},{ip:'10.0.1.1'})
 assert.equal(locked.status,429,'ten wrong passwords lock the account for 15 minutes, even with the right one')
 const b=site(e)
 for(let i=0;i<20;i++)await b.call('POST','/api/account/login',{nick:'nobody'+i,key:key('b')},{ip:'9.9.9.9'})
 assert.equal((await b.call('POST','/api/account/login',{nick:'nobody',key:key('b')},{ip:'9.9.9.9'})).status,429,'20 tries per address in 10 minutes')
})

test('Authenticator app codes and recovery codes',async()=>{
 const e=env(),a=site(e)
 await a.call('POST','/api/account/register',{nick:'owner',key:key('a')})
 const start=await a.call('POST','/api/account/totp/start',{})
 assert.match(start.body.secret,/^[A-Z2-7]{32}$/)
 assert.match(start.body.uri,/^otpauth:\/\/totp\/Chess:owner\?secret=[A-Z2-7]{32}&issuer=Chess/)
 const secret=decode(start.body.secret),step=Math.floor(Date.now()/30000)
 assert.equal((await a.call('POST','/api/account/totp/enable',{code:'000000'===await worker.totp(secret,step)?'111111':'000000'})).status,400)
 const on=await a.call('POST','/api/account/totp/enable',{code:await worker.totp(secret,step)})
 assert.equal(on.status,200);assert.equal(on.body.recovery.length,8)
 assert(!JSON.stringify(e.DB.raw.prepare('SELECT * FROM users').get()).includes(start.body.secret),'the secret is stored encrypted')
 const b=site(e)
 const need=await b.call('POST','/api/account/login',{nick:'owner',key:key('a')})
 assert.equal(need.status,401);assert.equal(need.body.need,'totp');assert.equal(need.set,null,'no session without the code')
 assert.equal((await b.call('POST','/api/account/login',{nick:'owner',key:key('a'),code:'123456'===await worker.totp(secret,step)?'654321':'123456'})).status,401)
 assert.equal((await b.call('POST','/api/account/login',{nick:'owner',key:key('a'),code:await worker.totp(secret,step)})).status,200)
 // A recovery code works once.
 const r=on.body.recovery[0]
 assert.equal((await site(e).call('POST','/api/account/login',{nick:'owner',key:key('a'),code:r})).status,200)
 assert.equal((await site(e).call('POST','/api/account/login',{nick:'owner',key:key('a'),code:r})).status,401)
 // Known answer of RFC 6238 (SHA-1, 8 digits there; the last 6 here): 59 s → 94287082.
 assert.equal(await worker.totp(new TextEncoder().encode('12345678901234567890'),1),'287082')
 assert.equal((await b.call('POST','/api/account/totp/disable',{code:await worker.totp(secret,step)})).status,200)
 assert.equal((await b.call('GET','/api/account/me')).body.totp,false)
})

test('Password change ends the other sessions',async()=>{
 const e=env(),a=site(e),b=site(e)
 await a.call('POST','/api/account/register',{nick:'player',key:key('a')})
 await b.call('POST','/api/account/login',{nick:'player',key:key('a')})
 assert.equal((await a.call('POST','/api/account/password',{key:key('c'),newKey:key('d')})).status,401)
 assert.equal((await a.call('POST','/api/account/password',{key:key('a'),newKey:key('d')})).status,200)
 assert.equal((await b.call('GET','/api/account/me')).body.nick,null)
 assert.equal((await a.call('GET','/api/account/me')).body.nick,'player')
 assert.equal((await site(e).call('POST','/api/account/login',{nick:'player',key:key('d')})).status,200)
})

test('The lab in the cloud: owner only, one device writes',async()=>{
 const e=env(),a=site(e),u=site(e)
 await a.call('POST','/api/account/register',{nick:'boss',key:key('a')})
 await u.call('POST','/api/account/register',{nick:'guest',key:key('a')})
 assert.equal((await a.call('GET','/api/cloud/lab')).status,403,'not the owner yet')
 e.DB.raw.prepare("UPDATE users SET role='owner' WHERE nick='boss'").run()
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
 await assert.rejects(Account.register('a b','long enough'),/Ник/)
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
  assert.equal((await a.call('POST','/api/account/register',{nick:'robot',key:key('a')})).status,400,'no token')
  assert.equal((await a.call('POST','/api/account/register',{nick:'robot',key:key('a'),captcha:'bad'})).status,400)
  const ok=await a.call('POST','/api/account/register',{nick:'human',key:key('a'),captcha:'good'})
  assert.equal(ok.status,200,JSON.stringify(ok.body))
  assert.deepEqual(seen.at(-1),['https://challenges.cloudflare.com/turnstile/v0/siteverify','secret-x','good','1.2.3.4'])
 }finally{globalThis.fetch=real}
 // A secret without the site key (the page shows no check): registration does not demand it.
 assert.equal((await site({...env(),TURNSTILE_SECRET:'s'}).call('POST','/api/account/register',{nick:'nokey',key:key('a')})).status,200)
 // 300 a day from all addresses together; then the next one is refused.
 const f=env()
 for(let i=0;i<300;i++)assert.equal((await site(f).call('POST','/api/account/register',{nick:'user'+i,key:key('a')},{ip:'10.1.'+(i>>8)+'.'+(i&255)})).status,200)
 const late=await site(f).call('POST','/api/account/register',{nick:'late',key:key('a')},{ip:'10.9.9.9'})
 assert.equal(late.status,429);assert.match(late.body.error,/завтра/)
})
