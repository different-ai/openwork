#!/usr/bin/env bash
source "$(dirname "$0")/host-test-fixture.sh"
node "$project/scripts/workerd-bundle.mjs" "$work/bundle"
export OPENWORK_ARTIFACT_STORAGE_CELLD_URL=$ARTIFACT_STORAGE_URL OPENWORK_ARTIFACT_STORAGE_CELLD_TOKEN=$ARTIFACT_STORAGE_TOKEN
start() {
  "$host" dev "$work/bundle" --port "$port" &
  pid=$!
  wait_healthy "$ARTIFACT_STORAGE_URL"
}
cd "$project/../den-api"
start
node --conditions=development --import tsx --test test/mcp-app-storage-backends.test.ts test/mcp-app-storage-service.test.ts test/mcp-app-storage-drive.test.ts
node "$project/scripts/write-contract.mjs"
node --conditions=development --import tsx "$project/scripts/restart-probe.mjs" workerd write
node "$project/scripts/celld-smoke.mjs" write
stop
start
node --conditions=development --import tsx "$project/scripts/restart-probe.mjs" workerd read
node "$project/scripts/celld-smoke.mjs" read
