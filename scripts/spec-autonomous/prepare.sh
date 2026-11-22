#!/bin/sh
# Spec Autonomous checkout hook (worker_prepare / verification_prepare): give a
# fresh worktree its own node_modules for the packages `make check` builds.
# Idempotent; npm's shared cache keeps it offline-first.
set -eu
for dir in sdk console mcp; do
  (cd "$dir" && npm ci --prefer-offline --no-audit --no-fund --loglevel=error)
done
