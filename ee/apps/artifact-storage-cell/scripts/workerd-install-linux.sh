#!/usr/bin/env bash
# Render and the chat publisher use this entry point. Share the runner's
# verified release, including the SQLite WAL capture fix (workerd#8275).
set -euo pipefail
exec bash "$(dirname "$0")/../../headless-runner/scripts/workerd-install-linux.sh" "$@"
