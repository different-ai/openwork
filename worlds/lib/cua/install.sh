#!/usr/bin/env bash
# Run as the unprivileged world user inside the disposable Linux guest.
set -euo pipefail
cd /workspace
export CI=true npm_config_verify_deps_before_run=false PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false
export NEXT_TELEMETRY_DISABLED=1
filters=(--filter @openwork/world... --filter @openwork/app... --filter openwork-server... --filter @openwork/desktop... --filter @openwork-ee/den-api... --filter @openwork-ee/den-web... --filter @openwork-ee/gateway... --filter @openwork-ee/headless-runner... --filter @openwork-ee/workbot...)
pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile "${filters[@]}" --reporter=append-only
pnpm --dir evals install --frozen-lockfile --ignore-scripts --ignore-pnpmfile --reporter=append-only
pnpm --config.ignore-pnpmfile=true rebuild esbuild better-sqlite3 sharp node-pty electron @sentry/cli @whiskeysockets/baileys protobufjs
pnpm --filter @openwork-ee/den-api run build:workspace-dependencies
pnpm --filter @openwork/computer-use build
pnpm --filter openwork-server build
pnpm --filter @openwork/desktop rebuild:electron-native
if [[ $1 == preview-workbot ]]; then pnpm --filter @openwork-ee/workbot build; fi
df -h /
