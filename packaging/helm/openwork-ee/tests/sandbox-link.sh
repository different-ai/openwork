#!/usr/bin/env bash
set -euo pipefail

chart_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
rendered="$tmp_dir/rendered.yaml"

render() {
  helm template openwork-ee "$chart_dir" --skip-tests "$@" > "$rendered"
}

absent() {
  if grep -F -q -- "$1" "$2"; then
    printf 'Unexpected %s in %s\n' "$1" "$2" >&2
    return 1
  fi
}

fails_with() {
  local message="$1"
  shift
  if render "$@" 2> "$tmp_dir/error.txt"; then
    printf 'Expected render to fail with %s\n' "$message" >&2
    return 1
  fi
  grep -F -q -- "$message" "$tmp_dir/error.txt"
}

render
absent DEN_SANDBOX_LINK_ "$rendered"
render --set-string config.sandboxLink.apiKeySecret=openwork-sandbox-link
absent DEN_SANDBOX_LINK_ "$rendered"
absent openwork-sandbox-link "$rendered"

connection=(
  --set-string config.sandboxLink.url=https://differently.example
  --set-string config.sandboxLink.projectId=prj_example
  --set-string config.sandboxLink.template=workbot-desktop
)

fails_with 'config.sandboxLink.apiKeySecret is required when config.sandboxLink.url is set' "${connection[@]}"
fails_with 'config.sandboxLink.apiKeySecret must not be the shared Den Secret' "${connection[@]}" \
  --set secret.create=false --set-string secret.existingSecret=core-secrets \
  --set-string config.sandboxLink.apiKeySecret=core-secrets
fails_with 'Use config.sandboxLink.apiKeySecret' --set-string denApi.env.DEN_SANDBOX_LINK_API_KEY=do-not-disclose
absent do-not-disclose "$tmp_dir/error.txt"

render "${connection[@]}" --set-string config.sandboxLink.apiKeySecret=openwork-sandbox-link
grep -F -q 'value: "native"' "$rendered"
grep -F -q 'key: "DEN_SANDBOX_LINK_API_KEY"' "$rendered"
absent DEN_SANDBOX_LINK_CONTRACT_COMMIT "$rendered"

render "${connection[@]}" \
  --set secret.create=false --set-string secret.existingSecret=core-secrets \
  --set gateway.enabled=true --set-string config.public.gatewayPublicBaseUrl=https://gateway.example.com \
  --set-string config.internal.gatewayProxyBaseUrl=http://openwork-ee-inference:8791 \
  --set headlessRunner.enabled=true --set headlessRunner.persistence.enabled=true \
  --set-string headlessRunner.model.protocol=anthropic \
  --set-string headlessRunner.model.alias=gwm_00000000000000000000000000_11111111111111111111111111_22222222222222222222222222 \
  --set-string headlessRunner.secret.existingSecret=runner-runtime \
  --set workbot.enabled=true --set-string workbot.publicUrl=https://workbot.example.com \
  --set-string workbot.secret.existingSecret=workbot-runtime \
  --set-string config.sandboxLink.portMode=gateway \
  --set-string config.sandboxLink.contractCommit=0123456789abcdef0123456789abcdef01234567 \
  --set-string config.sandboxLink.apiKeySecret=openwork-sandbox-link \
  --set-string config.sandboxLink.apiKeyKey=project-key

awk '
  /^---$/ { in_den_api = 0; in_link = 0 }
  /^# Source: openwork-ee\/templates\/den-api.yaml$/ { in_den_api = 1 }
  /^            - name:/ { in_link = in_den_api && /- name: DEN_SANDBOX_LINK_/ }
  in_link && /^            / { print }
' "$rendered" > "$tmp_dir/link.yaml"
cat > "$tmp_dir/expected.yaml" <<'YAML'
            - name: DEN_SANDBOX_LINK_URL
              value: "https://differently.example"
            - name: DEN_SANDBOX_LINK_PROJECT_ID
              value: "prj_example"
            - name: DEN_SANDBOX_LINK_TEMPLATE
              value: "workbot-desktop"
            - name: DEN_SANDBOX_LINK_PORT_MODE
              value: "gateway"
            - name: DEN_SANDBOX_LINK_CONTRACT_COMMIT
              value: "0123456789abcdef0123456789abcdef01234567"
            - name: DEN_SANDBOX_LINK_API_KEY
              valueFrom:
                secretKeyRef:
                  name: "openwork-sandbox-link"
                  key: "project-key"
                  optional: false
YAML
diff -u "$tmp_dir/expected.yaml" "$tmp_dir/link.yaml"
[[ "$(grep -F -c DEN_SANDBOX_LINK_ "$rendered")" == 6 ]]
[[ "$(grep -F -c openwork-sandbox-link "$rendered")" == 1 ]]

printf 'Sandbox link chart checks passed\n'
