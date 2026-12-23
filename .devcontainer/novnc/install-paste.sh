#!/usr/bin/env bash
# Only run inside a disposable Linux desktop. Leave the noVNC sidebar intact.
set -euo pipefail
assets=$(cd "$(dirname "$0")" && pwd)
web=/usr/share/novnc
owner=/usr/local/lib/openwork-clipboard-owner.py
root=()
if (( EUID != 0 )); then
  [[ $(id -un) == daytona ]] || { echo 'Not a Daytona guest' >&2; exit 1; }
  root=(sudo -n)
fi

grep -q 'export default UI' "$web/app/ui.js"
grep -q '</head>' "$web/vnc.html"
if ! command -v xclip >/dev/null || ! /usr/bin/python3 -c 'import Xlib' 2>/dev/null; then
  # Published snapshots predate these two dependencies. New images include them.
  "${root[@]}" apt-get -o Acquire::Retries=2 update -qq
  "${root[@]}" env DEBIAN_FRONTEND=noninteractive apt-get -yq --no-install-recommends install python3-xlib xclip
fi
if ! cmp -s "$assets/clipboard.js" "$web/clipboard.js"; then
  "${root[@]}" install -m 0644 "$assets/clipboard.js" "$web/clipboard.js"
fi
if ! cmp -s "$assets/clipboard-owner.py" "$owner"; then
  "${root[@]}" install -m 0644 "$assets/clipboard-owner.py" "$owner"
fi
if ! grep -q 'src="clipboard.js"' "$web/vnc.html"; then
  "${root[@]}" sed -i '/<\/head>/i\    <script type="module" src="clipboard.js"></script>' "$web/vnc.html"
fi
grep -q 'src="clipboard.js"' "$web/vnc.html"

# At image build time there is no display. At runtime keep one listener per display,
# including when a demo is re-opened or its signed viewer link is renewed.
if [[ ${1:-} == --start ]]; then
  export DISPLAY=${DISPLAY:-:99}
  [[ $DISPLAY =~ ^:[0-9]+$ ]] || exit 1
  dir="${XDG_CACHE_HOME:-$HOME/.cache}/openwork-novnc"
  mkdir -p "$dir"
  lock="$dir/owner-${DISPLAY#:}.lock"
  if flock -n "$lock" true; then
    nohup setsid flock -n -F "$lock" /usr/bin/python3 "$owner" </dev/null >"$dir/owner-${DISPLAY#:}.log" 2>&1 &
    for _ in {1..25}; do
      sleep 0.1
      if ! flock -n "$lock" true; then break; fi
    done
    if flock -n "$lock" true; then echo 'noVNC clipboard listener failed to start' >&2; exit 1; fi
  fi
fi
