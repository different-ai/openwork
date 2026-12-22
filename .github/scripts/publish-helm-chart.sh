#!/usr/bin/env bash
# Push a packaged chart and finish only once the registry serves that archive.
#
#   publish-helm-chart.sh openwork-ee-1.2.3.tgz oci://ghcr.io/different-ai/charts
#
# GHCR can accept a chart and then answer "not found" when helm tags it, which
# left v0.18.82 without a chart until the job was rerun by hand.
set -euo pipefail

archive="${1:?supply the chart archive}"
registry="${2:?supply the oci:// registry path}"
attempts=5
delay="${CHART_PUSH_RETRY_SECONDS:-10}"

chart="$(helm show chart "$archive")"
name="$(awk '/^name:/ { print $2 }' <<< "$chart" | tr -d '"')"
version="$(awk '/^version:/ { print $2 }' <<< "$chart" | tr -d '"')"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

served() {
  rm -rf "$work/pulled"
  mkdir "$work/pulled"
  helm pull "$registry/$name" --version "$version" --destination "$work/pulled" &&
    cmp "$work/pulled/$name-$version.tgz" "$archive"
}

for ((attempt = 1; attempt <= attempts; attempt++)); do
  helm push "$archive" "$registry" || echo "::warning::Push $attempt of $attempts for $name $version failed."
  if served; then
    echo "$registry/$name serves $version."
    exit 0
  fi
  if ((attempt < attempts)); then sleep "$((delay * attempt))"; fi
done

echo "::error::$registry/$name does not serve $version after $attempts pushes." >&2
exit 1
