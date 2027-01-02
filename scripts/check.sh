#!/usr/bin/env bash
# Local CI gate for Linux and macOS: runs the same checks as .github/workflows
# (check.ps1 is the version for Windows). bash scripts/check.sh [--fast]
set -euo pipefail
cd "$(dirname "$0")/.."

fast=0
[ "${1:-}" = "--fast" ] && fast=1

step() {
  local name="$1"
  shift
  printf '==> %s\n' "$name"
  "$@" || {
    printf 'FAILED: %s\n' "$name" >&2
    exit 1
  }
}

step 'format:check' npm run format:check
step 'lint' npm run lint
step 'typecheck' npm run typecheck
step 'test' npm test

if [ "$fast" -eq 0 ]; then
  step 'homey app validate' npx homey app validate --level publish
fi

echo 'All checks passed.'
