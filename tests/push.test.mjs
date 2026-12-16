import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { encryptWebPushPayload, vapidAuthorization } from "../worker.js";

const read = (name) => fs.readFileSync(path.join(import.meta.dirname, "..", name), "utf8");
const b64 = (buf) => Buffer.from(buf).toString("base64url");

function userAgentKeys() {
  const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = pair.publicKey.export({ format: "jwk" });
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]);
  return { pair, raw, auth: crypto.randomBytes(16) };
}

// A push service decrypts exactly this way: parse the aes128gcm header, derive the
// keys from the shared secret, then AES-128-GCM open the record.
function decryptAsPushService(body, ua) {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idLength = body[20];
  const asPublic = body.subarray(21, 21 + idLength);
  const ciphertext = body.subarray(21 + idLength);
  const asKey = crypto.createPublicKey({
    key: { kty: "EC", crv: "P-256", x: b64(asPublic.subarray(1, 33)), y: b64(asPublic.subarray(33, 65)) },
    format: "jwk",
  });
  const shared = crypto.diffieHellman({ privateKey: ua.pair.privateKey, publicKey: asKey });
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), ua.raw, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync("sha256", shared, ua.auth, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const decipher = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const plain = Buffer.concat([
    decipher.update(ciphertext.subarray(0, ciphertext.length - 16)),
    decipher.final(),
  ]);
  return { rs, idLength, asPublic, plain };
}

test("a push payload is encrypted so the browser can decrypt it (RFC 8291 aes128gcm)", async () => {
  const ua = userAgentKeys();
  const payload = JSON.stringify({ title: "اختبار جديد", body: "تم نشر اختبار الفلسفة", link: "exams", important: true });
  const body = Buffer.from(
    await encryptWebPushPayload(
      { p256dh: b64(ua.raw), auth: b64(ua.auth) },
      new Uint8Array(Buffer.from(payload, "utf8"))
    )
  );

  const opened = decryptAsPushService(body, ua);
  assert.equal(opened.rs, 4096, "record size must be advertised as 4096");
  assert.equal(opened.idLength, 65, "the ephemeral public key must travel in the header");
  assert.equal(opened.asPublic.length, 65);
  assert.equal(opened.asPublic[0], 4, "uncompressed P-256 point");
  assert.equal(opened.plain[opened.plain.length - 1], 2, "last record is marked by 0x02");
  assert.equal(opened.plain.subarray(0, opened.plain.length - 1).toString("utf8"), payload);
});

test("each push gets a fresh salt and a fresh ephemeral key", async () => {
  const ua = userAgentKeys();
  const keys = { p256dh: b64(ua.raw), auth: b64(ua.auth) };
  const first = Buffer.from(await encryptWebPushPayload(keys, new Uint8Array(Buffer.from("x"))));
  const second = Buffer.from(await encryptWebPushPayload(keys, new Uint8Array(Buffer.from("x"))));
  assert.notEqual(first.subarray(0, 16).toString("hex"), second.subarray(0, 16).toString("hex"));
  assert.notEqual(first.subarray(21, 86).toString("hex"), second.subarray(21, 86).toString("hex"));
});

test("the VAPID header is a signed ES256 JWT for the push service origin (RFC 8292)", async () => {
  const server = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicJwk = server.publicKey.export({ format: "jwk" });
  const privateJwk = server.privateKey.export({ format: "jwk" });
  const now = 1767225600;
  const header = await vapidAuthorization(
    "https://fcm.googleapis.com/wp/token-123",
    publicJwk,
    privateJwk,
    "https://ziadmohsen2410-zm.github.io/ZM-Academy/",
    now
  );

  const match = header.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.ok(match, "header must look like: vapid t=<jwt>, k=<public key>");
  const [head, claims, signature] = match[1].split(".");
  const decodedHeader = JSON.parse(Buffer.from(head, "base64url").toString("utf8"));
  const decodedClaims = JSON.parse(Buffer.from(claims, "base64url").toString("utf8"));
  assert.equal(decodedHeader.alg, "ES256");
  assert.equal(decodedHeader.typ, "JWT");
  assert.equal(decodedClaims.aud, "https://fcm.googleapis.com", "aud must be the endpoint origin, not the full URL");
  assert.equal(decodedClaims.exp, now + 12 * 3600);
  assert.equal(decodedClaims.sub, "https://ziadmohsen2410-zm.github.io/ZM-Academy/");

  const verified = crypto.verify(
    "sha256",
    Buffer.from(`${head}.${claims}`),
    { key: crypto.createPublicKey({ key: publicJwk, format: "jwk" }), dsaEncoding: "ieee-p1363" },
    Buffer.from(signature, "base64url")
  );
  assert.ok(verified, "the JWT signature must verify with the public key sent in k=");
  assert.equal(
    match[2],
    Buffer.concat([Buffer.from([4]), Buffer.from(publicJwk.x, "base64url"), Buffer.from(publicJwk.y, "base64url")]).toString("base64url"),
    "k= must be the uncompressed public key the browser subscribed with"
  );
});

test("every in-app notification is mirrored to the student's devices", () => {
  const worker = read("worker.js");
  const notify = worker.slice(worker.indexOf("async function notifyUsers("), worker.indexOf("async function notifyStudentAndParents("));
  assert.match(notify, /pushTargets\.push\(\{type:r\.type,id:Number\(r\.id\)\}\)/);
  assert.match(notify, /await sendWebPushForRecipients\(env, pushTargets,/);
  assert.match(worker, /ctx\?\.waitUntil|ctx&&typeof ctx\.waitUntil==='function'/);
  assert.match(worker, /export default \{\n(?:  async scheduled\(event, env, ctx\) \{\n[\s\S]*?\n  \},\n)?  async fetch\(request, env, ctx\)/);
});

test("a scheduled broadcast is sent by the cron trigger, exactly once", () => {
  const worker = read("worker.js");
  assert.match(worker, /async scheduled\(event, env, ctx\)/);
  assert.match(worker, /async function sendDueBroadcasts\(env, ctx\)/);
  assert.match(worker, /WHERE sent_at IS NULL AND cancelled_at IS NULL AND scheduled_at IS NOT NULL AND datetime\(scheduled_at\)<=datetime\('now'\)/);
  // A pending schedule can be cancelled before it goes, and a cancelled one is never picked up.
  assert.match(worker, /cancel-schedule/);
  assert.match(worker, /UPDATE notifications SET cancelled_at=datetime\('now'\), scheduled_at=NULL WHERE id=\? AND sent_at IS NULL/);
  // The claim is what stops two runs from sending the same broadcast twice.
  assert.match(worker, /UPDATE notifications SET sent_at=\? WHERE id=\? AND sent_at IS NULL/);
  assert.ok(read("wrangler.toml").includes('crons = ["*/5 * * * *"]'), "the cron trigger must be declared or nothing fires");
});

test("push endpoints are student-authenticated and subscriptions are removable", () => {
  const worker = read("worker.js");
  assert.match(worker, /path==='\/api\/push\/public-key'/);
  assert.match(worker, /path==='\/api\/student\/platform\/push\/subscribe'/);
  assert.match(worker, /path==='\/api\/student\/platform\/push\/unsubscribe'/);
  assert.match(worker, /path==='\/api\/student\/platform\/push\/status'/);
  assert.match(worker, /ON CONFLICT\(endpoint\) DO UPDATE/);
  // the public key route must be reachable before the authenticated student block
  assert.ok(worker.indexOf("/api/push/public-key") < worker.indexOf("// ---- Student exams/notifications/AI ----"));
  // dead subscriptions are cleaned up instead of retried forever
  assert.match(worker, /response\.status===404\|\|response\.status===410/);
});

test("the service worker shows notifications and opens the app on tap", () => {
  const sw = read("sw.js");
  assert.match(sw, /addEventListener\('push'/);
  assert.match(sw, /showNotification\(title, options\)/);
  assert.match(sw, /addEventListener\('notificationclick'/);
  assert.match(sw, /openWindow\(target\)/);
  assert.match(sw, /zm-academy-v22/);
});

test("the student app offers a one-tap opt-in", () => {
  const student = read("student.html");
  assert.match(student, /id="zmNotifPushBtn"/);
  assert.match(student, /pushManager\.subscribe\(\{userVisibleOnly:true, applicationServerKey:/);
  assert.match(student, /\/api\/student\/platform\/push\/unsubscribe/);
  assert.match(student, /Notification\.requestPermission\(\)/);
});

test("the push tables ship as an additive migration", () => {
  const sql = read("migrations/009_push_subscriptions.sql");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS push_subscriptions/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS app_secrets/);
  assert.doesNotMatch(sql, /ALTER TABLE/i);
  assert.doesNotMatch(sql, /DROP /i);
  const ensure = read("worker.js");
  assert.match(ensure, /CREATE TABLE IF NOT EXISTS push_subscriptions/);
});

test("a new registration alerts the admins the moment it lands, not on page load", () => {
  const worker = read("worker.js");
  const start = worker.indexOf("(name, phone, parent_phone, grade, school, governorate, approval_status)");
  assert.notEqual(start, -1);
  const after = worker.slice(start, start + 2500);
  assert.match(after, /await env\.DB\.batch\(statements\);/);
  const alert = after.slice(after.indexOf("await env.DB.batch(statements);"));
  assert.match(alert, /await notifyAdmins\(env, \{/, "the registration handler must notify admins itself");
  assert.match(alert, /title: 'طلب تسجيل جديد بانتظار موافقتك'/);
  assert.match(alert, /link: 'pending-accounts'/);
  assert.match(alert, /dedupe: `signup:\$\{studentId\}:pending`/, "one alert per registration, even if the request is retried");
  assert.match(alert, /'students', ctx\)/, "the push must be handed to the request context");
  // the pending list stays the place he acts
  assert.match(worker, /path==='\/api\/admin\/platform\/pending-summary'/);
});

test("the admin can subscribe his own phone", () => {
  const worker = read("worker.js");
  assert.match(worker, /path==='\/api\/admin\/platform\/push\/subscribe'/);
  assert.match(worker, /path==='\/api\/admin\/platform\/push\/unsubscribe'/);
  assert.match(worker, /path==='\/api\/admin\/platform\/push\/status'/);
  assert.match(worker, /savePushSubscription\(env,'admin',admin\.id,request,body\)/);
  const admin = read("admin.html");
  assert.match(admin, /id="adminPushBtn"/);
  assert.match(admin, /\/api\/admin\/platform\/push\/subscribe/);
  assert.match(admin, /navigator\.serviceWorker\.register\('\.\/sw\.js'\)/);
  assert.match(admin, /adminPushState\(\)/);
});

test("push work is handed to the request context instead of blocking the response", () => {
  const worker = read("worker.js");
  assert.match(worker, /async function route\(request, env, ctx\)/);
  assert.match(worker, /return await route\(request, env, ctx\)/);
  const sender = worker.slice(worker.indexOf("async function sendWebPushForRecipients"), worker.indexOf("async function savePushSubscription"));
  assert.match(sender, /ctx&&typeof ctx\.waitUntil==='function'/);
  assert.match(sender, /ctx\.waitUntil\(delivery\)/);
});

test("parents can turn notifications on for their own phone", () => {
  const worker = read("worker.js");
  assert.match(worker, /path==='\/api\/parent\/push\/subscribe'/);
  assert.match(worker, /path==='\/api\/parent\/push\/unsubscribe'/);
  assert.match(worker, /path==='\/api\/parent\/push\/status'/);
  assert.match(worker, /savePushSubscription\(env,'parent',ps\.parent_id,request,body\)/);
  const parent = read("parent.html");
  assert.match(parent, /id="parentPushBtn"/);
  assert.match(parent, /\/api\/parent\/push\/subscribe/);
  assert.match(parent, /parentPushState\(\)/);
  const teacher = read("teacher.html");
  assert.match(teacher, /id="tPushBtn"/);
  assert.match(teacher, /\/api\/admin\/platform\/push\/subscribe/);
});

test("a student hears about new material in their subject", () => {
  const worker = read("worker.js");
  const review = worker.slice(worker.indexOf("const reviewMatch=path.match(/^\\/api\\/admin\\/platform\\/teacher-content\\/submissions"), worker.indexOf("// Social publishing"));
  assert.match(review, /const materialId=Number\(created\.meta\?\.last_row_id\|\|0\)/);
  assert.match(review, /SELECT grade FROM subjects WHERE id=\?/);
  assert.match(review, /await notifyStudentAndParents\(env, student\.id, \{/);
  assert.match(review, /title:'محتوى جديد في مادتك'/);
  assert.match(review, /dedupe:`material:\$\{materialId\}:published`/);
  // the teacher is told the decision on what they sent
  assert.match(review, /title: decision==='approved' \? 'تمت الموافقة على محتواك' : 'محتواك محتاج تعديل'/);
  assert.match(review, /dedupe:`content:\$\{id\}:\$\{decision\}`/);
});

test("a graded exam reaches the student and their parents", () => {
  const worker = read("worker.js");
  const grading = worker.slice(worker.indexOf("if (/^\\/api\\/admin\\/platform\\/exam-attempts\\/\\d+\\/grade$/.test(path))"), worker.indexOf("// Analytics"));
  assert.match(grading, /SELECT a\.student_id,e\.title FROM exam_attempts a JOIN exams e/);
  assert.match(grading, /await notifyStudentAndParents\(env, graded\.student_id, \{/);
  assert.match(grading, /title:'نتيجة اختبارك جاهزة'/);
  assert.match(grading, /dedupe:`exam-attempt:\$\{attemptId\}:graded`/);
});

test("attendance marked absent or late reaches the parent", () => {
  const worker = read("worker.js");
  assert.match(worker, /async function notifyParentsOfStudent\(env, studentId, payload, ctx\)/);
  const attendance = worker.slice(worker.indexOf("const recordsMatch=path.match(/^\\/api\\/admin\\/platform\\/attendance\\/sessions\\/(\\d+)\\/records$/"), worker.indexOf("attendance/sessions/\\d+/lock"));
  assert.match(attendance, /if\(item\.status!=='absent'&&item\.status!=='late'\) continue;/);
  assert.match(attendance, /await notifyParentsOfStudent\(env, Number\(item\.student_id\), \{/);
  assert.match(attendance, /dedupe:`attendance:\$\{id\}:\$\{Number\(item\.student_id\)\}:\$\{item\.status\}`/);
});

test("a rejected payment reaches the student and their parents too", () => {
  const worker = read("worker.js");
  const orders = worker.slice(worker.indexOf("if (status === 'approved' || status === 'completed')"), worker.indexOf("const studentApprovalMatch"));
  assert.match(orders, /if \(status === 'rejected'\) \{/);
  assert.match(orders, /title: 'طلب الشراء لم يُعتمد'/);
  assert.match(orders, /dedupe: `order:\$\{orderId\}:rejected`/);
});

test("a device waiting for approval tells the admin, and the decision tells its owner", () => {
  const worker = read("worker.js");
  const helper = worker.slice(worker.indexOf("async function deviceAccountInfo"), worker.indexOf("async function requestAccountDevice"));
  assert.match(helper, /parent_student_links/, "a student device alert also reaches the linked parents");
  const request = worker.slice(worker.indexOf("async function requestAccountDevice"), worker.indexOf("async function requestAccountDevice") + 4500);
  assert.match(request, /title:'جهاز جديد بانتظار موافقتك'/);
  assert.match(request, /link:'devices'/);
  assert.match(request, /dedupe:`device:\$\{Number\(pendingRow\?\.id\|\|0\)\}:pending`/, "one alert per device request");
  assert.match(request, /\},'devices',ctx\)/, "device requests go only to admins who hold the devices permission");
  const decision = worker.slice(worker.indexOf("const deviceDecision = path.match("), worker.indexOf('if (method === "GET" && path === "/api/admin/me")'));
  assert.match(decision, /title:'تم اعتماد جهازك'/);
  assert.match(decision, /title:'تم رفض الجهاز الجديد'/);
  assert.match(decision, /dedupe:`device:\$\{deviceId\}:approved`/);
  assert.match(decision, /\},'devices',ctx,session\.admin_id\)/, "the admin who decided is not told about his own tap");
});

test("a join request reaches the admin, and its decision reaches the student", () => {
  const worker = read("worker.js");
  const post = worker.slice(worker.indexOf("if (path==='/api/student/platform/teacher-requests')"), worker.indexOf("// ---- web push public key"));
  assert.match(post, /title:'طلب انضمام جديد لمدرس'/);
  assert.match(post, /link:'teacher-join-requests'/);
  assert.match(post, /dedupe:`joinreq:\$\{pendingIds\.slice\(0,5\)\.join\('-'\)\}:pending`/, "one alert per submission, not one per teacher");
  assert.match(post, /'roles',ctx\)/, "the same permission that reviews join requests gets the alert");
  const review = worker.slice(worker.indexOf("const joinReview=path.match("), worker.indexOf("if (path==='/api/admin/platform/teachers')"));
  assert.match(review, /title:'تمت الموافقة على انضمامك'/);
  assert.match(review, /title:'تم رفض طلب انضمامك'/);
  assert.match(review, /notifyStudentAndParents\(env, requestRow\.student_id/);
  assert.match(review, /title: decision==='approved' \? 'تم اعتماد طلب انضمام' : 'تم رفض طلب انضمام'/);
  assert.match(review, /'roles',ctx,session\.admin_id\)/);
});

test("a student account approval tells the student and the other admins", () => {
  const worker = read("worker.js");
  const approval = worker.slice(worker.indexOf("const studentApprovalMatch = path.match("), worker.indexOf("// قائمة الطلاب بالتفاصيل الصحيحة"));
  assert.match(approval, /title:'تم تفعيل حسابك'/);
  assert.match(approval, /title:'طلب تسجيلك لم يُعتمد'/);
  assert.match(approval, /dedupe:`student:\$\{id\}:approval:approved`/);
  assert.match(approval, /'students',ctx,session\.admin_id\)/);
});

test("notifyAdmins can leave out the admin who acted", () => {
  const worker = read("worker.js");
  const fn = worker.slice(worker.indexOf("async function notifyAdmins"), worker.indexOf("async function notifyParentsOfStudent"));
  assert.match(fn, /excludeAdminId/);
  assert.match(fn, /Number\(a\.id\)!==skip/);
});
