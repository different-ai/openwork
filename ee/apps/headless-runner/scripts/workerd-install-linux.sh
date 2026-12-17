#!/usr/bin/env bash
set -euo pipefail
dest=${1:?pass an installation directory}
mkdir -p "$dest"
tmp=$(mktemp -d "$dest/.install.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
curl --proto '=https' --fail --silent --show-error --location --retry 3 \
  https://github.com/cloudflare/workerd/releases/download/v1.20261205.1/workerd-linux-64.gz -o "$tmp/workerd.gz"
(cd "$tmp" && echo '4110a861ef9cf1b5757349fb329ec6537266a64b70c83aa717836ac44e6072a1  workerd.gz' | sha256sum -c - && gunzip workerd.gz)
chmod 755 "$tmp/workerd"
mv "$tmp/workerd" "$dest/workerd"
