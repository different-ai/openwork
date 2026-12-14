#!/usr/bin/env bash
# Install the cluster-capable release used by both Render and the publisher.
set -euo pipefail
dest=${1:?pass an installation directory}
mkdir -p "$dest"
tmp=$(mktemp -d "$dest/.install.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
curl --proto '=https' --fail --silent --show-error --location --retry 3 \
  https://github.com/cloudflare/workerd/releases/download/v1.20261202.1/workerd-linux-64.gz -o "$tmp/workerd.gz"
(cd "$tmp" && echo 'a018d27096bb20770b3bef24dfd4d9e6d8cca3859390423b7353e4946af5c3e5  workerd.gz' | sha256sum -c - && gunzip workerd.gz)
chmod 755 "$tmp/workerd"
mv "$tmp/workerd" "$dest/workerd"
