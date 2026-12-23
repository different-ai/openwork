#!/bin/sh
set -eu
repo=$(CDPATH= cd -- "$(dirname -- "$0")/../../../.." && pwd)
app="$HOME/Library/Application Support/OpenWork Local Cloud"
if [ -x "$HOME/.nvm/versions/node/v24.24.0/bin/node" ]; then
  PATH="$HOME/.nvm/versions/node/v24.24.0/bin:$PATH"
  export PATH
fi
export NODE_PATH="${CLOUD_CHAT_SDK_DIR:-$app/sdk/node_modules}"
export WORKERD_BIN="${WORKERD_BIN:-$NODE_PATH/@cloudflare/workerd-darwin-arm64/bin/workerd}"
if [ ! -x "$WORKERD_BIN" ] || [ ! -d "$NODE_PATH/@opencode/sdk" ]; then
  echo 'Install the isolated SDK described in docs/features/cloud-chats/README.md first.' >&2
  exit 1
fi
export OPENWORK_CHAT_MODEL_URL="${OPENWORK_CHAT_MODEL_URL:-http://127.0.0.1:11434/v1}"
export OPENWORK_CHAT_MODEL_ID="${OPENWORK_CHAT_MODEL_ID:-qwen3:4b}"
cd "$repo/apps/server"
exec node --conditions=development --import tsx ../../ee/apps/headless-runner/cloud-chats/local.mjs --root "${CLOUD_CHAT_ROOT:-$app/Chat Lab}" "$@"
