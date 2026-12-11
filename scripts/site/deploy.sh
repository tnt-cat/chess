#!/usr/bin/env bash
# Publishes dist/site to Cloudflare (CI, step "Deploy to Cloudflare"; docs/DEPLOY.md).
# Needs CLOUDFLARE_API_TOKEN. If the token may use D1, the database "chess-cloud" is found or made,
# its tables are brought up to date and the Worker gets it; the secret PEPPER is made once, at random,
# and never leaves Cloudflare. Without D1 rights the site still goes out, accounts answer «не настроено».
# With the right «Turnstile — Edit» the «я не робот» check of registration is set up (scripts/site/turnstile.mjs):
# its site key goes into the Worker's settings, its secret only into the Worker's secrets.
set -euo pipefail
cd "$(dirname "$0")/../../dist/site"
W=(npx --yes wrangler@4.172.1)
DB=chess-cloud

find_db(){ "${W[@]}" d1 list --json 2>/dev/null | node -e '
 let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{try{const d=JSON.parse(t).find(x=>x.name===process.argv[1]);process.stdout.write(d?.uuid||"")}catch{}})' "$DB"; }

id=$(find_db || true)
if [ -z "$id" ] && "${W[@]}" d1 create "$DB" >/dev/null 2>&1; then id=$(find_db || true); fi

if [ -n "$id" ]; then
  node -e '
   const fs=require("fs"),text=fs.readFileSync("wrangler.jsonc","utf8").replace(/^\s*\/\/.*$/mg,"")
   const c=JSON.parse(text)
   c.d1_databases=[{binding:"DB",database_name:process.argv[1],database_id:process.argv[2],migrations_dir:"migrations"}]
   fs.writeFileSync("wrangler.jsonc",JSON.stringify(c,null,2)+"\n")' "$DB" "$id"
  secrets=$("${W[@]}" secret list --format json 2>/dev/null || true)
  # «Я не робот»: a new secret is made only when the Worker has none.
  new_secret=--new-secret
  if grep -q '"TURNSTILE_SECRET"' <<<"$secrets"; then new_secret=; fi
  captcha_secret=
  if captcha=$(node ../../scripts/site/turnstile.mjs $new_secret); then
    sitekey=$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).sitekey||"")' "$captcha")
    captcha_secret=$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).secret||"")' "$captcha")
    [ -n "$captcha_secret" ] && echo "::add-mask::$captcha_secret"
    node -e '
     const fs=require("fs"),c=JSON.parse(fs.readFileSync("wrangler.jsonc","utf8"))
     if(/^[0-9A-Za-z_-]{10,100}$/.test(process.argv[1]))c.vars={...c.vars,TURNSTILE_SITEKEY:process.argv[1]}
     fs.writeFileSync("wrangler.jsonc",JSON.stringify(c,null,2)+"\n")' "$sitekey"
  else
    echo "::warning::Проверка «я не робот» не настроена: токену Cloudflare нужно право «Turnstile — Edit» (docs/DEPLOY.md). Регистрации ограничены лимитом в сутки."
  fi
  "${W[@]}" d1 migrations apply "$DB" --remote
  "${W[@]}" deploy
  if ! grep -q '"PEPPER"' <<<"$secrets"; then
    openssl rand -hex 32 | "${W[@]}" secret put PEPPER
  fi
  if [ -n "$captcha_secret" ]; then
    printf '%s' "$captcha_secret" | "${W[@]}" secret put TURNSTILE_SECRET
  fi
else
  echo "::warning::Токену Cloudflare не доступна база D1: сайт выложен, аккаунты выключены (нужно право «D1 — Edit», docs/DEPLOY.md)"
  "${W[@]}" deploy
fi
