#!/usr/bin/env bash
# Ship the gateway stack to a docker host over ssh and (re)start it.
#   deploy/platform/deploy.sh <ssh-host> <linux-arch: arm64|amd64> [remote-dir]
# Builds everything first (make platform). The remote .env is created on the
# first deploy (random admin password, printed once) and never overwritten;
# missing newer settings (metrics token) are appended. The SQLite database is
# copied to data/rwd.db.bak-<time> before each restart (schema migrations).
set -euo pipefail
host=${1:?usage: deploy.sh <ssh-host> <arm64|amd64> [remote-dir]}
arch=${2:?usage: deploy.sh <ssh-host> <arm64|amd64> [remote-dir]}
dir=${3:-rwd-platform}
root=$(cd "$(dirname "$0")/../.." && pwd)

gmake -C "$root" platform GOOS=linux GOARCH="$arch"

export COPYFILE_DISABLE=1
ssh "$host" "mkdir -p '$dir/demo' '$dir/data' && find '$dir/demo' -mindepth 1 -delete"  # keep the dir: it is bind-mounted
tar -C "$root/deploy/platform" -cf - Dockerfile compose.yml Caddyfile | ssh "$host" "tar -C '$dir' -xf -"
tar -C "$root/examples" -cf - platform-demo | ssh "$host" "tar -C '$dir/demo' -xf -"
scp -q "$root/gateway/bin/rwd-linux-$arch" "$host:$dir/rwd"
ssh "$host" "cd '$dir' && chmod 755 rwd && if [ ! -f .env ]; then umask 077; pw=\$(openssl rand -base64 12 | tr -d '/+='); printf 'RWD_ADMIN_PASSWORD=%s\nBIND=127.0.0.1\nPORT=18788\n' \"\$pw\" > .env; echo \"console admin password: \$pw\"; fi && if ! grep -q '^RWD_METRICS_TOKEN=' .env; then printf 'RWD_METRICS_TOKEN=%s\n' \$(openssl rand -hex 16) >> .env; fi && if [ -f data/rwd.db ]; then docker compose stop gateway >/dev/null 2>&1 || true; sudo cp -p data/rwd.db data/rwd.db.bak-\$(date +%Y%m%d%H%M%S); fi && sudo chown -R 10001 data && docker compose up -d --build && docker compose ps"
