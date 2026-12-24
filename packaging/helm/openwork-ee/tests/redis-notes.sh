#!/usr/bin/env bash
set -euo pipefail

chart_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
rendered="$tmp_dir/notes.txt"
test_chart="$tmp_dir/chart"
cp -R "$chart_dir" "$test_chart"
cp "$test_chart/templates/NOTES.txt" "$test_chart/notes-source.txt"
cat > "$test_chart/templates/notes-test.yaml" <<'YAML'
apiVersion: v1
kind: ConfigMap
metadata:
  name: notes-test
data:
  notes: |
{{- tpl (.Files.Get "notes-source.txt") . | nindent 4 }}
YAML
assertions=0

render_notes() {
  helm template openwork-ee "$test_chart" --namespace test-ns --skip-tests --show-only templates/notes-test.yaml "$@" > "$rendered"
}

contains() {
  if ! grep -F -q -- "$1" "$rendered"; then
    printf 'Expected NOTES.txt to contain %s\nActual:\n' "$1" >&2
    cat "$rendered" >&2
    return 1
  fi
  assertions=$((assertions + 1))
}

absent() {
  if grep -F -q -- "$1" "$rendered"; then
    printf 'Expected NOTES.txt not to contain %s\nActual:\n' "$1" >&2
    cat "$rendered" >&2
    return 1
  fi
  assertions=$((assertions + 1))
}

# 1. Default single-replica chart emits no Redis or ignored secret.values warnings.
render_notes
absent 'WARNING: denApi.replicaCount'
absent 'WARNING: secret.create is false'
absent 'NOTE: denApi.replicaCount'

# 2. Multi-replica with secret.create=true and empty or null databaseRedisUrl warns clearly.
render_notes --set denApi.replicaCount=2
contains 'WARNING: denApi.replicaCount is 2 with secret.values.databaseRedisUrl empty.'
render_notes --set denApi.replicaCount=2 --set secret.values.databaseRedisUrl=null
contains 'WARNING: denApi.replicaCount is 2 with secret.values.databaseRedisUrl empty.'

# 3. Multi-replica with secret.create=true and databaseRedisUrl set clears the warning and never prints the URL/password.
render_notes --set denApi.replicaCount=2 --set-string 'secret.values.databaseRedisUrl=rediss://:super-secret-redis-pass@redis.internal.example:6379'
absent 'WARNING: denApi.replicaCount'
absent 'super-secret-redis-pass'
absent 'redis.internal.example'

# 4. secret.create=false with untouched chart defaults (or explicit null) emits no ignored secret.values warning.
render_notes --set secret.create=false --set-string secret.existingSecret=operator-secret --set secret.values.daytonaApiKey=null
absent 'WARNING: secret.create is false'

# 5. secret.create=false with non-default secret.values.* warns with key names only (never values).
render_notes --set secret.create=false --set-string secret.existingSecret=operator-secret \
  --set-string 'secret.values.databaseRedisUrl=rediss://:never-leak-this-password@redis.internal.example:6379'
contains 'WARNING: secret.create is false, so secret.values.* overrides are ignored'
contains '  - databaseRedisUrl'
absent 'never-leak-this-password'
absent 'redis.internal.example'

# 6. Multi-replica with secret.create=false reminds the operator about DATABASE_REDIS_URL + rollout restart.
render_notes --set denApi.replicaCount=2 --set secret.create=false --set-string secret.existingSecret=operator-secret
contains 'NOTE: denApi.replicaCount is 2 with secret.create=false (existingSecret=operator-secret).'
contains 'DATABASE_REDIS_URL'
contains 'rollout restart deployment -l "app.kubernetes.io/instance=openwork-ee,app.kubernetes.io/component=den-api"'

printf 'redis-notes.sh passed (%d assertions)\n' "$assertions"
