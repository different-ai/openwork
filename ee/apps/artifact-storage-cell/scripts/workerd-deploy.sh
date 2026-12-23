#!/usr/bin/env bash
# Nodes serve a published version only after they restart. Roll them one at a time.
set -euo pipefail
umask 077
project=$(cd "$(dirname "$0")/.." && pwd)
: "${CELL_HOST_BUCKET:?set CELL_HOST_BUCKET to the artifact fleet bucket or prefix}"
work=$(mktemp -d "${TMPDIR:-/tmp}/openwork-artifact-deploy.XXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
node "$project/scripts/workerd-bundle.mjs" "$work"
"$project/node_modules/.bin/cell-host" deploy "$work" --bucket "$CELL_HOST_BUCKET" --json "$@" | node --input-type=module -e '
import { readFileSync } from "node:fs"
const { version, revision } = JSON.parse(readFileSync(0, "utf8"))
if (version === null && revision === null) console.log("dry run: config compiled; no version exists yet")
else if (/^[a-f0-9]{64}$/.test(version) && Number.isSafeInteger(revision)) console.log(`version ${version}\nrevision ${revision}`)
else throw new Error("cell-host did not report a version and revision")'
