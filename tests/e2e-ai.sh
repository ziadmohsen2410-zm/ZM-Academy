#!/usr/bin/env bash
# Local end-to-end test of the AI assistant path against a fake provider.
# Boot the worker with:  --var AI_API_URL:http://127.0.0.1:8790/ai --var AI_API_KEY:local-test-key-123456 --var AI_MODEL:fake-model
set -u
API=${API:-http://127.0.0.1:8788}
PASS=0; FAIL=0
ok(){ echo "PASS: $1"; PASS=$((PASS+1)); }
bad(){ echo "FAIL: $1"; FAIL=$((FAIL+1)); }
check(){ if [ "$2" = "$3" ]; then ok "$1 [$2]"; else bad "$1 [got $2 want $3]"; fi }
jget(){ python3 -c "import json;d=json.load(open('$1'));print($2)" 2>/dev/null; }
dbq(){ cd /tmp/zma/.tmp-test && /tmp/wr/node_modules/.bin/wrangler d1 execute zm-academy-local-db --local --config wrangler.toml --json --command "$1" 2>/dev/null | python3 -c "import json,sys;d=json.load(sys.stdin);print(d[0]['results'][0].get('v'))" 2>/dev/null; }
req(){ local m=$1 p=$2 t=$3 b=$4 o=$5
  if [ -n "$t" ]; then curl -s -o "$o" -w '%{http_code}' -X "$m" "$API$p" -H 'Content-Type: application/json' -H "Authorization: Bearer $t" ${b:+-d "$b"}
  else curl -s -o "$o" -w '%{http_code}' -X "$m" "$API$p" -H 'Content-Type: application/json' ${b:+-d "$b"}; fi; }
lastreq(){ python3 -c "import json;d=json.load(open('/tmp/ai-last-request.json'));print($1)" 2>/dev/null; }

req POST /api/admin/setup "" '{"setupKey":"local-setup-key-for-tests","username":"local_admin","password":"LocalAdminPass123!"}' /tmp/o.json >/dev/null
C=$(req POST /api/admin/login "" '{"username":"local_admin","password":"LocalAdminPass123!"}' /tmp/o.json); check "admin login" "$C" "200"
ADMIN=$(jget /tmp/o.json "d.get('token','')")

STU=""
for U in notif_student ai_student; do
  DEVTOKEN="ai-student-device-token-0000000000000001"
  [ "$U" = "notif_student" ] && DEVTOKEN="notif-student-device-token-00000000000001"
  C=$(req POST /api/students/login "" "{\"username\":\"$U\",\"password\":\"StudentPass123!\",\"deviceToken\":\"$DEVTOKEN\",\"deviceName\":\"Test Phone\"}" /tmp/o.json)
  if [ "$C" = "200" ]; then STU=$(jget /tmp/o.json "d.get('token','')"); break; fi
done
if [ -z "$STU" ]; then
  dbq "INSERT OR IGNORE INTO subjects(id,name,grade) VALUES(9001,'Logic','الصف الثاني الثانوي')" >/dev/null
  req POST /api/students/register "" '{"name":"طالب المساعد","phone":"01000008888","parent_phone":"01000008889","grade":"الصف الثاني الثانوي","school":"مدرسة الاختبار","governorate":"القاهرة","username":"ai_student","password":"StudentPass123!","subjects":[9001]}' /tmp/o.json >/dev/null
  SID=$(jget /tmp/o.json "d.get('student_id',0)")
  req POST "/api/admin/students/$SID/approval" "$ADMIN" '{"decision":"approved"}' /tmp/o.json >/dev/null
  DEV=$(req GET /api/admin/device-requests "$ADMIN" "" /tmp/o.json >/dev/null; jget /tmp/o.json "[x['id'] for x in d.get('requests',[]) if x.get('account_type')=='student'][0]")
  req POST "/api/admin/device-requests/$DEV/approve" "$ADMIN" '{}' /tmp/o.json >/dev/null
  C=$(req POST /api/students/login "" '{"username":"ai_student","password":"StudentPass123!","deviceToken":"ai-student-device-token-0000000000000001","deviceName":"Test Phone"}' /tmp/o.json)
  STU=$(jget /tmp/o.json "d.get('token','')")
fi
if [ -n "$STU" ]; then ok "student login"; else bad "student login"; fi

echo "--- a normal student question"
C=$(req POST /api/student/platform/ai "$STU" '{"prompt":"اشرح لي الدرس"}' /tmp/o.json)
check "student ai http" "$C" "200"
check "student ai text" "$(jget /tmp/o.json "d.get('text','').startswith('إجابة')")" "True"
check "student ai sends max_tokens" "$(lastreq "d.get('max_tokens')")" "500"
check "student ai sends the configured model" "$(lastreq "d.get('model')")" "fake-model"

echo "--- the provider fails"
C=$(req POST /api/student/platform/ai "$STU" '{"prompt":"FAIL please"}' /tmp/o.json)
check "student ai failure http" "$C" "502"
check "student ai failure code" "$(jget /tmp/o.json "d.get('code')")" "AI_UPSTREAM_ERROR"
check "student ai failure keeps the arabic sentence" "$(jget /tmp/o.json "'جرّب تاني' in d.get('error','')")" "True"
check "student ai failure carries the provider message" "$(jget /tmp/o.json "'API key not valid' in (d.get('detail') or {}).get('provider_message','')")" "True"
check "student ai failure carries the provider status" "$(jget /tmp/o.json "(d.get('detail') or {}).get('provider_status')")" "500"

echo "--- admin assistant"
C=$(req POST /api/admin/platform/ai "$ADMIN" '{"prompt":"لخص حالة المنصة","mode":"admin_assistant"}' /tmp/o.json)
check "admin ai http" "$C" "200"
check "admin ai sends max_tokens" "$(lastreq "d.get('max_tokens')")" "800"
C=$(req POST /api/admin/platform/ai "$ADMIN" '{"prompt":"FAIL please","mode":"admin_assistant"}' /tmp/o.json)
check "admin ai failure http" "$C" "502"
check "admin ai failure carries the provider message" "$(jget /tmp/o.json "'API key not valid' in (d.get('detail') or {}).get('provider_message','')")" "True"
C=$(req POST /api/admin/platform/ai "$ADMIN" '{"prompt":"اعمل الصفحة الرئيسية","mode":"builder"}' /tmp/o.json)
check "builder mode gets more room" "$(lastreq "d.get('max_tokens')")" "1400"

echo "--- no secret in the detail"
if grep -q "local-test-key-123456" /tmp/o.json; then bad "api key leaked in the response"; else ok "api key not in the response"; fi

echo "--- the answer streams instead of arriving all at once"
S=$(python3 /tmp/zma/tests/ai-stream-probe.py "$API/api/student/platform/ai" "$STU" "اشرح لي الدرس")
echo "student stream: $S"
check "stream content type" "$(echo "$S" | python3 -c "import json,sys;print('text/event-stream' in json.load(sys.stdin)['content_type'])")" "True"
check "stream status" "$(echo "$S" | python3 -c "import json,sys;print(json.load(sys.stdin)['status'])")" "200"
check "stream delivered text" "$(echo "$S" | python3 -c "import json,sys;d=json.load(sys.stdin);print(d['chars']>20)")" "True"
check "stream is progressive" "$(echo "$S" | python3 -c "import json,sys;d=json.load(sys.stdin);print(d['first_s'] is not None and d['last_s']-d['first_s']>0.5)")" "True"
check "first chunk is quick" "$(echo "$S" | python3 -c "import json,sys;d=json.load(sys.stdin);print(d['first_s']<0.6)")" "True"
A=$(python3 /tmp/zma/tests/ai-stream-probe.py "$API/api/admin/platform/ai" "$ADMIN" "لخص حالة المنصة" "admin_assistant")
echo "admin stream: $A"
check "admin stream progressive" "$(echo "$A" | python3 -c "import json,sys;d=json.load(sys.stdin);print(d['first_s'] is not None and d['last_s']-d['first_s']>0.5)")" "True"
check "admin stream delivered text" "$(echo "$A" | python3 -c "import json,sys;d=json.load(sys.stdin);print(d['chars']>20)")" "True"

echo "--- a provider failure on a streaming call is still JSON with the reason"
C=$(req POST /api/student/platform/ai "$STU" '{"prompt":"FAIL please","stream":true}' /tmp/o.json)
check "streaming failure http" "$C" "502"
check "streaming failure keeps the provider message" "$(jget /tmp/o.json "'API key not valid' in (d.get('detail') or {}).get('provider_message','')")" "True"

echo "RESULT pass=$PASS fail=$FAIL"
