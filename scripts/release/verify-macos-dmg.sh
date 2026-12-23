#!/usr/bin/env bash
set -euo pipefail
shopt -s nullglob

dist=${1:?Usage: verify-macos-dmg.sh <dist-directory> [channel]}
channel=${2:-latest}
dmgs=("$dist"/*.dmg)
if [[ ${#dmgs[@]} -ne 1 ]]; then
  echo "Expected exactly one macOS DMG in $dist, found ${#dmgs[@]}" >&2
  exit 1
fi
xcrun stapler validate "${dmgs[0]}"
spctl -a -t open --context context:primary-signature "${dmgs[0]}"
node "$(dirname "$0")/verify-macos-dmg-manifest.mjs" "$dist/$channel-mac.yml" "${dmgs[0]}"
