#!/usr/bin/env bash
# Render-only HTTPRoute tests. No cluster or credentials.
# --set-json requires Helm >= 3.10. The published-schema check also uses Node.
set -euo pipefail
chart_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
repo_dir="$(cd "$chart_dir/../../.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
rendered="$tmp_dir/rendered.yaml"
routes="$tmp_dir/routes.yaml"
errors="$tmp_dir/errors.txt"
passed=0
failed=0
master=(--set httpRoute.enabled=true)
parents=(--set-json 'httpRoute.parentRefs=[{"name":"public"}]')
web_host=(--set-json 'httpRoute.web.hostnames=["web.example.com"]')
api_host=(--set-json 'httpRoute.api.hostnames=["api.example.com"]')
api_on=(--set httpRoute.api.enabled=true)
web=("${master[@]}" "${parents[@]}" "${web_host[@]}")
both=("${web[@]}" "${api_on[@]}" "${api_host[@]}")
same_host=("${web[@]}" "${api_on[@]}" --set-json 'httpRoute.api.hostnames=["web.example.com"]')
rewrite='[{"type":"URLRewrite","urlRewrite":{"path":{"type":"ReplacePrefixMatch","replacePrefixMatch":"/new"}}}]'

render() {
  helm template openwork-ee "$chart_dir" --skip-tests "$@" > "$rendered" 2> "$errors"
  local status=$?
  if [[ "$status" != 0 ]]
  then
    return "$status"
  fi
  awk '/^---$/ {
    if (route) printf "%s", doc
    doc = ""
    route = 0
  }
  { doc = doc $0 "\n" }
  /^kind: HTTPRoute$/ { route = 1 }
  END { if (route) printf "%s", doc }' "$rendered" > "$routes"
}

count() {
  [[ "$(awk -v kind="$1" '$0 == "kind: " kind {n++} END {print n+0}' "$rendered")" == "$2" ]]
}

contains() {
  grep -Fxq -- "$1" "$routes"
}

reject() {
  local expected="$1"
  shift
  if render "$@"
  then
    return 1
  fi
  grep -Eq -- "$expected" "$errors"
  ! grep -Eq 'nil pointer|error calling (len|range|int|eq|ge|gt)|can.t (evaluate field|iterate over)' "$errors"
}

check() {
  local name="$1"
  shift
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

backend() {
  local service="$1" port="$2" rules="$3"
  diff -u <(for _ in $(seq "$rules")
  do
    cat <<EOF
    - backendRefs:
      - group: ""
        kind: Service
        name: $service
        port: $port
        weight: 1
EOF
  done) <(awk '
    /^    - backendRefs:$/ { backend = 1 }
    backend && /^    - backendRefs:$|^      (- |  )/ {
      print
      next
    }
    { backend = 0 }
  ' "$routes")
}

render_count() {
  local expected="$1"
  shift
  render "$@"
  count HTTPRoute "$expected"
}

ingress_only() {
  render --set ingress.enabled=true
  count HTTPRoute 0
  count Ingress 1
  grep -Fxq '    - host: "openwork.example.com"' "$rendered"
  grep -Fxq '    - host: "api.openwork.example.com"' "$rendered"
  grep -Fxq '                  name: http' "$rendered"
}

web_only() {
  render "${web[@]}"
  count HTTPRoute 1
  contains 'apiVersion: gateway.networking.k8s.io/v1'
  contains '  name: openwork-ee-den-web'
  contains '    app.kubernetes.io/component: den-web'
  contains '    - group: gateway.networking.k8s.io'
  contains '      kind: Gateway'
  contains '      name: public'
  contains '    - web.example.com'
  contains '          type: PathPrefix'
  contains '          value: /'
  backend openwork-ee-den-web 3005 1
  ! grep -Eq '^  annotations:|^      (filters|timeouts|namespace|sectionName):' "$routes"
}

api_only() {
  render "${master[@]}" "${parents[@]}" --set httpRoute.web.enabled=false "${api_on[@]}" \
    "${api_host[@]}" --set denApi.service.port=9099
  count HTTPRoute 1
  contains '  name: openwork-ee-den-api'
  contains '    app.kubernetes.io/component: den-api'
  contains '    - api.example.com'
  backend openwork-ee-den-api 9099 1
}

parent_replacement() {
  render "${web[@]}" --set-json 'httpRoute.web.parentRefs=[{"name":"private","namespace":"gateways","sectionName":"https","group":"gateway.networking.k8s.io","kind":"Gateway"}]'
  count HTTPRoute 1
  contains '      name: private'
  contains '      namespace: gateways'
  contains '      sectionName: https'
  ! contains '      name: public'
}

side_by_side() {
  render "${both[@]}" --set ingress.enabled=true
  count HTTPRoute 2
  count Ingress 1
}

compound_timeouts() {
  render "${web[@]}" --set-json 'httpRoute.web.timeouts={"request":"4m30s","backendRequest":"300s"}' --set-string httpRoute.web.timeouts.backendRequest=500ms
  contains '        request: 4m30s'
  contains '        backendRequest: 500ms'
  render "${web[@]}" --set-json 'httpRoute.web.timeouts={"request":"0s","backendRequest":"60s"}'
  contains '        request: 0s'
  contains '        backendRequest: 60s'
  render "${web[@]}" --set-json 'httpRoute.web.timeouts={"request":"0s"}'
  contains '        request: 0s'
}

extra_rules() {
  render "${web[@]}" --set-json 'httpRoute.web.filters=[{"type":"RequestHeaderModifier","requestHeaderModifier":{"set":[{"name":"X-Example","value":"web"}]}},{"type":"ResponseHeaderModifier","responseHeaderModifier":{"remove":["X-Example"]}}]' \
    --set-json 'httpRoute.web.extraRules=[{"matches":[{"path":{"type":"Exact","value":"/health"},"method":"GET","headers":[{"name":"X-Ready","value":"yes"}],"queryParams":[{"name":"check","value":"1"}]}],"timeouts":{"request":"5s"}}]'
  count HTTPRoute 1
  backend openwork-ee-den-web 3005 2
  diff -u <(printf '%s\n' '          value: /' '          value: /health') <(grep -E '^          value: /' "$routes")
  diff -u <(printf '%s\n' '        type: RequestHeaderModifier' '        type: ResponseHeaderModifier') <(grep -E '^        type: .*Modifier$' "$routes")
  contains '        request: 5s'
}

metadata() {
  render "${web[@]}" --set-json 'httpRoute.web.labels={"example.com/tier":"edge"}' \
    --set-json 'httpRoute.web.annotations={"example.com/owner":"platform","example.com/literal":"{{ .Release.Name }}"}'
  contains '    example.com/tier: edge'
  contains '    example.com/owner: platform'
  contains "    example.com/literal: '{{ .Release.Name }}'"
  contains '    app.kubernetes.io/instance: openwork-ee'
}

case_sensitive_queries() {
  render "${same_host[@]}" \
    --set-json 'httpRoute.web.matches=[{"queryParams":[{"name":"foo","value":"one"},{"name":"Foo","value":"two"}]}]' \
    --set-json 'httpRoute.api.matches=[{"queryParams":[{"name":"foo","value":"one"},{"name":"FOO","value":"two"}]}]'
  count HTTPRoute 2
  contains '        - name: foo'
  contains '        - name: Foo'
  contains '        - name: FOO'
}

legacy_values() {
  # Remove the chart default too, so coalescing cannot hide a missing key.
  cp -R "$chart_dir" "$tmp_dir/legacy"
  awk '/^httpRoute:/ {exit} {print}' "$chart_dir/values.yaml" > "$tmp_dir/legacy/values.yaml"
  chart_dir="$tmp_dir/legacy" render -f "$tmp_dir/legacy/values.yaml" --set ingress.enabled=true
  count HTTPRoute 0
  count Ingress 1
  chart_dir="$tmp_dir/legacy" render "${web[@]}"
  count HTTPRoute 1
  contains '          value: /'
  chart_dir="$tmp_dir/legacy" render "${web[@]}" --set httpRoute.web.enabled=null
  count HTTPRoute 1
}

published_schema() {
  cp -R "$chart_dir" "$tmp_dir/published"
  node "$repo_dir/scripts/features-sync.mjs" --chart "$tmp_dir/published" > "$tmp_dir/features.txt" 2> "$errors"
  node - "$chart_dir/values.schema.json" "$tmp_dir/published/values.schema.json" <<'NODE'
const assert = require('node:assert/strict')
const [repo, published] = process.argv.slice(2).map(require)
assert.deepEqual(repo.properties.httpRoute, published.properties.httpRoute)
assert.deepEqual(repo.definitions, published.definitions)
assert.deepEqual(Object.keys(repo.properties.httpRoute.properties), ['enabled', 'parentRefs', 'web', 'api'])
assert.equal(repo.definitions.httpRouteParents.maxItems, 32)
assert.equal(repo.definitions.httpRouteMatches.minItems, 1)
assert.equal(repo.definitions.httpRouteFilters.maxItems, 16)
assert.equal(repo.properties.httpRoute.properties.web.properties.extraRules.maxItems, 15)
assert.equal(repo.properties.httpRoute.properties.api.properties.timeouts.additionalProperties, false)
NODE
  chart_dir="$tmp_dir/published" render "${both[@]}"
  count HTTPRoute 2
  chart_dir="$tmp_dir/published" reject 'httpRoute[./]web[./]hostnames' "${master[@]}" "${parents[@]}"
}

check default-off render_count 0
check ingress-unchanged ingress_only
check web-with-shared-parents web_only
check api-only-with-custom-service-port api_only
check both-with-distinct-hosts render_count 2 "${both[@]}"
check route-parents-replace-shared parent_replacement
check ingress-and-httproute side_by_side
check master-with-no-routes reject 'httpRoute[./]api[./]enabled' "${master[@]}" --set httpRoute.web.enabled=false --set httpRoute.api.enabled=false
check missing-effective-parents reject 'httpRoute[./]web[./]parentRefs' "${master[@]}" "${web_host[@]}"
check empty-effective-parents reject 'httpRoute[./]web[./]parentRefs' "${master[@]}" "${web_host[@]}" --set-json 'httpRoute.parentRefs=[]'
check effective-api-parents-required reject 'httpRoute[./]api[./]parentRefs' "${master[@]}" --set httpRoute.web.enabled=false "${api_on[@]}" "${api_host[@]}"
check duplicate-parents reject 'httpRoute[./]parentRefs' "${web[@]}" --set-json 'httpRoute.parentRefs=[{"name":"public"},{"name":"public"}]'
check normalized-duplicate-parents reject 'httpRoute.web.parentRefs.*duplicates' "${web[@]}" --namespace tenants \
  --set-json 'httpRoute.parentRefs=[{"name":"public"},{"name":"public","namespace":"tenants","group":"gateway.networking.k8s.io","kind":"Gateway"}]'
check qualified-and-unqualified-parent reject 'httpRoute.web.parentRefs.*distinct explicit sectionName' "${web[@]}" \
  --set-json 'httpRoute.parentRefs=[{"name":"public","sectionName":"https"},{"name":"public"}]'
check distinct-listener-parents render_count 1 "${web[@]}" --set-json 'httpRoute.parentRefs=[{"name":"public","sectionName":"https"},{"name":"public","sectionName":"http"}]'
check excluded-parent-port reject 'httpRoute[./]parentRefs' "${web[@]}" --set-json 'httpRoute.parentRefs=[{"name":"public","port":443}]'
check invalid-parent-kind reject 'httpRoute[./]parentRefs' "${web[@]}" --set-json 'httpRoute.parentRefs=[{"name":"public","kind":"Service"}]'
check invalid-parent-namespace reject 'httpRoute[./]parentRefs' "${web[@]}" --set-json 'httpRoute.parentRefs=[{"name":"public","namespace":"not.a.label"}]'
for gateway in 'Bad Gateway' Public-GW -bad bad- bad..gw bad. "$(printf '%064d' 0).gateway"
do
  check "invalid-parent-name-$gateway" reject 'httpRoute[./]parentRefs' "${web[@]}" --set-json "httpRoute.parentRefs=[{\"name\":\"$gateway\"}]"
done
check valid-dotted-parent-name render_count 1 "${web[@]}" --set-json 'httpRoute.parentRefs=[{"name":"public.gateway"}]'
check no-octal-service-port reject 'httpRoute.web requires a decimal Service port without leading zeroes' "${web[@]}" --set-string denWeb.service.port=0100
check canonical-string-service-port render_count 1 "${web[@]}" --set-string denWeb.service.port=100
check missing-hostnames reject 'httpRoute[./]web[./]hostnames' "${master[@]}" "${parents[@]}" \
  --set config.public.webOrigin=https://web.example.com
check empty-hostnames reject 'httpRoute[./]web[./]hostnames' "${web[@]}" --set-json 'httpRoute.web.hostnames=[]'
for host in Web.example.com '*.example.com' 192.0.2.1 '[2001:db8::1]' web.example.com:443 https://web.example.com \
  web.example.com/path ' web.example.com' web.example.com. "$(printf '%064d' 0).example.com"
do
  check "invalid-host-$host" reject 'httpRoute[./]web[./]hostnames' "${web[@]}" --set-json "httpRoute.web.hostnames=[\"$host\"]"
done
check duplicate-hostnames reject 'httpRoute[./]web[./]hostnames' "${web[@]}" --set-json 'httpRoute.web.hostnames=["web.example.com","web.example.com"]'
long_label="$(printf '%063d' 0)"
long_host="$long_label.$long_label.$long_label.$(printf '%061d' 0)"
check hostname-253-chars-allowed render_count 1 "${web[@]}" --set-json "httpRoute.web.hostnames=[\"$long_host\"]"
check hostname-254-chars-rejected reject 'httpRoute[./]web[./]hostnames' "${web[@]}" --set-json "httpRoute.web.hostnames=[\"${long_host}0\"]"

check same-gateway-host-and-default-root reject 'share an identical match' "${same_host[@]}"
check trailing-slash-prefix-collision reject 'share an identical match' "${same_host[@]}" \
  --set httpRoute.web.matches[0].path.value=/api/ --set httpRoute.api.matches[0].path.value=/api
check extra-rule-collision reject 'share an identical match' "${same_host[@]}" --set 'httpRoute.api.matches[0].path.value=/api' \
  --set-json 'httpRoute.web.extraRules=[{"matches":[{"path":{"type":"PathPrefix","value":"/api"}}]}]'
check all-listeners-overlap-named-listener reject 'share an identical match' "${same_host[@]}" --namespace release-space \
  --set-json 'httpRoute.api.parentRefs=[{"name":"public","namespace":"release-space","sectionName":"https"}]'
check omitted-path-collision reject 'share an identical match' "${same_host[@]}" --set-json 'httpRoute.api.matches=[{}]'
check same-effective-headers-and-query reject 'share an identical match' "${same_host[@]}" \
  --set-json 'httpRoute.web.matches=[{"method":"GET","headers":[{"name":"X-A","value":"1"},{"name":"X-B","value":"2"}],"queryParams":[{"name":"p","value":"on"}]}]' \
  --set-json 'httpRoute.api.matches=[{"method":"GET","headers":[{"name":"x-b","value":"2"},{"name":"x-a","type":"Exact","value":"1"}],"queryParams":[{"name":"p","type":"Exact","value":"on"}]}]'
check same-host-distinct-prefixes render_count 2 "${same_host[@]}" --set 'httpRoute.api.matches[0].path.value=/api'
check match-headers-duplicate-name reject 'httpRoute.web.matches\[0\].headers\[1\].name duplicates' "${web[@]}" \
  --set-json 'httpRoute.web.matches=[{"headers":[{"name":"X-A","value":"one"},{"name":"X-A","value":"two"}]}]'
check match-headers-case-equivalent-name reject 'httpRoute.web.matches\[0\].headers\[1\].name duplicates' "${web[@]}" \
  --set-json 'httpRoute.web.matches=[{"headers":[{"name":"X-A","value":"one"},{"name":"x-a","value":"two"}]}]'
check match-headers-identical-schema-entries reject 'httpRoute[./]web[./]matches.*headers' "${web[@]}" \
  --set-json 'httpRoute.web.matches=[{"headers":[{"name":"X-A","value":"one"},{"name":"X-A","value":"one"}]}]'
check match-query-params-duplicate-name reject 'httpRoute.web.matches\[0\].queryParams\[1\].name duplicates' "${web[@]}" \
  --set-json 'httpRoute.web.matches=[{"queryParams":[{"name":"foo","value":"one"},{"name":"foo","value":"two"}]}]'
check match-query-params-distinct-by-case case_sensitive_queries
check same-host-distinct-methods render_count 2 "${same_host[@]}" \
  --set 'httpRoute.web.matches[0].method=GET' --set 'httpRoute.api.matches[0].method=POST'
check same-host-distinct-exact-paths render_count 2 "${same_host[@]}" \
  --set-json 'httpRoute.web.matches=[{"path":{"type":"Exact","value":"/api/"}}]' \
  --set-json 'httpRoute.api.matches=[{"path":{"type":"Exact","value":"/api"}}]'
check same-host-distinct-listeners render_count 2 "${same_host[@]}" \
  --set-json 'httpRoute.web.parentRefs=[{"name":"public","sectionName":"https-web"}]' \
  --set-json 'httpRoute.api.parentRefs=[{"name":"public","sectionName":"https-api"}]'
check same-host-distinct-gateways render_count 2 "${same_host[@]}" --set-json 'httpRoute.api.parentRefs=[{"name":"other"}]'
check same-host-distinct-namespaces render_count 2 "${same_host[@]}" --namespace release-space \
  --set-json 'httpRoute.api.parentRefs=[{"name":"public","namespace":"another-space"}]'

check valid-compound-and-zero-timeouts compound_timeouts
for duration in 30 -5s 1.5s 1d
do
  check "invalid-duration-$duration" reject 'httpRoute[./]web[./]timeouts[./]request' "${web[@]}" --set-string "httpRoute.web.timeouts.request=$duration"
done
check numeric-not-duration reject 'httpRoute[./]web[./]timeouts[./]request' "${web[@]}" --set httpRoute.web.timeouts.request=30
check longer-backend-timeout reject 'httpRoute.web.timeouts.backendRequest must not exceed' "${web[@]}" \
  --set-json 'httpRoute.web.timeouts={"request":"4m30s","backendRequest":"300s"}'
check longer-backend-timeout-ms reject 'httpRoute.web.timeouts.backendRequest must not exceed' "${web[@]}" \
  --set-json 'httpRoute.web.timeouts={"request":"500ms","backendRequest":"1s"}'
check trailing-leading-zero-timeouts render_count 1 "${web[@]}" --set-json 'httpRoute.web.timeouts={"request":"01s","backendRequest":"0900ms"}'
check repeated-duration-unit-equal-backend render_count 1 "${web[@]}" \
  --set-json 'httpRoute.web.timeouts={"request":"1s2s","backendRequest":"3000ms"}'
check repeated-duration-unit-longer-backend reject 'httpRoute.web.timeouts.backendRequest must not exceed' "${web[@]}" \
  --set-json 'httpRoute.web.timeouts={"request":"1s2s","backendRequest":"3001ms"}'
check empty-matches reject 'httpRoute[./]web[./]matches' "${web[@]}" --set-json 'httpRoute.web.matches=[]'
check regex-path-not-supported reject 'httpRoute[./]web[./]matches' "${web[@]}" --set 'httpRoute.web.matches[0].path.type=RegularExpression'
check request-redirect-not-supported reject 'httpRoute[./]web[./]filters' "${web[@]}" --set-json 'httpRoute.web.filters=[{"type":"RequestRedirect","requestRedirect":{"scheme":"https"}}]'
check duplicate-singleton-filter reject 'duplicates the RequestHeaderModifier filter' "${web[@]}" \
  --set-json 'httpRoute.web.filters=[{"type":"RequestHeaderModifier","requestHeaderModifier":{}},{"type":"RequestHeaderModifier","requestHeaderModifier":{}}]'
for modifier in requestHeaderModifier responseHeaderModifier
do
  if [[ "$modifier" == requestHeaderModifier ]]
  then
    filter_type=RequestHeaderModifier
  else
    filter_type=ResponseHeaderModifier
  fi
  for operation in set add remove
  do
    if [[ "$operation" == remove ]]
    then
      entries='["X-A","x-a"]'
    else
      entries='[{"name":"X-A","value":"one"},{"name":"x-a","value":"two"}]'
    fi
    check "duplicate-$modifier-$operation" reject "$modifier.$operation.*duplicates the name" "${web[@]}" \
      --set-json "httpRoute.web.filters=[{\"type\":\"$filter_type\",\"$modifier\":{\"$operation\":$entries}}]"
  done
done
check same-header-in-separate-modifier-operations render_count 1 "${web[@]}" \
  --set-json 'httpRoute.web.filters=[{"type":"RequestHeaderModifier","requestHeaderModifier":{"set":[{"name":"X-A","value":"one"}],"add":[{"name":"x-a","value":"two"}],"remove":["X-A"]}}]'
check rewrite-with-one-prefix render_count 1 "${web[@]}" --set-json "httpRoute.web.filters=$rewrite"
check rewrite-with-multiple-matches reject 'httpRoute[./]web[./]matches' "${web[@]}" --set-json "httpRoute.web.filters=$rewrite" \
  --set-json 'httpRoute.web.matches=[{}, {"path":{"value":"/other"}}]'
check rewrite-with-exact-match reject 'httpRoute[./]web[./]matches' "${web[@]}" --set-json "httpRoute.web.filters=$rewrite" --set 'httpRoute.web.matches[0].path.type=Exact'
check extras-after-primary-and-ordered-filters extra_rules
check extra-rule-custom-backends reject 'backendRefs' "${web[@]}" --set-json 'httpRoute.web.extraRules=[{"matches":[{}],"backendRefs":[{"name":"foreign","port":8080}]}]'
check extra-rule-empty-matches reject 'httpRoute[./]web[./]extraRules.*matches' "${web[@]}" --set-json 'httpRoute.web.extraRules=[{"matches":[]}]'
check extra-rule-no-matches reject 'matches' "${web[@]}" --set-json 'httpRoute.web.extraRules=[{}]'
check extra-rule-request-redirect reject 'httpRoute[./]web[./]extraRules.*filters' "${web[@]}" \
  --set-json 'httpRoute.web.extraRules=[{"matches":[{}],"filters":[{"type":"RequestRedirect","requestRedirect":{}}]}]'
check user-metadata-preserved metadata
for label in app.kubernetes.io/name app.kubernetes.io/instance app.kubernetes.io/component app.kubernetes.io/part-of app.kubernetes.io/managed-by app.kubernetes.io/version helm.sh/chart
do
  check "reserved-label-$label" reject 'httpRoute[./]web[./]labels' "${web[@]}" --set-json "httpRoute.web.labels={\"$label\":\"override\"}"
done
check legacy-without-httproute-values legacy_values
check repo-and-published-schema published_schema

printf 'HTTPRoute render matrix: %s passed, %s failed, 0 skipped\n' "$passed" "$failed"
[[ "$failed" == 0 ]]
