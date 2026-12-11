#!/usr/bin/env bash
# One entry point for "is this repo healthy". Local runs and CI call the same
# script, so a red CI is always reproducible by one command on a laptop.
set -euo pipefail

root="$(cd -P "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

smoke=0
for arg in "$@"; do
  [ "$arg" = "--smoke" ] && smoke=1
done

say() { printf '%s\n' "$*"; }

say "1/2 typecheck"
npm run typecheck

say "2/2 tests"
npm test

if [ "$smoke" -eq 1 ]; then
  say "3/3 install smoke"
  bash scripts/smoke-install.sh
else
  say "跳过安装冒烟（--smoke 才会跑）"
fi
