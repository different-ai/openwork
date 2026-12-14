#!/usr/bin/env bash
# Render-only Ingress tests. Requires Helm 3, no cluster or credentials.
set -euo pipefail
chart_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
rendered="$tmp_dir/rendered.yaml"
ingresses="$tmp_dir/ingresses.yaml"
errors="$tmp_dir/errors.txt"
passed=0
failed=0
legacy=(--set inference.enabled=true)
opt_in=(--set inference.ingress.enabled=true)

render() {
  helm template openwork-ee "$chart_dir" --skip-tests "$@" > "$rendered" 2> "$errors"
}

extract_ingresses() {
  awk '/^---$/ { if (ingress) printf "%s", doc
    doc = ""
    ingress = 0
  }
  { doc = doc $0 "\n" }
  /^kind: Ingress$/ { ingress = 1 }
  END { if (ingress) printf "%s", doc }' "$rendered" > "$ingresses"
}

contains() {
  grep -Fxq -- "$1" "$ingresses"
}

reject() {
  local expected="$1"
  shift
  if render "$@"
  then
    return 1
  fi
  grep -Fq -- "$expected" "$errors"
}

check() {
  local name="$1"
  shift
  # Run each case in a subprocess with errexit enabled outside a conditional.
  set +e
  ( set -e
    "$@"
  )
  local status=$?
  set -e
  if [[ "$status" == 0 ]]
  then
    passed=$((passed + 1))
    printf 'PASS %s\n' "$name"
  else
    failed=$((failed + 1))
    printf 'FAIL %s (exit %s)\n' "$name" "$status" >&2
    cat "$errors" >&2
  fi
}

default_off() {
  render "${legacy[@]}" --set ingress.enabled=true
  extract_ingresses
  [[ "$(grep -c '^kind: Ingress$' "$ingresses")" == 1 ]]
  contains '  name: openwork-ee'
  [[ "$(grep -c '^  name: openwork-ee-inference$' "$rendered")" == 2 ]]
}

derived_host() {
  render "${legacy[@]}" "${opt_in[@]}" \
    --set config.public.gatewayPublicBaseUrl=https://Gateway.Example.com:8443/ \
    --set inference.ingress.className=example-controller \
    --set-string 'inference.ingress.annotations.example\.com/body-size=32m' \
    --set 'inference.ingress.tls[0].hosts[0]=gateway.example.com' \
    --set 'inference.ingress.tls[0].secretName=gateway-tls'
  extract_ingresses
  [[ "$(grep -c '^kind: Ingress$' "$ingresses")" == 1 ]]
  contains 'apiVersion: networking.k8s.io/v1'
  contains '  name: openwork-ee-inference'
  contains '    app.kubernetes.io/component: inference'
  contains '    example.com/body-size: 32m'
  contains '  ingressClassName: "example-controller"'
  contains '  tls:'
  contains '      - gateway.example.com'
  contains '      secretName: gateway-tls'
  contains '    - host: "gateway.example.com"'
  contains '          - path: "/"'
  contains '            pathType: "Prefix"'
  diff -u <(cat <<'EOF'
            backend:
              service:
                name: openwork-ee-inference
                port:
                  name: http
EOF
  ) <(grep -A4 '^            backend:$' "$ingresses")
}

explicit_host() {
  render "${legacy[@]}" "${opt_in[@]}" \
    --set config.public.gatewayPublicBaseUrl=https://gateway.example.com \
    --set inference.ingress.host=models.example.com \
    --set inference.ingress.path=/api/v1 --set inference.ingress.pathType=Exact
  extract_ingresses
  contains '    - host: "models.example.com"'
  contains '          - path: "/api/v1"'
  contains '            pathType: "Exact"'
  [[ -z "$(grep -F 'gateway.example.com' "$ingresses")" ]]
  [[ -z "$(grep -E '^  (annotations|tls|ingressClassName):' "$ingresses")" ]]
  render "${legacy[@]}" "${opt_in[@]}" --set inference.ingress.host=models.example.com
  extract_ingresses
  contains '    - host: "models.example.com"'
}

canonical_gateway() {
  render "${opt_in[@]}" --set gateway.enabled=true \
    --set config.internal.gatewayProxyBaseUrl=http://openwork-ee-inference:8791 \
    --set config.public.gatewayPublicBaseUrl=https://gateway.example.com \
    --set secret.create=false --set secret.existingSecret=gateway-test
  extract_ingresses
  contains '    - host: "gateway.example.com"'
}

standard_profile() {
  render -f "$chart_dir/examples/values.standard.yaml" "${opt_in[@]}" \
    --set config.public.gatewayPublicBaseUrl=https://gateway.example.com
  extract_ingresses
  contains '    - host: "gateway.example.com"'
  contains '                name: openwork-ee-inference'
}

check default-off default_off
check derived-host-and-ingress-fields derived_host
check explicit-host-and-path explicit_host
check canonical-gateway canonical_gateway
check standard-profile standard_profile
check disabled-service reject 'requires the inference Service' "${opt_in[@]}" \
  --set inference.enabled=false --set inference.ingress.host=gateway.example.com
check canonical-disable-wins reject 'requires the inference Service' "${legacy[@]}" "${opt_in[@]}" \
  --set gateway.enabled=false --set inference.ingress.host=gateway.example.com
check missing-host-and-url reject 'requires inference.ingress.host or a valid DNS hostname in config.public.gatewayPublicBaseUrl' \
  "${legacy[@]}" "${opt_in[@]}"
check unusable-url reject 'requires inference.ingress.host or a valid DNS hostname in config.public.gatewayPublicBaseUrl' \
  "${legacy[@]}" "${opt_in[@]}" --set config.public.gatewayPublicBaseUrl=https://192.0.2.1
check malformed-url reject 'requires inference.ingress.host or a valid DNS hostname in config.public.gatewayPublicBaseUrl' \
  "${legacy[@]}" "${opt_in[@]}" --set config.public.gatewayPublicBaseUrl=https:///gateway.example.com
for host in https://gateway.example.com gateway.example.com/foo 'gateway .example.com' gateway.example.com:443
do
  check "invalid-host-$host" reject 'inference.ingress.host must be a valid DNS hostname' \
    "${legacy[@]}" "${opt_in[@]}" --set-string "inference.ingress.host=$host"
done
check invalid-tls-shape reject 'inference.ingress.tls' "${legacy[@]}" "${opt_in[@]}" \
  --set inference.ingress.host=gateway.example.com --set-json 'inference.ingress.tls={"secretName":"gateway-tls"}'

printf 'Inference Ingress render matrix: %s passed, %s failed, 0 skipped\n' "$passed" "$failed"
[[ "$failed" == 0 ]]
