#!/bin/bash
cd /tmp/zma
killport () { pid=$(ss -ltnp 2>/dev/null | grep ":$1 " | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1); [ -n "$pid" ] && kill "$pid" 2>/dev/null; }
killport 8787; sleep 1
nohup npx wrangler dev --local --port 8787 --var AI_API_KEY:dummy > /tmp/wrm.log 2>&1 &
for i in $(seq 1 40); do sleep 1; c=$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/api/public/settings); [ "$c" = "200" ] && break; done
J='content-type: application/json'
A=$(curl -s -X POST http://127.0.0.1:8787/api/admin/login -H "$J" -d '{"username":"localadmin","password":"LocalAdmin!2026"}' | jq -r '.token')
for r in 811 812; do echo "review $r: $(curl -s -X POST -H "Authorization: Bearer $A" -H "$J" -d '{"decision":"approved"}' http://127.0.0.1:8787/api/admin/platform/teacher-content/deletion-requests/$r/review)"; done
killport 8787
