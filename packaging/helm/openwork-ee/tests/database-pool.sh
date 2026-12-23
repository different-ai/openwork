#!/usr/bin/env bash
set -euo pipefail

chart_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
rendered="$tmp_dir/rendered.yaml"
assertions=0

render() {
  helm template openwork-ee "$chart_dir" --skip-tests --show-only templates/configmap.yaml "$@" > "$rendered"
}

contains() {
  if ! grep -F -q -- "$1" "$rendered"; then
    printf 'Expected rendered ConfigMap to contain %s\n' "$1" >&2
    return 1
  fi
  assertions=$((assertions + 1))
}

absent() {
  if grep -F -q -- "$1" "$rendered"; then
    printf 'Expected rendered ConfigMap not to contain %s\n' "$1" >&2
    return 1
  fi
  assertions=$((assertions + 1))
}

fails_with() {
  local message="$1"
  shift
  if helm template openwork-ee "$chart_dir" --skip-tests --show-only templates/configmap.yaml "$@" > "$tmp_dir/failed.yaml" 2> "$tmp_dir/error.txt"; then
    printf 'Expected render to fail with %s\n' "$message" >&2
    return 1
  fi
  if ! grep -F -q -- "$message" "$tmp_dir/error.txt"; then
    printf 'Expected render error %s, got:\n' "$message" >&2
    cat "$tmp_dir/error.txt" >&2
    return 1
  fi
  assertions=$((assertions + 1))
}

# Defaults omit all DATABASE_POOL_* keys so existing renders stay backwards-compatible.
render
absent 'DATABASE_POOL_CONNECTION_LIMIT'
absent 'DATABASE_POOL_MAX_IDLE'
absent 'DATABASE_POOL_IDLE_TIMEOUT_MS'
absent 'DATABASE_POOL_QUEUE_LIMIT'
absent 'DATABASE_POOL_AUX_CONNECTION_LIMIT'

# Numeric values (including zero and >= 1e6 integers) render as decimal strings without scientific notation.
pool_values="$tmp_dir/pool-values.yaml"
cat > "$pool_values" <<'YAML'
config:
  database:
    pool:
      connectionLimit: 25
      maxIdle: 0
      idleTimeoutMs: 1800000
      auxConnectionLimit: 6
YAML
render -f "$pool_values"
contains 'DATABASE_POOL_CONNECTION_LIMIT: "25"'
contains 'DATABASE_POOL_MAX_IDLE: "0"'
contains 'DATABASE_POOL_IDLE_TIMEOUT_MS: "1800000"'
contains 'DATABASE_POOL_AUX_CONNECTION_LIMIT: "6"'
absent 'DATABASE_POOL_QUEUE_LIMIT'

# String values and partial settings render only the configured keys.
render \
  --set-string config.database.pool.connectionLimit=15 \
  --set-string config.database.pool.maxIdle=8
contains 'DATABASE_POOL_CONNECTION_LIMIT: "15"'
contains 'DATABASE_POOL_MAX_IDLE: "8"'
absent 'DATABASE_POOL_IDLE_TIMEOUT_MS'
absent 'DATABASE_POOL_AUX_CONNECTION_LIMIT'
absent 'DATABASE_POOL_QUEUE_LIMIT'

# Null values omit the keys cleanly.
render \
  --set config.database.pool.connectionLimit=null \
  --set config.database.pool.maxIdle=null \
  --set config.database.pool.idleTimeoutMs=null \
  --set config.database.pool.auxConnectionLimit=null
absent 'DATABASE_POOL_'

# Reused values from older charts without config.database render identically to defaults.
copied_chart="$tmp_dir/chart"
cp -R "$chart_dir" "$copied_chart"
awk '
  /^  database:$/ { skip = 1; next }
  skip && /^  [a-zA-Z]/ { skip = 0 }
  !skip { print }
' "$chart_dir/values.yaml" > "$copied_chart/values.yaml"
helm template openwork-ee "$chart_dir" --skip-tests --show-only templates/configmap.yaml > "$tmp_dir/default.yaml"
helm template openwork-ee "$copied_chart" --skip-tests --show-only templates/configmap.yaml > "$tmp_dir/legacy.yaml"
diff -u "$tmp_dir/default.yaml" "$tmp_dir/legacy.yaml"
assertions=$((assertions + 1))

# Invalid values (including leading-zero strings that Sprig int would parse as octal) fail fast at render time.
fails_with 'config.database.pool.connectionLimit must be an integer between 1 and 1000' --set config.database.pool.connectionLimit=0
fails_with 'config.database.pool.connectionLimit must be an integer between 1 and 1000' --set config.database.pool.connectionLimit=1001
fails_with 'config.database.pool.connectionLimit must be an integer between 1 and 1000' --set-string config.database.pool.connectionLimit=abc
fails_with 'config.database.pool.connectionLimit must be an integer between 1 and 1000' --set-string config.database.pool.connectionLimit=010
fails_with 'config.database.pool.connectionLimit must be an integer between 1 and 1000' --set-string config.database.pool.connectionLimit=08
fails_with 'config.database.pool.connectionLimit must be an integer between 1 and 1000' --set config.database.pool.connectionLimit=10.5
fails_with 'config.database.pool.connectionLimit must be an integer between 1 and 1000' --set config.database.pool.connectionLimit=true
fails_with 'config.database.pool.maxIdle must be an integer between 0 and 1000' --set config.database.pool.maxIdle=-1
fails_with 'config.database.pool.maxIdle must be an integer between 0 and 1000' --set config.database.pool.maxIdle=1001
fails_with 'config.database.pool.maxIdle must be an integer between 0 and 1000' --set-string config.database.pool.maxIdle=00
fails_with 'config.database.pool.idleTimeoutMs must be an integer between 1000 and 86400000' --set config.database.pool.idleTimeoutMs=500
fails_with 'config.database.pool.idleTimeoutMs must be an integer between 1000 and 86400000' --set config.database.pool.idleTimeoutMs=86400001
fails_with 'config.database.pool.auxConnectionLimit must be an integer between 1 and 1000' --set config.database.pool.auxConnectionLimit=0
fails_with 'config.database.pool.auxConnectionLimit must be an integer between 1 and 1000' --set config.database.pool.auxConnectionLimit=1001
fails_with 'config.database must be a map' --set-string config.database=invalid
fails_with 'config.database.pool must be a map' --set-string config.database.pool=invalid

printf 'database-pool chart checks passed (%s assertions)\n' "$assertions"
