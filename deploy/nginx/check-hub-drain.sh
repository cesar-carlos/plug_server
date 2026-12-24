#!/bin/sh
# Read-only check in the same Linux network namespace as the Hub. Never stop a process.
set -eu
export LC_ALL=C
die() { echo "$*" >&2; exit 1; }
[ "$#" = 1 ] || die "usage: check-hub-drain.sh previous_port"
port=$1
case "$port" in ''|0*|*[!0-9]*) die "invalid port";; esac
[ "$port" -ge 1024 ] && [ "$port" -le 65535 ] || die "invalid port"
cd /etc/nginx/conf.d
exec 9>.plug-switch.lock
flock -n 9 || die "switch in progress"
conf=02-plug-upstream.conf
[ -f "$conf" ] && [ ! -L "$conf" ] || die "missing dedicated upstream"
compact=$(sed 's/#.*//' "$conf" | tr -d '[:space:]')
active=$(printf '%s\n' "$compact" | sed -n 's/^upstreamplug_server_upstream{server127[.]0[.]0[.]1:\([0-9][0-9]*\);keepalive64;}$/\1/p')
[ -n "$active" ] && [ "$active" != "$port" ] || die "active or unknown upstream"
set -- /proc/net/tcp
if [ -e /proc/net/tcp6 ]; then set -- "$@" /proc/net/tcp6; fi
# Ignore LISTEN (0A) and TIME_WAIT (06). Count accepted sockets even when idle.
count=$(awk -v port="$(printf '%04X' "$port")" '
  FNR == 1 { if ($2 != "local_address") exit 1; next }
  $2 ~ (":" port "$") && $4 != "0A" && $4 != "06" { n++ }
  END { print n+0 }
' "$@") || die "TCP state unavailable"
[ "$count" = 0 ] || die "$count connections remain on port $port. Keep the previous Hub running."
echo "No open TCP sessions on port $port. Verify jobs, proxy workers and in-flight requests separately."
