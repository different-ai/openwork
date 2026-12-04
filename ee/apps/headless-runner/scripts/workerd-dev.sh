#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
bundle=.cell-host/bundle
mkdir -p "$bundle"
printf '%s\n' '{"HEADLESS_FILES":"off"}' > "$bundle/defaults.json"
tsx scripts/celld-bundle.ts "$bundle" "$bundle/defaults.json"
if [ -f .dev.vars ]; then
  cp .dev.vars "$bundle/.dev.vars"
else
  : > "$bundle/.dev.vars"
  for file in .env .env.local; do
    if [ -f "$file" ]; then cat "$file" >> "$bundle/.dev.vars"; printf '\n' >> "$bundle/.dev.vars"; fi
  done
fi
exec cell-host dev "$bundle" --data-dir .cell-host/dev "$@"
