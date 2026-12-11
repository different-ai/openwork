#!/usr/bin/env bash
set -euo pipefail

chart_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
rendered="$tmp_dir/configmap.yaml"
key=DEN_SCIM_RATE_LIMIT_MAX
value=config.auth.scimRateLimitMax

render() {
  helm template scim-limit-test "$chart_dir" --skip-tests --show-only templates/configmap.yaml "$@" > "$rendered"
}

omits_limit() {
  render "$@"
  if grep -qF "$key:" "$rendered"; then
    printf 'Expected %s to be omitted\n' "$key" >&2
    return 1
  fi
}

rejects_value() {
  if render "$@" 2> "$tmp_dir/error.txt"; then
    printf 'Expected Helm to reject %s\n' "$*" >&2
    return 1
  fi
  grep -qF '/config/auth/scimRateLimitMax' "$tmp_dir/error.txt"
}

omits_limit
omits_limit --set-string "$value="
omits_limit --set "$value=null"
cat > "$tmp_dir/null.yaml" <<'YAML'
config:
  auth:
    scimRateLimitMax: ~
YAML
omits_limit -f "$tmp_dir/null.yaml"

render --set "$value=60"
grep -qF "$key: \"60\"" "$rendered"
render --set-string "$value=6000"
grep -qF "$key: \"6000\"" "$rendered"

rejects_value --set "$value=0"
rejects_value --set "$value=6001"
rejects_value --set-string "$value=59"
rejects_value --set-string "$value=6001"
rejects_value --set-string "$value=1200.5"

printf 'SCIM rate limit chart checks passed\n'
