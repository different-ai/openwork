#!/bin/sh
# Builds the presence lab from the helper's sources and runs it. See main.swift.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
sources="$here/../../native/Sources/ComputerUse"
out="${TMPDIR:-/tmp}/openwork-presence-lab"
if ! swiftc -O -module-name ComputerUse -o "$out" $(find "$sources" -name '*.swift' ! -name main.swift) "$here/main.swift" 2> "$out.log"; then
  cat "$out.log"
  exit 1
fi
exec "$out" "$@"
