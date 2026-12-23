#!/usr/bin/env bash
set -euo pipefail
chart="$(cd "$(dirname "$0")/.." && pwd)"
standard=(-f "$chart/examples/values.standard.yaml")
minimal=(-f "$chart/examples/values.minimal.yaml")
render() { helm template rehearsal "$chart" "$@"; }
reject() {
  local expected="$1" result
  shift
  if result=$(render "$@" 2>&1); then echo "Unexpectedly accepted: $expected" >&2; exit 1; fi
  [[ "$result" == *"$expected"* ]] || { echo "Missing error: $expected" >&2; exit 1; }
}
report() {
  helm install rehearsal "$chart" --dry-run=client -o json "$@" | node -e '
    const { info } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const prefix = "OPENWORK_PROFILE_JSON=";
    const line = info.notes.split("\n").find(l => l.startsWith(prefix));
    const report = JSON.parse(line.slice(prefix.length));
    if (report.scope !== "chart_configuration" || report.runtimeVerified !== false || Object.keys(report.capabilities).length !== 5 || line.includes("example.org")) process.exit(1);
    console.log(JSON.stringify(report.capabilities));'
}
base=$(render)
[[ "$base" != *'name: rehearsal-openwork-ee-inference'* ]]
for profile in standard minimal; do
  file="$chart/examples/values.$profile.yaml"
  manifest=$(render -f "$file")
  [[ "$manifest" == "$(render --is-upgrade -f "$file")" ]]
  [[ "$manifest" != *'kind: Secret'* && "$manifest" != *'component: headless-runner'* && "$manifest" != *'component: workbot'* ]]
  [[ "$manifest" == *'DEN_AUTOMATIONS_ENABLED: "true"'* && "$manifest" == *'DEN_AUTOMATIONS_RUNTIME_ENABLED: "true"'* ]]
  summary=$(report -f "$file")
  [[ "$summary" == *'"cloudAutomations":"runner_missing"'* && "$summary" == *'"desktopAutomations":"configured"'* ]]
  if [[ $profile == standard ]]; then
    [[ "$manifest" == *'component: inference'* && "$manifest" == *'http://rehearsal-openwork-ee-inference:8791'* ]]
    [[ "$summary" == *'"aiGateway":"configured"'* ]]
  else
    [[ "$manifest" != *'component: inference'* && "$summary" == *'"aiGateway":"not_installed"'* ]]
  fi
done
custom=$(render "${standard[@]}" --set fullnameOverride=custom --set gateway.service.port=8765)
[[ "$custom" == *'http://custom-inference:8765'* ]]
shutdown=$(report "${minimal[@]}" --set-string config.public.automationsRuntimeEnabled=false)
[[ "$shutdown" == *'"desktopAutomations":"runtime_off"'* && "$shutdown" == *'"cloudAutomations":"runtime_off"'* ]]
reject 'installationProfile must be' --set installationProfile=standrad
reject 'gateway.enabled conflicts' "${minimal[@]}" --set gateway.enabled=true
reject 'gateway.enabled conflicts' "${standard[@]}" --set gateway.enabled=false
reject 'legacy inference.enabled' "${standard[@]}" --set inference.enabled=true
reject 'gatewayPublicBaseUrl' "${standard[@]}" --set-string config.public.gatewayPublicBaseUrl=
reject 'separate Gateway' "${standard[@]}" --set config.public.gatewayPublicBaseUrl=https://work.example.org
reject 'separate Gateway' "${standard[@]}" --set config.public.gatewayPublicBaseUrl=https://API.work.example.org:443
reject 'secret.existingSecret' "${minimal[@]}" --set secret.existingSecret=
reject 'ownerEmails' "${standard[@]}" --set config.tenancy.ownerEmails=
reject 'custom proxy' "${standard[@]}" --set config.internal.gatewayProxyBaseUrl=http://other:8791
reject 'denApi.env' "${standard[@]}" --set-string denApi.env.DEN_AUTOMATIONS_ENABLED=false
reject 'must be true or false' "${minimal[@]}" --set-string config.public.automationsEnabled=maybe
echo 'Installation profiles passed'
