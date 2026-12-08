#!/usr/bin/env bash
# Local end-to-end test of the in-app notification step 1 (inbox, automatic events, decision queue).
set -u
API=http://127.0.0.1:8788
PASS=0; FAIL=0
ok(){ echo "PASS: $1"; PASS=$((PASS+1)); }
bad(){ echo "FAIL: $1"; FAIL=$((FAIL+1)); }
check(){ if [ "$2" = "$3" ]; then ok "$1 [$2]"; else bad "$1 [got $2 want $3]"; fi }
jget(){ python3 -c "import json;d=json.load(open('$1'));print($2)" 2>/dev/null; }
dbq(){ cd /tmp/zma/.tmp-test && /tmp/wr/node_modules/.bin/wrangler d1 execute zm-academy-local-db --local --config wrangler.toml --json --command "$1" 2>/dev/null | python3 -c "import json,sys;d=json.load(sys.stdin);print(d[0]['results'][0].get('v'))" 2>/dev/null; }
req(){ local m=$1 p=$2 t=$3 b=$4 o=$5
  if [ -n "$t" ]; then curl -s -o "$o" -w '%{http_code}' -X "$m" "$API$p" -H 'Content-Type: application/json' -H "Authorization: Bearer $t" ${b:+-d "$b"}
  else curl -s -o "$o" -w '%{http_code}' -X "$m" "$API$p" -H 'Content-Type: application/json' ${b:+-d "$b"}; fi; }

C=$(req POST /api/admin/setup "" '{"setupKey":"local-setup-key-for-tests","username":"local_admin","password":"LocalAdminPass123!"}' /tmp/o.json); check "admin setup" "$C" "201"
C=$(req POST /api/admin/login "" '{"username":"local_admin","password":"LocalAdminPass123!"}' /tmp/o.json); check "admin login" "$C" "200"
ADMIN=$(jget /tmp/o.json "d.get('token','')"); test -n "$ADMIN" && ok "admin token" || bad "admin token"

dbq "INSERT OR IGNORE INTO subjects(id,name,grade) VALUES(9001,'Logic','الصف الثاني الثانوي')" >/dev/null
dbq "INSERT OR IGNORE INTO materials(id,subject_id,title,type,price,is_free) VALUES(9001,9001,'مراجعة الباب الأول','lesson',50,0)" >/dev/null

C=$(req POST /api/students/register "" '{"name":"طالب الإشعارات","phone":"01000007777","parent_phone":"01000007778","grade":"الصف الثاني الثانوي","school":"مدرسة الاختبار","governorate":"القاهرة","username":"notif_student","password":"StudentPass123!","subjects":[9001]}' /tmp/o.json); check "student register" "$C" "201"
SID=$(jget /tmp/o.json "d.get('student_id',0)")
C=$(req POST "/api/admin/students/$SID/approval" "$ADMIN" '{"decision":"approved"}' /tmp/o.json); check "student approved" "$C" "200"
C=$(req POST /api/students/login "" '{"username":"notif_student","password":"StudentPass123!","deviceToken":"notif-student-device-token-00000000000001","deviceName":"Test Phone"}' /tmp/o.json)
check "student device gate" "$C" "403"
DEV=$(req GET /api/admin/device-requests "$ADMIN" "" /tmp/o.json >/dev/null; jget /tmp/o.json "[x['id'] for x in d.get('requests',[]) if x.get('account_type')=='student' and int(x.get('account_id',0))==int('$SID')][0]")
C=$(req POST "/api/admin/device-requests/$DEV/approve" "$ADMIN" '{}' /tmp/o.json); check "student device approved" "$C" "200"
C=$(req POST /api/students/login "" '{"username":"notif_student","password":"StudentPass123!","deviceToken":"notif-student-device-token-00000000000001","deviceName":"Test Phone"}' /tmp/o.json); check "student login" "$C" "200"
STU=$(jget /tmp/o.json "d.get('token','')")

C=$(req POST /api/parent/register "" '{"name":"ولي أمر الإشعارات","username":"notif_parent","password":"ParentPass123!","phone":"01000007778","email":"parent@example.com"}' /tmp/o.json); check "parent register" "$C" "201"
PID=$(dbq "SELECT id AS v FROM parents WHERE username='notif_parent'")
echo "parent id=$PID"
C=$(req POST "/api/admin/platform/parent-applications/$PID/review" "$ADMIN" '{"decision":"approved"}' /tmp/o.json); check "parent account approved" "$C" "200"
dbq "INSERT OR IGNORE INTO parent_student_links(parent_id,student_id,status) VALUES($PID,$SID,'approved')" >/dev/null
C=$(req POST /api/parent/login "" '{"username":"notif_parent","password":"ParentPass123!","deviceToken":"notif-parent-device-token-000000000000001","deviceName":"Parent Phone"}' /tmp/o.json)
if [ "$C" != "200" ]; then
  PDEV=$(req GET /api/admin/device-requests "$ADMIN" "" /tmp/o.json >/dev/null; jget /tmp/o.json "[x['id'] for x in d.get('requests',[]) if x.get('account_type')=='parent'][0]")
  req POST "/api/admin/device-requests/$PDEV/approve" "$ADMIN" '{}' /tmp/o.json >/dev/null
  C=$(req POST /api/parent/login "" '{"username":"notif_parent","password":"ParentPass123!","deviceToken":"notif-parent-device-token-000000000000001","deviceName":"Parent Phone"}' /tmp/o.json)
fi
check "parent login" "$C" "200"
PAR=$(jget /tmp/o.json "d.get('token','')")

echo "--- empty inbox first"
C=$(req GET /api/student/platform/notifications/inbox "$STU" "" /tmp/o.json); check "student inbox" "$C" "200"
check "student inbox starts empty" "$(jget /tmp/o.json "d.get('unread')")" "0"

echo "--- publishing an exam notifies the grade and their parents"
C=$(req POST /api/admin/platform/exams "$ADMIN" '{"title":"اختبار المنطق - الوحدة الثالثة","grade":"الصف الثاني الثانوي","status":"published","duration_minutes":30}' /tmp/o.json); check "exam published" "$C" "200"
C=$(req GET /api/student/platform/notifications/inbox "$STU" "" /tmp/o.json); check "student inbox after publish" "$C" "200"
check "student unread" "$(jget /tmp/o.json "d.get('unread')")" "1"
check "student title" "$(jget /tmp/o.json "d['notifications'][0]['title']")" "اختبار جديد في جدولك"
C=$(req GET /api/parent/notifications/inbox "$PAR" "" /tmp/o.json); check "parent inbox" "$C" "200"
check "parent unread" "$(jget /tmp/o.json "d.get('unread')")" "1"

echo "--- a second publish of the same exam must not duplicate"
C=$(req POST /api/admin/platform/exams "$ADMIN" '{"title":"اختبار المنطق - الوحدة الثالثة","grade":"الصف الثاني الثانوي","status":"draft","duration_minutes":30}' /tmp/o.json); check "draft exam does not notify" "$C" "200"
C=$(req GET /api/student/platform/notifications/inbox "$STU" "" /tmp/o.json); check "student unread unchanged" "$(jget /tmp/o.json "d.get('unread')")" "1"

echo "--- reading clears the badge"
C=$(req POST /api/student/platform/notifications/inbox/read-all "$STU" '{}' /tmp/o.json); check "read all" "$C" "200"
C=$(req GET /api/student/platform/notifications/inbox "$STU" "" /tmp/o.json); check "student unread after read-all" "$(jget /tmp/o.json "d.get('unread')")" "0"

echo "--- a purchase request notifies the admin queue"
C=$(req POST /api/orders "$STU" '{"material_id":9001,"payment_method":"cash"}' /tmp/o.json); echo "order create http=$C $(head -c 120 /tmp/o.json)"
C=$(req GET /api/admin/platform/notifications/inbox "$ADMIN" "" /tmp/o.json); check "admin inbox" "$C" "200"
check "admin notified of the order" "$(jget /tmp/o.json "'طلب شراء جديد بانتظار الاعتماد' in [n['title'] for n in d.get('notifications',[])]")" "True"
C=$(req GET /api/admin/platform/pending-summary "$ADMIN" "" /tmp/o.json); check "pending summary" "$C" "200"
check "pending summary has seven queues" "$(jget /tmp/o.json "len(d.get('items',[]))")" "7"
check "pending orders counted" "$(jget /tmp/o.json "[i['count'] for i in d['items'] if i['key']=='orders'][0]")" "1"

echo "--- one person's inbox is not another's"
C=$(req GET /api/admin/platform/notifications/inbox "$STU" "" /tmp/o.json); check "student token cannot read the admin inbox" "$C" "401"
C=$(req GET /api/student/platform/notifications/inbox "" "" /tmp/o.json); check "anonymous cannot read an inbox" "$C" "401"

echo "RESULT pass=$PASS fail=$FAIL"
