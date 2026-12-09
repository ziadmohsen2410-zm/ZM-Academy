#!/bin/bash
cd /tmp/zma
if [ -f /tmp/wr.pid ]; then kill "$(cat /tmp/wr.pid)" 2>/dev/null; sleep 1; fi
nohup npx wrangler dev --local --port 8787 --var AI_API_KEY:dummy > /tmp/wr3.log 2>&1 &
echo $! > /tmp/wr.pid
for i in $(seq 1 30); do sleep 2; c=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/api/public/settings); [ "$c" = "200" ] && { echo ready; break; }; done
J='content-type: application/json'
A=$(curl -s -X POST http://127.0.0.1:8787/api/admin/login -H "$J" -d '{"username":"localadmin","password":"LocalAdmin!2026"}' | jq -r '.token')
DEV=$(python3 -c "print('d'*40)")
echo "teacher login 1: $(curl -s -X POST http://127.0.0.1:8787/api/admin/login -H "$J" -d "{\"username\":\"teacher_a\",\"password\":\"LocalAdmin!2026\",\"deviceToken\":\"$DEV\",\"deviceName\":\"test\"}" | head -c 220)"
echo "device requests: $(curl -s -H "Authorization: Bearer $A" http://127.0.0.1:8787/api/admin/device-requests | head -c 300)"
RID=$(curl -s -H "Authorization: Bearer $A" http://127.0.0.1:8787/api/admin/device-requests | jq -r '(.requests // .devices // [])[0].id // empty')
echo "approve device $RID: $(curl -s -X POST -H "Authorization: Bearer $A" "http://127.0.0.1:8787/api/admin/device-requests/$RID/approve" | head -c 200)"
T=$(curl -s -X POST http://127.0.0.1:8787/api/admin/login -H "$J" -d "{\"username\":\"teacher_a\",\"password\":\"LocalAdmin!2026\",\"deviceToken\":\"$DEV\",\"deviceName\":\"test\"}" | jq -r '.token // empty')
echo "teacher token len ${#T}"
echo "--- teacher role gates"
for p in "/api/admin/materials/501/download" "/api/admin/materials" "/api/admin/platform/teacher-content/submissions/701/file" "/api/admin/platform/teacher-portal/me" "/api/admin/platform/teacher-portal/content" "/api/admin/platform/teacher-portal/roster"; do
  echo "  $p -> $(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $T" "http://127.0.0.1:8787$p")"
done
echo "--- admin review paths"
for r in 801 802 803; do echo "review $r: $(curl -s -X POST -H "Authorization: Bearer $A" -H "$J" -d '{"decision":"approved"}' http://127.0.0.1:8787/api/admin/platform/teacher-content/deletion-requests/$r/review | head -c 220)"; done
echo "review 801 again: $(curl -s -X POST -H "Authorization: Bearer $A" -H "$J" -d '{"decision":"approved"}' http://127.0.0.1:8787/api/admin/platform/teacher-content/deletion-requests/801/review | head -c 160)"
echo "--- hard delete 504 with pending request 804"
echo "delete: $(curl -s -X DELETE -H "Authorization: Bearer $A" -H "$J" -d '{"id":504}' http://127.0.0.1:8787/api/admin/materials | head -c 200)"
echo "--- account delete teacher 903 (owns 503)"
curl -s -X POST -H "Authorization: Bearer $A" http://127.0.0.1:8787/api/admin/platform/users/teacher/903/archive > /dev/null
echo "delete: $(curl -s -X DELETE -H "Authorization: Bearer $A" http://127.0.0.1:8787/api/admin/platform/users/teacher/903 | head -c 320)"
kill "$(cat /tmp/wr.pid)" 2>/dev/null
echo DONE
