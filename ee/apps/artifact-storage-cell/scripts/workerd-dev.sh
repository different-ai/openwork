#!/usr/bin/env bash
set -euo pipefail
umask 077
project=$(cd "$(dirname "$0")/.." && pwd)
work="$project/.workerd"
mkdir -p "$work"
export ARTIFACT_STORAGE_TOKEN_FILE="$work/storage-token"
if [[ ! -f "$ARTIFACT_STORAGE_TOKEN_FILE" ]]; then
  (set -C; node -p 'require("node:crypto").randomBytes(32).toString("hex")' > "$ARTIFACT_STORAGE_TOKEN_FILE")
fi
node "$project/scripts/workerd-bundle.mjs" "$work/bundle"
echo "Den's local storage token is in $ARTIFACT_STORAGE_TOKEN_FILE"
exec "$project/node_modules/.bin/cell-host" dev "$work/bundle" "$@"
