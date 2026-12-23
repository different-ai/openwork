#!/usr/bin/env bash
set -euo pipefail
cd /workspace
export DISPLAY=:99 HOME=/home/world XDG_RUNTIME_DIR=/run/world
chmod 700 "$XDG_RUNTIME_DIR"
start() {
  local log=$1; shift
  setsid "$@" </dev/null >"/run/world/$log.log" 2>&1 &
}
ready() {
  for _ in {1..80}; do if "$@" >/dev/null 2>&1; then return; fi; sleep .25; done
  echo "Service did not become ready: $1" >&2; exit 1
}
if [[ $1 != preview-desktop && $1 != *app-web ]]; then
  if [[ ! -d /home/world/mysql ]]; then
    mysqld --no-defaults --initialize-insecure --datadir=/home/world/mysql >/run/world/mysql-init.log 2>&1
  fi
  start mysql mysqld --no-defaults --datadir=/home/world/mysql --bind-address=127.0.0.1 --socket=/run/world/mysql.sock --mysqlx=OFF --pid-file=/run/world/mysql.pid --secure-file-priv=NULL
  ready mysql --no-defaults -uroot -S /run/world/mysql.sock -e 'SELECT 1'
  umask 077
  openssl rand -hex 20 > /run/world/mysql-local
  mysql --no-defaults -uroot -S /run/world/mysql.sock <<< "ALTER USER 'root'@'localhost' IDENTIFIED BY '$(cat /run/world/mysql-local)';"
  start redis redis-server --bind 127.0.0.1 --dir /run/world
  ready redis-cli ping
fi
resolution=1600x1000x24
if [[ ${2:-} == --chat-parity ]]; then resolution=2560x1080x24; fi
start display Xvfb :99 -screen 0 "$resolution" -nolisten tcp -ac
ready xdpyinfo
start wm openbox
start clipboard /usr/bin/python3 /usr/local/lib/openwork-clipboard-owner.py
start vnc x11vnc -localhost -display :99 -forever -shared -nopw -rfbport 5900 -noxdamage
ready bash -c 'exec 3<>/dev/tcp/127.0.0.1/5900'
start novnc websockify --web=/usr/share/novnc 127.0.0.1:6080 127.0.0.1:5900
ready curl -fsS http://127.0.0.1:6080/vnc.html
