#!/bin/bash
cd /tmp/zma
[ -f /tmp/wr.pid ] && kill "$(cat /tmp/wr.pid)" 2>/dev/null && sleep 1
: > /tmp/wr4.log
nohup npx wrangler dev --local --port 8787 --var AI_API_KEY:dummy > /tmp/wr4.log 2>&1 &
echo $! > /tmp/wr.pid
c=000
for i in $(seq 1 25); do sleep 2; c=$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/api/public/settings); [ "$c" = "200" ] && break; done
echo "warm single: $c"
run_parallel () {
  local url="$1" n="$2" pids=() codes=""
  for i in $(seq 1 "$n"); do
    ( curl -s -m 10 -o /dev/null -w "%{http_code} " "$url" ) &
    pids+=($!)
  done
  for p in "${pids[@]}"; do wait "$p"; done
  echo
}
echo "parallel 12 ads:"; run_parallel "http://127.0.0.1:8787/api/public/ads?placement=home" 12
echo "parallel 12 settings:"; run_parallel "http://127.0.0.1:8787/api/public/settings" 12
echo "=== log errors"; grep -iE "error|failed|locked|busy" /tmp/wr4.log | head -20
kill "$(cat /tmp/wr.pid)" 2>/dev/null
echo END
