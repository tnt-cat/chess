#!/usr/bin/env bash
# Builds and starts the site at http://127.0.0.1:3210 (Ctrl+C to stop).
# Game review needs Stockfish installed (for example: sudo apt-get install stockfish).
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/build.sh
exec target/release/chess-server
