#!/usr/bin/env bash
# Builds everything the site needs: the WebAssembly core for the browser,
# the server and the UCI engine. Run from anywhere.
set -euo pipefail
cd "$(dirname "$0")/.."

if ! rustup target list --installed 2>/dev/null | grep -qx wasm32-unknown-unknown; then
  echo "Installing the WebAssembly target for Rust (one time)..."
  rustup target add wasm32-unknown-unknown
fi

cargo build --release --locked -p chess-wasm --target wasm32-unknown-unknown
install -m 644 target/wasm32-unknown-unknown/release/chess_wasm.wasm web/core/chess_core.wasm
cargo build --release --locked -p chess-server -p chess-engine
echo "Built: web/core/chess_core.wasm, target/release/chess-server, target/release/chess-engine"
