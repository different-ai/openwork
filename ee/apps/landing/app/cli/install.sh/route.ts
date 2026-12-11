export const dynamic = "force-static";

const installScript = `#!/usr/bin/env sh
# OpenWork CLI installer.
# Installs the \`openwork\` command into a user-writable bin dir.
# No admin privileges, no npm, no npx, no git clone.
# Uses Node.js 24.x (24.22.1 or newer) when present; otherwise downloads a
# private checksum-verified Node.js 24.22.1 build into the install dir.
set -eu

echo "Installing the OpenWork CLI ('openwork')."

ARCHIVE_URL="\${OPENWORK_CLI_TARBALL_URL:-https://openworklabs.com/openwork-cli.tar.gz}"
BIN_DIR="\${OPENWORK_BIN_DIR:-$HOME/.local/bin}"
INSTALL_DIR="\${OPENWORK_INSTALL_DIR:-$HOME/.openwork/cli}"

if command -v curl >/dev/null 2>&1; then
  DOWNLOAD="curl -fsSL"
elif command -v wget >/dev/null 2>&1; then
  DOWNLOAD="wget -qO-"
else
  echo "OpenWork CLI installer requires curl or wget." >&2
  exit 1
fi

mkdir -p "$BIN_DIR" "$INSTALL_DIR"

node_supported() {
  "$1" -e 'const m = /^v?(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)$/.exec(process.versions.node); if (!m) process.exit(1); const [, major, minor, patch] = m.map(Number); process.exit(major === 24 && (minor > 22 || (minor === 22 && patch >= 1)) ? 0 : 1)' 2>/dev/null
}

NODE_BIN=""
if command -v node >/dev/null 2>&1 && node_supported "node"; then
  NODE_BIN="$(command -v node)"
elif [ -x "$INSTALL_DIR/node/bin/node" ] && node_supported "$INSTALL_DIR/node/bin/node"; then
  NODE_BIN="$INSTALL_DIR/node/bin/node"
fi

if [ -z "$NODE_BIN" ]; then
  case "$(uname -s)" in
    Darwin) NODE_OS=darwin ;;
    Linux) NODE_OS=linux ;;
    *) echo "Node.js 24.x (24.22.1 or newer) is required. Install it from https://nodejs.org/ and re-run this script." >&2; exit 1 ;;
  esac
  case "$(uname -m)" in
    arm64|aarch64) NODE_ARCH=arm64 ;;
    x86_64|amd64) NODE_ARCH=x64 ;;
    *) echo "Node.js 24.x (24.22.1 or newer) is required. Install it from https://nodejs.org/ and re-run this script." >&2; exit 1 ;;
  esac
  NODE_DIST="\${OPENWORK_NODE_DIST_URL:-https://nodejs.org/dist/v24.22.1}"
  echo "Node.js 24.x (24.22.1 or newer) not found; downloading a private copy from $NODE_DIST into $INSTALL_DIR/node ..."
  # shellcheck disable=SC2086
  NODE_SUMS="$($DOWNLOAD "$NODE_DIST/SHASUMS256.txt")"
  NODE_TARBALL="node-v24.22.1-$NODE_OS-$NODE_ARCH.tar.gz"
  NODE_SHA="$(printf '%s\\n' "$NODE_SUMS" | awk -v f="$NODE_TARBALL" '$2 == f {print $1}')"
  if [ -z "$NODE_TARBALL" ] || [ -z "$NODE_SHA" ]; then
    echo "Could not find a Node.js build for $NODE_OS-$NODE_ARCH. Install Node.js 24.x (24.22.1 or newer) from https://nodejs.org/ and re-run." >&2
    exit 1
  fi
  NODE_TMP="$(mktemp -d "\${TMPDIR:-/tmp}/openwork-node.XXXXXX")"
  # shellcheck disable=SC2086
  $DOWNLOAD "$NODE_DIST/$NODE_TARBALL" > "$NODE_TMP/$NODE_TARBALL"
  if command -v sha256sum >/dev/null 2>&1; then
    NODE_GOT="$(sha256sum "$NODE_TMP/$NODE_TARBALL" | awk '{print $1}')"
  else
    NODE_GOT="$(shasum -a 256 "$NODE_TMP/$NODE_TARBALL" | awk '{print $1}')"
  fi
  if [ "$NODE_GOT" != "$NODE_SHA" ]; then
    echo "Node.js download checksum mismatch; aborting." >&2
    rm -rf "$NODE_TMP"
    exit 1
  fi
  rm -rf "$INSTALL_DIR/node"
  mkdir -p "$INSTALL_DIR/node"
  tar -xzf "$NODE_TMP/$NODE_TARBALL" -C "$INSTALL_DIR/node" --strip-components 1
  rm -rf "$NODE_TMP"
  NODE_BIN="$INSTALL_DIR/node/bin/node"
  if ! node_supported "$NODE_BIN"; then
    echo "Downloaded runtime is not a supported Node.js 24.x release (24.22.1 or newer); aborting." >&2
    exit 1
  fi
  NODE_VERSION="$("$NODE_BIN" --version)" || true
  echo "Using private Node.js $NODE_VERSION at $NODE_BIN"
fi

TMP_ARCHIVE="$(mktemp "\${TMPDIR:-/tmp}/openwork-cli.XXXXXX.tar.gz")"
TMP_STAGE="$(mktemp -d "\${TMPDIR:-/tmp}/openwork-cli-stage.XXXXXX")"
trap 'rm -rf "$TMP_ARCHIVE" "$TMP_STAGE"' EXIT

echo "Downloading OpenWork CLI from $ARCHIVE_URL ..."
# shellcheck disable=SC2086
$DOWNLOAD "$ARCHIVE_URL" > "$TMP_ARCHIVE"

if [ ! -s "$TMP_ARCHIVE" ]; then
  echo "Download failed or produced an empty archive." >&2
  exit 1
fi

tar -xzf "$TMP_ARCHIVE" -C "$TMP_STAGE"
if [ ! -f "$TMP_STAGE/bin/openwork.mjs" ]; then
  echo "Downloaded archive is missing bin/openwork.mjs; aborting." >&2
  exit 1
fi

rm -rf "$INSTALL_DIR/app"
mv "$TMP_STAGE" "$INSTALL_DIR/app"
chmod 0755 "$INSTALL_DIR/app/bin/openwork.mjs"

WRAPPER="$BIN_DIR/openwork"
ESCAPED_NODE="$(printf '%s' "$NODE_BIN" | sed "s/'/'\\\\\\\\''/g")"
ESCAPED_ENTRY="$(printf '%s' "$INSTALL_DIR/app/bin/openwork.mjs" | sed "s/'/'\\\\\\\\''/g")"
printf '#!/usr/bin/env sh\\nexec '\''%s'\'' '\''%s'\'' "$@"\\n' "$ESCAPED_NODE" "$ESCAPED_ENTRY" > "$WRAPPER"
chmod 0755 "$WRAPPER"

echo
echo "Installed 'openwork' into $WRAPPER"
FOUND="$(command -v openwork 2>/dev/null || true)"
if [ -z "$FOUND" ]; then
  echo "Add $BIN_DIR to your PATH:"
  echo "  export PATH=\\"$BIN_DIR:\\$PATH\\""
elif [ "$FOUND" != "$WRAPPER" ]; then
  echo "Note: '$FOUND' appears earlier on your PATH than '$WRAPPER'."
  echo "Put $BIN_DIR first on your PATH (or remove the older binary) so 'openwork' runs this install:"
  echo "  export PATH=\\"$BIN_DIR:\\$PATH\\""
fi
echo
echo "Next steps:"
echo "  openwork auth login"
echo "  openwork auth login --profile prod --base-url https://api.openwork.example.com   # self-hosted"
echo "  openwork --help"
`;

export function GET() {
  return new Response(installScript, {
    headers: {
      "content-type": "text/x-shellscript; charset=utf-8",
      "cache-control": "public, max-age=300, stale-while-revalidate=3600",
    },
  });
}
