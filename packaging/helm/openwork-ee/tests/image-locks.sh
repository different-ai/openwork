#!/usr/bin/env bash
# Render-only image lock contract. Requires Helm; no registry or cluster access.
set -euo pipefail
export LC_ALL=C

chart_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
app_version="$(sed -n -E 's/^appVersion: *"?([^"]+)"?$/\1/p' "$chart_dir/Chart.yaml")"
api=ghcr.io/different-ai/openwork-den-api
web=ghcr.io/different-ai/openwork-den-web
legacy=ghcr.io/different-ai/openwork-inference
gateway=mirror.example.test:5000/openwork/gateway
runner=ghcr.io/different-ai/openwork-headless-runner
workbot=ghcr.io/different-ai/openwork-workbot
release_tag=9.8.7

render() {
  helm template openwork-ee "$chart_dir" "$@"
}

# Inventory every image by owning resource, keeping duplicates. The explicit
# expectations also catch optional jobs or hooks silently disappearing.
images() {
  awk '
    /^---$/ { kind = name = "" }
    /^kind: / { kind = $2 }
    /^  name: / && name == "" { name = $2 }
    /^[[:space:]]+image: / { gsub(/["\047]/, "", $2); print kind, name, $2 }
  ' | sort
}

core_images() {
  printf '%s\n' "Deployment openwork-ee-den-api $1" \
    "Deployment openwork-ee-den-web $2" "Job openwork-ee-migrate $1" \
    "Job openwork-ee-env-probe $1"
}

gateway_images() {
  printf '%s\n' "Deployment openwork-ee-inference $1" \
    "CronJob openwork-ee-inference-retention $1"
}

all_images() {
  core_images "$1" "$2"
  gateway_images "$3"
  printf '%s\n' "CronJob openwork-ee-den-audit-usage $1" \
    "CronJob openwork-ee-den-github-reconcile $1" \
    "Deployment openwork-ee-headless-runner $4" "Deployment openwork-ee-workbot $5"
}

assert_images() {
  local label="$1" expected="$2" actual
  shift 2
  actual="$(render "$@" | images)" || return 1
  if ! diff -u <(sort <<< "$expected") <(printf '%s\n' "$actual"); then
    printf 'Unexpected rendered images: %s\n' "$label" >&2
    return 1
  fi
}

assert_rejected() {
  local label="$1" error
  shift
  if error="$(render -f - "$@" 2>&1)"; then
    printf 'Expected Helm to reject imageLocks: %s\n' "$label" >&2
    return 1
  fi
  if [[ "$error" != *imageLocks* ]]; then
    printf 'Expected an imageLocks error for %s; got:\n%s\n' "$label" "$error" >&2
    return 1
  fi
}

# All five repositories have distinct synthetic digests. API and Gateway
# digests must each be reused by every job that consumes their images.
api_digest="$(printf 'sha256:%064x' 10)"
web_digest="$(printf 'sha256:%064x' 11)"
gateway_digest="$(printf 'sha256:%064x' 12)"
runner_digest="$(printf 'sha256:%064x' 13)"
workbot_digest="$(printf 'sha256:%064x' 14)"

legacy_values=(--set inference.enabled=true --set inference.retention.enabled=true
  --set inference.retention.adminTokenSecret=image-lock-retention-fixture
  --set-string "image.tag=$release_tag" --set-string denWeb.image.tag=1.2.3)
all_values=(--set gateway.enabled=true --set gateway.retention.enabled=true
  --set gateway.retention.adminTokenSecret=image-lock-retention-fixture
  --set config.internal.gatewayProxyBaseUrl=http://openwork-ee-inference:8791
  --set config.public.gatewayPublicBaseUrl=https://gateway.example.com
  --set secret.create=false --set secret.existingSecret=image-lock-den-fixture
  --set-string "gateway.image.repository=$gateway" --set-string "image.tag=$release_tag"
  --set denApi.auditUsage.enabled=true --set denApi.githubReconcile.enabled=true
  --set denApi.auditUsage.tokenSecret=image-lock-maintenance-fixture
  --set headlessRunner.enabled=true --set headlessRunner.persistence.enabled=true
  --set headlessRunner.model.protocol=openai
  --set-string headlessRunner.model.alias=gwm_00000000000000000000000000_11111111111111111111111111_22222222222222222222222222
  --set headlessRunner.secret.existingSecret=image-lock-runner-fixture
  --set workbot.enabled=true --set workbot.publicUrl=https://workbot.example.com
  --set workbot.secret.existingSecret=image-lock-workbot-fixture)

fleet=(--set headlessRunner.workerd.bucket=s3://runner/fleet --set headlessRunner.workerd.existingSecret=fleet)
stage=$(render "${all_values[@]}" "${fleet[@]}" --set headlessRunner.runtime=workerd-staging --show-only templates/companions.yaml)
for expected in 'replicas: 2' 'initialDelaySeconds: 25' 'openwork.io/serve: "paused"' 'kind: PersistentVolumeClaim' 'containerPort: 7000' 'self-host-workerd.mjs'; do
  grep -q "$expected" <<< "$stage"
done
if grep -Eq 'claimName:|HEADLESS_DB_PATH|HEADLESS_FILES_DIR' <<< "$stage"; then exit 1; fi
live=(--set headlessRunner.runtime=workerd --set headlessRunner.workerd.activate=true)
active=$(render "${all_values[@]}" "${fleet[@]}" "${live[@]}" --set headlessRunner.persistence.enabled=false --show-only templates/companions.yaml)
if grep -Eq 'openwork.io/serve|PersistentVolumeClaim' <<< "$active"; then exit 1; fi
for invalid in workerd.activate=false workerd.replicas=1 workerd.bucket=s3://runner workerd.existingSecret=image-lock-runner-fixture runtime=typo; do
  if render "${all_values[@]}" "${fleet[@]}" "${live[@]}" --set "headlessRunner.$invalid" >/dev/null 2>&1; then exit 1; fi
done

assert_images 'absent locks (appVersion fallback)' "$(core_images "$api:$app_version" "$web:$app_version")"
assert_images 'absent locks (global tag, mirrored Gateway, all jobs and companions)' \
  "$(all_images "$api:$release_tag" "$web:$release_tag" "$gateway:$release_tag" "$runner:$release_tag" "$workbot:$release_tag")" \
  "${all_values[@]}"

assert_images 'locked appVersion defaults; disabled workloads need no locks' \
  "$(core_images "$api@$api_digest" "$web@$web_digest")" -f - <<EOF
imageLocks:
  "$api:$app_version": "$api_digest"
  "$web:$app_version": "$web_digest"
EOF

legacy_tagged="$(core_images "$api:$release_tag" "$web:1.2.3"; gateway_images "$legacy:$release_tag")"
legacy_locked="$(core_images "$api@$api_digest" "$web@$web_digest"; gateway_images "$legacy@$gateway_digest")"
assert_images 'absent locks (legacy inference and per-component tag)' "$legacy_tagged" "${legacy_values[@]}"
assert_images 'legacy inference and per-component tag locks' "$legacy_locked" "${legacy_values[@]}" -f - <<EOF
imageLocks:
  "$api:$release_tag": "$api_digest"
  "$web:1.2.3": "$web_digest"
  "$legacy:$release_tag": "$gateway_digest"
EOF

keys=("$api:$release_tag" "$web:$release_tag" "$gateway:$release_tag" "$runner:$release_tag" "$workbot:$release_tag")
digests=("$api_digest" "$web_digest" "$gateway_digest" "$runner_digest" "$workbot_digest")
lock_values() {
  local skip="${1:-}" index
  printf 'imageLocks:\n'
  for index in "${!keys[@]}"; do
    if [[ "$index" != "$skip" ]]; then
      printf '  "%s": "%s"\n' "${keys[$index]}" "${digests[$index]}"
    fi
  done
}

assert_images 'complete locks (all image consumers)' \
  "$(all_images "$api@$api_digest" "$web@$web_digest" "$gateway@$gateway_digest" "$runner@$runner_digest" "$workbot@$workbot_digest")" \
  "${all_values[@]}" -f - < <(lock_values)

for invalid_root in '{}' 'null' '[]' 'true' '""' '"not a map"'; do
  assert_rejected "invalid or empty root $invalid_root" <<< "imageLocks: $invalid_root"
done
for index in "${!keys[@]}"; do
  assert_rejected "missing ${keys[$index]}" "${all_values[@]}" < <(lock_values "$index")
done
# Similar keys cannot satisfy the exact mirrored repository and selected tag.
assert_rejected 'Gateway locked with the wrong tag and the wrong repository' "${all_values[@]}" < <(
  lock_values 2
  printf '  "%s": "%s"\n' "$gateway:wrong-tag" "$gateway_digest" "$legacy:$release_tag" "$gateway_digest"
)

upper_digest="sha256:$(printf '%064X' 10)"
for invalid_digest in '""' 'null' 'true' '123' '{}' '[]' \
  "\"$upper_digest\"" "\"${api_digest%?}\"" "\"${api_digest}0\"" \
  "\"${api_digest%?}g\"" "\"sha512:${api_digest#sha256:}\"" \
  "\"$api_digest \""; do
  assert_rejected "invalid digest $invalid_digest" <<EOF
imageLocks:
  "$api:$app_version": $invalid_digest
  "$web:$app_version": "$web_digest"
EOF
done

printf 'image-locks chart checks passed\n'
