#!/usr/bin/env bash
# Package the release chart after its feature schema has been generated.
set -euo pipefail

chart="$(cd "$(dirname "$0")" && pwd)"
version="${1:?supply the release version}"
destination="${2:?supply the output directory}"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
cp -R "$chart" "$stage/openwork-ee"

# Released charts take updates from 0.18.76, the first release whose chart
# carries the runner's Differently settings. The source chart keeps its
# development floor, so a checkout can still change its own installation.
stack="$stage/openwork-ee/stack.yaml"
source_floor='  from: ">=0.2.0"'
release_floor='  from: ">=0.18.76"'
if [ "$(grep -cxF -- "$source_floor" "$stack")" != 1 ]; then
  printf 'stack.yaml must contain exactly one line: %s\n' "$source_floor" >&2
  exit 1
fi
awk -v from="$source_floor" -v to="$release_floor" '$0 == from { $0 = to } { print }' "$stack" > "$stack.new"
mv "$stack.new" "$stack"

# Differently refuses a chart whose update.keys are not Ed25519 public keys,
# and trusts the update feed only when one of them signed it.
key_line='^    - ed25519:[A-Za-z0-9+/]{43}=$'
if ! grep -qE "$key_line" "$stack" || grep -E '^    - ed25519:' "$stack" | grep -qvE "$key_line"; then
  printf 'stack.yaml update.keys must list the ed25519: lines differently feed keygen prints\n' >&2
  exit 1
fi

helm package "$stage/openwork-ee" --version "$version" --app-version "$version" --destination "$destination"
