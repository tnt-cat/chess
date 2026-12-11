#!/usr/bin/env bash
# Publishes dist/site to Cloudflare (CI, step "Deploy to Cloudflare"; docs/DEPLOY.md).
# Needs CLOUDFLARE_API_TOKEN. If the token may use D1, the database "chess-cloud" is found or made,
# its tables are brought up to date and the Worker gets it; the secret PEPPER is made once, at random,
# and never leaves Cloudflare. Without D1 rights the site still goes out, accounts answer «не настроено».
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
  "${W[@]}" d1 migrations apply "$DB" --remote
  "${W[@]}" deploy
  if ! "${W[@]}" secret list --format json 2>/dev/null | grep -q '"PEPPER"'; then
    openssl rand -hex 32 | "${W[@]}" secret put PEPPER
  fi
else
  echo "::warning::Токену Cloudflare не доступна база D1: сайт выложен, аккаунты выключены (нужно право «D1 — Edit», docs/DEPLOY.md)"
  "${W[@]}" deploy
fi
