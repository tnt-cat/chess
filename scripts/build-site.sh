#!/usr/bin/env bash
# Builds the site for static hosting (Cloudflare) into dist/site:
#   dist/site/wrangler.jsonc   Cloudflare settings
#   dist/site/worker.mjs       accounts and the owner's lab (cloud/), only for /api/*
#   dist/site/migrations/      tables of the database D1
#   dist/site/public/          the interface (web/), both WebAssembly modules, _headers
# Without our server the browser runs the engine, review and Evolution Core itself
# (web/core/backend.js → web/core/lab-worker.js → chess_lab.wasm).
set -euo pipefail
cd "$(dirname "$0")/.."

if ! rustup target list --installed 2>/dev/null | grep -qx wasm32-unknown-unknown; then
  rustup target add wasm32-unknown-unknown
fi
cargo build --release --locked -p chess-wasm --target wasm32-unknown-unknown
install -m 644 target/wasm32-unknown-unknown/release/chess_wasm.wasm web/core/chess_core.wasm
cargo build --release --locked -p chess-wasm --features lab --target wasm32-unknown-unknown --target-dir target/lab
install -m 644 target/lab/wasm32-unknown-unknown/release/chess_wasm.wasm web/core/chess_lab.wasm

rm -rf dist/site
mkdir -p dist/site/public
# Only the site's own kinds of files; nothing hidden.
(cd web && find . -type f ! -name '.*' \( -name '*.html' -o -name '*.js' -o -name '*.css' -o -name '*.json' \
  -o -name '*.wasm' -o -name '*.svg' -o -name '*.png' -o -name '*.webp' -o -name '*.ico' -o -name '*.woff2' \
  -o -name '*.mp3' -o -name '*.ogg' -o -name '*.webmanifest' \) -print0 | xargs -0 -I{} install -D -m 644 {} ../dist/site/public/{})
# The static copy knows there is no server (no probe of /api/ready, no 404 in the console).
sed -i 's/^ const STATIC_SITE=false$/ const STATIC_SITE=true/' dist/site/public/core/backend.js
grep -qx ' const STATIC_SITE=true' dist/site/public/core/backend.js || { echo "backend.js: STATIC_SITE not set" >&2; exit 1; }
install -m 644 scripts/site/_headers dist/site/public/_headers
install -m 644 scripts/site/wrangler.jsonc dist/site/wrangler.jsonc
install -m 644 cloud/worker.mjs dist/site/worker.mjs
install -D -m 644 -t dist/site/migrations cloud/migrations/*.sql
echo "Site: dist/site ($(find dist/site/public -type f | wc -l) files, $(du -sh dist/site/public | cut -f1))"
