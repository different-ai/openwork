#!/bin/sh
# Screenshot one case of a running gallery. Usage: shot.sh desktop|admin <case-id> <out.png> [width] [height]
set -eu
host="$1"; id="$2"; out="$3"; width="${4:-1440}"; height="${5:-1100}"
case "$host" in
  desktop) url="http://127.0.0.1:5199/private-values-prototype.html#/$id" ;;
  admin) url="http://127.0.0.1:3099/prototypes/private-values#/$id" ;;
  *) echo "first argument: desktop or admin" >&2; exit 2 ;;
esac
profile="$(mktemp -d)"
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu --hide-scrollbars \
  --window-size="$width,$height" --virtual-time-budget=8000 --user-data-dir="$profile" --screenshot="$out" "$url" >/dev/null 2>&1
rm -rf "$profile"
echo "$out"
