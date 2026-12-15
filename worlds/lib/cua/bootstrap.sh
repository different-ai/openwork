#!/usr/bin/env bash
# Runs as root in a fresh Ubuntu 24.04 Cua microVM only.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
case "$(uname -m)" in aarch64) arch=arm64;; x86_64) arch=x64;; *) exit 1;; esac
apt-get -o Acquire::Retries=3 update -qq
apt-get -o Acquire::Retries=3 install -yq --no-install-recommends \
  ca-certificates curl git xz-utils unzip python3 make g++ pkg-config procps file sudo jq \
  mysql-server-core-8.0 mysql-client-core-8.0 redis-server dbus-x11 xvfb openbox x11vnc novnc websockify xauth python3-xlib xclip \
  libgtk-3-0t64 libnss3 libgbm1 libasound2t64 libxss1 libxtst6 libxkbfile1 libsecret-1-0 libnotify4 \
  fonts-liberation fonts-noto-color-emoji xdg-utils x11-utils wmctrl xterm > /tmp/world-apt.log || { tail -20 /tmp/world-apt.log; exit 1; }
if [[ ${1:-} == --chat-parity ]]; then
  apt-get -o Acquire::Retries=3 install -yq --no-install-recommends xdotool imagemagick >/dev/null
fi
apt-get clean
version=v24.22.1
file=node-$version-linux-$arch.tar.xz
cd /tmp
curl -fsSL --retry 3 "https://nodejs.org/dist/$version/$file" -o "$file"
curl -fsSL --retry 3 "https://nodejs.org/dist/$version/SHASUMS256.txt" | grep "  $file\$" | sha256sum -c -
tar -xJf "$file" -C /usr/local --strip-components=1
rm "$file"
npm install -g pnpm@11.4.0 bun@1.3.14 --no-audit --no-fund
npm install -g opencode-ai@1.18.15 playwright@1.56.1 --no-audit --no-fund
PLAYWRIGHT_BROWSERS_PATH=/opt/browsers playwright install chromium --no-shell
ln -s "$(find /opt/browsers -name chrome -type f -print -quit)" /usr/local/bin/chromium
chromium --version
id -u world >/dev/null 2>&1 || useradd -m -s /bin/bash world
install -d -o world -g world /workspace /run/world
node -v
pnpm -v
bun --version
df -h /
