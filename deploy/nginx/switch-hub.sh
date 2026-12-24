#!/bin/sh
# For the dedicated single-backend template only. Never stop either process.
set -eu
export LC_ALL=C
umask 077
die() { echo "$*" >&2; exit 1; }
[ "$#" = 5 ] || die "usage: switch-hub.sh hostname old_port old_id new_port new_id"
host=$1 old=$2 before=$3 next=$4 after=$5
case "$host" in ''|*[!a-zA-Z0-9.-]*|-*) die "invalid hostname";; esac
for id in "$before" "$after"; do
  case "$id" in ''|*[!a-zA-Z0-9_.-]*) die "invalid instance id";; esac
done
for port in "$old" "$next"; do
  case "$port" in ''|0*|*[!0-9]*) die "invalid port";; esac
  [ "$port" -ge 1024 ] && [ "$port" -le 65535 ] || die "invalid port"
done
[ "$old" != "$next" ] && [ "$before" != "$after" ] || die "distinct instances required"
cd /etc/nginx/conf.d
exec 9>.plug-switch.lock
flock -n 9 || die "another switch is running"
conf=02-plug-upstream.conf
[ -f "$conf" ] && [ ! -L "$conf" ] || die "expected a dedicated upstream file"
compact=$(sed 's/#.*//' "$conf" | tr -d '[:space:]')
[ "$compact" = "upstreamplug_server_upstream{server127.0.0.1:$old;keepalive64;}" ] ||
  die "unexpected upstream or stale port"
dir=$(mktemp -d .plug-switch.XXXXXX)
changed=no
probe() {
  wanted=$1 url=$2
  status=$(curl -q --noproxy '*' --resolve "$host:443:127.0.0.1" --max-time 2 -sS \
    -H "Host: $host" -D "$dir/headers" -o /dev/null -w '%{http_code}' "$url/api/v1/health/ready") || return 1
  [ "$status" = 200 ] && awk -v wanted="$wanted" '
    tolower($1)=="x-hub-instance-id:" {sub(/\r$/, ""); n++; if (NF==2 && ("id:" $2)==("id:" wanted)) ok=1}
    END {exit !(n==1 && ok)}' "$dir/headers"
}
wait_edge() {
  count=0
  consecutive=0
  # Old and new workers can both accept fresh TLS connections during a reload.
  # Sample independent connections within the original 15-probe budget.
  while [ "$count" -lt 15 ]; do
    if probe "$1" "https://$host"; then
      consecutive=$((consecutive+1))
      if [ "$consecutive" -eq 3 ]; then return 0; fi
    else
      consecutive=0
    fi
    count=$((count+1))
    sleep 0.2
  done
  return 1
}
finish() {
  rc=$?
  trap - EXIT HUP INT TERM
  if [ "$changed" = yes ]; then
    echo "Reverting upstream" >&2
    if ! (mv -f "$dir/previous" "$conf" && nginx -t && nginx -s reload && wait_edge "$before"); then
      die "Rollback unverified. Keep both instances running and inspect $dir"
    fi
    rc=1
  fi
  rm -f "$dir/headers" "$dir/previous" "$dir/candidate"
  rmdir "$dir"
  exit "$rc"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM
nginx -t
probe "$before" "http://127.0.0.1:$old" && probe "$before" "https://$host" || die "active instance mismatch"
probe "$after" "http://127.0.0.1:$next" || die "candidate unavailable"
cp -p "$conf" "$dir/previous"
cp -p "$conf" "$dir/candidate"
sed "/^[[:space:]]*server[[:space:]]/s/127[.]0[.]0[.]1:$old;/127.0.0.1:$next;/" "$conf" >"$dir/candidate"
candidate=$(sed 's/#.*//' "$dir/candidate" | tr -d '[:space:]')
[ "$candidate" = "upstreamplug_server_upstream{server127.0.0.1:$next;keepalive64;}" ] ||
  die "unsupported template layout"
changed=yes
mv -f "$dir/candidate" "$conf"
nginx -t
nginx -s reload
wait_edge "$after" || die "candidate not verified through TLS"
probe "$after" "http://127.0.0.1:$next" || die "candidate lost readiness"
changed=no
echo "Active upstream $after. Keep $before running until all old connections drain."
echo "Before retiring it, run sh deploy/nginx/check-hub-drain.sh $old in the Hub network namespace and verify pending jobs."
