#!/usr/bin/env bash
set -euo pipefail

chart_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
rendered="$tmp_dir/secret.yaml"
assertions=0

render_secret() {
  helm template openwork-ee "$chart_dir" --namespace test-ns --show-only templates/secret.yaml "$@" > "$rendered"
}

contains() {
  if ! grep -F -q -- "$1" "$rendered"; then
    printf 'Expected the Secret to contain %s\nActual:\n' "$1" >&2
    cat "$rendered" >&2
    return 1
  fi
  assertions=$((assertions + 1))
}

absent() {
  if grep -F -q -- "$1" "$rendered"; then
    printf 'Expected the Secret not to contain %s\nActual:\n' "$1" >&2
    cat "$rendered" >&2
    return 1
  fi
  assertions=$((assertions + 1))
}

# Without emailUrl the Secret keeps today's six mail keys and adds nothing.
render_secret
absent "EMAIL_URL"
contains 'SMTP_HOST: ""'
contains 'SMTP_PORT: "587"'
contains 'SMTP_SECURE: "false"'

# emailUrl renders one key beside the sender.
render_secret --set secret.values.emailUrl=ses://us-east-1 --set-string 'secret.values.emailFrom=OpenWork <no-reply@example.com>'
contains 'EMAIL_URL: "ses://us-east-1"'
contains 'EMAIL_FROM: "OpenWork <no-reply@example.com>"'

# The key name follows secret.keys like every other chart Secret key.
render_secret --set secret.values.emailUrl=smtps://relay.example.com --set secret.keys.emailUrl=OPENWORK_EMAIL_URL
contains 'OPENWORK_EMAIL_URL: "smtps://relay.example.com"'

# With an existing Secret the chart renders no Secret at all.
if helm template openwork-ee "$chart_dir" --namespace test-ns --show-only templates/secret.yaml --set secret.create=false --set secret.existingSecret=mine --set secret.values.emailUrl=ses://us-east-1 > "$rendered" 2>/dev/null; then
  printf 'Expected no Secret with secret.create=false\n' >&2
  cat "$rendered" >&2
  exit 1
fi
assertions=$((assertions + 1))

printf 'email-url.sh passed (%d assertions)\n' "$assertions"
