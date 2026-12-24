#!/bin/sh
# Run inside an isolated nginx:alpine container with no external network.
set -eu
[ -f /.dockerenv ] && [ -f /tls/cert.pem ] && [ -f /fixture/switch-hub.sh ] || exit 2
cd /etc/nginx/conf.d
cp /fixture/conf.d/02-plug-upstream.conf .
export CURL_CA_BUNDLE=/tls/cert.pem
dd if=/dev/zero of=/tmp/inflight bs=1024 count=128 2>/dev/null
cat >default.conf <<'EOF'
log_format edge_probe '$status $upstream_http_x_hub_instance_id';
map $uri $record_probe {
    default 0;
    /api/v1/health/ready 1;
}
server {
    listen 443 ssl;
    server_name hub.test;
    access_log /tmp/edge-probes edge_probe if=$record_probe;
    ssl_certificate /tls/cert.pem;
    ssl_certificate_key /tls/key.pem;
    location / {
        proxy_set_header X-Edge true;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_pass http://plug_server_upstream;
    }
}
server {
    listen 127.0.0.1:4000;
    add_header X-Hub-Instance-Id blue;
    location /socket.io/ {
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_pass http://127.0.0.1:4099;
    }
    location = /inflight { root /tmp; limit_rate 32k; }
    location / { return 200 blue; }
}
server { listen 127.0.0.1:4001; add_header X-Hub-Instance-Id green; return 200 green; }
server {
    listen 127.0.0.1:4002;
    add_header X-Hub-Instance-Id broken;
    if ($http_x_edge) { return 503; }
    return 200 broken;
}
EOF
cp /fixture/conf.d/00-connection-upgrade-map.conf .
nginx
switch() { sh /fixture/switch-hub.sh hub.test "$@"; }
assert_stable_edge() {
  if [ "$(tail -n 3 /tmp/edge-probes | grep -Fxc "200 $1")" != 3 ]; then
    echo "Unstable edge after switching to $1" >&2
    tail -n 3 /tmp/edge-probes >&2
    exit 1
  fi
}
drained() { sh /fixture/check-hub-drain.sh "$1"; }
request() { curl -q -fsS --max-time 2 --resolve hub.test:443:127.0.0.1 -d fixture https://hub.test/write; }
[ "$(request)" = blue ]
if drained 4000; then exit 1; fi
drained 4001
if switch 4000 blue 4001 unexpected; then exit 1; fi
[ "$(request)" = blue ]
(
  printf 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n'
  printf '\201\004blue'
  while [ ! -f /tmp/switched ]; do sleep 0.05; done
  printf '\201\005still\210\000'
) | nc -l -s 127.0.0.1 -p 4099 >/tmp/handshake &
sleep 0.2
curl -q -fsS --http1.1 --no-buffer --max-time 20 --resolve hub.test:443:127.0.0.1 \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' https://hub.test/socket.io/ -o /tmp/frames &
socket=$!
curl -q -fsS --max-time 15 --resolve hub.test:443:127.0.0.1 \
  https://hub.test/inflight -o /tmp/download &
transfer=$!
attempt=0
while [ ! -s /tmp/download ] || [ ! -s /tmp/frames ]; do
  attempt=$((attempt+1))
  [ "$attempt" -lt 100 ] || exit 1
  sleep 0.05
done
(
  while [ ! -f /tmp/done ]; do
    response=$(request)
    case "$response" in blue|green) echo "$response";; *) exit 1;; esac
    sleep 0.02
  done
) >/tmp/responses &
traffic=$!
switch 4000 blue 4001 green
assert_stable_edge green
[ "$(request)" = green ]
if drained 4000 >/tmp/drain 2>&1; then exit 1; fi
grep -q 'connections remain' /tmp/drain
touch /tmp/switched
wait "$socket"
printf '\201\004blue\201\005still\210\000' >/tmp/expected
cmp /tmp/frames /tmp/expected
echo "WebSocket frames preserved across reload"
kill -0 "$transfer"
wait "$transfer"
cmp /tmp/inflight /tmp/download
echo "In-flight transfer finished on the previous instance"
attempt=0
until drained 4000 >/tmp/drain 2>&1; do
  attempt=$((attempt+1))
  [ "$attempt" -lt 100 ] || { cat /tmp/drain; exit 1; }
  sleep 0.05
done
echo "Connection drain confirmed only after the WebSocket and transfer closed"
switch 4001 green 4000 blue
assert_stable_edge blue
touch /tmp/done
wait "$traffic"
grep -q blue /tmp/responses
grep -q green /tmp/responses
echo "Successful POST requests during forward and reverse switch: $(wc -l </tmp/responses)"
if switch 4000 blue 4002 broken >/tmp/result 2>&1; then exit 1; fi
grep -q 'Reverting upstream' /tmp/result
assert_stable_edge blue
[ "$(request)" = blue ]
cmp 02-plug-upstream.conf /fixture/conf.d/02-plug-upstream.conf
echo "Automatic rollback confirmed"
