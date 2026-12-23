#!/usr/bin/env bash
# Render-only Ingress tests. No cluster or credentials.
# --set-json requires Helm >= 3.10.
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

disabled_with_fields() {
  render "${legacy[@]}" --set ingress.enabled=true --set ingress.web.host=gateway.example.com \
    --set inference.ingress.enabled=false --set inference.ingress.host=gateway.example.com \
    --set ingress.className=shared --set inference.ingress.className=shared \
    --set inference.ingress.path=/ --set inference.ingress.pathType=Prefix \
    --set-string 'inference.ingress.annotations.example\.com/body-size=32m' \
    --set 'inference.ingress.tls[0].hosts[0]=gateway.example.com' \
    --set 'inference.ingress.tls[0].secretName=gateway-tls'
  extract_ingresses
  [[ "$(grep -c '^kind: Ingress$' "$ingresses")" == 1 ]]
  contains '  name: openwork-ee'
  ! contains '  name: openwork-ee-inference'
}

uppercase_host() {
  render "${legacy[@]}" "${opt_in[@]}" --set-string 'inference.ingress.host= GW.Example.ORG '
  extract_ingresses
  contains '    - host: "gw.example.org"'
}

den_ingress() {
  render "${legacy[@]}" "${opt_in[@]}" --set inference.ingress.host=gateway.example.com \
    --set ingress.enabled=true --set ingress.web.host=web.example.com --set ingress.api.host=api.example.com
  extract_ingresses
  [[ "$(grep -c '^kind: Ingress$' "$ingresses")" == 2 ]]
  contains '    - host: "gateway.example.com"'
  contains '    - host: "web.example.com"'
  contains '    - host: "api.example.com"'
}

collision() {
  local target="$1"
  shift
  local shared=("${opt_in[@]}" --set inference.ingress.host=Gateway.Example.com "$@")
  reject "inference.ingress duplicates the $target Ingress" "${shared[@]}"
  render "${shared[@]}" --set inference.ingress.className=separate
  extract_ingresses
  [[ "$(grep -c '^kind: Ingress$' "$ingresses")" == 2 ]]
  contains '  ingressClassName: "separate"'
  render "${shared[@]}" --set inference.ingress.path=/api/v1
  extract_ingresses
  [[ "$(grep -c '^kind: Ingress$' "$ingresses")" == 2 ]]
  contains '          - path: "/api/v1"'
}

collision_workbot() {
  collision Workbot -f "$chart_dir/examples/values.standard.yaml" \
    --set config.public.gatewayPublicBaseUrl=https://models.example.com \
    --set headlessRunner.enabled=true --set headlessRunner.persistence.enabled=true \
    --set headlessRunner.secret.existingSecret=runner-test \
    --set headlessRunner.model.protocol=openai \
    --set headlessRunner.model.alias=gwm_00000000000000000000000000_00000000000000000000000001_00000000000000000000000002 \
    --set workbot.enabled=true --set workbot.secret.existingSecret=workbot-test \
    --set workbot.publicUrl=https://gateway.example.com/ --set workbot.ingress.enabled=true \
    --set workbot.ingress.tlsSecretName=workbot-tls
}

check default-off default_off
check disabled-with-fields disabled_with_fields
check derived-host-and-ingress-fields derived_host
check explicit-host-and-path explicit_host
check canonical-gateway canonical_gateway
check standard-profile standard_profile
check minimal-profile reject 'requires the inference Service' "${opt_in[@]}" \
  -f "$chart_dir/examples/values.minimal.yaml" --set inference.ingress.host=gateway.example.com
check distinct-den-ingress-hosts den_ingress
check den-web-collision collision 'Den Web' "${legacy[@]}" \
  --set ingress.enabled=true --set ingress.web.host=gateway.example.com
check den-api-collision collision 'Den API' "${legacy[@]}" \
  --set ingress.enabled=true --set ingress.api.host=gateway.example.com \
  --set ingress.className=shared --set inference.ingress.className=shared
check workbot-collision collision_workbot
check explicit-uppercase-host uppercase_host
check disabled-service reject 'requires the inference Service' "${opt_in[@]}" \
  --set inference.enabled=false --set inference.ingress.host=gateway.example.com
check canonical-disable-wins reject 'requires the inference Service' "${legacy[@]}" "${opt_in[@]}" \
  --set gateway.enabled=false --set inference.ingress.host=gateway.example.com
check missing-host-and-url reject 'requires inference.ingress.host or a valid DNS hostname in config.public.gatewayPublicBaseUrl' \
  "${legacy[@]}" "${opt_in[@]}"
check unusable-url reject 'requires inference.ingress.host or a valid DNS hostname in config.public.gatewayPublicBaseUrl' \
  "${legacy[@]}" "${opt_in[@]}" --set config.public.gatewayPublicBaseUrl=https://192.0.2.1
for url in https:///gateway.example.com https://gateway.example.com:0 https://gateway.example.com:99999 \
  https://gateway.example.com:port https://gateway.example.com/path 'https://gateway.example.com?query=1' \
  'https://gateway.example.com/#fragment'
do
  check "invalid-url-$url" reject 'requires inference.ingress.host or a valid DNS hostname in config.public.gatewayPublicBaseUrl' \
    "${legacy[@]}" "${opt_in[@]}" --set-string "config.public.gatewayPublicBaseUrl=$url"
done
oversized_label="$(printf '%064d' 0)"
for host in https://gateway.example.com gateway.example.com/foo 'gateway .example.com' gateway.example.com:443 \
  gateway_proxy.example.com gateway..example.com "$oversized_label.example.com"
do
  check "invalid-host-$host" reject 'inference.ingress.host must be a valid DNS hostname' \
    "${legacy[@]}" "${opt_in[@]}" --set-string "inference.ingress.host=$host"
done
check invalid-tls-shape reject 'inference.ingress.tls' "${legacy[@]}" "${opt_in[@]}" \
  --set inference.ingress.host=gateway.example.com --set-json 'inference.ingress.tls={"secretName":"gateway-tls"}'

printf 'Inference Ingress render matrix: %s passed, %s failed, 0 skipped\n' "$passed" "$failed"
[[ "$failed" == 0 ]]
