# Sourced by the host integration checks. All state and credentials belong to this run.
set -euo pipefail
umask 077
project=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
host="$project/node_modules/.bin/cell-host"
work=$(mktemp -d "${TMPDIR:-/tmp}/openwork-artifact-test.XXXXXX")
pid=''
peer_pid=''
stop() {
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
    pid=''
  fi
}
cleanup() {
  stop
  pid=$peer_pid
  stop
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
random_token() { node -p 'require("node:crypto").randomBytes(32).toString("hex")'; }
free_port() { node -e 'const s = require("node:net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close() })'; }
wait_healthy() {
  for ((attempt = 0; attempt < 200; attempt++)); do
    kill -0 "$pid" || return 1
    if curl -fs --max-time 1 "$1/health" > /dev/null; then return 0; fi
    sleep 0.2
  done
  echo "Worker did not become healthy at $1" >&2
  return 1
}
unset ARTIFACT_STORAGE_TOKEN_FILE CELL_TRANSFER_TOKEN
export ARTIFACT_STORAGE_TOKEN
ARTIFACT_STORAGE_TOKEN=$(random_token)
port=$(free_port)
export ARTIFACT_STORAGE_URL="http://127.0.0.1:$port"
