{{- define "openwork-ee.installationReport" -}}
{{- $runner := include "openwork-ee.headlessRunner" . | fromYaml -}}
{{- $workbot := include "openwork-ee.workbot" . | fromYaml -}}
{{- $gateway := include "openwork-ee.gateway" . | fromYaml -}}
{{- $public := .Values.config.public -}}
{{- range $setting := list "automationsRuntimeEnabled" "automationsEnabled" -}}
  {{- if not (has (toString (get $public $setting)) (list "true" "false")) -}}{{- fail (printf "config.public.%s must be true or false with installationProfile" $setting) -}}{{- end -}}
{{- end -}}
{{- range $key := list "DEN_AUTOMATIONS_ENABLED" "DEN_AUTOMATIONS_RUNTIME_ENABLED" "DEN_HEADLESS_RUNNER_URL" "DEN_WORKBOT_URL" -}}
  {{- if hasKey $.Values.denApi.env $key -}}{{- fail "Use the chart controls rather than denApi.env for profiled services" -}}{{- end -}}
{{- end -}}
{{- $runtime := eq (toString $public.automationsRuntimeEnabled) "true" -}}
{{- $desktop := eq (toString $public.automationsEnabled) "true" -}}
{{- $states := dict
  "aiGateway" (ternary (ternary "configured" "scaled_to_zero" (gt (int $gateway.replicaCount) 0)) "not_installed" $gateway.enabled)
  "desktopAutomations" (ternary (ternary "configured" "desktop_off" $desktop) "runtime_off" $runtime)
  "cloudAutomations" (ternary (ternary "runner_configured" "runner_missing" $runner.enabled) "runtime_off" $runtime)
  "workbot" (ternary "configured" "not_installed" $workbot.enabled)
  "cloudComputers" (ternary "provider_configured" "provider_missing" (and $runner.enabled (not (empty $runner.differently.url)))) -}}
{{- dict "profile" .Values.installationProfile "scope" "chart_configuration" "capabilities" $states "runtimeVerified" false | toJson -}}
{{- end -}}
