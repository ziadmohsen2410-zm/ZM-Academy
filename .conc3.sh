#!/bin/bash
cd /tmp/zma
for f in /tmp/wrA.pid /tmp/wrB.pid; do [ -f $f ] && kill "$(cat $f)" 2>/dev/null; done
sleep 1
: > /tmp/wrA.log; : > /tmp/wrB.log
nohup npx wrangler dev --local --port 8791 --inspector-port 9231 --persist-to /tmp/zma/.wrangler/state --var AI_API_KEY:dummy > /tmp/wrA.log 2>&1 &
echo $! > /tmp/wrA.pid
nohup npx wrangler dev --local --port 8792 --inspector-port 9232 --persist-to /tmp/zma/.wrangler/state --var AI_API_KEY:dummy > /tmp/wrB.log 2>&1 &
echo $! > /tmp/wrB.pid
for i in $(seq 1 25); do sleep 2; a=$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:8791/api/public/settings); b=$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:8792/api/public/settings); [ "$a" = "200" ] && [ "$b" = "200" ] && break; done
echo "warm: A=$a B=$b"
pids=()
for i in $(seq 1 10); do
  if [ $((i % 2)) -eq 0 ]; then u="http://127.0.0.1:8791/api/public/ads?placement=home"; else u="http://127.0.0.1:8792/api/public/ads?placement=home"; fi
  ( curl -s -m 10 -o /dev/null -w "%{http_code} " "$u" ) & pids+=($!)
done
for p in "${pids[@]}"; do wait "$p"; done
echo
echo "=== A log tail"; tail -12 /tmp/wrA.log
echo "=== B log tail"; tail -12 /tmp/wrB.log
for f in /tmp/wrA.pid /tmp/wrB.pid; do kill "$(cat $f)" 2>/dev/null; done
echo END
