{{/* Build spec.parentRefs and validate the selected list, including Helm's effective namespace. */}}
{{- define "openwork-ee.httpRoute.parents" -}}
{{- if not (and (kindIs "slice" .parentRefs) (ge (len .parentRefs) 1) (le (len .parentRefs) 32)) -}}
  {{- fail (printf "%s.parentRefs requires 1 to 32 Gateway parents (set it or the shared parentRefs)" .routePath) -}}
{{- end -}}
{{- $parents := list -}}
{{- $seen := dict -}}
{{- $label := `[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?` -}}
{{- range $i, $ref := .parentRefs -}}
  {{- $path := printf "%s.parentRefs[%d]" $.routePath $i -}}
  {{- if not (kindIs "map" $ref) -}}{{- fail (printf "%s must be a Gateway parent object" $path) -}}{{- end -}}
  {{- range $key := keys $ref -}}
    {{- if not (has $key (list "group" "kind" "name" "namespace" "sectionName")) -}}
      {{- fail (printf "%s.%s is not supported" $path $key) -}}
    {{- end -}}
  {{- end -}}
  {{- if not (and (kindIs "string" $ref.name) (le (len $ref.name) 253) (regexMatch (printf `^%s(\.%s)*$` $label $label) $ref.name)) -}}
    {{- fail (printf "%s.name must be a lowercase DNS subdomain of at most 253 characters" $path) -}}
  {{- end -}}
  {{- if or (and (hasKey $ref "group") (not (deepEqual $ref.group "gateway.networking.k8s.io"))) (and (hasKey $ref "kind") (not (deepEqual $ref.kind "Gateway"))) -}}
    {{- fail (printf "%s must refer to a gateway.networking.k8s.io Gateway" $path) -}}
  {{- end -}}
  {{- $parent := dict "group" "gateway.networking.k8s.io" "kind" "Gateway" "name" $ref.name -}}
  {{- if hasKey $ref "namespace" -}}
    {{- if not (and (kindIs "string" $ref.namespace) (regexMatch (printf "^%s$" $label) $ref.namespace)) -}}
      {{- fail (printf "%s.namespace must be a DNS label" $path) -}}
    {{- end -}}
    {{- $_ := set $parent "namespace" $ref.namespace -}}
  {{- end -}}
  {{- if hasKey $ref "sectionName" -}}
    {{- if not (and (kindIs "string" $ref.sectionName) (le (len $ref.sectionName) 253) (regexMatch (printf `^%s(\.%s)*$` $label $label) $ref.sectionName)) -}}
      {{- fail (printf "%s.sectionName must be a valid listener name" $path) -}}
    {{- end -}}
    {{- $_ := set $parent "sectionName" $ref.sectionName -}}
  {{- end -}}
  {{- $gateway := toJson (list ($ref.namespace | default $.root.Release.Namespace) $ref.name) -}}
  {{- $section := $ref.sectionName | default "" -}}
  {{- $sections := get $seen $gateway | default dict -}}
  {{- if hasKey $sections $section -}}
    {{- fail (printf "%s duplicates an effective Gateway parent" $path) -}}
  {{- end -}}
  {{- if and $sections (or (eq $section "") (hasKey $sections "")) -}}
    {{- fail (printf "%s requires distinct explicit sectionName values for the same Gateway" $path) -}}
  {{- end -}}
  {{- $_ := set $sections $section true -}}
  {{- $_ := set $seen $gateway $sections -}}
  {{- $parents = append $parents $parent -}}
{{- end -}}
{{- toYaml $parents -}}
{{- end -}}

{{- define "openwork-ee.httpRoute.hostnames" -}}
{{- if not (and (kindIs "slice" .route.hostnames) (ge (len .route.hostnames) 1) (le (len .route.hostnames) 16)) -}}
  {{- fail (printf "%s.hostnames requires 1 to 16 explicit DNS hostnames" .routePath) -}}
{{- end -}}
{{- $label := `[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?` -}}
{{- $octet := `([01]?[0-9]?[0-9]|2[0-4][0-9]|25[0-5])` -}}
{{- $seen := dict -}}
{{- range $i, $host := .route.hostnames -}}
  {{- $path := printf "%s.hostnames[%d]" $.routePath $i -}}
  {{- if not (and (kindIs "string" $host) (le (len $host) 253) (regexMatch (printf `^%s(\.%s)*$` $label $label) $host) (not (regexMatch (printf `^%s(\.%s){3}$` $octet $octet) $host))) -}}
    {{- fail (printf "%s must be a lowercase DNS hostname, not an IP address or wildcard" $path) -}}
  {{- end -}}
  {{- if hasKey $seen $host -}}{{- fail (printf "%s duplicates a hostname" $path) -}}{{- end -}}
  {{- $_ := set $seen $host true -}}
{{- end -}}
{{- toYaml .route.hostnames -}}
{{- end -}}

{{/* Validate and convert one Gateway API Duration without changing its rendered value. */}}
{{- define "openwork-ee.httpRoute.milliseconds" -}}
{{- if not (and (kindIs "string" .value) (regexMatch `^([0-9]{1,5}(h|m|s|ms)){1,4}$` .value)) -}}
  {{- fail (printf "%s must be a Gateway API duration such as 0s, 500ms or 4m30s" .path) -}}
{{- end -}}
{{- $millis := 0 -}}
{{- $units := dict "h" 3600000 "m" 60000 "s" 1000 "ms" 1 -}}
{{- range regexFindAll `[0-9]+(ms|h|m|s)` .value -1 -}}
  {{- $millis = add $millis (mul (atoi (regexFind `^[0-9]+` .)) (get $units (regexFind `[a-z]+$` .))) -}}
{{- end -}}
{{- $millis -}}
{{- end -}}

{{- define "openwork-ee.httpRoute.nameKey" -}}
{{- if .caseSensitive -}}{{- .name -}}{{- else -}}{{- lower .name -}}{{- end -}}
{{- end -}}

{{/* Check each list independently. Header modifiers may use the same name across operations. */}}
{{- define "openwork-ee.httpRoute.uniqueNames" -}}
{{- if not (kindIs "slice" .entries) -}}{{- fail (printf "%s must be a list" .path) -}}{{- end -}}
{{- $seen := dict -}}
{{- range $i, $entry := .entries -}}
  {{- $path := printf "%s[%d]" $.path $i -}}
  {{- $name := $entry -}}
  {{- if not $.strings -}}
    {{- if not (kindIs "map" $entry) -}}{{- fail (printf "%s must be an object" $path) -}}{{- end -}}
    {{- $name = $entry.name -}}
    {{- $path = printf "%s.name" $path -}}
  {{- end -}}
  {{- if not (and (kindIs "string" $name) $name) -}}{{- fail (printf "%s must be a non-empty name" $path) -}}{{- end -}}
  {{- $key := include "openwork-ee.httpRoute.nameKey" (dict "name" $name "caseSensitive" $.caseSensitive) -}}
  {{- if hasKey $seen $key -}}{{- fail (printf "%s duplicates the name %q" $path $name) -}}{{- end -}}
  {{- $_ := set $seen $key true -}}
{{- end -}}
{{- end -}}

{{- define "openwork-ee.httpRoute.rule" -}}
{{- $rule := .rule -}}
{{- $path := .path -}}
{{- if not (kindIs "map" $rule) -}}{{- fail (printf "%s must be a rule object" $path) -}}{{- end -}}
{{- if .extra -}}
  {{- range $key := keys $rule -}}
    {{- if not (has $key (list "matches" "filters" "timeouts")) -}}{{- fail (printf "%s.%s is not supported" $path $key) -}}{{- end -}}
  {{- end -}}
{{- end -}}
{{- $input := list (dict) -}}
{{- if or .extra (hasKey $rule "matches") -}}{{- $input = $rule.matches -}}{{- end -}}
{{- if not (and (kindIs "slice" $input) (ge (len $input) 1) (le (len $input) 64)) -}}
  {{- fail (printf "%s.matches requires 1 to 64 match objects" $path) -}}
{{- end -}}
{{- $matches := list -}}
{{- range $i, $match := $input -}}
  {{- $matchPath := printf "%s.matches[%d]" $path $i -}}
  {{- if not (kindIs "map" $match) -}}{{- fail (printf "%s must be a match object" $matchPath) -}}{{- end -}}
  {{- range $key := keys $match -}}
    {{- if not (has $key (list "path" "method" "headers" "queryParams")) -}}{{- fail (printf "%s.%s is not supported" $matchPath $key) -}}{{- end -}}
  {{- end -}}
  {{- $type := "PathPrefix" -}}
  {{- $value := "/" -}}
  {{- if hasKey $match "path" -}}
    {{- if not (kindIs "map" $match.path) -}}{{- fail (printf "%s.path must be an object" $matchPath) -}}{{- end -}}
    {{- range $key, $field := $match.path -}}
      {{- if eq $key "type" -}}{{- $type = $field -}}
      {{- else if eq $key "value" -}}{{- $value = $field -}}
      {{- else -}}{{- fail (printf "%s.path.%s is not supported" $matchPath $key) -}}{{- end -}}
    {{- end -}}
  {{- end -}}
  {{- if not (has $type (list "Exact" "PathPrefix")) -}}{{- fail (printf "%s.path.type must be Exact or PathPrefix" $matchPath) -}}{{- end -}}
  {{- if not (and (kindIs "string" $value) (hasPrefix "/" $value) (le (len $value) 1024) (regexMatch `^/([-A-Za-z0-9/._~!$&'()*+,\x3b=:@]|%[0-9a-fA-F]{2})*$` $value) (not (regexMatch `//|/\.\.?(/|$)|%2[fF]` $value))) -}}
    {{- fail (printf "%s.path.value must be a valid absolute HTTP path" $matchPath) -}}
  {{- end -}}
  {{- range $field := list "headers" "queryParams" -}}
    {{- if hasKey $match $field -}}
      {{- include "openwork-ee.httpRoute.uniqueNames" (dict "entries" (get $match $field) "path" (printf "%s.%s" $matchPath $field) "caseSensitive" (eq $field "queryParams")) -}}
    {{- end -}}
  {{- end -}}
  {{- $matches = append $matches (set (deepCopy $match) "path" (dict "type" $type "value" $value)) -}}
{{- end -}}
{{- $rendered := dict "matches" $matches "backendRefs" .backends -}}
{{- if hasKey $rule "filters" -}}
  {{- if not (and (kindIs "slice" $rule.filters) (le (len $rule.filters) 16)) -}}{{- fail (printf "%s.filters must be a list of up to 16 filter objects" $path) -}}{{- end -}}
  {{- $options := dict "RequestHeaderModifier" "requestHeaderModifier" "ResponseHeaderModifier" "responseHeaderModifier" "URLRewrite" "urlRewrite" "RequestMirror" "requestMirror" "ExtensionRef" "extensionRef" -}}
  {{- $seen := dict -}}
  {{- range $i, $filter := $rule.filters -}}
    {{- $filterPath := printf "%s.filters[%d]" $path $i -}}
    {{- if not (kindIs "map" $filter) -}}{{- fail (printf "%s must be a filter object" $filterPath) -}}{{- end -}}
    {{- if not (and (kindIs "string" $filter.type) (hasKey $options $filter.type)) -}}
      {{- fail (printf "%s.type is not supported (RequestRedirect cannot be used with Service backends)" $filterPath) -}}
    {{- end -}}
    {{- $kind := $filter.type -}}
    {{- $option := get $options $kind -}}
    {{- if not (and (eq (len $filter) 2) (kindIs "map" (get $filter $option))) -}}
      {{- fail (printf "%s requires only type and its %s object" $filterPath $option) -}}
    {{- end -}}
    {{- if has $kind (list "RequestHeaderModifier" "ResponseHeaderModifier" "URLRewrite") -}}
      {{- if hasKey $seen $kind -}}{{- fail (printf "%s duplicates the %s filter" $filterPath $kind) -}}{{- end -}}
      {{- $_ := set $seen $kind true -}}
    {{- end -}}
    {{- if has $kind (list "RequestHeaderModifier" "ResponseHeaderModifier") -}}
      {{- $modifier := get $filter $option -}}
      {{- range $operation := list "set" "add" "remove" -}}
        {{- if hasKey $modifier $operation -}}
          {{- include "openwork-ee.httpRoute.uniqueNames" (dict "entries" (get $modifier $operation) "path" (printf "%s.%s.%s" $filterPath $option $operation) "strings" (eq $operation "remove")) -}}
        {{- end -}}
      {{- end -}}
    {{- else if eq $kind "URLRewrite" -}}
      {{- with $filter.urlRewrite.path -}}
        {{- if and (eq .type "ReplacePrefixMatch") (or (ne (len $matches) 1) (ne (index $matches 0).path.type "PathPrefix")) -}}
          {{- fail (printf "%s ReplacePrefixMatch requires exactly one PathPrefix match" $filterPath) -}}
        {{- end -}}
      {{- end -}}
    {{- else if eq $kind "RequestMirror" -}}
      {{- $mirror := $filter.requestMirror -}}
      {{- $backend := $mirror.backendRef | default dict -}}
      {{- if and (eq ($backend.group | default "") "") (eq ($backend.kind | default "Service") "Service") (not (hasKey $backend "port")) -}}
        {{- fail (printf "%s.requestMirror.backendRef.port is required for a Service" $filterPath) -}}
      {{- end -}}
      {{- with $mirror.fraction -}}
        {{- if gt (int .numerator) (int (get . "denominator" | default 100)) -}}
          {{- fail (printf "%s.requestMirror.fraction.numerator must not exceed the denominator" $filterPath) -}}
        {{- end -}}
      {{- end -}}
    {{- end -}}
  {{- end -}}
  {{- with $rule.filters -}}{{- $_ := set $rendered "filters" . -}}{{- end -}}
{{- end -}}
{{- if hasKey $rule "timeouts" -}}
  {{- if not (kindIs "map" $rule.timeouts) -}}{{- fail (printf "%s.timeouts must be an object" $path) -}}{{- end -}}
  {{- $parsed := dict -}}
  {{- range $key, $value := $rule.timeouts -}}
    {{- if not (has $key (list "request" "backendRequest")) -}}{{- fail (printf "%s.timeouts.%s is not supported" $path $key) -}}{{- end -}}
    {{- $_ := set $parsed $key (include "openwork-ee.httpRoute.milliseconds" (dict "path" (printf "%s.timeouts.%s" $path $key) "value" $value) | int64) -}}
  {{- end -}}
  {{- if and (hasKey $parsed "request") (hasKey $parsed "backendRequest") (gt $parsed.request 0) (gt $parsed.backendRequest $parsed.request) -}}
    {{- fail (printf "%s.timeouts.backendRequest must not exceed timeouts.request unless request is zero" $path) -}}
  {{- end -}}
  {{- with $rule.timeouts -}}{{- $_ := set $rendered "timeouts" . -}}{{- end -}}
{{- end -}}
{{- toYaml $rendered -}}
{{- end -}}

{{/* Render one route from a route map, resolved parents and chart-owned Service. */}}
{{- define "openwork-ee.httpRoute.render" -}}
{{- $labels := include "openwork-ee.componentLabels" (dict "root" .root "component" .component) | fromYaml -}}
{{- range $key, $value := .route.labels -}}
  {{- if has $key (list "app.kubernetes.io/name" "app.kubernetes.io/instance" "app.kubernetes.io/component" "app.kubernetes.io/part-of" "app.kubernetes.io/managed-by" "app.kubernetes.io/version" "helm.sh/chart") -}}
    {{- fail (printf "%s.labels.%s is a chart-owned identity label" $.routePath $key) -}}
  {{- end -}}
  {{- $_ := set $labels $key $value -}}
{{- end -}}
{{- $portText := toString .servicePort -}}
{{- if not (regexMatch `^[1-9][0-9]*$` $portText) -}}
  {{- fail (printf "%s requires a decimal Service port without leading zeroes" .routePath) -}}
{{- end -}}
{{- if or (gt (len $portText) 5) (gt (atoi $portText) 65535) -}}
  {{- fail (printf "%s requires a Service port from 1 to 65535" .routePath) -}}
{{- end -}}
{{- $port := atoi $portText -}}
{{- $backends := list (dict "group" "" "kind" "Service" "name" .serviceName "port" $port "weight" 1) -}}
{{- $primary := include "openwork-ee.httpRoute.rule" (dict "rule" .route "path" .routePath "backends" $backends) | fromYaml -}}
{{- $rules := list $primary -}}
{{- $matchCount := len $primary.matches -}}
{{- if hasKey .route "extraRules" -}}
  {{- if not (and (kindIs "slice" .route.extraRules) (le (len .route.extraRules) 15)) -}}{{- fail (printf "%s.extraRules must be a list of up to 15 rule objects" .routePath) -}}{{- end -}}
  {{- range $i, $rule := .route.extraRules -}}
    {{- $extra := include "openwork-ee.httpRoute.rule" (dict "rule" $rule "path" (printf "%s.extraRules[%d]" $.routePath $i) "extra" true "backends" $backends) | fromYaml -}}
    {{- $rules = append $rules $extra -}}
    {{- $matchCount = add $matchCount (len $extra.matches) -}}
  {{- end -}}
{{- end -}}
{{- if gt $matchCount 128 -}}{{- fail (printf "%s must not exceed 128 matches across all rules" .routePath) -}}{{- end -}}
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: {{ .serviceName }}
  labels:
    {{- toYaml $labels | nindent 4 }}
  {{- with .route.annotations }}
  annotations:
    {{- toYaml . | nindent 4 }}
  {{- end }}
spec:
  parentRefs:
    {{- include "openwork-ee.httpRoute.parents" . | nindent 4 }}
  hostnames:
    {{- include "openwork-ee.httpRoute.hostnames" . | nindent 4 }}
  rules:
    {{- toYaml $rules | nindent 4 }}
{{- end -}}

{{/* Header and query matches are ANDed, so list order does not distinguish routes.
     Header names are case-insensitive. Omitted predicate types default to Exact. */}}
{{- define "openwork-ee.httpRoute.matchKey" -}}
{{- $match := . -}}
{{- $value := $match.path.value -}}
{{- if eq $match.path.type "PathPrefix" -}}{{- $value = trimSuffix "/" $value | default "/" -}}{{- end -}}
{{- $predicates := dict -}}
{{- range $field := list "headers" "queryParams" -}}
  {{- $conditions := dict -}}
  {{- range (get $match $field | default list) -}}
    {{- $name := include "openwork-ee.httpRoute.nameKey" (dict "name" .name "caseSensitive" (eq $field "queryParams")) -}}
    {{- $_ := set $conditions $name (list (.type | default "Exact") .value) -}}
  {{- end -}}
  {{- $_ := set $predicates $field $conditions -}}
{{- end -}}
{{- toJson (list $match.path.type $value ($match.method | default "") $predicates) -}}
{{- end -}}

{{/* Compare two rendered route specs, including every rule. */}}
{{- define "openwork-ee.httpRoute.rejectCollision" -}}
{{- $sharedHost := "" -}}
{{- range .first.hostnames -}}
  {{- if has . $.second.hostnames -}}{{- $sharedHost = . -}}{{- end -}}
{{- end -}}
{{- if $sharedHost -}}
  {{- $sharedGateway := "" -}}
  {{- range $a := .first.parentRefs -}}
    {{- range $b := $.second.parentRefs -}}
      {{- $namespace := $a.namespace | default $.namespace -}}
      {{- if and (eq $a.name $b.name) (eq $namespace ($b.namespace | default $.namespace)) (or (not $a.sectionName) (not $b.sectionName) (eq $a.sectionName $b.sectionName)) -}}
        {{- $sharedGateway = printf "%s/%s" $namespace $a.name -}}
      {{- end -}}
    {{- end -}}
  {{- end -}}
  {{- if $sharedGateway -}}
    {{- $matches := dict -}}
    {{- range .first.rules -}}
      {{- range .matches -}}{{- $_ := set $matches (include "openwork-ee.httpRoute.matchKey" .) true -}}{{- end -}}
    {{- end -}}
    {{- range .second.rules -}}
      {{- range .matches -}}
        {{- if hasKey $matches (include "openwork-ee.httpRoute.matchKey" .) -}}
          {{- fail (printf "%s and %s share an identical match for hostname %s on overlapping Gateway %s" $.firstPath $.secondPath $sharedHost $sharedGateway) -}}
        {{- end -}}
      {{- end -}}
    {{- end -}}
  {{- end -}}
{{- end -}}
{{- end -}}
