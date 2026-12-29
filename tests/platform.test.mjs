import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("rate-limit cleanup is sampled instead of running a table scan on every request", () => {
  const worker = read("worker.js");
  const ensureStart = worker.indexOf("async function ensureApiRateLimitTable");
  const ensureEnd = worker.indexOf("\nasync function maybeCleanupApiRateLimitTable", ensureStart);
  const ensure = worker.slice(ensureStart, ensureEnd);
  assert.notEqual(ensureStart, -1);
  assert.doesNotMatch(ensure, /DELETE FROM api_rate_limits/);
  assert.match(worker, /if \(Math\.random\(\) >= 1 \/ 1024\) return;/);
  assert.match(worker, /await maybeCleanupApiRateLimitTable\(env, now\)/);
});

test("deployment workflows pin Wrangler and scope issue-write permission to reporting job", () => {
  const deploy = read(".github/workflows/deploy-worker.yml");
  const preview = read(".github/workflows/preview-smoke.yml");
  assert.match(deploy, /npm install --global wrangler@4\.169\.1/);
  assert.match(preview, /npm install --global wrangler@4\.169\.1/);
  assert.match(preview, /npx --yes wrangler@4\.169\.1/);
  assert.match(deploy, /report-deployment:[\s\S]*?permissions:\s*issues: write/);
  assert.doesNotMatch(deploy.slice(0, deploy.indexOf("jobs:")), /issues: write/);
});

const read = (name) => fs.readFileSync(path.join(process.cwd(), name), "utf8");

test("all primary platform files are present", () => {
  for (const file of [
    "worker.js", "admin.html", "student.html", "parent.html",
    "index.html", "login.html", "register.html", "teacher-register.html", "migrations/001_platform_core.sql"
  ]) assert.ok(fs.existsSync(path.join(process.cwd(), file)), "Missing " + file);
});

test("official curriculum references are editable, published, and rendered from homepage settings", () => {
  const worker = read("worker.js");
  const admin = read("admin.html");
  const home = read("index.html");
  assert.match(worker, /officialReferences/);
  assert.match(worker, /const mediaUrl = `\$\{new URL\(request\.url\)\.origin\}\/api\/media\//);
  assert.ok(admin.includes('id="sec-curriculum"'));
  assert.ok(admin.includes("loadOfficialReferences"));
  assert.ok(admin.includes("saveOfficialReferences"));
  assert.ok(admin.includes("data-pdf-file"));
  assert.ok(home.includes("s.officialReferences"));
  assert.ok(home.includes("cards.replaceChildren()"));
});

test("admin dashboard sections exist for core platform tools", () => {
  const admin = read("admin.html");
  for (const id of [
    "sec-dashboard", "sec-students", "sec-parents", "sec-exams",
    "sec-ads", "sec-notifications", "sec-pages", "sec-theme",
    "sec-ai", "sec-media", "sec-roles", "sec-backups", "sec-audit"
  ]) assert.ok(admin.includes('id="' + id + '"'), "Missing admin section " + id);
});


test("Security Center is permission-gated and exposes aggregate signals without session tokens or raw IPs", () => {
  const worker = read("worker.js");
  const admin = read("admin.html");
  const start = worker.indexOf("path==='/api/admin/platform/security/overview'");
  const end = worker.indexOf("// Dashboard stats", start);
  assert.notEqual(start, -1, "Security Center API route must exist");
  const route = worker.slice(start, end);
  assert.ok(route.includes("hasPerm(admin.role,'audit')"));
  assert.ok(route.includes("admin_sessions"));
  assert.ok(route.includes("student_sessions"));
  assert.ok(route.includes("parent_sessions"));
  assert.ok(route.includes("api_rate_limits"));
  assert.ok(route.includes("recent_activity"));
  assert.doesNotMatch(route, /SELECT\\s+.*token_hash|CF-Connecting-IP/i);
  assert.ok(admin.includes('id="sec-security"'));
  assert.ok(admin.includes("/api/admin/platform/security/overview"));
  assert.ok(admin.includes("security:'audit'"));
});

test("paid ads routes may safely add legacy advertiser and pricing columns", () => {
  const worker = read("worker.js");
  const helperStart = worker.indexOf("async function ensureColumn");
  const helperEnd = worker.indexOf("\n  }", helperStart);
  const helper = worker.slice(helperStart, helperEnd);
  assert.ok(helper.includes("'ads'"), "Ads must be an approved target for the guarded column migration");
  const routeStart = worker.indexOf("if (path==='/api/admin/platform/ads')");
  const routeEnd = worker.indexOf("// Notifications", routeStart);
  const route = worker.slice(routeStart, routeEnd);
  assert.ok(route.includes("ensureColumn(env,'ads','advertiser_name'"));
  assert.ok(route.includes("ensureColumn(env,'ads','price_egp'"));
});

test("worker exposes the platform routes used by the admin and student areas", () => {
  const worker = read("worker.js");
  for (const route of [
    "/api/admin/platform/pages", "/api/admin/platform/ads",
    "/api/admin/platform/notifications", "/api/admin/platform/roles",
    "/api/admin/platform/backup/export", "/api/admin/platform/media",
    "/api/admin/platform/exams", "exam-questions",
    "/api/student/platform/notifications", "/api/student/platform/exams",
    "/api/student/platform/ai", "/api/parent/login"
  ]) assert.ok(worker.includes(route), "Worker route missing: " + route);
});

test("admin permission helpers initialize before route handlers can invoke the role guard", () => {
  const worker = read("worker.js");
  const permissions = worker.indexOf("const hasPerm =");
  const route = worker.indexOf("async function route(");
  assert.notEqual(permissions, -1, "Permission helper must exist");
  assert.notEqual(route, -1, "Worker route must exist");
  assert.ok(permissions < route, "Permission helpers must initialize before the first request enters route()");
});

test("student area includes notifications, exams, and AI integration", () => {
  const student = read("student.html");
  for (const route of [
    "/api/student/platform/notifications",
    "/api/student/platform/exams",
    "/api/student/platform/ai"
  ]) assert.ok(student.includes(route), "Student integration missing: " + route);
});

test("admin content forms send every field required by the Worker", () => {
  const admin = read("admin.html");
  assert.match(admin, /id="matType"/, "Material type selector is required");
  assert.ok(admin.includes("type:$('#matType').value"), "Material creation must send type");
  assert.match(admin, /id="matSubjectId"/, "Materials must select an existing subject");
  assert.ok(admin.includes("اختر المادة"), "Subject selector must have a clear prompt");
  assert.match(admin, /if\(!name\|\|!grade\)/, "Subject creation must validate grade");
});

test("admin materials listing safely adds the file_key column on older D1 databases", () => {
  const worker = read("worker.js");
  const start = worker.indexOf('if (method === "GET" && path === "/api/admin/materials")');
  const end = worker.indexOf("// أرشفة درس أو استعادته", start);
  assert.notEqual(start, -1, "Admin materials listing route must exist");
  const route = worker.slice(start, end);
  assert.ok(route.includes('ensureColumn(env, "materials", "file_key", "TEXT")'));
  assert.ok(route.indexOf('ensureColumn(env, "materials", "file_key", "TEXT")') < route.indexOf("SELECT m.id"));
  assert.ok(route.includes("await ensureArchivedMaterialsTable(env)"));
});

test("admin can archive and restore subjects and materials without deleting records", () => {
  const admin = read("admin.html");
  const worker = read("worker.js");
  assert.match(admin, /api\/admin\/subjects\/\$\{id\}\/\$\{action\}/);
  assert.match(admin, /api\/admin\/materials\/\$\{id\}\/\$\{action\}/);
  assert.ok(worker.includes('^\\/api\\/admin\\/subjects\\/(\\d+)\\/(archive|restore)$'));
  assert.ok(worker.includes('^\\/api\\/admin\\/materials\\/(\\d+)\\/(archive|restore)$'));
  assert.ok(worker.includes('/api\\/admin\\/materials\\/(\\d+)\\/download$'), 'admin material download route');
});

test("private provider credentials are not embedded in public pages", () => {
  for (const file of ["index.html", "welcome.html", "login.html", "register.html", "admin.html", "student.html", "parent.html"]) {
    const source = fs.readFileSync(path.join(process.cwd(), file), "utf8");
    assert.doesNotMatch(source, /(?:AI_API_KEY|GITHUB_STORAGE_TOKEN)\s*[:=]\s*["'][^"']{8,}/, "Possible secret embedded in " + file);
  }
});

test("platform schema bootstrap does not silently swallow table, index, or role initialization failures", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes("'PLATFORM_SCHEMA_TABLE_ERROR'"));
  assert.ok(worker.includes("'PLATFORM_SCHEMA_INDEX_ERROR'"));
  assert.ok(worker.includes("PLATFORM_SCHEMA_ROLE_SEED_ERROR:"));
  assert.ok(worker.includes("async function runSchemaStatements(env, statements, logLabel, what)"));
  assert.ok(worker.includes("await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)))"));
  assert.match(worker, /throw new Error\(`Platform database setup failed while creating schema \$\{what\}/);
  assert.ok(worker.includes("Required database table is missing:"));
});

test("legacy column extension SQL is not documented or exposed as a repeatable manual migration", () => {
  const legacy = read("migrations/002_column_extensions.sql");
  const deployment = read("docs/DEPLOYMENT.md");
  const secrets = read("docs/CLOUDFLARE-D1-SECRETS.md");
  const executableSql = legacy.replace(/^\s*--.*$/gm, "");
  assert.doesNotMatch(executableSql, /\bALTER\s+TABLE\b/i);
  assert.match(legacy, /DO NOT EXECUTE/i);
  assert.match(deployment, /لا تنفّذ.*002_column_extensions\.sql.*يدويًا/s);
  assert.match(secrets, /لا تنفّذ.*002_column_extensions\.sql/s);
});

test("the platform core migration is additive and repeat-safe by declaration", () => {
  const sql = read("migrations/001_platform_core.sql");
  assert.doesNotMatch(sql, /\bDROP\s+(?:TABLE|COLUMN|INDEX)\b|\bDELETE\s+FROM\b|\bTRUNCATE\b/i);
  assert.match(sql, /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+roles/i);
  assert.match(sql, /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+exams/i);
});

test("admin can schedule notifications with validated local-to-UTC timestamps", () => {
  const worker = read("worker.js");
  const admin = read("admin.html");
  assert.ok(admin.includes('id="notifSchedule"'));
  assert.ok(admin.includes("new Date(schedule).toISOString()"));
  assert.ok(worker.includes("scheduledAt&&!Number.isFinite(Date.parse(scheduledAt.replace(' ','T')+'Z'))"));
  assert.ok(worker.includes("scheduledAt?null:nowIso()"));
});

test("parent portal does not expose partial or hidden exam scores", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes("CASE WHEN a.status='graded' AND e.show_results<>0 THEN a.score ELSE NULL END AS score"));
  assert.ok(worker.includes("CASE WHEN a.status='graded' AND e.show_results<>0 THEN a.max_score ELSE NULL END AS max_score"));
});

test("parent portal receives parent-targeted notifications and can mark them read", () => {
  const worker = read("worker.js");
  const parent = read("parent.html");
  assert.ok(worker.includes("path==='/api/parent/notifications'"));
  assert.ok(worker.includes("n.audience_type IN ('parents','all')"));
  assert.ok(worker.includes("r.user_type='parent'"));
  assert.ok(parent.includes('id="parentNotifications"'));
  assert.ok(parent.includes("loadParentNotifications()"));
  assert.ok(parent.includes("/api/parent/notifications/"));
});

test("notification creation validates supported audiences and target values", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes("!['all','students','parents','student','grade'].includes(audienceType)"));
  assert.ok(worker.includes("!/^\\d+$/.test(audienceValue)"));
  assert.ok(worker.includes("audienceType==='grade'&&!audienceValue"));
});

test("a broadcast send resolves its audience and pushes to their devices", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("if (path==='/api/admin/platform/notifications')");
  const end = worker.indexOf("if (path==='/api/admin/platform/parent-applications')", start);
  const route = worker.slice(start, end);
  assert.ok(route.includes('await broadcastRecipients(env,audienceType,audienceValue)'));
  assert.ok(route.includes('sendFcmForRecipients(env,recipients,pushPayload,ctx)'));
  assert.ok(route.includes('sendWebPushForRecipients(env,recipients,pushPayload,ctx)'));
  assert.ok(route.includes('recipients:recipients.length'));
});

test("the combined audience reaches students and parents together", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("async function broadcastRecipients");
  const end = worker.indexOf("async function notifyStudentAndParents", start);
  const fn = worker.slice(start, end);
  assert.ok(fn.includes("if(audienceType==='all'){ for(const id of await activeStudents()) add('student',id); for(const id of await activeParents()) add('parent',id); }"));
  assert.ok(fn.includes("else if(audienceType==='students')"));
});

test("scheduled student notifications remain hidden until their scheduled time", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("if (method==='GET' && path==='/api/student/platform/notifications')");
  const end = worker.indexOf("if (method==='POST' && /^\\/api\\/student\\/platform\\/notifications",start);
  const route = worker.slice(start,end);
  assert.ok(route.includes("n.scheduled_at IS NULL OR datetime(n.scheduled_at)<=datetime('now')"));
});

test("student notifications are scoped to broadcast, matching student, or matching grade", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("if (method==='GET' && path==='/api/student/platform/notifications')");
  assert.notEqual(start, -1, "Student notifications route must exist");
  const end = worker.indexOf("if (method==='POST' && /^\\/api\\/student\\/platform\\/notifications", start);
  const route = worker.slice(start, end === -1 ? start + 1800 : end);
  assert.ok(route.includes("n.audience_type='all'"));
  assert.ok(route.includes("n.audience_type='student' AND n.audience_value=CAST(? AS TEXT)"));
  assert.ok(route.includes("n.audience_type='grade'"));
  assert.ok(!route.includes("audience_type IN ('all','student')"));
});

test("legacy favorites schema is upgraded before favorite queries use created_at", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("async function ensureStudentLearningTables");
  const end = worker.indexOf("\nasync function route", start);
  const helper = worker.slice(start, end);
  assert.ok(helper.includes('ensureLocalColumn("student_favorites", "created_at", "TEXT")'));
  assert.ok(helper.includes("UPDATE student_favorites"));
  assert.ok(helper.includes("tableColumns(env, table)"));
  assert.ok(helper.includes("Student learning schema verification failed"));
});

test("student preferences accept only supported themes, colors, and font sizes", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes("const normalizeStudentPreferences = (value) =>"));
  assert.ok(worker.includes("/^#[0-9a-fA-F]{6}$/"));
  assert.ok(worker.includes("['dark','light'].includes(raw.mode)"));
  assert.ok(worker.includes("['normal','large','xlarge'].includes(raw.fontSize)"));
  assert.ok(worker.includes("cleanPreferences(body?.preferences)"));
  assert.ok(worker.includes("Student preferences must be handled before the generic"));
  const helperStart = worker.indexOf("async function ensureStudentLearningTables");
  const helperEnd = worker.indexOf("\nasync function route", helperStart);
  const learningHelper = worker.slice(helperStart, helperEnd);
  assert.ok(learningHelper.includes("tableColumns(env, table)"));
  assert.ok(learningHelper.includes('ensureLocalColumn("student_material_progress", "completed_at", "TEXT")'));
  assert.ok(!learningHelper.includes("ensureColumn("), "Module-level learning helper must not call route-scoped schema helper");
});

test("purchase requests record a manually reviewed payment method and reference", () => {
  const worker = read("worker.js");
  const student = read("student.html");
  const admin = read("admin.html");
  assert.ok(worker.includes('["cash", "wallet"].includes(paymentMethod)'));
  assert.ok(!worker.includes('["cash", "wallet", "bank_card"].includes(paymentMethod)'));
  assert.ok(worker.includes("payment_method, payment_reference"));
  assert.ok(worker.includes("o.payment_method, o.payment_reference"));
  assert.ok(student.includes("payment_method:paymentSelect.value"));
  assert.ok(student.includes("payment_reference:referenceInput.value.trim()"));
  assert.ok(admin.includes("تأكيد الاستلام والموافقة"));
  assert.ok(admin.includes("o.payment_reference"));
});

test("students can delete rejected purchases and hide completed purchases without deleting records", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes('if (order.status === "rejected")'));
  assert.ok(worker.includes("DELETE FROM orders"));
  assert.ok(worker.includes('if (order.status === "approved" || order.status === "completed")'));
  assert.ok(worker.includes("INSERT OR IGNORE INTO student_hidden_purchases"));
  assert.ok(worker.includes("لا يمكن حذف طلب قيد المراجعة"));
});

test("student exam visibility and start enforce grade, schedule, open-attempt, and question checks", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("if (method==='GET' && path==='/api/student/platform/exams')");
  const end = worker.indexOf("if (method==='POST' && path==='/api/student/platform/ai')", start);
  const routes = worker.slice(start, end);
  assert.ok(routes.includes("e.grade=(SELECT s.grade FROM students s WHERE s.id=?)"));
  assert.ok(routes.includes("datetime(e.starts_at)<=datetime('now')"));
  assert.ok(routes.includes("datetime(e.ends_at)>=datetime('now')"));
  assert.ok(routes.includes("status='in_progress'"));
  assert.ok(routes.includes("الاختبار لا يحتوي على أسئلة"));
  assert.ok(routes.includes("datetime(exam_attempts.started_at, '+' || e.duration_minutes || ' minutes')<=datetime('now')"));
  assert.ok(routes.includes("status='expired'"));
  assert.ok(routes.includes("e.duration_minutes"));
  assert.ok(routes.includes("انتهى الوقت المحدد للاختبار"));
});

test("student exam routes lazily ensure the resume-order database column", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes("const isExamResumeRoute="));
  assert.ok(worker.includes("const isExamStartRoute="));
  assert.ok(worker.includes("ensureColumn(env,'exam_attempts','question_order_json','TEXT')"));
});

test("shuffled question order is preserved across exam resume", () => {
  const worker = read("worker.js");
  const migration = read("migrations/001_platform_core.sql");
  assert.ok(worker.includes("question_order_json"));
  assert.ok(worker.includes("JSON.stringify(questions.map(q=>q.id))"));
  assert.ok(worker.includes("const savedOrder=safeJsonParse(attempt.question_order_json,[])"));
  assert.ok(migration.includes("question_order_json TEXT"));
});

test("exam answer autosave is rate limited per attempt", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes("consumeApiRateLimit(env,request,'exam-autosave',attemptId,120,60)"));
  assert.ok(worker.includes("طلبات حفظ كثيرة جدًا"));
});

test("exam answers are autosaved and restored when a student resumes", () => {
  const worker = read("worker.js");
  const student = read("student.html");
  assert.ok(worker.includes("method==='PUT' && /^\\/api\\/student\\/platform\\/exam-attempts\\/\\d+\\/answers$/.test(path)"));
  assert.ok(worker.includes("UPDATE exam_attempts SET answers_json=?"));
  assert.ok(worker.includes("answers:safeJsonParse(attempt.answers_json,{})"));
  assert.ok(student.includes("/answers\x60"));
  assert.ok(student.includes("form.addEventListener('change'"));
  assert.ok(student.includes("const saved=d.answers||{}"));
});

test("student exam timer is based on the server-recorded attempt start time", () => {
  const worker = read("worker.js");
  const student = read("student.html");
  assert.ok(worker.includes("started_at:started?.started_at||null"));
  assert.ok(student.includes("data-exam-timer"));
  assert.ok(student.includes("startedMs+duration*60000-Date.now()"));
  assert.ok(student.includes("setInterval(updateTimer,1000)"));
});

test("student exam UI disables new attempts when the allowed count is exhausted", () => {
  const student = read("student.html");
  assert.ok(student.includes("Number(e.my_attempts||0)>=Number(e.attempts_allowed||1)?'disabled':''"));
  assert.ok(student.includes("انتهت المحاولات"));
});

test("students can resume an in-progress exam after reopening the page", () => {
  const worker = read("worker.js");
  const student = read("student.html");
  assert.ok(worker.includes("active_attempt_id"));
  assert.ok(worker.includes("exam-attempts\\/\\d+$"));
  assert.ok(worker.includes("a.status='in_progress'"));
  assert.ok(student.includes('data-active="'));
  assert.ok(student.includes("استكمال الاختبار"));
  assert.ok(student.includes("activeAttemptId?await api"));
});

test("released exam results include teacher feedback for essay questions", () => {
  const worker = read("worker.js");
  const student = read("student.html");
  assert.ok(worker.includes('question_text:q.question_text,max_points:Number(q.points||1),score:mark,comment'));
  assert.ok(student.includes("result.feedback||[]"));
  assert.ok(student.includes("esc(x.comment)"));
  assert.ok(student.includes("درجة السؤال: "), 'each essay mark reaches the student next to its note');
});

test("students can refresh final exam results after manual essay grading", () => {
  const worker = read("worker.js");
  const student = read("student.html");
  assert.ok(worker.includes("exam-attempts\\/\\d+\\/result"));
  assert.ok(worker.includes('results_pending_manual:partial'));
  assert.ok(worker.includes('score:showResults?attempt.score:null'));
  assert.ok(worker.includes("score:showResults&&!needsManual?score:null"));
  assert.ok(student.includes('id="refreshExamResult"'));
  assert.ok(student.includes("/result\x60"));
});

test("essay attempts have an admin review and bounded manual grading workflow", () => {
  const worker = read("worker.js");
  const admin = read("admin.html");
  assert.ok(worker.includes("path==='/api/admin/platform/exam-attempts'"));
  assert.ok(worker.includes("exam-attempts\\/\\d+\\/grade"));
  assert.ok(worker.includes("attempt.status!=='submitted'"));
  assert.ok(worker.includes("value<0 || value>max"));
  assert.ok(worker.includes("if (!(gradeUpdate.meta?.changes||0))"));

  assert.ok(worker.includes("status='graded',graded_by=?"));
  assert.ok(admin.includes('id="examAttemptsList"'));
  assert.ok(admin.includes("window.__reviewAttempt=async(id)=>"));
  assert.ok(admin.includes("window.__loadExamAttempts(id)"));
  assert.ok(admin.includes("a.status==='submitted'"));
});

test("exam scoring configuration is locked after the first student attempt", () => {
  const worker = read("worker.js");
  const admin = read("admin.html");
  assert.ok(worker.includes("settings_locked:true"));
  assert.ok(worker.includes("UPDATE exams SET title=?,description=?,status=?,owner_teacher_profile_id=COALESCE(?,owner_teacher_profile_id),updated_at=datetime('now') WHERE id=?"));
  assert.ok(admin.includes("const settingsLocked=Number(e.attempts_count||0)>0"));
  assert.ok(admin.includes("$('#'+field).disabled=settingsLocked"));
});

test("questions are frozen once attempts begin, and the owner may still delete their own exam", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes("لا يمكن تعديل أسئلة اختبار بدأه الطلاب"));
  assert.ok(worker.includes("لا يمكن تعديل أو حذف سؤال بعد بدء الطلاب للاختبار"));
  // Ziad's rule, 17 Dec 2026: he has the right to delete his own exam even after students sat it.
  // The delete takes the attempts, their results and the retake requests with it, and the panel
  // names the count in Arabic before a second confirmation.
  assert.ok(worker.includes("async function deleteExamCascade(env, examId){"));
  assert.ok(!worker.includes("لا يمكن حذف اختبار له محاولات طلاب"));
});

test("exam validation preserves the archived lifecycle state", () => {
  const worker = read("worker.js");
  const admin = read("admin.html");
  assert.ok(worker.includes("['draft','pending_review','rejected','published','closed','archived']"));
  assert.ok(admin.includes('<option value="archived">مؤرشف</option>'));
});

test("AI homepage apply action is hidden when switching away from builder mode", () => {
  const admin = read("admin.html");
  assert.ok(admin.includes("$('#aiMode').addEventListener('change'"));
  assert.ok(admin.includes("if($('#aiMode').value!=='builder')$('#applyAiHomepageBtn').style.display='none'"));
});

test("AI Builder can apply structured homepage settings without publishing automatically", () => {
  const worker = read("worker.js");
  const admin = read("admin.html");
  assert.ok(worker.includes("brandName, tagline, theme, hero, about, branding, announcement, sections"));
  assert.ok(admin.includes('id="applyAiHomepageBtn"'));
  assert.ok(admin.includes("const generated=JSON.parse($('#aiResult').textContent)"));
  assert.ok(admin.includes("await loadHomepage();const generated=JSON.parse"));
  assert.ok(admin.includes("theme:{...(homepageDraft.theme||{}),...(generated.theme||{})}"));

  assert.ok(admin.includes("تم تطبيق مسودة AI في النموذج"));
  assert.ok(admin.includes("لم يتم حفظه أو نشره بعد"));
});

test("homepage editor preserves unsaved edits when navigating between sections", () => {
  const admin = read("admin.html");
  assert.ok(admin.includes("let homepageDraftDirty=false"));
  assert.ok(admin.includes("if(homepageDraftDirty)return"));
  assert.ok(admin.includes("homepageDraftDirty=true"));
  assert.ok(admin.includes("سيتم تجاهل التعديلات غير المحفوظة"));
  assert.equal((admin.match(/\$\('#loadHomepageBtn'\)\.onclick=/g)||[]).length,1);

});

test("public page renderer rejects protocol-relative external links", () => {
  const page = read("page.html");
  assert.ok(page.includes("if(raw.startsWith('//'))return ''"));
  assert.ok(page.includes("/^https:\\/\\//i.test(raw)"));
});

test("page builder accepts only URL-safe public page keys", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes("/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(key)"));
  assert.ok(worker.includes("مفتاح الصفحة يجب أن يبدأ بحرف أو رقم"));
});

test("admin page-builder preview blocks unsafe link schemes", () => {
  const admin = read("admin.html");
  assert.ok(admin.includes("const safePreviewLink=value=>"));
  assert.ok(admin.includes("if(!raw||raw.startsWith('//'))return '#'"));
  assert.ok(admin.includes("safePreviewLink(b.buttonUrl)"));
});

test("public page renderer inherits the published homepage brand theme", () => {
  const page = read("page.html");
  assert.ok(page.includes("fetch(API+'/api/homepage'"));
  assert.ok(page.includes("applyBrandTheme(d.settings)"));
  assert.ok(page.includes("settings.brandName"));
  assert.ok(page.includes("theme.mode==='system'&&window.matchMedia"));
  assert.ok(page.includes("media.addEventListener?.('change',sync)"));

  assert.ok(page.includes("['primary','--blue']"));
  assert.ok(page.includes("document.body.classList.add('light')"));
});

test("published page builder pages render through the public API", () => {
  const page = read("page.html");
  const admin = read("admin.html");
  const worker = read("worker.js");
  assert.ok(page.includes("/api/public/pages/"));
  assert.ok(page.includes("d.page.content||{}"));
  assert.ok(page.includes("content.blocks"));
  assert.ok(admin.includes('id="openPublishedPageBtn"'));
  assert.ok(admin.includes("./page.html?key="));
  assert.ok(worker.includes("path.startsWith('/api/public/pages/')"));
});

test("homepage settings sanitize links, colors, and visitor-facing text", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes("function sanitizeHomepageSettings(value)"));
  assert.ok(worker.includes("if(!raw||raw.startsWith('//'))return ''"));
  assert.ok(worker.includes("primaryUrl:safeLink(hero.primaryUrl)"));
  assert.ok(worker.includes("facebook:safeLink(branding.facebook)"));
  assert.ok(worker.includes("const url=new URL(raw)"));
  assert.ok(worker.includes("forbidden.some(ch=>raw.includes(ch))"));

  assert.ok(worker.includes("settings: sanitizeHomepageSettings(parseHomepageJson(row?.published_json))"));
  assert.ok(worker.includes("const settings = sanitizeHomepageSettings(body?.settings)"));
});

test("admin homepage editor is connected to the homepage draft and publish APIs", () => {
  const admin = read("admin.html");
  const worker = read("worker.js");
  const index = read("index.html");
  assert.ok(admin.includes('id="sec-homepage"'));
  assert.ok(admin.includes("async function loadHomepage()"));
  assert.ok(admin.includes("api('/api/admin/homepage'"));
  assert.ok(admin.includes("api('/api/admin/homepage/publish'"));
  for (const id of ['homeSurface','homeText','homeMuted','homeFont','homeCorners','homeButtons','homeCards','homeMotion']) assert.ok(admin.includes('id="'+id+'"'));

  assert.ok(admin.includes("homepage:'page_builder'"));
  assert.ok(worker.includes('path === "/api/admin/homepage"'));
  assert.ok(index.includes("API+'/api/homepage'"));
});

test("admin exam editor exposes and saves all supported exam settings", () => {
  const admin = read("admin.html");
  assert.ok(admin.includes('id="examDuration"'));
  assert.ok(admin.includes('id="examAttempts"'));
  assert.ok(admin.includes('id="examShuffle"'));
  assert.ok(admin.includes('id="examShowResults"'));
  assert.ok(admin.includes('id="examStartsAt"'));
  assert.ok(admin.includes('id="examEndsAt"'));
  assert.ok(admin.includes("method:id?'PUT':'POST'"));
  assert.ok(admin.includes("new Date(value).toISOString()"));
  assert.ok(admin.includes("String(value).replace(' ','T')+'Z'"));
  assert.ok(admin.includes("window.__editExam=async(id)=>"));
  assert.ok(admin.includes("$('#examShuffle').checked=Number(e.shuffle_questions)===1"));
  assert.ok(admin.includes("$('#examShowResults').checked=Number(e.show_results)!==0"));
});

test("student and admin AI endpoints enforce per-user rate limits", () => {
  const worker = read("worker.js");
  const student = worker.slice(worker.indexOf("if (method==='POST' && path==='/api/student/platform/ai')"));
  const admin = worker.slice(worker.indexOf("if (method==='POST' && path==='/api/admin/platform/ai')"));
  assert.ok(student.includes("consumeApiRateLimit(env,request,'student_ai',session.student_id,10,60)"));
  assert.ok(admin.includes("consumeApiRateLimit(env,request,'admin_ai',admin.id,20,60)"));
  assert.ok(student.includes("code:'RATE_LIMITED'"));
  assert.ok(admin.includes("code:'RATE_LIMITED'"));
});

test("exam creation and question mutations validate unsafe values", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes("const validateExamInput = (b) =>"));
  assert.ok(worker.includes("duration < 1 || duration > 600"));
  assert.ok(worker.includes("attempts < 1 || attempts > 20"));
  assert.ok(worker.includes("ends <= starts"));
  assert.ok(worker.includes("const validateExamQuestion = (b) =>"));
  assert.ok(worker.includes("points <= 0 || points > 1000"));
  assert.ok(worker.includes("type === 'mcq' && (!Array.isArray(b?.options) || b.options.length < 2)"));
  const adminExamRoutes = worker.slice(worker.indexOf("if (path==='/api/admin/platform/exams')"), worker.indexOf("// Analytics"));
  assert.ok((adminExamRoutes.match(/validateExamInput\(b\)/g)||[]).length >= 2);
  assert.ok((adminExamRoutes.match(/validateExamQuestion\(b\)/g)||[]).length >= 2);
});

test("student exam start honors shuffle_questions without changing question IDs", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("if (method==='POST' && /^\\/api\\/student\\/platform\\/exams\\/");
  const end = worker.indexOf("if (method==='POST' && /^\\/api\\/student\\/platform\\/exam-attempts", start);
  const route = worker.slice(start, end);
  assert.ok(route.includes("Number(exam.shuffle_questions) === 1"));
  assert.ok(route.includes("Math.random()"));
  assert.ok(route.includes("[questions[i],questions[j]]=[questions[j],questions[i]]"));
  assert.ok(route.includes("questions:questions.map"));
  assert.ok(route.includes("const maxScore = questions.reduce"));
});

test("student exam results respect the exam show_results setting", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("if (method==='POST' && /^\\/api\\/student\\/platform\\/exam-attempts");
  const end = worker.indexOf("if (method==='POST' && path==='/api/student/platform/ai')", start);
  const route = worker.slice(start, end);
  assert.ok(route.includes("e.show_results"));
  assert.ok(route.includes("score:showResults&&!needsManual?score:null"));
  assert.ok(route.includes("results_hidden:!showResults"));
});

test("parent-to-student link requests are rate limited per parent", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes("consumeApiRateLimit(env,request,'parent-link-request',ps.parent_id,5,3600)"));
  assert.ok(worker.includes("تجاوزت عدد طلبات ربط الطلاب المسموح بها"));
});

test("admin creation form hides super-admin for lower-privilege administrators", () => {
  const admin = read("admin.html");
  assert.ok(admin.includes("superOption.hidden=!d.permissions_map?.super_admin"));
  assert.ok(admin.includes("$('#newAdminRole').value==='super_admin'"));
});

test("role controls are disabled for the current admin and protected super-admin rows", () => {
  const worker = read("worker.js");
  const admin = read("admin.html");
  assert.ok(worker.includes("current_role:admin.role,current_admin_id:admin.id"));
  assert.ok(admin.includes("const protectedAccount=a.role==='super_admin'&&d.current_role!=='super_admin'"));
  assert.ok(admin.includes("const self=Number(a.id)===Number(d.current_admin_id)"));
  assert.ok(admin.includes("${locked?'disabled':''}"));
});

test("lower-privilege admins do not receive super-admin as an assignable role", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes("if(admin.role!=='super_admin') delete permissionsMap.super_admin"));
  assert.ok(worker.includes("permissions_map: permissionsMap"));
});

test("admin role management protects super-admin privilege and account continuity", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes("role==='super_admin' && admin.role!=='super_admin'"));
  assert.ok(worker.includes("لا يمكنك تغيير دور حسابك الحالي"));
  assert.ok(worker.includes("لا يمكنك إيقاف حسابك الحالي"));
  assert.ok(worker.includes("يجب أن يظل هناك مدير أعلى نشط واحد على الأقل"));
  assert.ok(worker.includes("لا يمكن إيقاف حساب مدير أعلى إلا بواسطة مدير أعلى"));
  assert.ok(worker.includes("لا يمكن تعديل دور مدير أعلى إلا بواسطة مدير أعلى"));
  assert.ok(worker.includes("لا يمكن تعديل حساب مدير أعلى إلا بواسطة مدير أعلى"));

});

test("legacy admin APIs enforce role permissions instead of authentication alone", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("// جميع مسارات الإدارة محمية");
  const end = worker.indexOf("// إدارة إعدادات الصفحة الرئيسية", start);
  const guard = worker.slice(start, end);
  assert.ok(guard.includes("legacyPermission"));
  assert.ok(guard.includes("requireAdminRole(request, env, legacyPermission)"));
  assert.ok(guard.includes('path === "/api/admin/students" && method === "GET" ? "students.view"'));
  assert.ok(guard.includes('path.startsWith("/api/admin/orders") ? "orders"'));
  assert.ok(guard.includes('path.startsWith("/api/admin/device-requests") ? "devices"'));
  assert.ok(guard.includes('path.startsWith("/api/admin/materials")'));
});

test("admin navigation is filtered by server-provided role permissions", () => {
  const admin = read("admin.html");
  assert.ok(admin.includes("function canSeeSection(key)"));
  assert.ok(admin.includes("state.admin?.permissions"));
  assert.ok(admin.includes("visibleItems=g.items.filter(([k])=>canSeeSection(k))"));
  assert.ok(admin.includes("if(!canSeeSection(key))"));
  assert.ok(admin.includes("$('#bottomNav button[data-sec]')"));
  assert.ok(admin.includes("permissions.includes('audit.view')"));
});

test("admin student directory uses a matching platform API route without hiding the original error", () => {
  const admin = read("admin.html");
  const worker = read("worker.js");
  assert.ok(admin.includes("api('/api/admin/students')"));
  assert.ok(!admin.includes("catch { data = await api('/api/admin/platform/students'); }"));
  assert.ok(worker.includes('path === "/api/admin/students"'));
  assert.ok(worker.includes("SELECT id, name, phone, parent_phone, grade, school, governorate, created_at"));
  assert.ok(worker.includes('path === "/api/admin/students" && method === "GET" ? "students.view"'));
});

test("admin health badge checks the HTTP response and database health payload", () => {
  const admin = read("admin.html");
  assert.ok(admin.includes("response.ok && data?.success===true && data?.database==='connected'"));
  // a blocked or failed fetch must not be reported as an outage
  assert.ok(admin.includes("setHealthBadge('تعذر التحقق','warn',lastReason)"));
  assert.ok(!admin.includes("$('#healthBadge').textContent='خطأ'"));
  assert.ok(admin.includes("for(let attempt=0;attempt<2;attempt++)"));
});

test("content managers can use the protected upload endpoint without media permission", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes('path.startsWith("/api/admin/upload") ? null : "settings"'));
  assert.ok(worker.includes('!hasPerm(auth.admin.role, "media")'));
  assert.ok(worker.includes('!hasPerm(auth.admin.role, "content")'));
});

test("material creation form uploads supported files and stores the returned file key", () => {
  const admin = read("admin.html");
  const worker = read("worker.js");
  assert.ok(admin.includes('id="matFile"'));
  assert.ok(admin.includes("new FormData()"));
  assert.ok(admin.includes("fd.append('file',file,file.name)"));
  assert.ok(admin.includes("body.file_key=uploaded.file_key"));
  assert.ok(admin.includes("50*1024*1024"));
  assert.ok(admin.includes("الحد الأقصى 50 ميجابايت."));
  assert.ok(worker.includes("const MAX_FILE_SIZE = 50 * 1024 * 1024;"));
  assert.ok(worker.includes("Maximum file size is 50 MB."));
});

test("backup export covers core account and teacher data while clearly declaring exclusions and truncation", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes("'students','student_accounts','student_devices','student_subjects','subjects','materials','orders'"));
  assert.ok(worker.includes("'teacher_assignments','teacher_content_submissions'"));
  assert.ok(worker.includes("sensitiveColumn=/password|token|secret|credential|api[_-]?key|private[_-]?key/i"));
  assert.ok(worker.includes("version:3"));
  assert.ok(worker.includes("maxRowsPerTable+1"));
  assert.ok(worker.includes("truncated_tables"));
  assert.ok(worker.includes("not a complete restorable backup"));
  assert.ok(worker.includes("out.storage_manifest=storageManifest"));
  assert.ok(worker.includes("githubContentsUrl(folder)"));
  assert.ok(worker.includes("Storage manifest lists file metadata only"));
  assert.ok(worker.includes("may_be_truncated"));
  assert.ok(worker.includes("separate GitHub Storage repository"));
  assert.ok(worker.includes("'admin_sessions','student_sessions','parent_sessions'"));
  assert.ok(!worker.includes("'admin_sessions',\n        'student_sessions'"));
  const admin = read("admin.html");
  assert.ok(admin.includes("تنزيل نسخة بيانات JSON"));
  assert.ok(admin.includes("لا يُعد نسخة كاملة قابلة للاستعادة"));
  assert.ok(admin.includes("backup.storage_manifest?.file_count"));
  assert.ok(admin.includes("حالة فهرس الملفات"));
});

test("worker internal errors receive a request id and structured server-side context", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes('requestId = crypto.randomUUID()'));
  assert.ok(worker.includes('path: url.pathname'));
  assert.ok(worker.includes('request_id: requestId'));
});

test("admin student directory uses the established legacy students endpoint", () => {
  const admin = read("admin.html");
  const worker = read("worker.js");
  assert.ok(admin.includes("api('/api/admin/students')"));
  assert.ok(worker.includes('path === "/api/admin/students" && method === "GET"'));
});

test("material upload picker is visibly labeled and reports the selected mobile file", () => {
  const admin = read("admin.html");
  assert.ok(admin.includes('class="file-pick" for="matFile"'));
  assert.ok(admin.includes('id="matFileName"'));
  assert.ok(admin.includes("$('#matFile').addEventListener('change'"));
  assert.ok(admin.includes("اختيار ملف من الهاتف"));
  assert.ok(admin.includes("جارٍ رفع الملف..."));
});

test("upload validation detects real file signatures even when mobile MIME type is missing", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes('signature.startsWith("%PDF-")'));
  assert.ok(worker.includes('bytes[0]===0xff && bytes[1]===0xd8 && bytes[2]===0xff'));
  assert.ok(worker.includes('signature.slice(8,12)==="WEBP"'));
  assert.ok(worker.includes('signature.slice(1,4)==="PNG"'));
});

test("login and registration pages show WhatsApp first and configured Facebook second", () => {
  for (const file of ["login.html", "register.html"]) {
    const page = read(file);
    assert.ok(page.includes('id="zmContactLinks"'));
    assert.ok(page.includes("['whatsapp',whatsappDigits?'https://wa.me/'+whatsappDigits:'']"));
    assert.ok(page.includes("['facebook','https://www.facebook.com/share/1KcMypwfXc/']"));
  }
});

test("homepage places student registration and login in the approved hero and retains lower actions", () => {
  const page = read("index.html");
  const heroStart = page.indexOf('<section class="hero"');
  const hero = page.slice(heroStart, page.indexOf('</section>', heroStart));
  assert.ok(heroStart >= 0 && hero.includes('href="./register.html">طالب جديد · إنشاء حساب</a>'));
  assert.ok(hero.includes('href="./login.html">دخول الطالب</a>'));
  assert.ok(page.includes('href="./register.html">تسجيل طالب جديد</a>'));
  assert.ok(page.includes('href="./login.html">تسجيل الدخول</a>'));
  const lowerCta = page.slice(page.indexOf('<section class="cta" id="join">'));
  assert.ok(lowerCta.includes('href="./register.html">تسجيل طالب جديد'));
  assert.ok(lowerCta.includes('href="./login.html">تسجيل الدخول'));
  assert.ok(page.includes('id="zmContactLinks"'));
});

test("student support uses valid contact links without nested interactive buttons", () => {
  const page = read("student.html");
  assert.ok(page.includes('id="zmContactLinks"'));
  assert.ok(!page.includes('<a href="https://wa.me/201115336341" target="_blank" rel="noopener">\\n            <button'));
});


test("materials schema migration verifies existing columns and does not swallow a failed ALTER", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("async function ensureColumn(env, table, column, ddl)");
  const end = worker.indexOf("async function ensurePlatformSchema", start);
  const migration = worker.slice(start, end);
  assert.ok(migration.includes("tableColumns(env, table)"));
  assert.ok(migration.includes("SCHEMA_COLUMN_MIGRATION_ERROR"));
  assert.ok(migration.includes("throw new Error"));
  assert.ok(!migration.includes("catch (_) {}"));
});

test("student and admin default visual identity is black and gold with white and gold light mode", () => {
  const css = read("assets/zm-future-theme.css");
  const student = read("student.html");
  const admin = read("admin.html");
  assert.ok(css.includes("--zm-bg:#070707"));
  assert.ok(css.includes("--zm-primary:#D4AF62"));
  assert.ok(css.includes("--zm-bg:#FFFFFF"));
  assert.ok(css.includes("--zm-text:#27231B"));
  assert.ok(student.includes("#D4AF62"));
  assert.ok(admin.includes("t.primary||'#D9A441'"));
  assert.ok(!/#35B8FF|#9270FF|#9BB9E8|#EDF4FF/i.test(student + admin + css), 'blue palette values came back');
});


test("admin order queue only shows pending requests; approval preserves entitlement and rejection deletes request", () => {
  const worker = read("worker.js");
  const admin = read("admin.html");
  const start = worker.indexOf('if (method === "GET" && path === "/api/admin/orders")');
  const end = worker.indexOf("// تحديث حالة الطلب", start);
  const route = worker.slice(start, end);
  assert.ok(route.includes("WHERE o.status = 'pending'"));
  const statusStart = worker.indexOf('if (method === "PATCH" && orderStatus)');
  const statusEnd = worker.indexOf("// قائمة الطلاب بالتفاصيل الصحيحة", statusStart);
  const statusRoute = worker.slice(statusStart, statusEnd);
  assert.ok(statusRoute.includes("UPDATE orders SET status = 'rejected' WHERE id = ? AND status = 'pending'"));
  assert.ok(statusRoute.includes("UPDATE orders SET status = ? WHERE id = ? AND status = 'pending'"));
  assert.ok(!statusRoute.includes("DELETE FROM orders WHERE id = ? AND status = 'pending'"));
  const createOrder = worker.slice(worker.indexOf('const duplicate = await env.DB.prepare('), worker.indexOf('// مسارات الطالب المحمية', worker.indexOf('const duplicate = await env.DB.prepare(')));
  assert.ok(createOrder.includes("status IN ('pending', 'approved', 'completed')"));
  assert.ok(admin.includes("بعد الموافقة أو الرفض تختفي من القائمة"));
  assert.ok(!admin.includes('id="orderFilter"'));
});

test("all primary pages reference the refreshed shared stylesheet with current cache keys", () => {
  for (const page of ["index.html","admin.html","login.html","register.html","parent.html"]) {
    assert.match(read(page), /zm-future-theme\.css\?v=[0-9]+/, "Shared theme cache key missing in " + page);
  }
  const indexKey = (read("index.html").match(/zm-future-theme\.css\?v=(\d+)/) || [])[1];
  assert.ok(indexKey, "Index page is missing the shared theme cache key");
  assert.ok(
    read("student.html").includes(`zm-future-theme.css?v=${indexKey}`),
    "Student theme cache key does not match the rest of the site"
  );
});

test("student preferences route runs before the generic student API fallback", () => {
  const worker = read("worker.js");
  const prefs = worker.indexOf("Student preferences must be handled before the generic");
  const generic = worker.indexOf('if (path.startsWith("/api/student/")');
  assert.ok(prefs >= 0 && generic > prefs, "Student preferences route is unreachable");
  assert.ok(worker.includes("CREATE TABLE IF NOT EXISTS student_preferences"));
  assert.ok(!worker.includes("SELECT f.material_id, f.created_at"), "Favorites query still requires a legacy created_at column");
});

test("student dashboard restores the user's saved theme and persists later changes", () => {
  const student = read("student.html");
  const theme = read("assets/zm-future-theme.css");
  assert.ok(student.includes('safeStorage.get("zm_student_theme")'));
  assert.ok(student.includes('setStudentTheme(initialStudentMode,false)'));
  assert.ok(!student.includes('setStudentTheme("dark",false)'));
  assert.ok(student.includes('api("/api/student/preferences",{method:"PUT"'));
  assert.ok(theme.includes("definitive dark palette: black and gold, no blue"));
  assert.ok(theme.includes("--zm-primary:#BB892F;--zm-secondary:#222120"));
});

test("admin theme applies the selected mode to the shared root and body selectors", () => {
  const admin = read("admin.html");
  assert.ok(admin.includes("root.dataset.zmMode=light?'light':'dark'"));
  assert.ok(admin.includes("document.body.dataset.zmMode=light?'light':'dark'"));
  assert.ok(admin.includes("localStorage.getItem('zm_admin_theme_mode')||t.mode||'dark'"));
});

test("teacher portal keeps its saved login token after transient API failures", () => {
  const teacher = read("teacher.html");
  assert.ok(teacher.includes("if(e.status===401){localStorage.removeItem(KEY);token='';}"));
  assert.ok(teacher.includes("احتفظنا بجلسة الدخول"));
});


test("student content viewer serves attached images as images and keeps PDF delivery", () => {
  const worker = read("worker.js");
  const student = read("student.html");
  assert.ok(worker.includes("const contentTypes ="));
  assert.ok(worker.includes('jpg: "image/jpeg"'));
  assert.ok(worker.includes('png: "image/png"'));
  assert.ok(worker.includes('webp: "image/webp"'));
  assert.ok(worker.includes('/^(materials|media)\\//.test(fileKey)'));
  assert.ok(student.includes('responseType.startsWith("image/")'));
  assert.ok(student.includes("URL.createObjectURL(imageBlob)"));
  assert.ok(student.includes("pdfjsLib.getDocument"));
  assert.ok(student.includes("URL.revokeObjectURL(activeImageObjectUrl)"));
});


test("admin material list exposes archive, restore, and separately confirmed permanent deletion", () => {
  const admin = read("admin.html");
  const worker = read("worker.js");
  assert.ok(admin.includes("حذف نهائي"));
  assert.ok(admin.includes("تأكيد الحذف النهائي:"));
  assert.ok(admin.includes("data-material-action"));
  assert.ok(admin.includes("materialsTbody').addEventListener('click'"));
  assert.ok(admin.includes("method:'DELETE'"));
  assert.ok(worker.includes('if (method === "DELETE" && path === "/api/admin/materials")'));
  assert.ok(worker.includes("const edgesByParent = new Map()"));
  assert.ok(worker.includes("const walkDependents = (parent, parentCondition, depth, visited)"));
  assert.ok(worker.includes('addDelete("orders", 1, `"material_id" = ${id}`)'));
  assert.ok(worker.includes('"order_id" IN (SELECT "id" FROM "orders" WHERE "material_id" = ${id})'));
  assert.ok(worker.includes("const results = await env.DB.batch(["));
  assert.ok(worker.includes('env.DB.prepare("PRAGMA defer_foreign_keys = ON")'));
  assert.ok(worker.includes("dependentTables: [...(deletionPlan?.keys?.() || [])]"));
  assert.ok(worker.includes("const finalResult = results[results.length - 1]"));
  assert.ok(worker.includes("GitHub file deletion failed: HTTP"));
  assert.ok(!worker.includes('MATERIAL_HAS_ORDERS'));
  assert.ok(worker.includes('DELETE FROM materials WHERE id = ?'));
  assert.ok(worker.includes('DELETE FROM archived_materials WHERE material_id = ?'));
  assert.ok(worker.includes('"SELECT name, sql FROM sqlite_master WHERE type = \'table\' AND name NOT LIKE \'sqlite_%\' AND name NOT LIKE \'_cf_%\'"'));
  assert.ok(worker.includes('/\\bREFERENCES\\b/i.test(String(item.sql || ""))'));
  assert.ok(worker.includes('PRAGMA foreign_key_list'));
  assert.ok(worker.includes('let deletionStage = "read-material-record"'));
  assert.ok(worker.includes('deletionStage = "read-table-catalog"'));
  assert.ok(worker.includes('diagnostic_stage: deletionStage'));
  assert.ok(worker.includes('path.startsWith("/api/student/") && !path.startsWith("/api/student/platform/")'));
  assert.ok(worker.includes("const foreignKeysByTable = new Map()"));
});


test("disabled admin accounts cannot sign in and admin password changes revoke all sessions", () => {
  const worker = read("worker.js");
  const login = worker.slice(worker.indexOf('if (method === "POST" && path === "/api/admin/login")'), worker.indexOf("// طلب استعادة كلمة مرور الطالب"));
  assert.ok(login.includes('hasDatabaseColumn(env, "admin_users", "is_active")'));
  assert.ok(login.includes("Number(admin.is_active) === 0"));
  assert.ok(login.includes("last_login_at"));
  assert.ok(worker.includes("DELETE FROM admin_sessions WHERE admin_id=?"));
});

test("disabled students cannot create or keep authenticated sessions", () => {
  const worker = read("worker.js");
  const session = worker.slice(worker.indexOf("async function studentSession"), worker.indexOf("async function purgeExpiredSessions"));
  assert.ok(session.includes('hasDatabaseColumnCached(env, "students", "is_active")'));
  assert.ok(session.includes("COALESCE(s.is_active, 1) <> 0"));
  const login = worker.slice(worker.indexOf('if (method === "POST" && path === "/api/students/login")'), worker.indexOf('// مسارات الطالب المحمية'));
  assert.ok(login.includes("هذا الحساب موقوف حاليًا"));
});

test("student registration is rate limited by IP, phone, and username", () => {
  const worker = read("worker.js");
  const registration = worker.slice(worker.indexOf('if (method === "POST" && path === "/api/students/register")'), worker.indexOf('// تسجيل دخول الطالب'));
  assert.ok(registration.includes('"student-register-ip"'));
  assert.ok(registration.includes('"student-register-phone"'));
  assert.ok(registration.includes('"student-register-username"'));
});

test("student password reset updates credentials, revokes sessions, and closes the request atomically", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("if (method === \"POST\" && resetPasswordMatch)");
  const end = worker.indexOf("// رفض طلب استعادة كلمة المرور", start);
  const route = worker.slice(start, end);
  assert.ok(route.includes("const resetResults = await env.DB.batch(["));
  assert.ok(route.includes("DELETE FROM student_sessions"));
  assert.ok(route.includes("status = 'completed'"));
  assert.ok(route.includes("resetResults[2]?.meta?.changes"));
});


test("admin student directory supports details and account activation controls", () => {
  const worker = read("worker.js");
  const admin = read("admin.html");
  assert.ok(worker.includes("const studentDetailsMatch = path.match"));
  assert.ok(worker.includes("if (method === \"PATCH\" && studentDetailsMatch)"));
  assert.ok(worker.includes("DELETE FROM student_sessions WHERE student_id = ?"));
  assert.ok(worker.includes("subjects: subjects.results || []"));
  assert.ok(worker.includes("devices: devices.results || []"));
  assert.ok(admin.includes("window.__viewStudent=async(id)=>"));
  assert.ok(admin.includes("window.__toggleStudentStatus=async(id,active)=>"));
  assert.ok(!admin.includes("عرض عبر API الحالي"));
});


test("admin refresh keeps the authenticated workspace visible during temporary API outages", () => {
  const admin = read("admin.html");
  assert.ok(admin.includes("readCachedAdminProfile"));
  assert.ok(admin.includes("saveCachedAdminProfile(state.admin)"));
  assert.ok(admin.includes("if(cachedProfile)"));
  assert.ok(admin.includes("لم يتم تسجيل خروجك"));
  assert.ok(admin.includes("window.addEventListener('online'"));
  assert.ok(admin.includes("localStorage.removeItem(adminProfileCacheKey)"));
});


test("parent portal keeps its session on temporary network errors and only clears on unauthorized", () => {
  const parent = read("parent.html");
  assert.ok(parent.includes("if(e.status===401)"));
  assert.ok(parent.includes("readParentProfile()"));
  assert.ok(parent.includes("لم يتم تسجيل خروجك"));
  assert.ok(parent.includes("localStorage.removeItem('zm_parent_token')"));
});

test("student login does not erase a newly created session after a temporary verification failure", () => {
  const login = read("login.html");
  assert.ok(login.includes("if(tokenSaved&&token&&error.status===401)"));
  assert.ok(login.includes("تم إنشاء جلسة الدخول وحفظها"));
  assert.ok(login.includes("location.replace('./student.html')"));
  assert.ok(login.includes("tokenSaved=true"));
  assert.ok(login.includes("if(tokenSaved&&token&&error.status!==401)"));
  assert.ok(!login.includes("if(token){try{localStorage.removeItem('zm_student_token')"));
});

test("student and parent authenticated activity extends their sessions", () => {
  const worker = read("worker.js");
  const student = worker.slice(worker.indexOf("async function studentSession"), worker.indexOf("async function purgeExpiredSessions"));
  const parent = worker.slice(worker.indexOf("async function parentSession"), worker.indexOf("function settingDefault"));
  assert.ok(student.includes("UPDATE student_sessions SET expires_at = datetime('now', ?)"));
  assert.ok(parent.includes("UPDATE parent_sessions SET expires_at=datetime('now', ?)"));
});


test("admin can edit existing learning materials and save updates", () => {
  const admin = read("admin.html");
  const worker = read("worker.js");
  assert.ok(admin.includes('id="matEditId"'));
  assert.ok(admin.includes('data-material-action="edit"'));
  assert.ok(admin.includes("$('#cancelMaterialEditBtn').onclick=resetMaterialEditor"));
  assert.ok(admin.includes("method:editingId?'PUT':'POST'"));
  assert.ok(admin.includes("$('#addMaterialBtn').textContent='حفظ التعديلات'"));
  assert.ok(worker.includes('if (method === "PUT" && path === "/api/admin/materials")'));
});


test("admin can edit subjects and save changes", () => {
  const admin = read("admin.html");
  const worker = read("worker.js");
  assert.ok(admin.includes('id="subEditId"'));
  assert.ok(admin.includes('data-subject-action="edit"'));
  assert.ok(admin.includes("$('#cancelSubjectEditBtn').onclick=resetSubjectEditor"));
  assert.ok(admin.includes("method:editId?'PUT':'POST'"));
  assert.ok(worker.includes('if (method === "PUT" && path === "/api/subjects")'));
});


test("isolated Preview smoke test is bound only to the Preview D1 database", () => {
  const config = read("wrangler.preview.toml");
  const workflow = read(".github/workflows/preview-smoke.yml");
  const fixture = read("migrations/003_preview_legacy_core.sql");
  assert.ok(config.includes('database_name = "zm-academy-preview-db"'));
  assert.ok(config.includes('database_id = "c52275bf-3929-4b44-b535-8926b3439a87"'));
  assert.ok(!config.includes("8bd76dbe-9a5b-40b1-b6fb-4c44ff240bff"));
  assert.ok(workflow.includes("wrangler d1 migrations apply zm-academy-preview-db"));
  assert.ok(workflow.includes("wrangler secret put ADMIN_SETUP_KEY"));
  assert.ok(workflow.includes("/api/admin/materials"));
  assert.ok(workflow.includes("PREVIEW_DELETE_SMOKE_PASS"));
  assert.ok(workflow.includes("/api/students/register"));
  assert.ok(workflow.includes("/api/admin/device-requests"));
  assert.ok(workflow.includes("/api/parent/link-request"));
  assert.ok(workflow.includes("/api/parent/children"));
  assert.ok(workflow.includes("SECOND_DEVICE_TOKEN"));
  assert.ok(workflow.includes("DEVICE_APPROVAL_REQUIRED"));
  assert.ok(workflow.includes("ORDER_ALREADY_EXISTS"));
  assert.ok(workflow.includes("REJECTED_ORDER_ID"));
  assert.ok(workflow.includes("990002"));
  assert.ok(fixture.includes("preview_material_notes"));
  assert.ok(fixture.includes("CREATE TABLE IF NOT EXISTS student_accounts"));
  assert.ok(read("migrations/004_preview_student_accounts.sql").includes("CREATE TABLE IF NOT EXISTS student_accounts"));
});


test("student customization controls the complete page palette with accessible custom color pickers", () => {
  const student = read("student.html");
  const worker = read("worker.js");
  for (const key of ["primary","secondary","background","surface","text","muted"]) {
    assert.ok(student.includes('data-color-key="'+key+'"'), "Missing student color control: "+key);
  }
  for (const id of ["zmHue","zmSaturation","zmBrightness","zmHex","zmColorApply","pSave","pReset"]) {
    assert.ok(student.includes('id="'+id+'"'), "Missing custom color picker control: "+id);
  }
  assert.ok(student.includes("zm-full-palette"));
  assert.ok(student.includes("applyStudentPreferences"));
  assert.ok(worker.includes("['primary','secondary','background','surface','text','muted']"));
});

test("student platform launcher is a small floating circle and opens the platform panel accessibly", () => {
  const student = read("student.html");
  assert.ok(student.includes('id="zmPlatBtn"'));
  assert.ok(student.includes('aria-controls="zmPlat"'));
  assert.ok(student.includes("platformButton.addEventListener('click'"));
  assert.ok(student.includes("platformPanel.classList.add('open')"));
  assert.ok(student.includes("platformPanel.setAttribute('aria-hidden','false')"));
  assert.ok(student.includes("#zmPlatBtn{"));
  assert.ok(student.includes("border-radius:50%!important"));
  assert.ok(student.includes("width:46px!important"));
  assert.ok(student.includes("document.getElementById('zmPlatClose').addEventListener('click',closePlatform)"));
});

test("all public entry pages use the official ZM Academy Facebook page", () => {
  const official = "https://www.facebook.com/share/1KcMypwfXc/";
  for (const file of ["index.html","welcome.html","login.html","register.html","student.html"]) {
    const source = read(file);
    assert.ok(source.includes(official), "Official Facebook link missing from "+file);
    assert.ok(!source.includes("1Q2dQN9a3z"), "Personal Facebook link remains in "+file);
  }
});

test("student social experience has dedicated pages, profile settings, feed, teachers, and saved subject ordering", () => {
  const student = read("student.html");
  const worker = read("worker.js");
  for (const page of ["feed.html","subjects.html","teachers.html","settings.html","social-admin.html"]) {
    assert.ok(read(page).includes("ZM Academy"), "Missing ZM Academy branding in "+page);
  }
  for (const href of ["./feed.html","./subjects.html","./teachers.html","./settings.html"]) {
    assert.ok(student.includes(href), "Student navigation missing "+href);
  }
  for (const route of ["/api/student/platform/profile","/api/student/platform/subjects/order","/api/student/platform/feed","/api/student/platform/teachers","/api/student/platform/messages","/api/admin/platform/posts","/api/admin/platform/teachers","/api/admin/platform/messages"]) {
    assert.ok(worker.includes(route), "Missing social API route "+route);
  }
  assert.ok(worker.includes("academy_post_likes"));
  assert.ok(worker.includes("academy_post_comments"));
  assert.ok(worker.includes("student_subject_orders"));
  assert.ok(worker.includes("student_public_profiles"));
});


test("parent approved-child overview exposes existing learning and purchase records without private message payloads", () => {
  const worker = read("worker.js");
  const parent = read("parent.html");
  const start = worker.indexOf("if (method==='GET' && /^\\/api\\/parent\\/children\\/\\d+\\/overview$/.test(path))");
  const end = worker.indexOf("return reply(request, env, {success:false,error:'Not found'}, 404);", start);
  assert.notEqual(start, -1, "Approved parent child overview route must exist");
  const route = worker.slice(start, end);
  for (const field of ["purchases", "progress", "favorites", "attempts", "activity_days", "stats", "attendance"]) {
    assert.ok(route.includes(field), "Parent overview response missing " + field);
  }
  assert.ok(route.includes("link.status!=='approved'"), "Only approved parent links may read student details");
  assert.ok(!route.includes("LEFT JOIN student_hidden_purchases"), "Parent view must not hide purchases hidden only from the student list");
  for (const section of ["المشتريات والطلبات", "تقدم الدروس والمحتوى", "نتائج ومحاولات الاختبارات", "الحضور والغياب"]) {
    assert.ok(parent.includes(section), "Parent dashboard section missing " + section);
  }
  assert.ok(!route.includes("answers_json"), "Parent overview must not expose raw exam answers");
  assert.ok(route.includes("FROM attendance_records ar"), "Parent overview must return attendance records");
  assert.ok(route.includes("WHERE ar.student_id=?"), "Attendance records must be scoped to the linked student");
  assert.ok(!route.includes("academy_teacher_messages"), "Parent overview must not expose private student messages");
});

test("attendance module is isolated behind the attendance permission and supports controlled session workflows", () => {
  const worker = read("worker.js");
  const admin = read("admin.html");
  const migration = read("migrations/003_attendance.sql");
  assert.ok(worker.includes("'attendance'"));
  for (const route of [
    "/api/admin/platform/attendance/sessions",
    "/api/admin/platform/attendance/roster",
    "/api/admin/platform/attendance/report"
  ]) assert.ok(worker.includes(route), "Missing attendance route " + route);
  assert.ok(worker.includes("attendance.records.save"));
  assert.ok(worker.includes("status IN ('present','absent','late','excused')"));
  assert.ok(admin.includes('id="sec-attendance"'));
  assert.ok(admin.includes("attendance-status"));
  assert.ok(admin.includes("/api/admin/platform/attendance/sessions/"));
  assert.ok(migration.includes("CREATE TABLE IF NOT EXISTS attendance_sessions"));
  assert.ok(migration.includes("CREATE TABLE IF NOT EXISTS attendance_records"));
});


test("legacy active teacher accounts are synchronized into the public directory from their assignments", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes("async function ensureTeacherDirectoryProfiles(env)"));
  assert.ok(worker.includes("FROM admin_users a JOIN teacher_assignments ta ON ta.teacher_admin_id=a.id"));
  assert.ok(worker.includes("WHERE a.role='teacher' AND COALESCE(a.is_active,1)=1"));
  assert.ok(worker.includes("UPDATE academy_teacher_profiles SET display_name=?,subject=?,grade=?"));
  assert.ok(worker.includes("INSERT INTO academy_teacher_profiles"));
  assert.ok(worker.includes("await ensureTeacherDirectoryProfiles(env)"));
});

test("teacher accounts are separate from public teacher profiles and scoped by explicit grade-subject assignments", () => {
  const worker = read("worker.js");
  const teacher = read("teacher.html");
  const management = read("teacher-management.html");
  assert.ok(worker.includes("CREATE TABLE IF NOT EXISTS teacher_assignments"));
  assert.ok(worker.includes("INSERT INTO admin_users(username,password_hash,display_name,email,role,is_active,created_at)"));
  assert.ok(worker.includes("arabicNormSql('grade')") && worker.includes("arabicNormSql('subject')"));
  assert.ok(worker.includes("غير مصرح بعرض هذا الصف أو المادة"));
  assert.ok(worker.includes("admin.role!=='teacher'"));
  assert.ok(teacher.includes("/api/admin/platform/teacher-portal/me"));
  assert.ok(teacher.includes("/api/admin/platform/teacher-portal/roster"));
  assert.ok(management.includes("/api/admin/platform/teacher-accounts"));
  assert.ok(!worker.includes("hasPerm('teacher','attendance')"));
});

test("teachers can update only their own public profile and upload a validated profile photo", () => {
  const worker = read("worker.js");
  const teacher = read("teacher.html");
  assert.ok(worker.includes("/api/admin/platform/teacher-portal/profile/photo"));
  assert.ok(worker.includes("/api/admin/platform/teacher-portal/profile'"));
  assert.ok(worker.includes("UPDATE academy_teacher_profiles SET photo_url=? WHERE teacher_admin_id=?"));
  assert.ok(worker.includes("UPDATE admin_users SET display_name=? WHERE id=? AND role='teacher'"));
  assert.ok(worker.includes("file.size>5*1024*1024"));
  assert.ok(worker.includes("const jpeg=") && worker.includes("const png=") && worker.includes("const webp="));
  assert.ok(teacher.includes("id=\"profileBox\""));
  assert.ok(teacher.includes("id=\"teacherPhotoFile\""));
  assert.ok(teacher.includes("id=\"saveTeacherProfile\""));
  assert.ok(teacher.includes("/api/admin/platform/teacher-portal/profile/photo"));
});

test("teacher role has no global content, exam, analytics, notification, or student-directory permissions", () => {
  const worker = read("worker.js");
  assert.match(worker, /teacher:\s*\['dashboard'\]/);
  assert.ok(worker.includes("if(admin.role!=='teacher')return reply"));
  assert.ok(worker.includes("غير مصرح بعرض هذا الصف أو المادة"));
});

test("teacher assignment migration is additive and repeat-safe", () => {
  const sql = read("migrations/004_teacher_assignments.sql");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS teacher_assignments/i);
  assert.match(sql, /UNIQUE\s*\(teacher_admin_id,\s*grade,\s*subject\)/i);
  assert.doesNotMatch(sql, /\bDROP\s+(?:TABLE|COLUMN|INDEX)\b|\bDELETE\s+FROM\b|\bTRUNCATE\b/i);
});
test("preview smoke verifies teacher content is private until admin approval and purchase", () => {
  const workflow = read(".github/workflows/preview-smoke.yml");
  for (const text of [
    "/api/admin/platform/teacher-portal/content",
    "Preview teacher-owned lesson",
    "/api/admin/platform/teacher-content/submissions?status=pending",
    "/api/admin/platform/teacher-content/submissions/$TEACHER_SUBMISSION_ID/review",
    "teacher-content-before-approval.json",
    "teacher-content-after-approval.json",
    "/api/orders",
    "/api/admin/orders/$TEACHER_ORDER_ID",
    "Teacher content submission, admin publication, student visibility, and purchase approval passed."
  ]) assert.ok(workflow.includes(text), "Preview teacher content purchase flow missing: " + text);
});

test("preview smoke exercises real multi-teacher requests and administrator approvals", () => {
  const workflow = read(".github/workflows/preview-smoke.yml");
  for (const text of [
    "/api/student/platform/teachers",
    "/api/student/platform/teacher-requests",
    "/api/admin/platform/teacher-join-requests?status=pending",
    "/api/admin/platform/teacher-join-requests/$REQUEST_ID/review",
    "Preview Teacher Two",
    "Student multi-teacher requests, administrator approvals, and teacher roster passed."
  ]) assert.ok(workflow.includes(text), "Preview multi-teacher flow missing: " + text);
  assert.ok(!workflow.includes("INSERT INTO student_teacher_requests(student_id,teacher_profile_id,status,reviewed_by,reviewed_at)"), "Do not bypass the real student/admin request flow.");
});

test("preview smoke verifies teacher login, allowed roster, and denied cross-scope/global access", () => {
  const workflow = read(".github/workflows/preview-smoke.yml");
  for (const text of [
    "/api/admin/platform/teacher-accounts",
    "/api/admin/platform/teacher-portal/me",
    "/api/admin/platform/teacher-portal/roster?grade=Preview&subject=Logic",
    "teacher-wrong-scope.json",
    "teacher-global-students.json",
    "teacher-attendance.json"
  ]) assert.ok(workflow.includes(text), "Preview teacher smoke assertion missing: " + text);
});

test("teacher content submissions require assigned subjects and explicit admin approval before student publication", () => {
  const worker = read("worker.js");
  const teacher = read("teacher.html");
  const admin = read("admin.html");
  const home = read("index.html");
  const login = read("login.html");
  const migration = read("migrations/005_teacher_content_approval.sql");
  const pricingMigration = read("migrations/006_teacher_content_pricing.sql");
  assert.ok(worker.includes("CREATE TABLE IF NOT EXISTS teacher_content_submissions"));
  assert.ok(worker.includes("proposedPrice") && worker.includes("proposedIsFree"));
  assert.ok(worker.includes("s.price,s.is_free"));
  assert.ok(teacher.includes("contentPricing") && teacher.includes("form.append('price',String(price))"));
  assert.ok(admin.includes("data-price") && admin.includes("السعر المقترح"));
  assert.match(pricingMigration, /ADD COLUMN price REAL/i);
  assert.match(pricingMigration, /ADD COLUMN is_free INTEGER/i);
  assert.ok(worker.includes("arabicNormSql('grade')") && worker.includes("arabicNormSql('subject')"));
  assert.ok(worker.includes("status:'pending'") || worker.includes("status:'pending'"));
  assert.ok(worker.includes("if(submission.status!=='pending')"));
  assert.ok(worker.includes("teacher-content/submissions"));
  assert.ok(worker.includes("teacher-portal/content"));
  assert.ok(worker.includes("teacher-content/submissions"));
  assert.ok(teacher.includes("إرسال للمراجعة"));
  assert.ok(teacher.includes("const file=type==='pdf'||type==='image'"));
  assert.ok(admin.includes("sec-teacher-content"));
  assert.ok(admin.includes("window.reviewTeacherSubmission"));
  assert.ok(admin.includes("window.previewTeacherFile"));
  assert.ok(home.includes('href="./teacher.html">بوابة المدرس</a>'));
  assert.ok(login.includes('href="./teacher.html">') && login.includes('بوابة المدرس'));
  assert.match(migration, /CREATE TABLE IF NOT EXISTS teacher_content_submissions/i);
  assert.doesNotMatch(migration, /\\bDROP\\s+(?:TABLE|COLUMN|INDEX)\\b|\\bDELETE\\s+FROM\\b|\\bTRUNCATE\\b/i);
});

test("approved teacher video and external links are returned to enrolled students and opened as external resources", () => {
  const worker = read("worker.js");
  const student = read("student.html");
  const library = read("materials.html");
  assert.ok(worker.includes("m.type, m.price, m.is_free, m.external_url"));
  assert.ok(student.includes("function openMaterialItem(item,resumePage=1)"));
  assert.ok(student.includes("window.open(item.external_url"));
  assert.ok(library.includes("فتح الرابط / الفيديو"));
});


test("public teacher applications are rate limited by IP and username", () => {
  const worker = read("worker.js");
  const start = worker.indexOf('if (method === "POST" && path === "/api/teacher/applications")');
  const end = worker.indexOf("// Public image delivery", start);
  const route = worker.slice(start, end);
  assert.ok(route.includes("'teacher-application-ip', '*', 10, 3600"));
  assert.ok(route.includes("'teacher-application-user', username, 3, 3600"));
  assert.ok(route.includes("teacherApplicationIpAllowed"));
  assert.ok(route.includes("teacherApplicationUserAllowed"));
});

test("teacher registration is approval-gated and supports multiple grades including third secondary", () => {
  const worker = read("worker.js");
  const registration = read("teacher.html");
  const legacyRegistration = read("teacher-register.html");
  const admin = read("admin.html");
  assert.ok(worker.includes("/api/teacher/applications"));
  assert.ok(worker.includes("/api/admin/platform/teacher-applications"));
  assert.ok(worker.includes("teacher.application.approve"));
  assert.ok(registration.includes("الصف الأول الثانوي"));
  assert.ok(registration.includes("الصف الثاني الثانوي"));
  assert.ok(registration.includes("الصف الثالث الثانوي"));
  assert.ok(registration.includes('id="teacherApplication"'));
  assert.ok(registration.includes("/api/teacher/applications"));
  assert.ok(legacyRegistration.includes("teacher.html#teacherApplication"));
  assert.ok(admin.includes("teacherApplicationsTbody"));
  assert.ok(admin.includes("قبول وإنشاء الحساب"));
});

test("teacher assigned subjects match grades and names without case or whitespace sensitivity", () => {
  const teacher = read("teacher.html");
  const worker = read("worker.js");
  assert.ok(teacher.includes("norm=s=>String(s??'').trim().toLowerCase()"));
  assert.ok(teacher.includes("normAr(s.grade)===normAr(grade)"));
  assert.ok(teacher.includes("لا توجد مادة مسندة لهذا الصف"));
  assert.ok(worker.includes("arabicNormSql('ta.grade')"));
  assert.ok(worker.includes("arabicNormSql('ta.subject')"));
});

test("teacher content selection is explicitly grade-scoped in UI and Worker", () => {
  const teacher = read("teacher.html");
  const worker = read("worker.js");
  assert.match(teacher, /id="contentGrade"/);
  assert.ok(teacher.includes("/api/admin/platform/teacher-portal/subjects"));
  assert.ok(teacher.includes("form.append('grade'"));
  assert.ok(worker.includes("/api/admin/platform/teacher-portal/subjects"));
  assert.ok(worker.includes("normalizeArabicText(requestedGrade)!==normalizeArabicText(subject.grade)"));
  assert.ok(worker.includes("هذه المادة ليست ضمن إسنادات حسابك"));
});

test("homepage exposes teacher and parent portals without a separate teacher application link", () => {
  const home = read("index.html");
  assert.match(home, /href="\.\/teacher\.html">بوابة المدرس/);
  assert.match(home, /href="\.\/parent\.html">بوابة ولي الأمر/);
  assert.doesNotMatch(home, /href="\.\/teacher-register\.html"/);
});

test("API responses include baseline browser security headers without widening CORS", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("function corsHeaders(request, env)");
  const end = worker.indexOf("\nfunction reply(", start);
  assert.notEqual(start, -1, "CORS header helper must exist");
  const helper = worker.slice(start, end);
  for (const header of [
    '"X-Content-Type-Options": "nosniff"',
    '"X-Frame-Options": "DENY"',
    '"Referrer-Policy": "no-referrer"',
    '"Permissions-Policy": "camera=(), microphone=(), geolocation=()"',
    '"Content-Security-Policy": "default-src \'none\'; frame-ancestors \'none\'; base-uri \'none\'; form-action \'none\'"',
    '"Strict-Transport-Security": "max-age=31536000; includeSubDomains"'
  ]) assert.ok(helper.includes(header), "Missing API security header: " + header);
  assert.ok(helper.includes('allowed.includes(origin)'), "CORS must continue checking the configured origin allowlist");
  assert.ok(!helper.includes('access-control-allow-origin": "*"'), "Do not hardcode wildcard CORS");
});

test("teacher roster only exposes approved active students enrolled in the teacher's assigned subject", () => {
  const worker = read("worker.js");
  const rosterStart = worker.indexOf("if(method==='GET'&&path.endsWith('/roster'))");
  const rosterEnd = worker.indexOf("\n        }", rosterStart);
  const route = worker.slice(rosterStart, rosterEnd);
  assert.ok(route.includes("arabicNormSql('grade')") && route.includes("arabicNormSql('subject')"));
  assert.ok(route.includes("JOIN student_subjects ss ON ss.student_id=s.id"));
  assert.ok(route.includes("JOIN subjects sub ON sub.id=ss.subject_id"));
  assert.ok(route.includes("arabicNormSql('sub.name')"));
  assert.ok(route.includes("COALESCE(s.is_active,1)=1"));
  assert.ok(route.includes("COALESCE(s.approval_status,'approved')='approved'"));
});


test("admin page keeps ad button handlers alive when optional order filter is absent", () => {
  const admin = read("admin.html");
  assert.ok(admin.includes("$('#orderFilter')?.addEventListener('change',loadOrders);"));
  const filterBinding = admin.indexOf("$('#orderFilter')?.addEventListener('change',loadOrders);");
  const saveAdBinding = admin.indexOf("$('#saveAdBtn').onclick=");
  const resetAdBinding = admin.indexOf("$('#resetAdBtn').onclick=");
  assert.notEqual(filterBinding, -1, "Optional order filter binding must be null-safe");
  assert.ok(saveAdBinding > filterBinding, "Ad save handler must remain after the optional filter binding");
  assert.ok(resetAdBinding > filterBinding, "Ad new/reset handler must remain after the optional filter binding");
});

test("shared theme enforces a unified full-width mobile app layout without desktop sidebar squeeze", () => {
  const css = read("assets/zm-future-theme.css");
  for (const rule of [
    "@media(max-width:1100px)", ".app{display:block!important",
    ".sidebar{position:fixed!important", ".sidebar.open{transform:translateX(0)!important}",
    ".bottom-nav{display:flex!important", ".table-wrap,.wrap{max-width:100%;overflow-x:auto!important",
    "env(safe-area-inset-bottom)"
  ]) assert.ok(css.includes(rule), "Missing responsive app rule: " + rule);
  for (const page of ["admin.html","student.html","parent.html","login.html","register.html"]) {
    assert.ok(read(page).includes("zm-future-theme.css"), "Shared responsive theme missing from " + page);
  }
});

test("teacher attendance portal has UI and teacher-scoped server authorization",()=>{const teacher=read("teacher.html"),worker=read("worker.js");for(const id of ["attendanceBox","attGrade","attSubject","attCreate","attSessions","attStudents","attSave","attLock","attReportBtn"])assert.ok(teacher.includes('id="'+id+'"'),"Missing "+id);assert.ok(worker.includes("const teacherAttendance=admin.role==='teacher'"));assert.ok(worker.includes("teacherSessionScope"));assert.ok(worker.includes("لا يمكنك إنشاء جلسة لهذه المادة أو الصف."));assert.ok(worker.includes("جلسة الحضور غير موجودة أو غير مسندة إليك."));});


test("teacher attendance assignment scope matches normalized grade and subject names", () => {
  const worker = read("worker.js");
  assert.ok(worker.includes("arabicNormSql('ta.grade')"));
  assert.ok(worker.includes("arabicNormSql('ta.subject')"));
  assert.ok(worker.includes("arabicNormSql('sub.grade')"));
  assert.ok(worker.includes("arabicNormSql('grade')"));
  assert.ok(worker.includes("arabicNormSql('subject')"));
});


test("Arabic teacher assignment labels normalize hamza, ta marbuta, and spacing across portal and attendance",()=>{const worker=read("worker.js"),teacher=read("teacher.html");assert.ok(worker.includes("function normalizeArabicText(value)"));assert.ok(worker.includes("function arabicNormSql(expression)"));assert.ok(worker.includes("const sessionGrade=teacherAttendance?(attendanceGrade||grade):grade"));assert.ok(teacher.includes("normAr=s=>"));assert.ok(teacher.includes("normAr(x.grade)===normAr(grade)"));assert.ok(teacher.includes("normAr(s.grade)===normAr(grade)"));});


test("CORS fails closed when the allowed-origin setting is missing", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("function corsHeaders");
  const end = worker.indexOf("\nfunction reply", start);
  const helper = worker.slice(start, end);
  assert.ok(helper.includes('String(env.ALLOWED_ORIGINS || "")'));
  assert.ok(!helper.includes('env.ALLOWED_ORIGINS || "*"'));
  assert.ok(helper.includes('allowed.includes("*")'), "Wildcard must remain an explicit opt-in only");
});

test("sensitive and high-volume platform actions have server-side rate limits", () => {
  const worker = read("worker.js");
  const setupStart = worker.indexOf('path === "/api/admin/setup"');
  const setupEnd = worker.indexOf("// تسجيل دخول الإدارة", setupStart);
  const setup = worker.slice(setupStart, setupEnd);
  assert.ok(setup.includes("consumeApiRateLimit"));
  assert.ok(setup.includes('"admin-setup"'));
  assert.ok(worker.includes("consumeApiRateLimit(env, request, 'student-post-like'"));
  assert.ok(worker.includes("consumeApiRateLimit(env, request, 'student-post-comment'"));
});


test("public sponsored-ad analytics events are rate-limited server-side", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("if (method === 'POST' && /^\\/api\\/public\\/ads");
  const end = worker.indexOf("\n  if (method === 'GET' && path.startsWith('/api/public/pages/')", start);
  const route = worker.slice(start, end);
  assert.ok(route.includes("consumeApiRateLimit"));
  assert.ok(route.includes("'public-ad-event'"));
  assert.ok(route.includes("30, 60"));
  assert.ok(route.includes("429"));
});


test("dynamic homepage and student-feed URLs reject unsafe schemes", () => {
  const homepage = read("index.html");
  const student = read("student.html");
  const feed = read("feed.html");
  for (const page of [homepage, student]) {
    assert.ok(page.includes("u.protocol==='https:'"));
    assert.ok(page.includes("safeUrl(h.primaryUrl)"));
    assert.ok(page.includes("safeUrl(an.url)"));
    assert.ok(!page.includes("b.logoUrl"), "approved original logo must not be overridden by saved settings");
    assert.ok(page.includes("safeUrl(b.heroImageUrl)"));
  }
  assert.ok(feed.includes("p.link_url&&/^https:"));
  assert.ok(feed.includes("noopener noreferrer"));
});


test("student and parent account revocation cannot revive old sessions after reactivation", () => {
  const worker = read("worker.js");
  const studentApprovalStart = worker.indexOf('const studentApprovalMatch = path.match');
  const studentApprovalEnd = worker.indexOf('// قائمة الطلاب بالتفاصيل الصحيحة', studentApprovalStart);
  const studentApproval = worker.slice(studentApprovalStart, studentApprovalEnd);
  assert.ok(studentApproval.includes('if (decision==="rejected")'));
  assert.ok(studentApproval.includes('DELETE FROM student_sessions WHERE student_id=?'));
  const studentDisableStart = worker.indexOf('if (method === "PATCH" && studentDetailsMatch)');
  const studentDisableEnd = worker.indexOf('// حذف طالب مع الحفاظ على سجل الطلبات', studentDisableStart);
  const studentDisable = worker.slice(studentDisableStart, studentDisableEnd);
  assert.ok(studentDisable.includes('if (!body.is_active)'));
  assert.ok(studentDisable.includes('DELETE FROM student_sessions WHERE student_id = ?'));
  const parentReviewStart = worker.indexOf("const parentReviewMatch=path.match");
  const parentReviewEnd = worker.indexOf("// Parents management", parentReviewStart);
  const parentReview = worker.slice(parentReviewStart, parentReviewEnd);
  assert.ok(parentReview.includes("if(decision==='rejected')"));
  assert.ok(parentReview.includes("DELETE FROM parent_sessions WHERE parent_id=?"));
  const parentSessionStart = worker.indexOf("async function parentSession");
  const parentSessionEnd = worker.indexOf("function settingDefault", parentSessionStart);
  const parentSession = worker.slice(parentSessionStart, parentSessionEnd);
  assert.ok(parentSession.includes("Number(row.is_active) === 0"));
  assert.ok(parentSession.includes('row.approval_status !== "approved"'));
});


test("public authentication and welcome pages reject unsafe dynamic homepage URLs", () => {
  for (const file of ["login.html", "register.html", "welcome.html"]) {
    const source = read(file);
    assert.ok(source.includes("const safeUrl=value=>"), file + " must define the HTTPS URL validator");
    assert.ok(source.includes("const u=safeUrl(h.primaryUrl)"), file + " must validate primary hero links");
    assert.ok(source.includes("const u=safeUrl(h.secondaryUrl)"), file + " must validate secondary hero links");
    assert.ok(source.includes("const announcementUrl=safeUrl(an.url)"), file + " must validate announcement links");
    assert.ok(source.includes("const heroImageUrl=safeUrl(b.heroImageUrl)"), file + " must validate dynamic image URLs");
    assert.ok(!source.includes("b.logoUrl"), file + " must keep the approved original logo, not a saved old logo");
    assert.doesNotMatch(source, /links\[0\]\.href=h\.primaryUrl|links\[1\]\.href=h\.secondaryUrl|link\.href=an\.url/);
  }
  const welcome = read("welcome.html");
  assert.ok(welcome.includes("const safe=safeUrl(url);if(safe)"), "Welcome social links must be HTTPS-only");
});

test("admin ad media previews reject unsafe URL schemes and allow HTTPS plus same-origin blob previews", () => {
  const admin = read("admin.html");
  assert.ok(admin.includes("function safeAdMediaUrl(value)"));
  assert.ok(admin.includes("u.protocol==='https:'"));
  assert.ok(admin.includes("u.protocol==='blob:'&&u.origin===location.origin"));
  assert.ok(admin.includes("const u=safeAdMediaUrl(src)"));
  assert.ok(admin.includes("if(!u){box.textContent='';return;}"));
});

test("social feed and admin community media previews reject unsafe URL schemes", () => {
  const feed = read("feed.html");
  const socialAdmin = read("social-admin.html");
  assert.ok(feed.includes("const safeMediaUrl=value=>"));
  assert.ok(feed.includes("u.protocol==='https:'"));
  assert.ok(feed.includes("const mediaUrl=safeMediaUrl(p.image_url)"));
  assert.ok(feed.includes("esc(mediaUrl)"));
  assert.ok(socialAdmin.includes("const safeMediaUrl=value=>"));
  assert.ok(socialAdmin.includes("u.protocol==='blob:'&&u.origin===location.origin"));
  assert.ok(socialAdmin.includes("const mediaUrl=safeMediaUrl(p.image_url)"));
  assert.ok(socialAdmin.includes("safeMediaUrl(URL.createObjectURL(f))"));
});

test("admin dynamic data is not interpolated into inline JavaScript handlers", () => {
  const source = read("admin.html");
  assert.ok(source.includes('data-edit-ad="'));
  assert.ok(source.includes("JSON.parse(btn.dataset.editAd)"));
  assert.ok(source.includes('data-delete-media="'));
  assert.ok(source.includes("btn.dataset.deleteMedia"));
  assert.ok(source.includes('data-rollback-key="'));
  assert.ok(source.includes("btn.dataset.rollbackKey"));
  assert.doesNotMatch(source, /onclick=['"]window\.__editAd\(/);
  assert.doesNotMatch(source, /onclick="window\.__rollbackPage\(/);
  assert.doesNotMatch(source, /onclick="window\.__delMedia\(/);
});

test("exam final submission is rate limited, size bounded, question-scoped, and owner-scoped", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("if (method==='POST' && /^\\/api\\/student\\/platform\\/exam-attempts\\/\\d+\\/submit$/.test(path))");
  const end = worker.indexOf("if (method==='GET' && /^\\/api\\/student\\/platform\\/exam-attempts\\/\\d+\\/result$/.test(path)", start);
  assert.ok(start >= 0 && end > start, "Exam submit route must exist");
  const route = worker.slice(start, end);
  assert.ok(route.includes("consumeApiRateLimit(env,request,'exam-submit',attemptId,5,60)"));
  assert.ok(route.includes("Array.isArray(incoming)"));
  assert.ok(route.includes("const allowed = new Set"));
  assert.ok(route.includes("JSON.stringify(answers).length > 30000"));
  assert.ok(route.includes("WHERE id=? AND student_id=? AND status='in_progress'"));
  assert.ok(route.includes("saved.meta?.changes"));
});

test("preview Worker fails closed for CORS and does not expose detailed errors", () => {
  const preview = read("wrangler.preview.toml");
  assert.match(preview, /ALLOWED_ORIGINS = ""/);
  assert.match(preview, /DEBUG_ERRORS = "0"/);
  assert.doesNotMatch(preview, /ALLOWED_ORIGINS = "\*"/);
});

test("admin uploads are rate limited and multipart size is checked before parsing", () => {
  const worker = read("worker.js");
  const start = worker.indexOf('if (method === "POST" && path === "/api/admin/upload")');
  const end = worker.indexOf("if (method ===", start + 10);
  assert.ok(start >= 0 && end > start, "Admin upload route must exist");
  const route = worker.slice(start, end);
  assert.ok(route.includes('consumeApiRateLimit(env, request, "admin-upload", session.admin_id, 10, 3600)'));
  assert.ok(route.indexOf("declaredLength > MAX_FILE_SIZE + 1024 * 1024") < route.indexOf("request.formData()"));
});

test("teacher content submissions are rate limited and size checked before multipart parsing", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("if (path === '/api/admin/platform/teacher-portal/content')");
  const end = worker.indexOf("if (path === '/api/admin/platform/teacher-content/submissions')", start);
  assert.ok(start >= 0 && end > start, "Teacher content route must exist");
  const route = worker.slice(start, end);
  assert.ok(route.includes("consumeApiRateLimit(env,request,'teacher-content-upload',admin.id,10,3600)"));
  assert.ok(route.indexOf("declaredLength > MAX_FILE_SIZE + 1024 * 1024") < route.indexOf("request.formData()"));
});


test("public media delivery streams GitHub raw files and supports content larger than 1 MB", () => {
  const worker = read("worker.js");
  const start = worker.indexOf('if (method === "GET" && path.startsWith("/api/media/"))');
  const end = worker.indexOf("// إعدادات الصفحة الرئيسية", start);
  assert.ok(start >= 0 && end > start);
  const route = worker.slice(start, end);
  assert.ok(route.includes('githubHeaders(env, "application/vnd.github.raw")'));
  assert.ok(route.includes("new Response(stored.body"));
  assert.doesNotMatch(route, /stored\.json\(\)|item\.content|encoding !== "base64"/);
});

test("teacher submission previews stream raw GitHub content for files larger than 1 MB", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("const fileMatch=path.match(/^\\/api\\/admin\\/platform\\/teacher-content");
  const end = worker.indexOf("const reviewMatch=", start);
  assert.ok(start >= 0 && end > start);
  const route = worker.slice(start, end);
  assert.ok(route.includes("githubHeaders(env,'application/vnd.github.raw')"));
  assert.ok(route.includes("new Response(stored.body"));
  assert.doesNotMatch(route, /stored\.json\(\)|data\.content|encoding!=='base64'/);
});

test("student photo uploads are rate limited and size checked before multipart parsing", () => {
  const worker = read("worker.js");
  const start = worker.indexOf('if (method === "POST" && path === "/api/student/photo")');
  const end = worker.indexOf("// عرض ملف PDF", start);
  assert.ok(start >= 0 && end > start);
  const route = worker.slice(start, end);
  assert.ok(route.includes('consumeApiRateLimit(env, request, "student-photo-upload", session.student_id, 5, 3600)'));
  assert.ok(route.indexOf("declaredLength > 6 * 1024 * 1024") < route.indexOf("request.formData()"));
});

test("teacher attendance rosters and writes are scoped to the assigned subject and enrolled students", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("if (path.startsWith('/api/admin/platform/attendance'))");
  const end = worker.indexOf("// Settings", start);
  assert.ok(start >= 0 && end > start);
  const route = worker.slice(start, end);
  assert.ok(route.includes("if(!Number.isInteger(subjectId)||subjectId<1)"));
  assert.ok(route.includes("JOIN student_subjects ss ON ss.student_id=s.id AND ss.subject_id=?"));
  assert.ok(route.includes("ss.subject_id=s.subject_id"));
  assert.ok(route.includes("SELECT s.id,s.grade,s.subject_id,s.status FROM attendance_sessions s"));
  assert.ok(route.includes("COALESCE(st.approval_status,'approved')='approved'"));
  assert.ok(route.includes("COALESCE(approval_status,'approved')='approved'"));
});

test("student progress CSV neutralizes spreadsheet formula cells", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("if (method==='GET' && path==='/api/admin/platform/progress/export.csv')");
  const end = worker.indexOf("// Student progress (admin view)", start);
  assert.ok(start >= 0 && end > start);
  const route = worker.slice(start, end);
  assert.ok(route.includes("/^[\\u0000-\\u0020]*[=+\\-@]/.test(value)"));
  assert.ok(route.includes("value=\"'\"+value"));
});

test("50 MB content upload limit is consistent in the material editor and deployment documentation", () => {
  const admin = read("admin.html");
  const deploy = read("docs/DEPLOYMENT.md");
  const readiness = read("docs/RELEASE-READINESS.md");
  assert.ok(admin.includes("file.size>50*1024*1024)return showMsg('حجم الملف يجب ألا يتجاوز 50 ميجابايت')"));
  assert.ok(deploy.includes("ملفات المحتوى حتى 50 MB"));
  assert.ok(readiness.includes("حد رفع للمحتوى يصل إلى 50 MB"));
  assert.doesNotMatch(deploy, /ملفات المحتوى حتى 25 MB/);
  assert.doesNotMatch(readiness, /حد رفع للمحتوى يصل إلى 25 MB/);
});

test("multi-teacher enrollment requires administrator approval and preserves teacher ownership", () => {
  const worker = read("worker.js");
  const signup = read("register.html");
  const application = read("teacher.html");
  const directory = read("teachers.html");
  const admin = read("admin.html");
  assert.ok(worker.includes("/api/teacher/applications/photo"));
  assert.ok(worker.includes("ensureColumn(env, \"teacher_applications\", \"photo_url\", \"TEXT\")"));
  assert.ok(worker.includes("INSERT INTO academy_teacher_profiles(teacher_admin_id,display_name,subject,grade,photo_url,is_active)"));
  assert.ok(worker.includes("/api/student/platform/teacher-requests"));
  assert.ok(worker.includes("/api/admin/platform/teacher-join-requests"));
  assert.ok(worker.includes("hasPerm(admin.role,'roles')"));
  assert.ok(worker.includes("tr.status='approved'"));
  assert.ok(worker.includes("teacher_admin_id"));
  assert.ok(signup.includes("/api/public/teachers"));
  assert.ok(signup.includes("teacher_ids:"));
  const studentRegistration = worker.slice(worker.indexOf('if (method === "POST" && path === "/api/students/register")'), worker.indexOf("// تسجيل دخول الطالب"));
  assert.ok(studentRegistration.includes("const teacherIds"));
  assert.ok(studentRegistration.includes("student_teacher_requests"));
  assert.ok(worker.includes("AND EXISTS (SELECT 1 FROM academy_teacher_profiles tp JOIN student_teacher_requests tr"));
  assert.ok(application.includes("/api/teacher/applications/photo"));
  assert.ok(directory.includes("/api/student/platform/teacher-requests"));
  assert.ok(admin.includes("teacherJoinRequestsTbody"));
  assert.ok(admin.includes("reviewTeacherJoinRequest"));
  assert.ok(worker.includes("Teacher application rollback failed"));
  assert.ok(worker.includes("DELETE FROM teacher_assignments WHERE teacher_admin_id=?"));
  assert.ok(worker.includes("status='pending',password_hash=?,review_note=NULL,reviewed_by=NULL,reviewed_at=NULL"));
});

test("teacher-owned materials require an approved student-teacher link on every student access path", () => {
  const worker = read("worker.js");
  const studentRoutesStart = worker.indexOf('const teacherMaterialRoute =');
  const studentRoutesEnd = worker.indexOf('// عرض صورة الطالب المحفوظة', studentRoutesStart);
  const studentRoutes = worker.slice(studentRoutesStart, studentRoutesEnd);
  const viewStart = worker.indexOf('const materialViewMatch = path.match');
  const viewEnd = worker.indexOf('// بيانات الطالب ومواده', viewStart);
  const materialView = worker.slice(viewStart, viewEnd);
  const purchasesStart = worker.indexOf('if (method === "GET" && path === "/api/student/purchases")');
  const purchasesEnd = worker.indexOf('// حذف الطلب المرفوض أو إخفاء عملية الشراء', purchasesStart);
  const purchases = worker.slice(purchasesStart, purchasesEnd);
  const ordersStart = worker.indexOf('if (method === "POST" && path === "/api/orders")');
  const ordersEnd = worker.indexOf('// ==================== PLATFORM EXTENSIONS', ordersStart);
  const orders = worker.slice(ordersStart, ordersEnd);
  assert.ok(studentRoutes.includes('tr.status=\'approved\''), "progress and favorites must be enrollment-gated");
  assert.ok((studentRoutes.match(/tr.status=\'approved\'/g) || []).length >= 4, "all progress/favorites reads and writes must be gated");
  assert.ok(materialView.includes("tr.status='approved'"), "direct material viewing must be enrollment-gated");
  assert.ok(purchases.includes("tr.status='approved'"), "purchase history must hide unapproved teacher content");
  assert.ok(orders.includes("tr.status='approved'"), "new purchase requests must require approved enrollment");
  const adminOrderStart = worker.indexOf('const orderStatus = path.match(/^\\/api\\/admin\\/orders');
  const adminOrderEnd = worker.indexOf('const studentApprovalMatch', adminOrderStart);
  const adminOrderRoute = worker.slice(adminOrderStart, adminOrderEnd);
  assert.ok(adminOrderRoute.includes("approvedLink"), "admin approval must recheck the teacher link");
  assert.ok(adminOrderRoute.includes("tr.status='approved'"), "admin cannot approve teacher content after enrollment is revoked");
});



test("teacher content deletion requires teacher ownership and administrator approval",()=>{
  const worker=read("worker.js"),teacher=read("teacher.html"),admin=read("admin.html");
  assert.ok(worker.includes("CREATE TABLE IF NOT EXISTS teacher_content_deletion_requests"));
  assert.ok(worker.includes("WHERE id=? AND teacher_admin_id=?"),"Teacher deletion requests must be owner-scoped");
  assert.ok(worker.includes("submission.status!=='approved'||!submission.material_id"),"Only published teacher content can be requested for deletion");
  assert.ok(worker.includes("teacher-content/deletion-requests"));
  assert.ok(worker.includes("INSERT OR IGNORE INTO archived_materials(material_id)"),"Approval must archive rather than destroy linked purchase history");
  assert.ok(worker.includes("teacher.content.delete.request"));
  assert.ok(teacher.includes("طلب حذف المحتوى"));
  assert.ok(teacher.includes("سيظل المحتوى ظاهرًا للطلاب حتى توافق الإدارة"));
  assert.ok(teacher.includes("deletion_request_status"));
  assert.ok(admin.includes("teacherDeletionTbody"));
  assert.ok(admin.includes("reviewTeacherDeletionRequest"));
  assert.ok(admin.includes("موافقة على الحذف"));
});


test("student content viewer renders repeated account-specific watermarks on PDFs, images, and videos",()=>{
  const student=read("student.html");
  assert.ok(student.includes("function createPersonalWatermark()"));
  assert.ok(student.includes("studentName=String(currentStudent?.name"));
  assert.ok(student.includes("studentPhone=String(currentStudent?.phone"));
  assert.ok(student.includes("const rows=Math.ceil(h/pitchY)+1"),"Watermark should repeat across the whole page");
  assert.ok(student.includes("pitchX=w*.34"),"Stamps sit on a fixed three-column grid");
  assert.ok(student.includes("rotate(-30deg)"));
  assert.ok(student.includes("imageBox.append(image,createPersonalWatermark())"));
  assert.ok(student.includes("box.append(canvas)"),"each page box is built with its canvas");
  assert.ok(student.includes("if(watermark)box.append(watermark)"),"the landing page carries its stamps from the start");
  assert.ok(student.includes('if(!item.box.querySelector(".pdfWatermark"))item.box.appendChild(createPersonalWatermark())'),"no page is ever drawn before its stamps are attached");
  assert.ok(student.includes("frame.append(media,createPersonalWatermark())"));
});


test("protected student PDFs open in one authenticated whole-file request, with no Range probe", () => {
  const worker = read("worker.js");
  const student = read("student.html");
  // The worker still answers Range for any client that asks; the viewer no longer asks.
  assert.match(worker, /const requestedRange = request\.headers\.get\("Range"\)/);
  assert.match(worker, /"Access-Control-Expose-Headers": "Accept-Ranges, Content-Range, Content-Length, ETag"/);
  assert.match(worker, /return new Response\(githubResponse\.body, \{ status: 206/);
  // One request, authenticated, the whole file, straight into PDF.js.
  assert.ok(!/Range":"bytes=0-0"/.test(student), "the one-byte probe is gone");
  assert.ok(!/rangeChunkSize/.test(student), "PDF.js is not pointed at a byte-range URL");
  assert.ok(!/Compatibility fallback for storage providers/.test(student), "no dead fallback branch");
  assert.match(student, /let response=await fetch\(viewUrl,\{headers:authHeaders,cache:"no-store"\}\)/);
  assert.match(student, /const buffer=await response\.arrayBuffer\(\)/);
  assert.match(student, /pdfjsLib\.getDocument\(\{data:new Uint8Array\(buffer\)\}\)\.promise/);
  assert.match(student, /createPersonalWatermark\(\)/);
});


test("a second open of the same material asks \"unchanged?\" instead of downloading 15 MB again", () => {
  const worker = read("worker.js");
  const student = read("student.html");
  // The API's blanket no-store used to ride along beside the route's own header and win.
  assert.match(worker, /const materialCors = \{ \.\.\.corsHeaders\(request, env\) \};/);
  assert.match(worker, /delete materialCors\["cache-control"\];/);
  // The phone sends the ETag it kept; the worker passes it to the storage API and answers 304.
  assert.match(worker, /upstreamHeaders\["If-None-Match"\] = clientEtag/);
  assert.match(worker, /if \(githubResponse\.status === 304 && clientEtag\)/);
  assert.match(worker, /const MATERIAL_MEMORY = new Map\(\)/);
  assert.match(student, /authHeaders\["If-None-Match"\]=tag/);
  assert.match(student, /response\.status===304&&storedEntry/);
  // The bytes the browser already has are kept on the device, and leave with the account.
  assert.match(student, /caches\.open\("zm-material-v1"\)/);
  assert.match(student, /caches\.delete\("zm-material-v1"\)/);
  assert.match(student, /for\(let k=0;k<keys\.length-2;k\+\+\)await pdfStore\.delete/);
});

test("the material viewer shows how much is left instead of a still message", () => {
  const student = read("student.html");
  assert.match(student, /function ensurePdfProgressBar\(\)/);
  assert.match(student, /pdfLoadBar/);
  assert.match(student, /response\.body\.getReader\(\)/);
  assert.match(student, /"جارٍ تحميل المذكرة "\+mb\+" \/ "/);
  assert.ok(!/جارٍ تحميل المذكرة\.\.\."\);\n  if\(response\.status===401\)/.test(student), "the old still message is replaced by live progress");
});

test("protected materials are kept at the edge and in the browser so a second open is free", () => {
  const worker = read("worker.js");
  assert.match(worker, /caches\.default/);
  assert.match(worker, /__material-cache/);
  assert.match(worker, /"Cache-Control": "private, max-age=600, must-revalidate"/);
  assert.match(worker, /If-None-Match/);
  assert.match(worker, /ctx\.waitUntil/);
  const route = worker.slice(worker.indexOf("const materialViewMatch"), worker.indexOf("__material-cache"));
  assert.ok(route.includes("hasPurchase") && route.includes("session.student_id"), "cache hits stay behind the access checks");
});

test("student protected viewer applies browser-level copy, context-menu, drag and print deterrents", () => {
  const student = read("student.html");
  assert.match(student, /protectedViewer\?\.addEventListener\("contextmenu"/);
  assert.match(student, /protectedViewer\?\.addEventListener\("dragstart"/);
  assert.match(student, /protectedViewer\?\.addEventListener\("copy"/);
  assert.match(student, /protectedViewer\?\.addEventListener\("cut"/);
  assert.match(student, /\["s","p","u","c","x","a"\]/);
  assert.match(student, /@media print/);
  assert.match(student, /Browsers cannot reliably cancel OS screenshot capture/);
});

test("per-user data view, archive, restore and permanent delete are admin-only and re-checked server-side", () => {
  const worker = read("worker.js");
  const admin = read("admin.html");
  assert.ok(worker.includes('/platform\\/users\\/(student|parent|teacher)'), "user account route");
  assert.match(worker, /const ACCOUNT_MANAGER_ROLES = \['super_admin', 'admin'\]/);
  assert.match(worker, /إدارة الحسابات متاحة للمدير الأعلى أو المدير فقط/);
  assert.match(worker, /account\.archive/);
  assert.match(worker, /account\.restore/);
  assert.match(worker, /account\.delete/);
  // A permanent delete is only reachable from an archived account, on the server too.
  assert.match(worker, /أرشف الحساب أولًا، ثم احذفه نهائيًا/);
  // Archive blocks every login path and every live session.
  assert.match(worker, /ACCOUNT_ARCHIVED/);
  assert.match(worker, /s\.archived_at IS NULL/);
  assert.match(worker, /a\.archived_at IS NULL/);
  // Restore must return a working account, not only clear a flag.
  assert.match(worker, /archived_at=NULL, is_active=1/);
  // The list shown in the browser and the rows the delete removes come from one source.
  assert.match(worker, /function accountDependents\(type, id\)/);
  assert.match(worker, /async function accountRemovalList/);
  assert.match(worker, /async function deleteAccountRows/);
  assert.match(worker, /const removal = await accountRemovalList/);
  // Browser surface.
  assert.ok(admin.includes('id="studentsList"'));
  assert.ok(admin.includes('id="teacherAccountsList"'));
  assert.ok(admin.includes('id="userSheet"'));
  assert.ok(admin.includes("openUserSheet"));
  assert.ok(admin.includes("showDeleteConfirm"));
  assert.ok(admin.includes("بيانات المستخدم"));
});

test("archive columns ship as an additive migration that keeps every existing row", () => {
  const sql = fs.readFileSync(path.join(process.cwd(), "migrations/007_user_archive.sql"), "utf8");
  for (const table of ["students", "parents", "admin_users"]) {
    assert.match(sql, new RegExp(`ALTER TABLE ${table} ADD COLUMN archived_at TEXT`, "i"));
  }
  assert.doesNotMatch(sql.replace(/^\s*--.*$/gm, ""), /\b(DROP|TRUNCATE|DELETE)\b/i);
  const worker = read("worker.js");
  assert.match(worker, /\['students', 'archived_at', 'TEXT'\]/);
  assert.match(worker, /\['parents', 'archived_at', 'TEXT'\]/);
  assert.match(worker, /\['admin_users', 'archived_at', 'TEXT'\]/);
});

test("student rows are compact cards and every field stays reachable", () => {
  const admin = read("admin.html");
  assert.ok(!admin.includes('id="studentsTbody"'), "the wide students table should be gone");
  assert.ok(admin.includes('class="u-row"'));
  assert.ok(admin.includes("__toggleUserRow"));
  for (const field of ["الهاتف", "هاتف ولي الأمر", "المدرسة", "المحافظة"]) {
    assert.ok(admin.includes(field), "missing student field " + field);
  }
  assert.ok(admin.includes("u-fields"));
  assert.match(admin, /\.u-head\{[^}]*min-height:54px/);
});

test("every role has an in-app notification inbox that is scoped to that person", () => {
  const worker = read("worker.js");
  assert.match(worker, /async function notificationInbox\(env, userType, userId, limit, role\)/);
  assert.match(worker, /async function markNotificationsRead\(env, userType, userId, notificationId\)/);
  assert.match(worker, /WHERE user_type=\? AND user_id=\?/);
  for (const route of [
    "path==='/api/student/platform/notifications/inbox'",
    "path==='/api/parent/notifications/inbox'",
    "path==='/api/admin/platform/notifications/inbox'"
  ]) {
    assert.match(worker, new RegExp(route.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  assert.match(worker, /path==='\/api\/student\/platform\/notifications\/inbox\/read-all'/);
  assert.match(worker, /path==='\/api\/parent\/notifications\/inbox\/read-all'/);
  assert.match(worker, /path==='\/api\/admin\/platform\/notifications\/inbox\/read-all'/);
  assert.match(worker, /notificationInbox\(env,'student',session\.student_id,50\)/);
  assert.match(worker, /notificationInbox\(env,'parent',ps\.parent_id,50\)/);
  assert.match(worker, /notificationInbox\(env,'admin',admin\.id,50,admin\.role\)/);
});

test("notifications are deduplicated and admin fan-out follows role permissions", () => {
  const worker = read("worker.js");
  const helpers = worker.slice(worker.indexOf("async function notifyUsers"), worker.indexOf("async function notificationInbox"));
  assert.match(helpers, /INSERT OR IGNORE INTO user_notifications/);
  assert.match(worker, /CREATE UNIQUE INDEX IF NOT EXISTS idx_user_notifications_dedupe ON user_notifications\(dedupe_key,user_type,user_id\) WHERE dedupe_key IS NOT NULL/);
  assert.match(worker, /async function notifyAdmins\(env, payload, perm, ctx, excludeAdminId\)/);
  assert.match(worker, /String\(a\.role\|\|''\)!=='teacher'/, 'an admin fan-out never resolves to a teacher account');
  assert.match(worker, /\(!perm\|\|hasPerm\(a\.role,perm\)\)/, 'and it still follows the permission the event names');
  assert.match(worker, /SELECT parent_id FROM parent_student_links WHERE student_id=\? AND status='approved'/);
});

test("the events that matter are generated automatically, not typed by an admin", () => {
  const worker = read("worker.js");
  assert.match(worker, /async function notifyExamPublished\(env, examId, title, grade, ctx\)/);
  assert.match(worker, /if \(next === 'published'\) \{/);
  assert.match(worker, /if \(clean\(b\?\.status\|\|'',20\)==='published'\) await notifyExamPublished/);
  assert.match(worker, /const approvedOrder/);
  assert.match(worker, /title: 'طلب شراء جديد بانتظار الاعتماد'/);
  assert.match(worker, /title:'تم اعتماد حسابك كمدرس'/);
  assert.match(worker, /title:'محتوى جديد بانتظار المراجعة'/);
  assert.match(worker, /path==='\/api\/admin\/platform\/pending-summary'/);
  assert.match(worker, /items, total: items\.reduce/);
});

test("the notification inbox ships a bell with an unread count on every role screen", () => {
  const admin = read("admin.html");
  assert.match(admin, /id="notifBell"/);
  assert.match(admin, /id="notifCount"/);
  assert.match(admin, /id="notifSheet"/);
  assert.match(admin, /loadPendingSummary/);
  assert.match(admin, /بانتظار قرارك/);
  const student = read("student.html");
  assert.match(student, /id="zmNotifBell"/);
  assert.match(student, /id="zmNotifCount"/);
  assert.match(student, /\/api\/student\/platform\/notifications\/inbox/);
  const parent = read("parent.html");
  assert.match(parent, /id="parentInbox"/);
  assert.match(parent, /id="parentInboxCount"/);
  assert.match(parent, /\/api\/parent\/notifications\/inbox/);
  const teacher = read("teacher.html");
  assert.match(teacher, /tNotifBell/);
  assert.match(teacher, /\/api\/admin\/platform\/notifications\/inbox/);
});

test("user_notifications ships as an additive migration that leaves the broadcast tables alone", () => {
  const sql = read("migrations/008_user_notifications.sql");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS user_notifications/);
  assert.match(sql, /read_at TEXT/);
  assert.match(sql, /idx_user_notifications_inbox/);
  assert.match(sql, /idx_user_notifications_dedupe/);
  assert.doesNotMatch(sql, /\b(DROP|TRUNCATE|DELETE)\b/i);
  assert.doesNotMatch(sql, /ALTER TABLE notifications/);
  assert.doesNotMatch(sql, /ALTER TABLE notification_reads/);
});

test("the assistant defaults to the model that answers, and a provider failure stays readable", () => {
  const worker = read("worker.js");
  assert.doesNotMatch(worker, /gemini-3\.8-flash/, "the model that returns 503 must not be the default");
  assert.equal((worker.match(/env\.AI_MODEL \|\| 'gemini-flash-lite-latest'/g) || []).length, 1);
  assert.match(worker, /function logAiUpstreamError\(scope, resp, data\)/);
  assert.match(worker, /console\.error\('ai_upstream_error', scope, Number\(resp\?\.status\) \|\| '', String\(providerMessage\)\.slice\(0, 300\)\)/);
  assert.match(worker, /logAiUpstreamError\('admin_assistant', resp, data\)/);
  assert.match(worker, /logAiUpstreamError\('student_assistant', resp, data\)/);
  const studentStart = worker.indexOf("path==='/api/student/platform/ai'");
  const student = worker.slice(studentStart, worker.indexOf("path==='/api/student/platform/ai/conversations'", studentStart));
  assert.match(student, /code:'AI_UPSTREAM_ERROR'/);
  assert.doesNotMatch(student, /error:\s*data\?\.error/, "provider text must not reach the student");
  assert.doesNotMatch(student, /error:'AI request failed'/);
});

test("the admin screen states which build it is and reloads when a newer one is deployed", () => {
  const admin = read("admin.html");
  const version = JSON.parse(read("version.json"));
  assert.match(admin, /id="adminBuildBadge"/);
  assert.match(admin, new RegExp("ADMIN_BUILD_ID='" + version.build.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "'"));
  assert.match(admin, /fetch\('\.\/version\.json\?ts='\+Date\.now\(\),\{cache:'no-store'\}\)/);
  assert.match(admin, /location\.reload\(\)/);
  assert.ok(version.build.length >= 10, "version.json needs a real build id");
});

test("the service worker serves pages network-first and never from a stale cache", () => {
  const sw = read("sw.js");
  assert.match(sw, /cache: 'no-store'/);
  assert.match(sw, /request\.mode === 'navigate'/);
  // pages go to the network first
  assert.match(sw, /if \(isHTMLRequest\(e\.request\)\) \{[\s\S]*?await fetch\(new Request\(e\.request, \{ cache: 'no-store' \}\)\)/);
  // old caches are cleared, current ones kept
  assert.match(sw, /keys\.filter\(k => !keep\.has\(k\)\)/);
  // no catch-all cache-first shortcut for documents
  assert.doesNotMatch(sw, /const cached = await caches\.match\(e\.request\);\s*if \(cached\) return cached;\s*const fresh = await fetch\(e\.request\);\s*return fresh;\s*\}\)\(\)\);\s*\}\);/);
});

test("apps.html offers the student apps and never advertises the admin app", () => {
  const apps = read("apps.html");
  // التطبيق الإداري بقى خاص: مفيش أي لينك أو ذكر ليه في صفحة التطبيقات.
  assert.doesNotMatch(apps, /zm-academy-admin/i);
  assert.doesNotMatch(apps, /تطبيق (الإدارة|المدرس)/);
  // صفحة الطالب على الويب (آيفون/أي جهاز) + تطبيق أندرويد للطالب.
  assert.match(apps, /href="\.\/student\.html"/);
  assert.match(apps, /href="\.\/downloads\/zm-academy-student\.apk"/);
  assert.match(apps, /الشاشة الرئيسية/);
  // الملف نفسه بيفضل في المستودع عشان الرابط المباشر يشتغل.
  const stat = fs.statSync(path.join(process.cwd(), "downloads/zm-academy-admin.apk"));
  assert.ok(stat.size > 5 * 1024 * 1024, "admin APK stays on disk for direct links");
});

test("the wrangler config carries the same AI model as the code default", () => {
  // لو الاتنين اختلفوا، أي نشر بيرجّع قيمة الداشبورد لقيمة قديمة من غير ما حد ياخد باله.
  const config = read("wrangler.toml");
  const worker = read("worker.js");
  const defaults = worker.match(/env\.AI_MODEL \|\| '([^']+)'/g) || [];
  assert.ok(defaults.length > 0, "worker should carry an AI_MODEL default");
  const model = defaults[0].match(/'([^']+)'/)[1];
  assert.match(config, new RegExp(`AI_MODEL = "${model}"`));
});

test("the assistant gets a long client timeout and a token cap, and a 502 carries the provider reason", () => {
  const worker = read("worker.js");
  const student = read("student.html");
  const admin = read("admin.html");
  // الرد الطويل هو اللي بيخلي الطالب يستنى، والكاب لازم يكون في الوركر.
  assert.match(worker, /function aiMaxTokens\(env, fallback\)/);
  assert.match(worker, /max_tokens:maxTokens,messages:/);
  assert.match(worker, /provider\.name === 'nvidia' \? Math\.max\(2500, aiMaxTokens\(env,500\)\) : aiMaxTokens\(env,500\)/);
  assert.match(worker, /max_tokens:aiMaxTokens\(env,mode==='builder'\?1400:800\)/);
  assert.match(worker, /function aiErrorDetail\(resp, data, key, fallbackText\)/);
  assert.equal((worker.match(/aiErrorDetail\(/g) || []).length, 7, "one definition and three call sites per assistant route");
  assert.doesNotMatch(worker.slice(worker.indexOf("path==='/api/student/platform/ai'")), /aiErrorDetail\(resp,data,key\)/, "the student route must not use an undefined key");
  assert.match(worker, /function aiRedact\(text, key\)/);
  // صفحة الطالب: الرد بيتكتب وهو بيوصل، بمهلة 60 ثانية وبدون إعادة محاولة.
  assert.match(student, /setTimeout\(\(\)=>ctl\.abort\(\),60000\)/);
  assert.match(student, /const body=\{prompt,stream:true\}/);
  assert.match(student, /body:JSON\.stringify\(body\)/);
  assert.match(student, /r\.body\.getReader\(\)/);
  assert.doesNotMatch(student, /retries:[1-9]/);
  assert.match(student, /fetchWithRetry\(API\+path,\{\.\.\.requestInit,headers\},resilience\)/);
  assert.match(student, /fetchWithRetry\(API\+path,\{\.\.\.init,headers:h\},resilience\)/);
  // لوحة الإدارة: نفس المهلة على مساعد الإدارة.
  assert.match(admin, /const \{timeout, \.\.\.init\} = opts;/);
  assert.match(admin, /setTimeout\(\(\)=>ctl\.abort\(\),60000\)/);
  assert.match(admin, /body:JSON\.stringify\(\{prompt,mode,stream:true\}\)/);
  // الرد بيقول أنهي موديل جاوب، والستريم بيحمل نفس المعلومة في الهيدر.
  assert.match(worker, /return streamReply\(request, env, resp\.body, model\)/);
  assert.match(worker, /"x-ai-model": model/);
  assert.match(worker, /\{success:true, text, model, provider:provider\.name, conversation_id:/);
  assert.match(admin, /\/api\/admin\/platform\/ai',\{method:'POST',headers,body:JSON\.stringify\(\{prompt,mode,stream:true\}\)/);
});


test("the assistant keeps a student's conversations and only that student can open them", () => {
  const worker = read("worker.js");
  const student = read("student.html");
  const migration = read("migrations/009_student_ai_conversations.sql");
  // Schema: two additive tables and the indexes that serve the two reads.
  assert.match(migration, /CREATE TABLE IF NOT EXISTS ai_conversations/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS ai_conversation_messages/);
  assert.match(migration, /CREATE INDEX IF NOT EXISTS idx_ai_conversations_student ON ai_conversations\(student_id, updated_at DESC\)/);
  assert.match(migration, /CREATE INDEX IF NOT EXISTS idx_ai_conversation_messages_thread ON ai_conversation_messages\(conversation_id, id\)/);
  assert.doesNotMatch(migration, /ALTER TABLE|DROP |DELETE FROM/, "the migration stays additive");
  // The Worker never creates these tables itself: no schema change without approval.
  assert.doesNotMatch(worker, /CREATE TABLE IF NOT EXISTS ai_conversations/);
  assert.doesNotMatch(worker, /CREATE TABLE IF NOT EXISTS ai_conversation_messages/);
  assert.match(worker, /async function aiHistoryReady\(env\)/);
  assert.match(worker, /SELECT 1 FROM ai_conversations LIMIT 1/);
  // Every read and write of a conversation is scoped to the signed-in student.
  assert.match(worker, /SELECT id FROM ai_conversations WHERE id = \? AND student_id = \?/);
  assert.match(worker, /SELECT id, title, message_count, created_at, updated_at FROM ai_conversations WHERE id = \? AND student_id = \?/);
  assert.match(worker, /SELECT id, role, content, provider, model, created_at FROM ai_conversation_messages WHERE conversation_id = \? AND student_id = \? ORDER BY id ASC/);
  assert.match(worker, /DELETE FROM ai_conversation_messages WHERE conversation_id = \? AND student_id = \?/);
  assert.match(worker, /ORDER BY updated_at DESC, id DESC LIMIT 50/);
  // The streamed answer is saved when the stream ends, and the reply names its conversation.
  assert.match(worker, /function aiPersistStream\(env, ctx, body, conversationId, studentId, provider, model\)/);
  assert.match(worker, /function aiTextFromSse\(raw\)/);
  assert.match(worker, /'x-ai-conversation': String\(conversationId\)/);
  assert.match(worker, /const rows = await env\.DB\.prepare\('SELECT role, content FROM ai_conversation_messages WHERE conversation_id = \? AND student_id = \? ORDER BY id DESC LIMIT 12'\)/);
  // Client: the thread is drawn from the saved messages, not from a single answer box.
  assert.match(student, /id="zmAiThread"/);
  assert.match(student, /id="zmAiChats"/);
  assert.match(student, /async function aiLoadConversations\(\)/);
  assert.match(student, /async function aiOpenConversation\(id\)/);
  assert.match(student, /if\(zmAiConvId\) body\.conversation_id=zmAiConvId/);
  assert.match(student, /r\.headers\.get\('x-ai-conversation'\)/);
  assert.doesNotMatch(student, /id="zmAiOut"/, "the single answer box is gone");
});

test("NVIDIA sits behind the same assistant route as a second provider", () => {
  const worker = read("worker.js");
  const toml = read("wrangler.toml");
  assert.match(worker, /function aiProvider\(env, wanted\)/);
  assert.match(worker, /https:\/\/integrate\.api\.nvidia\.com\/v1\/chat\/completions/);
  assert.match(worker, /env\.NVIDIA_API_KEY/);
  assert.match(worker, /const requested = aiProvider\(env, b\?\.provider\)/);
  assert.match(worker, /const chain = alternate\.key && alternate\.name !== requested\.name \? \[requested, alternate\] : \[requested\]/);
  assert.match(worker, /return primary\.key \? primary : build\(first === 'nvidia' \? 'gemini' : 'nvidia'\)/);
  assert.match(toml, /AI_PROVIDER/);
  assert.match(toml, /NVIDIA_API_URL/);
  assert.doesNotMatch(toml, /NVIDIA_API_KEY\s*=/, "the NVIDIA key is a secret, never a plain var");
});

test("a refused provider falls back to the other one and the answer still names who replied", () => {
  const worker = read("worker.js");
  const studentStart = worker.indexOf("path==='/api/student/platform/ai'");
  const student = worker.slice(studentStart, worker.indexOf("path==='/api/student/platform/ai/conversations'", studentStart));
  assert.match(student, /for \(const provider of chain\)/);
  assert.match(student, /'x-ai-provider': provider\.name/);
  assert.match(student, /headers\['x-ai-fallback-from'\] = failed\.provider/);
  assert.match(student, /provider:provider\.name/);
  assert.doesNotMatch(student, /provider:requested\.name/, "the answer must never claim the provider that refused");
  assert.match(student, /headers\['x-ai-fallback-detail'\] = encodeURIComponent\(JSON\.stringify\(failed\)\)/);
  // مزود بيعلّق من غير رد بيتحوّل للمزود التاني، ونماذج نفيديا بتاخد سقف توكنز أوسع عشان تفكيرها.
  assert.match(student, /setTimeout\(\(\)=>\{ try \{ upstreamCtl\.abort\(\); \} catch \{\} \}, 25000\)/);
  assert.match(student, /provider\.name === 'nvidia' \? Math\.max\(2500, aiMaxTokens\(env,500\)\) : aiMaxTokens\(env,500\)/);
  assert.match(worker, /"access-control-expose-headers": "x-ai-conversation, x-ai-model, x-ai-provider, x-ai-fallback-from, x-ai-fallback-detail"/);
});

test("the Android app asks for the microphone the same way it asks for notifications", () => {
  const secure = read("scripts/secure-android.mjs");
  const plugin = read("scripts/android/ZMSpeechPlugin.java");
  const student = read("student.html");
  // RECORD_AUDIO في المانيفست، والطلب وقت التشغيل زي الإشعارات.
  assert.match(secure, /android\.permission\.RECORD_AUDIO/);
  assert.match(plugin, /Manifest\.permission\.RECORD_AUDIO/);
  assert.match(plugin, /requestPermissionForAlias\("microphone", call, "microphoneCallback"\)/);
  // WebView مالوش Web Speech API، فالمايك من SpeechRecognizer بتاع أندرويد.
  assert.match(plugin, /RecognizerIntent\.ACTION_RECOGNIZE_SPEECH/);
  assert.match(plugin, /EXTRA_LANGUAGE, "ar-EG"/);
  assert.match(secure, /registerPlugin\(ZMSpeechPlugin\.class\)/);
  // الصفحة بتجرب الجسر الأصلي الأول، وWeb Speech API بعد كده، وبعدهم رسالة واضحة.
  const bridge = student.indexOf('Capacitor.Plugins.ZMSpeech');
  const web = student.indexOf('window.SpeechRecognition||window.webkitSpeechRecognition');
  assert.ok(bridge > 0 && web > 0 && bridge < web, "the native bridge must be tried before the browser API");
  assert.match(student, /لازم تسمح للميكروفون من إعدادات التطبيق/);
});

test("a closed deletion request reports what actually happened to the material", () => {
  const worker = read("worker.js");
  const admin = read("admin.html");
  assert.ok(worker.includes("let materialHidden = false;"));
  assert.ok(worker.includes("hidden:materialHidden"));
  assert.ok(worker.includes("'تم إغلاق طلب الحذف. '"));
  assert.ok(worker.includes("ملكيته مش مؤكدة لهذا الطلب"));
  assert.ok(worker.includes("المحتوى كان محذوفًا بالفعل قبل اعتماد الطلب."));
  // تنزيل طلب محتوى المدرس لازم يحمل امتداد الملف.
  assert.ok(admin.includes("window.downloadTeacherFile=async function(id,ext)"));
  assert.ok(admin.includes("'.'+cleanExt"));
});

test("a teacher's deletion request closes even when the material is gone or has no owner", () => {
  const worker = read("worker.js");
  const admin = read("admin.html");
  // الملكية من الطلب نفسه، مش من عمود المالك بس.
  assert.match(worker, /m\.teacher_admin_id IS NULL AND s\.material_id=m\.id/);
  assert.match(worker, /المحتوى كان محذوفًا بالفعل قبل اعتماد الطلب\./);
  // حذف المادة نهائيًا بيشيل طلبات الحذف المعلقة عليها.
  assert.match(worker, /addDelete\("teacher_content_deletion_requests", 1, `"material_id" = \$\{id\} AND "status" = 'pending'`\)/);
  // مواد المدرس ملك المنصة: الحساب يمشي والمواد تفضل، بنفك ارتباطها بس.
  assert.doesNotMatch(worker, /TEACHER_MATERIALS_PENDING/);
  assert.match(worker, /SELECT COUNT\(\*\) AS n FROM materials WHERE teacher_admin_id=\?/);
  assert.match(worker, /UPDATE materials SET teacher_admin_id=NULL WHERE teacher_admin_id=\?/);
  assert.match(worker, /materials_kept:materialsKept/);
  // تنزيل ملف المادة للإدارة فقط، من السيرفر، من غير أثر عند المدرس.
  assert.match(worker, /if \(!hasPerm\(auth\.admin\.role, 'content'\)\) return reply\(request, env, \{success:false,error:'Forbidden'\}, 403\);/);
  assert.match(worker, /action:'material\.download'/);
  assert.match(admin, /window\.downloadMaterialFile=async function/);
  assert.match(admin, /window\.downloadTeacherFile=async function/);
  assert.match(admin, /data-material-action="download"/);
  assert.match(admin, /هتفضل في قائمة المحتوى وملفاتها زي ما هي/);
  // شاشة المستخدمين فيها مدخل حذف للمدرس في جدول الأدوار وفي كارت المدرس.
  assert.match(admin, /\$\{a\.role==='teacher'\?` <button class="ghost small" onclick="window\.__openUser\('teacher',\$\{a\.id\}\)">حذف الحساب<\/button>`:''\}/);
  assert.match(admin, /class="danger" onclick="window\.__openUser\('teacher',\$\{id\}\)">حذف الحساب<\/button>/);
});

test("the platform schema bootstrap runs once per database instead of on every cold isolate", () => {
  const worker = read("worker.js");
  // بصمة الـ DDL: أي تعديل في البوتستراب بيغيّر العلامة تلقائيًا، فمفيش رقم إصدار يتنسى.
  assert.ok(worker.includes("function platformSchemaMarker()"));
  assert.ok(worker.includes("String(ensurePlatformSchemaUncached)"));
  // العلامة بتتقرأ الأول، والـ DDL ما بيشتغلش لو العلامة موجودة.
  assert.ok(worker.includes("const marker = platformSchemaMarker();"));
  assert.ok(worker.includes("if (await platformSchemaMarked(env, marker)) return;"));
  assert.ok(worker.includes("await runSchemaWithRetry(() => ensurePlatformSchemaUncached(env));"));
  assert.ok(worker.includes("INSERT OR IGNORE INTO platform_settings(key,value_json,updated_at)"));
  // إعادة محاولة واحدة على خطأ D1 مؤقت.
  assert.ok(worker.includes("const TRANSIENT_SCHEMA_ERROR = /locked|busy|D1_ERROR"));
  assert.ok(worker.includes("await new Promise((resolve) => setTimeout(resolve, 150));"));
  // DDL متزامن: الجدول أو العمود اللي اتعمل في isolate تاني مش فشل.
  assert.ok(worker.includes("/already exists|duplicate column/i"));
});

test("the panel holds the assistant only, and the other entries live on the home row or the header", () => {
  const student = read("student.html");
  // panel: the assistant card alone
  assert.match(student, /class="zm-card-ai" data-t="ai"/);
  assert.doesNotMatch(student, /class="zm-row-btn"/, "the panel no longer carries its own exams row");
  assert.doesNotMatch(student, /class="zm-chip"/, "notifications and customization are not duplicated in the panel");
  // exams moved into the home icon row and looks like its neighbours
  assert.match(student, /class="zm-dash-tile" href="#exams" id="zmExamsTile" role="button"/);
  assert.match(student, /id="zmExamsTile"[\s\S]{0,600}<span>الاختبارات<\/span>/);
  assert.ok(student.indexOf('id="zmExamsTile"') > student.indexOf('class="zm-dash-tiles"'), "the exams tile sits inside the home icon row");
  assert.match(student, /onclick="if\(window\.__openStudentExams\)window\.__openStudentExams\(\);return false;"/);
  assert.match(student, /window\.__openStudentExams=\(\)=>\{ openPlatform\(\); setTab\('exams'\); \}/);
  // header entries unchanged
  assert.match(student, /id="zmNotifBell"[^>]*onclick="window\.__openStudentInbox\(\)"/);
  assert.match(student, /id="zmSettingsBtn"/);
  assert.match(student, /window\.__openStudentCustomize=\(\)=>\{ openPlatform\(\); setTab\('prefs'\); \}/);
  // nothing deleted: all four screens still render
  assert.match(student, /if\(tab==='notif'\)/);
  assert.match(student, /if\(tab==='exams'\)/);
  assert.match(student, /if\(tab==='ai'\)/);
  assert.match(student, /if\(tab==='prefs'\)/);
  assert.match(student, /id="pSave"/);
  assert.match(student, /id="pReset"/);
  assert.match(student, /data-color-key="primary"/);
  // the assistant opens full screen, one screen at a time, with a way back
  assert.match(student, /panel\.classList\.toggle\('ai-full',tab==='ai'\)/);
  assert.match(student, /panel\.classList\.toggle\('zm-screen',!!tab\)/);
  assert.match(student, /#zmPlat\.ai-full\{inset:0!important/);
  assert.match(student, /id="zmAiBack"/);
});

test("the chat has a microphone that only fills the field, and says so when the WebView has none", () => {
  const student = read("student.html");
  assert.match(student, /id="zmAiMic"/);
  assert.match(student, /window\.SpeechRecognition\|\|window\.webkitSpeechRecognition/);
  assert.match(student, /rec\.lang='ar-EG'/);
  assert.match(student, /الإدخال بالصوت مش متاح هنا/);
  // the button has to read as a mic at phone size: icon plus a visible label, not an emoji
  assert.match(student, /class="ghost zm-mic"/);
  assert.match(student, /class="zm-mic-label">اتكلم</);
  assert.match(student, /aria-pressed="false"/);
  assert.doesNotMatch(student, />🎤</, "no emoji-only mic button");
  assert.match(student, /function aiMicState\(on\)/);
  assert.match(student, /on\?'بسمعك…':'اتكلم'/);
  assert.match(student, /aiMicState\(true\); aiNote\('بسمعك…/);
  const voice = student.slice(student.indexOf('function toggleAiVoice()'), student.indexOf('function toggleAiVoice()') + 1800);
  assert.ok(!/aiAsk\(|zmAiRun.*click\(\)/.test(voice), "voice input must not send the question on its own");
});

test("admin notifications support safe deletion and material deletion accepts query IDs", () => {
  const worker = read("worker.js");
  const admin = read("admin.html");
  assert.ok(worker.includes("DELETE FROM notification_reads WHERE notification_id=?"));
  assert.ok(worker.includes("notification.delete"));
  assert.ok(worker.includes('deleteUrl.searchParams.get("id")'));
  assert.ok(admin.includes("window.__deleteNotification"));
  assert.ok(admin.includes("'/api/admin/materials?id='+encodeURIComponent(id)"));
});
