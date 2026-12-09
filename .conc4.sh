#!/bin/bash
cd /tmp/zma
for p in 8791 8792; do
  pid=$(ss -ltnp 2>/dev/null | grep ":$p " | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1)
  [ -n "$pid" ] && kill "$pid" 2>/dev/null && echo "killed $pid on $p"
done
sleep 2
: > /tmp/wrA.log; : > /tmp/wrB.log
nohup npx wrangler dev --local --port 8791 --inspector-port 9231 --persist-to /tmp/zma/.wrangler/state --var AI_API_KEY:dummy > /tmp/wrA.log 2>&1 &
nohup npx wrangler dev --local --port 8792 --inspector-port 9232 --persist-to /tmp/zma/.wrangler/state --var AI_API_KEY:dummy > /tmp/wrB.log 2>&1 &
for i in $(seq 1 25); do sleep 2; a=$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:8791/api/public/settings); b=$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:8792/api/public/settings); [ "$a" = "200" ] && [ "$b" = "200" ] && break; done
echo "warm: A=$a B=$b"
pids=()
for i in $(seq 1 12); do
  if [ $((i % 2)) -eq 0 ]; then u="http://127.0.0.1:8791/api/public/ads?placement=home"; else u="http://127.0.0.1:8792/api/public/ads?placement=home"; fi
  ( curl -s -m 10 -o /dev/null -w "%{http_code} " "$u" ) & pids+=($!)
done
for p in "${pids[@]}"; do wait "$p"; done
echo
echo "=== A non-200 + errors"; grep -E "GET /api/public/ads" /tmp/wrA.log | grep -v " 200 " | head -5; grep -iE "error|locked|busy|SCHEMA|Platform database" /tmp/wrA.log | head -8
echo "=== B non-200 + errors"; grep -E "GET /api/public/ads" /tmp/wrB.log | grep -v " 200 " | head -5; grep -iE "error|locked|busy|SCHEMA|Platform database" /tmp/wrB.log | head -8
for p in 8791 8792; do pid=$(ss -ltnp 2>/dev/null | grep ":$p " | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1); [ -n "$pid" ] && kill "$pid" 2>/dev/null; done
echo END
