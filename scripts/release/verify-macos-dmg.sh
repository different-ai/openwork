#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob

dist=${1:?Usage: verify-macos-dmg.sh <dist-directory>}
dmgs=("$dist"/*.dmg)
if [[ ${#dmgs[@]} -ne 1 ]]; then
  echo "Expected exactly one macOS DMG in $dist, found ${#dmgs[@]}" >&2
  exit 1
fi
xcrun stapler validate "${dmgs[0]}"
