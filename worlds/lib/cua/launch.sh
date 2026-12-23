#!/usr/bin/env bash
set -euo pipefail
cd /workspace
export DISPLAY=:99 HOME=/home/world XDG_RUNTIME_DIR=/run/world
if [[ -f /run/world/mysql-local ]]; then
  export OPENWORK_EVAL_MYSQL_URL="mysql://root:$(cat /run/world/mysql-local)@127.0.0.1:3306"
fi
export NEXT_TELEMETRY_DISABLED=1 CI=true npm_config_verify_deps_before_run=false PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false
export OPENWORK_WORLD_SNAPSHOT_DIR=/run/world/receipts
export CHROME_BIN=/usr/local/bin/chromium
umask 077
if [[ ${2:-} == --seeded-den ]]; then
  setsid node worlds/cua-full.mjs "$1" "${@:3}" >/run/world/launch.log 2>&1 </dev/null &
  pid=$!
  for _ in {1..900}; do
    if [[ -f /run/world/receipts/$1.json ]]; then exit 0; fi
    if ! kill -0 "$pid" 2>/dev/null; then
      grep -E '^(Error:|TypeError:|SyntaxError:)' /run/world/launch.log | cut -c1-160 | tail -2 >&2
      exit 1
    fi
    sleep 1
  done
  echo 'Seeded Den did not become ready' >&2
  exit 1
fi
node evals/bin/world.mjs up "$1" --place local --detach --plain --timeout 900000 "${@:2}" >/run/world/launch.log 2>&1 || {
  grep -E '^(Error:|Script world|Timed out|World |Use --|Unknown |Unsupported |Cannot |Could not |Failed |Invalid )' /run/world/launch.log | tail -8 >&2
  exit 1
}
