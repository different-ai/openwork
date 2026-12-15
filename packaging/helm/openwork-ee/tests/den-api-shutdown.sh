#!/usr/bin/env bash
set -euo pipefail

chart_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

render() {
  helm template openwork-ee "$chart_dir" --show-only templates/den-api.yaml "$@"
}

assert_drain_ms() {
  local rendered="$1"
  local expected="$2"
  local values
  values="$(awk '/- name: DEN_SHUTDOWN_DRAIN_MS$/ { getline; print $2 }' <<< "$rendered")"
  if [[ "$values" != "\"$expected\"" ]]; then
    printf 'Expected one drain budget of %s, found: %s\n' "$expected" "$values" >&2
    return 1
  fi
}

default_rendered="$(render)"
grep -Fq 'terminationGracePeriodSeconds: 270' <<< "$default_rendered"
grep -Fq 'command: ["/bin/sh", "-c", "sleep 10"]' <<< "$default_rendered"
assert_drain_ms "$default_rendered" 240000

adjusted_rendered="$(render --set denApi.terminationGracePeriodSeconds=140 --set denApi.preStopSleepSeconds=5)"
grep -Fq 'terminationGracePeriodSeconds: 140' <<< "$adjusted_rendered"
grep -Fq 'command: ["/bin/sh", "-c", "sleep 5"]' <<< "$adjusted_rendered"
assert_drain_ms "$adjusted_rendered" 115000

explicit_rendered="$(render --set denApi.terminationGracePeriodSeconds=140 --set denApi.preStopSleepSeconds=0 --set-string denApi.env.DEN_SHUTDOWN_DRAIN_MS=99000)"
if grep -Fq 'preStop:' <<< "$explicit_rendered"; then
  printf 'Expected preStop to be omitted when its duration is zero\n' >&2
  exit 1
fi
assert_drain_ms "$explicit_rendered" 99000

low_rendered="$(render --set denApi.terminationGracePeriodSeconds=25)"
assert_drain_ms "$low_rendered" 1000

printf 'den-api-shutdown chart checks passed\n'
