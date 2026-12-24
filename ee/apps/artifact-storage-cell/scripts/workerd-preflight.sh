#!/usr/bin/env bash
# Publish only to a new disposable prefix. Remove that prefix after the check.
source "$(dirname "$0")/host-test-fixture.sh"
: "${CELL_HOST_BUCKET:?set CELL_HOST_BUCKET to a throwaway bucket prefix}"
bucket="${CELL_HOST_BUCKET%/}/preflight-$(node -p 'require("node:crypto").randomUUID()')"
unset WORKERD_CLUSTER_KEY_FILE
export WORKERD_CLUSTER_KEY
WORKERD_CLUSTER_KEY=$(random_token)
node "$project/scripts/workerd-bundle.mjs" "$work/bundle"
echo "Preflight prefix: $bucket"
"$host" deploy "$work/bundle" --bucket "$bucket"
peer="127.0.0.1:$(free_port)"
start() {
  "$host" node --service openwork-artifact-storage --bucket "$bucket" --listen "127.0.0.1:$port" --cluster-addr "$peer" --data-dir "$1" &
  pid=$!
  "$host" ready --cluster-addr "$peer" --url "$ARTIFACT_STORAGE_URL" --timeout-ms 30000
}
start "$work/first-node"
node "$project/scripts/celld-smoke.mjs" write
stop
start "$work/fresh-node"
node "$project/scripts/celld-smoke.mjs" read
echo 'PASS: a fresh workerd node read the acknowledged rows back from the bucket'
