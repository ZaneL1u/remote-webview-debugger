#!/bin/sh
# Console e2e against the mock gateway, as in CI (.github/workflows/ci.yml).
set -eu
cd console
npm run build >/dev/null
node mock/server.mjs >/dev/null 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT INT TERM
i=0
until curl -fs http://127.0.0.1:4180/ >/dev/null; do
  i=$((i + 1))
  [ "$i" -ge 30 ] && { echo "mock gateway did not start" >&2; exit 1; }
  sleep 1
done
npm run test:e2e
