#!/bin/bash
cd /tmp/zma
[ -f /tmp/wrA.pid ] && kill "$(cat /tmp/wrA.pid)" 2>/dev/null
[ -f /tmp/wrB.pid ] && kill "$(cat /tmp/wrB.pid)" 2>/dev/null
sleep 1
: > /tmp/wrA.log; : > /tmp/wrB.log
nohup npx wrangler dev --local --port 8791 --persist-to /tmp/zma/.wrangler/state --var AI_API_KEY:dummy > /tmp/wrA.log 2>&1 &
echo $! > /tmp/wrA.pid
nohup npx wrangler dev --local --port 8792 --persist-to /tmp/zma/.wrangler/state --var AI_API_KEY:dummy > /tmp/wrB.log 2>&1 &
echo $! > /tmp/wrB.pid
for i in $(seq 1 25); do sleep 2; a=$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:8791/api/public/settings); b=$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:8792/api/public/settings); [ "$a" = "200" ] && [ "$b" = "200" ] && break; done
echo "warm: A=$a B=$b"
echo "parallel 10 across both:"
pids=()
for i in $(seq 1 10); do
  if [ $((i % 2)) -eq 0 ]; then u="http://127.0.0.1:8791/api/public/ads?placement=home"; else u="http://127.0.0.1:8792/api/public/ads?placement=home"; fi
  ( curl -s -m 10 -o /dev/null -w "%{http_code} " "$u" ) & pids+=($!)
done
for p in "${pids[@]}"; do wait "$p"; done
echo
echo "=== A errors"; grep -iE "error|failed|locked|busy|schema" /tmp/wrA.log | head -12
echo "=== B errors"; grep -iE "error|failed|locked|busy|schema" /tmp/wrB.log | head -12
kill "$(cat /tmp/wrA.pid)" "$(cat /tmp/wrB.pid)" 2>/dev/null
echo END
