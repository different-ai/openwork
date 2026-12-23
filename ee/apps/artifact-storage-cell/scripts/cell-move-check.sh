#!/usr/bin/env bash
source "$(dirname "$0")/host-test-fixture.sh"
: "${CELLD_BIN:?set CELLD_BIN to celld}" "${WORKERD_BIN:?set WORKERD_BIN to workerd}"
export CELL_TRANSFER_TOKEN CELLD_CLOUD=0 CELLD_ESBUILD="$project/node_modules/.bin/esbuild"
CELL_TRANSFER_TOKEN=$(random_token)
node "$project/scripts/workerd-bundle.mjs" "$work/bundle"
"$CELLD_BIN" dev "$work/bundle" --host 127.0.0.1 --port "$port" --no-watch > "$work/celld.log" 2>&1 &
pid=$!
wait_healthy "$ARTIFACT_STORAGE_URL"
peer_pid=$pid
pid=''
new_port=$(free_port)
"$host" dev "$work/bundle" --port "$new_port" --data-dir "$work/destination" &
pid=$!
new_url="http://127.0.0.1:$new_port"
wait_healthy "$new_url"
cd "$project/../den-api"
node --conditions=development --import tsx "$project/scripts/cell-move-check.mjs" "$work" "$ARTIFACT_STORAGE_URL" "$new_url"
