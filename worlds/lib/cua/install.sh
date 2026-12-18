#!/usr/bin/env bash
# Run as the unprivileged world user inside the disposable Linux guest.
set -euo pipefail
cd /workspace
export CI=true npm_config_verify_deps_before_run=false PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false
export NEXT_TELEMETRY_DISABLED=1
filters=(--filter @openwork/world... --filter @openwork/app... --filter openwork-server... --filter @openwork/desktop... --filter @openwork-ee/den-api... --filter @openwork-ee/den-web... --filter @openwork-ee/gateway... --filter @openwork-ee/headless-runner... --filter @openwork-ee/workbot...)
if [[ ${2:-} == --chat-parity ]]; then filters+=(--filter @openwork/world-freestyle...); fi
pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile "${filters[@]}" --reporter=append-only
pnpm --dir evals install --frozen-lockfile --ignore-scripts --ignore-pnpmfile --reporter=append-only
pnpm --config.ignore-pnpmfile=true rebuild esbuild better-sqlite3 sharp node-pty electron @sentry/cli @whiskeysockets/baileys protobufjs
pnpm --filter @openwork-ee/den-api run build:workspace-dependencies
pnpm --filter @openwork/computer-use build
pnpm --filter openwork-server build
pnpm --filter @openwork/desktop rebuild:electron-native
if [[ $1 == preview-workbot ]]; then pnpm --filter @openwork-ee/workbot build; fi
if [[ ${2:-} == --chat-parity ]]; then
  test -f worlds/lib/cua/chat-parity.mjs
  sdk=/home/world/parity-sdk
  npm install --prefix "$sdk" --no-audit --no-fund --ignore-scripts --no-package-lock --workspaces=false --save-exact \
    @opencode/sdk@2.4.3 @opencode/plugin@2.4.3 @cloudflare/workerd-linux-arm64@1.20261205.1
  "$sdk/node_modules/@cloudflare/workerd-linux-arm64/bin/workerd" --version
  NODE_OPTIONS=--max-old-space-size=6144 node worlds/lib/cua/build-chat-web.mjs
fi
df -h /
