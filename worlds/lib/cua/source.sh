#!/usr/bin/env bash
# Stream exactly one revision, with its real commit id but no history, remotes or credentials.
set -euo pipefail
sha=${1:?missing commit}
[[ $sha =~ ^[0-9a-f]{40}$ ]]
{
  echo "$sha"
  git rev-list --objects --no-object-names "$sha^{tree}"
} | git pack-objects --stdout --compression=1 --threads=2
