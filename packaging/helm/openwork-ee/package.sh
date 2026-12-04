#!/usr/bin/env bash
# Package the release chart after its feature schema has been generated.
set -euo pipefail

chart="$(cd "$(dirname "$0")" && pwd)"
version="${1:?supply the release version}"
destination="${2:?supply the output directory}"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
cp -R "$chart" "$stage/openwork-ee"

# A same-version change can enable companions after Den has its model and
# organization. Cross-version migrations need their own compatibility evidence.
# Differently accepts SemVer precedence here (without optional build metadata).
ruby -ryaml -e '
  path, version = ARGV
  stack = YAML.safe_load(File.read(path))
  stack.fetch("update")["from"] = ">=" + version.split("+", 2).first
  File.write(path, YAML.dump(stack))
' "$stage/openwork-ee/stack.yaml" "$version"

helm package "$stage/openwork-ee" --version "$version" --app-version "$version" --destination "$destination"
