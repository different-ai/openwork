#!/usr/bin/env bash
# Publish the OpenWork EE chart's signed update feed, which Differently reads to
# update installations within the version range they allow (update.feed and
# update.keys in packaging/helm/openwork-ee/stack.yaml; Differently's
# docs/stacks/updates.md).
#
# The published feed is the only copy of the release list. Each run downloads
# it from the GitHub release update.feed names, checks its signature against
# update.keys, changes it, signs it with the private key in OPENWORK_FEED_KEY,
# checks the result and uploads it back.
#
#   ee-update-feed.sh check-key      say whether OPENWORK_FEED_KEY is set (step output signing)
#   ee-update-feed.sh install        install the pinned differently CLI
#   ee-update-feed.sh add CHART.tgz  list a pushed chart on the stable channel
#   ee-update-feed.sh resign         sign the same list again before it expires
set -euo pipefail

# The Differently release the feed jobs run. `differently feed` arrived in
# v0.1.0-rc.6 (different-ai/differently#335); rc.7 also runs stacks without Kubernetes.
DIFFERENTLY_VERSION="v0.1.0-rc.7"
# sha256 of differently_${DIFFERENTLY_VERSION}_linux_amd64.tar.gz, from that release's checksums.txt.
DIFFERENTLY_SHA256="979f830e303acda6edcb73579a735536992586916adb09f44337b54dc3c90a1b"
CHART="oci://ghcr.io/different-ai/charts/openwork-ee"
# Installations stop trusting a feed when it expires; the weekly re-sign keeps
# three weeks of margin.
EXPIRES="30d"

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
stack="${STACK_YAML:-$root/packaging/helm/openwork-ee/stack.yaml}"
differently="${DIFFERENTLY:-differently}"

fail() {
  printf '::error::%s\n' "$*" >&2
  exit 1
}

sha256() {
  if command -v sha256sum > /dev/null 2>&1; then
    sha256sum "$1" | cut -d ' ' -f 1
  else
    shasum -a 256 "$1" | cut -d ' ' -f 1
  fi
}

install_cli() {
  [ "$(uname -s)/$(uname -m)" = "Linux/x86_64" ] || fail "the pinned differently archive is for Linux x86_64"
  local name="differently_${DIFFERENTLY_VERSION}_linux_amd64"
  local dir="${RUNNER_TEMP:?}/differently"
  mkdir -p "$dir"
  curl -fsSL --proto '=https' -o "$dir/$name.tar.gz" \
    "https://github.com/different-ai/differently/releases/download/$DIFFERENTLY_VERSION/$name.tar.gz"
  local got
  got="$(sha256 "$dir/$name.tar.gz")"
  [ "$got" = "$DIFFERENTLY_SHA256" ] || fail "$name.tar.gz has sha256 $got, not the pinned $DIFFERENTLY_SHA256"
  tar -xzf "$dir/$name.tar.gz" -C "$dir"
  [ -x "$dir/$name/differently" ] || fail "$name.tar.gz holds no differently binary"
  echo "$dir/$name" >> "${GITHUB_PATH:?}"
  "$dir/$name/differently" --version
}

# update.feed and update.keys, from the top-level update block of stack.yaml.
read_stack() {
  feed_url="$(awk '/^update:/ { u = 1; next } /^[^ #]/ { u = 0 } u && /^  feed: / { print $2 }' "$stack")"
  key_args=()
  local key
  while IFS= read -r key; do
    [[ "$key" =~ ^ed25519:[A-Za-z0-9+/]{43}=$ ]] || fail "update.keys in $stack: '$key' is not the ed25519: line differently feed keygen prints"
    key_args+=(--key "$key")
  done < <(awk '/^update:/ { u = 1; next } /^[^ #]/ { u = 0 }
    u && /^  keys:/ { k = 1; next } u && /^  [^ ]/ { k = 0 }
    u && k && /^    - / { print $2 }' "$stack")
  [ "${#key_args[@]}" -gt 0 ] || fail "$stack lists no update.keys"
  local release='^https://github\.com/([^/]+/[^/]+)/releases/download/([^/]+)/([^/]+)$'
  [[ "$feed_url" =~ $release ]] || fail "update.feed in $stack is not a GitHub release asset: '$feed_url'"
  repo="${BASH_REMATCH[1]}"
  tag="${BASH_REMATCH[2]}"
  asset="${BASH_REMATCH[3]}"
}

# Prints missing (no release), empty (a release without the feed) or published.
release_state() {
  local listed
  if ! listed="$(gh api "repos/$repo/releases/tags/$tag" --jq "[.assets[].name] | index(\"$asset\") != null" 2> "$work/gh.err")"; then
    if grep -q 'HTTP 404' "$work/gh.err"; then
      echo missing
      return
    fi
    cat "$work/gh.err" >&2
    fail "could not read the release $tag of $repo"
  fi
  if [ "$listed" = true ]; then echo published; else echo empty; fi
}

# Download the published feed, check it was signed by a key stack.yaml trusts,
# and write its list to $work/feed.json.
read_published() {
  gh release download "$tag" --repo "$repo" --pattern "$asset" --output "$work/published.json"
  # A feed that expired still carries a good signature, and signing it again is
  # how it becomes current; verify checks the signature before the expiry.
  if ! "$differently" feed verify "$work/published.json" "${key_args[@]}" > "$work/verify.out" 2>&1; then
    if grep -q 'the feed expired at' "$work/verify.out"; then
      printf '::warning::%s\n' "$(cat "$work/verify.out")"
    else
      cat "$work/verify.out" >&2
      fail "the published feed $feed_url is not signed by a key in update.keys"
    fi
  fi
  jq -r '.payload | @base64d' "$work/published.json" > "$work/feed.json"
  local chart
  chart="$(jq -r .chart "$work/feed.json")"
  [ "$chart" = "$CHART" ] || fail "the published feed lists $chart, not $CHART"
}

sign() {
  [ -n "${OPENWORK_FEED_KEY:-}" ] || fail "OPENWORK_FEED_KEY is empty: the update-feed environment holds the private key"
  "$differently" feed sign "$work/feed.json" --key env:OPENWORK_FEED_KEY --expires "$EXPIRES" --out "$work/$asset"
  "$differently" feed verify "$work/$asset" "${key_args[@]}" ||
    fail "OPENWORK_FEED_KEY is not the private key of any key in update.keys; nothing was published"
}

signed_list() {
  jq '.payload | @base64d | fromjson' "$work/$asset"
}

publish() {
  if [ "$1" = missing ]; then
    gh release create "$tag" "$work/$asset" --repo "$repo" --prerelease --latest=false \
      --title "OpenWork EE update feed" \
      --notes "The signed update feed Differently reads to update OpenWork EE installations. .github/scripts/ee-update-feed.sh replaces $asset on every chart release and every week."
  else
    gh release upload "$tag" "$work/$asset" --repo "$repo" --clobber
  fi
  # Read it back from the address installations use.
  local attempt
  for attempt in 1 2 3 4 5 6; do
    if curl -fsSL --proto '=https' -o "$work/served.json" "$feed_url" && cmp -s "$work/served.json" "$work/$asset"; then
      "$differently" feed verify "$work/served.json" "${key_args[@]}"
      return
    fi
    [ "$attempt" = 6 ] || sleep 10
  done
  fail "$feed_url does not serve the feed just uploaded"
}

add() {
  local tgz="$1"
  [ -f "$tgz" ] || fail "no chart archive at $tgz"
  local state previous=0
  state="$(release_state)"
  if [ "$state" = published ]; then
    read_published
    previous="$(jq .sequence "$work/feed.json")"
  else
    echo "No feed is published at $feed_url yet; starting it with this release."
  fi
  "$differently" feed add "$work/feed.json" "$tgz" --chart "$CHART" --channel stable
  sign
  local version digest
  version="$(tar -xzOf "$tgz" openwork-ee/Chart.yaml | awk '/^version:/ { print $2 }' | tr -d '"')"
  digest="sha256:$(sha256 "$tgz")"
  signed_list | jq -e --arg v "$version" --arg d "$digest" --argjson previous "$previous" \
    '.sequence > $previous and any(.releases[]; .version == $v and .digest == $d and .yanked != true)' > /dev/null ||
    fail "the signed feed does not list $version with $digest above sequence $previous"
  publish "$state"
  echo "Published feed number $(signed_list | jq .sequence) with $version ($digest) at $feed_url"
}

resign() {
  local state
  state="$(release_state)"
  if [ "$state" != published ]; then
    echo "No feed is published at $feed_url yet; the first chart release publishes it."
    return
  fi
  read_published
  sign
  signed_list | jq -e --slurpfile old "$work/feed.json" \
    '.sequence == $old[0].sequence and .releases == $old[0].releases' > /dev/null ||
    fail "signing again changed the feed's sequence or releases"
  publish "$state"
  echo "Signed feed number $(jq .sequence "$work/feed.json") again at $feed_url"
}

command="${1:-}"
case "$command" in
  check-key)
    # Until the update-feed environment holds the key, the feed jobs change
    # nothing and pass, so chart releases and the weekly run stay green.
    if [ -n "${OPENWORK_FEED_KEY:-}" ]; then
      echo "signing=true" >> "${GITHUB_OUTPUT:-/dev/null}"
    else
      echo "::notice::OPENWORK_FEED_KEY is not set in the update-feed environment, so the update feed was left as it is. Add the secret to publish the feed."
      echo "signing=false" >> "${GITHUB_OUTPUT:-/dev/null}"
    fi
    ;;
  install)
    install_cli
    ;;
  add | resign)
    read_stack
    work="$(mktemp -d)"
    trap 'rm -rf "$work"' EXIT
    if [ "$command" = add ]; then add "${2:?supply the chart archive}"; else resign; fi
    ;;
  *)
    fail "usage: ee-update-feed.sh check-key | install | add CHART.tgz | resign"
    ;;
esac
