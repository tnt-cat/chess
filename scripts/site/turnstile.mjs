// Cloudflare Turnstile («я не робот» on registration) for scripts/site/deploy.sh. Finds the widget "chess"
// or creates it for the site's address (chess.<subdomain>.workers.dev). Prints JSON {sitekey, secret?} to
// stdout: the secret only when the widget is new or with --new-secret (then the old secret stops working).
// Needs the token right «Turnstile — Edit»; without it exits with 2 and a message on stderr.
// The secret is never printed by deploy.sh: it goes straight to `wrangler secret put`.
const API='https://api.cloudflare.com/client/v4'
const token=process.env.CLOUDFLARE_API_TOKEN
const NAME='chess'

async function cf(method,path,body){
 const r=await fetch(API+path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined})
 let data=null;try{data=await r.json()}catch{}
 if(!r.ok||!data?.success)throw new Error(method+' '+path.replace(/[0-9a-f]{32}/g,'<account>')+': '+r.status+' '+(data?.errors?.map(e=>e.message).join('; ')||''))
 return data.result
}

try{
 if(!token)throw new Error('no token')
 let account=process.env.CLOUDFLARE_ACCOUNT_ID
 if(!account){
  const list=await cf('GET','/accounts')
  if(list?.length!==1)throw new Error('accounts: '+(list?.length||0)+', set CLOUDFLARE_ACCOUNT_ID')
  account=list[0].id
 }
 const sub=(await cf('GET','/accounts/'+account+'/workers/subdomain')).subdomain
 if(!/^[a-z0-9-]{1,63}$/.test(sub||''))throw new Error('workers.dev subdomain')
 const host=NAME+'.'+sub+'.workers.dev'
 const widgets=await cf('GET','/accounts/'+account+'/challenges/widgets?per_page=50')
 const found=(widgets||[]).find(w=>w.name===NAME)
 if(!found){
  const made=await cf('POST','/accounts/'+account+'/challenges/widgets',{name:NAME,domains:[host],mode:'managed'})
  process.stdout.write(JSON.stringify({sitekey:made.sitekey,secret:made.secret}))
 }else{
  if(!(found.domains||[]).includes(host))
   await cf('PUT','/accounts/'+account+'/challenges/widgets/'+found.sitekey,{name:NAME,domains:[...(found.domains||[]),host],mode:found.mode||'managed'})
  const out={sitekey:found.sitekey}
  if(process.argv.includes('--new-secret'))out.secret=(await cf('POST','/accounts/'+account+'/challenges/widgets/'+found.sitekey+'/rotate_secret',{invalidate_immediately:true})).secret
  process.stdout.write(JSON.stringify(out))
 }
}catch(e){
 console.error('Turnstile: '+e.message)
 process.exit(2)
}
