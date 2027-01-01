const SESSION_DAYS = 7;
// Schema bootstraps only need to run once per isolate per database binding.
const platformSchemaPromises = new WeakMap();
const PBKDF2_ITERATIONS = 100000;
const MAX_FILE_SIZE = 50 * 1024 * 1024;
const MAX_PRICE = 1000000;
const GITHUB_REPO = "ziadmohsen2410-zm/ZM-Academy-Storage";
const MATERIAL_MEMORY = new Map();
const GITHUB_API = "https://api.github.com/repos/" + GITHUB_REPO + "/contents";

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  // Fail closed: a missing allowlist must never silently enable wildcard CORS.
  const allowed = String(env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  const allowOrigin =
    allowed.includes("*") || allowed.includes(origin)
      ? allowed.includes("*")
        ? "*"
        : origin
      : "";

  return {
    ...(allowOrigin
      ? {
          "access-control-allow-origin": allowOrigin,
          vary: "Origin",
        }
      : {}),
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    // If-None-Match lets a phone ask "is this the copy I already have?" on a material.
    "access-control-allow-headers": "Content-Type, Authorization, If-None-Match",
    "access-control-expose-headers": "x-ai-conversation, x-ai-model, x-ai-provider, x-ai-fallback-from, x-ai-fallback-detail",
    "access-control-max-age": "86400",
    // API answers are state, not documents: a cached one would tell a phone it has no
    // registered device long after it registered.
    "cache-control": "no-store",
    // Defense-in-depth headers for every API response, including preflight responses.
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  };
}

function reply(request, env, data, status = 200) {
  return json(data, status, corsHeaders(request, env));
}

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function clean(value, max = 200) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
function normalizeArabicText(value) {
  return String(value ?? "").trim().toLowerCase().replace(/[أإآٱ]/g,"ا").replace(/ة/g,"ه").replace(/ى/g,"ي").replace(/ال/g,"").replace(/[\sـ\u064B-\u065F]/g,"");
}
function arabicNormSql(expression) {
  return `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(LOWER(TRIM(${expression})), 'أ','ا'), 'إ','ا'), 'آ','ا'), 'ٱ','ا'), 'ة','ه'), 'ى','ي'), 'ال',''), ' ','')`;
}

// A grade is written in more than one spelling across the academy: the subject list says
// "الصف الأول الثانوي" while a teacher card says "الصف الاول الثانوي". Every grade
// comparison goes through the same Arabic normalisation, never a raw string compare.
function sameGrade(left, right) {
  const a = normalizeArabicText(left), b = normalizeArabicText(right);
  return !!a && a === b;
}
function gradeListedIn(text, grade) {
  const key = normalizeArabicText(grade);
  return !!key && normalizeArabicText(text).includes(key);
}

const isAdminRole = (role) => ['super_admin','admin','content_manager','teacher','support'].includes(role);
const ADMIN_PERMS = {
  super_admin: ['*'],
  admin: ['dashboard','settings','students','attendance','content','orders','devices','parents','exams','ads','notifications','analytics','page_builder','theme','ai','backups','roles','audit','media'],
  content_manager: ['dashboard','content','media','page_builder','theme','ads','notifications','exams'],
  teacher: ['dashboard'],
  support: ['dashboard','students','orders','devices','parents','notifications','audit.view']
};
const hasPerm = (role, perm) => {
  const perms = ADMIN_PERMS[role] || [];
  return perms.includes('*') || perms.includes(perm) || perms.includes(perm.split('.')[0]);
};

async function ensureApiRateLimitTable(env) {
  // Keep lazy table creation for existing deployments that have not applied a schema migration.
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS api_rate_limits (
      rate_key TEXT PRIMARY KEY,
      window_start INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0
    )
  `).run();
}

async function maybeCleanupApiRateLimitTable(env, now) {
  // Opportunistic cleanup avoids a full-table DELETE on every API request.
  // With normal traffic, stale buckets are periodically collected without a new cron dependency.
  if (Math.random() >= 1 / 1024) return;
  await env.DB.prepare(
    "DELETE FROM api_rate_limits WHERE window_start < ?"
  ).bind(now - 86400).run();
}

async function consumeApiRateLimit(env, request, scope, identity, maxAttempts, windowSeconds) {
  await ensureApiRateLimitTable(env);

  const ip = clean(request.headers.get("CF-Connecting-IP"), 80) || "unknown";
  const key = await sha256(rateLimitKey(scope, identity, ip));
  const now = Math.floor(Date.now() / 1000);
  await maybeCleanupApiRateLimitTable(env, now);

  await env.DB.prepare(`
    INSERT INTO api_rate_limits (rate_key, window_start, attempts)
    VALUES (?, ?, 1)
    ON CONFLICT(rate_key) DO UPDATE SET
      attempts = CASE
        WHEN window_start + ? <= ? THEN 1
        ELSE attempts + 1
      END,
      window_start = CASE
        WHEN window_start + ? <= ? THEN ?
        ELSE window_start
      END
  `).bind(key, now, windowSeconds, now, windowSeconds, now, now).run();

  const row = await env.DB.prepare(
    "SELECT attempts FROM api_rate_limits WHERE rate_key = ?"
  ).bind(key).first();

  return Number(row?.attempts || 0) <= maxAttempts;
}

// The draft limit is a real wall for a teacher working through a paper, so a refusal says how long
// it lasts instead of only saying no. Reads the window without consuming an attempt.
// An account-scoped limit is keyed on the account, not the client IP: a mobile network changes the
// IP under a teacher mid-hour and a school sits behind one NAT address, so an IP key both locked a
// teacher out of his own hour and let a class share a single bucket. Anonymous scopes (sign-in
// attempts) keep the IP, because there is no account to key on.
function rateLimitKey(scope, identity, ip){
  const who = String(identity || "*").toLowerCase();
  return who === "*" ? `${scope}|ip|${ip}` : `${scope}|user|${who}`;
}
async function apiRateLimitWindow(env, request, scope, identity, maxAttempts, windowSeconds){
  try{
    await ensureApiRateLimitTable(env);
    const ip = clean(request.headers.get("CF-Connecting-IP"), 80) || "unknown";
    const key = await sha256(rateLimitKey(scope, identity, ip));
    const row = await env.DB.prepare("SELECT attempts,window_start FROM api_rate_limits WHERE rate_key=?").bind(key).first();
    const now = Math.floor(Date.now()/1000);
    const start = Number(row?.window_start || 0);
    // A spent window that has run out is a free window. Without this the stored attempt count stayed
    // at the limit until something tried again, and the page that disables the button on this reading
    // never tried again: a teacher was locked out for good behind «جرّب تاني بعد دقيقة واحدة».
    if(!start || start + windowSeconds <= now) return { attempts:0, remaining:maxAttempts, retryAfterSeconds:0 };
    const attempts = Number(row?.attempts || 0);
    return { attempts, remaining: Math.max(0, maxAttempts - attempts), retryAfterSeconds: Math.max(0, start + windowSeconds - now) };
  }catch(error){ return { attempts:0, remaining:maxAttempts, retryAfterSeconds:0 }; }
}
function arabicMinutesPhrase(minutes){
  const n = Math.max(1, Math.round(Number(minutes) || 1));
  if(n === 1) return 'دقيقة واحدة';
  if(n === 2) return 'دقيقتين';
  if(n <= 10) return n + ' دقايق';
  return n + ' دقيقة';
}

function randomToken(bytes = 32) {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

function toBase64Url(bytes) {
  return bytesToBase64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function fromBase64Url(value) {
  const padded =
    String(value || "").replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (String(value || "").length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function safeEqual(a, b) {
  const aa = String(a ?? "");
  const bb = String(b ?? "");
  if (aa.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < aa.length; i++) {
    diff |= aa.charCodeAt(i) ^ bb.charCodeAt(i);
  }
  return diff === 0;
}

async function sha256(value) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return toBase64Url(new Uint8Array(digest));
}

async function passwordHash(
  password,
  salt = crypto.getRandomValues(new Uint8Array(16))
) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt,
      iterations: PBKDF2_ITERATIONS,
    },
    key,
    256
  );

  return `pbkdf2$${PBKDF2_ITERATIONS}$${toBase64Url(salt)}$${toBase64Url(
    new Uint8Array(bits)
  )}`;
}

async function verifyPassword(password, stored) {
  try {
    const parts = String(stored || "").split("$");

    if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;

    const iterations = Number(parts[1]);

    if (
      !Number.isInteger(iterations) ||
      iterations < 100000 ||
      iterations > 1000000
    ) {
      return false;
    }

    const salt = fromBase64Url(parts[2]);
    const expected = fromBase64Url(parts[3]);

    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      "PBKDF2",
      false,
      ["deriveBits"]
    );

    const bits = new Uint8Array(
      await crypto.subtle.deriveBits(
        {
          name: "PBKDF2",
          hash: "SHA-256",
          salt,
          iterations,
        },
        key,
        expected.length * 8
      )
    );

    if (bits.length !== expected.length) return false;

    let diff = 0;
    for (let i = 0; i < bits.length; i++) {
      diff |= bits[i] ^ expected[i];
    }
    return diff === 0;
  } catch {
    return false;
  }
}

function bearer(request) {
  const value = request.headers.get("Authorization") || "";
  return value.startsWith("Bearer ") ? value.slice(7).trim() : "";
}
const accountDeviceSchemaPromises = new WeakMap();
async function ensureAccountDevices(env) {
  let ready = accountDeviceSchemaPromises.get(env.DB);
  if (ready) return ready;
  ready = (async () => {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS account_devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_type TEXT NOT NULL CHECK(account_type IN ('student','teacher','parent')),
      account_id INTEGER NOT NULL,
      device_token_hash TEXT NOT NULL,
      device_name TEXT NOT NULL DEFAULT 'جهاز غير معروف',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('approved','pending','suspended','rejected','revoked')),
      previous_device_id INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      reviewed_at TEXT,
      reviewed_by INTEGER,
      UNIQUE(account_type, account_id, device_token_hash)
    )
  `).run();
  for (const table of ["admin_sessions", "parent_sessions"]) {
    const cols = await env.DB.prepare(`PRAGMA table_info("${table}")`).all();
    if ((cols.results || []).length && !(cols.results || []).some(c => c.name === "device_token_hash")) {
      await env.DB.prepare(`ALTER TABLE "${table}" ADD COLUMN device_token_hash TEXT`).run();
    }
  }
  // Preserve existing approved student devices during the one-time transition.
  await env.DB.prepare(`
    INSERT OR IGNORE INTO account_devices
      (account_type, account_id, device_token_hash, device_name, status, created_at, reviewed_at, reviewed_by)
    SELECT 'student', student_id, device_token_hash, device_name, status, COALESCE(created_at, CURRENT_TIMESTAMP), reviewed_at, reviewed_by
    FROM student_devices
  `).run();
  })();
  accountDeviceSchemaPromises.set(env.DB, ready);
  try {
    await ready;
  } catch (error) {
    accountDeviceSchemaPromises.delete(env.DB);
    throw error;
  }
}
// Who a device belongs to, and who should hear about it: the owner plus the
// parents linked to a student account.
async function deviceAccountInfo(env, accountType, accountId){
  const id=Number(accountId);
  try{
    if(accountType==='student'){
      const row=await env.DB.prepare('SELECT name FROM students WHERE id=?').bind(id).first();
      const recipients=[{type:'student',id}];
      try{
        const links=await env.DB.prepare(`SELECT parent_id FROM parent_student_links WHERE student_id=? AND status='approved'`).bind(id).all();
        for(const link of links.results||[]) recipients.push({type:'parent',id:Number(link.parent_id)});
      }catch(error){ console.error('DEVICE_PARENT_LINKS_FAILED',error?.message||error); }
      return {label:'الطالب',name:clean(row?.name,80),recipients};
    }
    if(accountType==='parent'){
      const row=await env.DB.prepare('SELECT name FROM parents WHERE id=?').bind(id).first();
      return {label:'ولي الأمر',name:clean(row?.name,80),recipients:[{type:'parent',id}]};
    }
    const row=await env.DB.prepare('SELECT COALESCE(display_name,username) AS name FROM admin_users WHERE id=?').bind(id).first();
    return {label:'المدرس',name:clean(row?.name,80),recipients:[{type:'admin',id}]};
  }catch(error){ console.error('DEVICE_ACCOUNT_INFO_FAILED',error?.message||error); return {label:'حساب',name:'',recipients:[]}; }
}
async function requestAccountDevice(env, accountType, accountId, tokenHash, deviceName, ctx) {
  await ensureAccountDevices(env);
  const existing = await env.DB.prepare(`
    SELECT id, status, previous_device_id FROM account_devices
    WHERE account_type=? AND account_id=? AND device_token_hash=?
  `).bind(accountType, accountId, tokenHash).first();
  if (existing?.status === "approved") return "approved";
  if (existing?.status === "pending") return "pending";
  const pending = await env.DB.prepare(`
    SELECT id FROM account_devices WHERE account_type=? AND account_id=? AND status='pending' LIMIT 1
  `).bind(accountType, accountId).first();
  if (pending) return "pending";
  const previous = await env.DB.prepare(`
    SELECT id FROM account_devices WHERE account_type=? AND account_id=? AND status='approved'
    ORDER BY id DESC LIMIT 1
  `).bind(accountType, accountId).first();
  const statements = [];
  if (previous) statements.push(
    env.DB.prepare("UPDATE account_devices SET status='suspended' WHERE id=? AND status='approved'").bind(previous.id)
  );
  if (existing) {
    statements.push(env.DB.prepare(`
      UPDATE account_devices SET status='pending', device_name=?, previous_device_id=?,
        created_at=CURRENT_TIMESTAMP, reviewed_at=NULL, reviewed_by=NULL WHERE id=?
    `).bind(deviceName, previous?.id || existing.previous_device_id || null, existing.id));
  } else {
    statements.push(env.DB.prepare(`
      INSERT INTO account_devices(account_type,account_id,device_token_hash,device_name,status,previous_device_id)
      VALUES(?,?,?,?, 'pending', ?)
    `).bind(accountType, accountId, tokenHash, deviceName, previous?.id || null));
  }
  await env.DB.batch(statements);
  // The admin approves devices from the panel, so tell him the moment one lands
  // instead of leaving it to whoever opens the devices screen next.
  try{
    const pendingRow=await env.DB.prepare("SELECT id FROM account_devices WHERE account_type=? AND account_id=? AND status='pending' ORDER BY id DESC LIMIT 1").bind(accountType,accountId).first();
    const info=await deviceAccountInfo(env,accountType,accountId);
    await notifyAdmins(env,{
      title:'جهاز جديد بانتظار موافقتك',
      body:`دخل ${info.label}${info.name?` «${info.name}»`:''} من جهاز جديد (${clean(deviceName,60)||'جهاز غير معروف'}). افتح «أجهزة بانتظار الموافقة» لاعتماده أو رفضه.`,
      type:'account',
      link:'devices',
      important:1,
      dedupe:`device:${Number(pendingRow?.id||0)}:pending`
    },'devices',ctx);
  }catch(error){ console.error('NOTIFY_DEVICE_REQUEST_FAILED',error?.message||error); }
  return "pending";
}



// ---- in-app notifications (step 1: no push, no email, no external accounts) ----
const NOTIFY_RECIPIENT_TYPES = ['student','parent','admin'];
async function ensureUserNotifications(env){
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS user_notifications (id INTEGER PRIMARY KEY AUTOINCREMENT,user_type TEXT NOT NULL,user_id INTEGER NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,type TEXT NOT NULL DEFAULT 'general',link_section TEXT,is_important INTEGER NOT NULL DEFAULT 0,dedupe_key TEXT,created_at TEXT NOT NULL DEFAULT (datetime('now')),read_at TEXT)`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_user_notifications_inbox ON user_notifications(user_type,user_id,id DESC)`).run();
  await env.DB.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_user_notifications_dedupe ON user_notifications(dedupe_key,user_type,user_id) WHERE dedupe_key IS NOT NULL`).run();
}
async function notifyUsers(env, recipients, payload, ctx){
  try{
    const list=(recipients||[]).filter(r=>r&&NOTIFY_RECIPIENT_TYPES.includes(r.type)&&Number(r.id)>0);
    if(!list.length) return 0;
    const title=clean(payload?.title,150), bodyText=clean(payload?.body,2000);
    if(!title||!bodyText) return 0;
    await ensureUserNotifications(env);
    const type=clean(payload?.type||'general',30);
    const link=clean(payload?.link||'',40)||null;
    const important=payload?.important?1:0;
    const dedupe=clean(payload?.dedupe||'',140)||null;
    const seen=new Set(); let sent=0; const pushTargets=[];
    for(const r of list){
      const key=r.type+':'+Number(r.id);
      if(seen.has(key)) continue; seen.add(key);
      const res=await env.DB.prepare(`INSERT OR IGNORE INTO user_notifications(user_type,user_id,title,body,type,link_section,is_important,dedupe_key) VALUES(?,?,?,?,?,?,?,?)`).bind(r.type,Number(r.id),title,bodyText,type,link,important,dedupe).run();
      const added=Number(res.meta?.changes||0);
      sent+=added;
      if(added>0) pushTargets.push({type:r.type,id:Number(r.id)});
    }
    if(pushTargets.length){
      const pushPayload={title, body:bodyText, type, link:link||'', important:!!important, tag:dedupe||`${type}:${Date.now()}`};
      let webDelivered=0, appDelivered=0;
      try{ webDelivered=await sendWebPushForRecipients(env, pushTargets, pushPayload, ctx); }catch(error){ console.error('PUSH_WEB_FAILED',error?.message||error); }
      try{ appDelivered=await sendFcmForRecipients(env, pushTargets, pushPayload, ctx); }catch(error){ console.error('PUSH_FCM_FAILED',error?.message||error); }
      // A bell row with no device behind it used to leave no trace anywhere, so "nothing reached
      // the phone" could not be told apart from "the send failed". One line makes it decidable.
      if(!webDelivered&&!appDelivered) console.error('PUSH_NO_DEVICE', pushTargets.length, type||'general');
    }
    return sent;
  }catch(error){ console.error('NOTIFY_FAILED',error?.message||error); return 0; }
}
// Who a broadcast is for. The panel used to store the audience tag and nothing else:
// no recipient was ever resolved, so nothing was ever pushed. "all" now means students
// and parents together, which is the single send the academy asked for.
async function broadcastRecipients(env, audienceType, audienceValue){
  const list=[]; const add=(type,id)=>{ const n=Number(id); if(n>0&&!list.some(r=>r.type===type&&r.id===n)) list.push({type,id:n}); };
  const ids=async(sql,params=[])=>{ try{ const rows=await env.DB.prepare(sql).bind(...params).all(); return (rows.results||[]).map(r=>Number(r.id)).filter(n=>n>0); }catch(error){ console.error('BROADCAST_AUDIENCE_QUERY_FAILED',error?.message||error); return []; } };
  const activeStudents=()=>ids("SELECT id FROM students WHERE COALESCE(is_active,1)=1");
  const activeParents=()=>ids("SELECT id FROM parents WHERE COALESCE(is_active,1)=1");
  if(audienceType==='all'){ for(const id of await activeStudents()) add('student',id); for(const id of await activeParents()) add('parent',id); }
  else if(audienceType==='students'){ for(const id of await activeStudents()) add('student',id); }
  else if(audienceType==='parents'){ for(const id of await activeParents()) add('parent',id); }
  else if(audienceType==='student'||audienceType==='grade'){
    // A notice aimed at one student or a whole grade also reaches only those students'
    // approved linked parents, never every parent.
    const studentIds=audienceType==='student'
      ? await ids("SELECT id FROM students WHERE id=? AND COALESCE(is_active,1)=1",[Number(audienceValue)||0])
      : await ids("SELECT id FROM students WHERE grade=? AND COALESCE(is_active,1)=1",[audienceValue]);
    for(const id of studentIds) add('student',id);
    if(studentIds.length){
      const marks=studentIds.map(()=>'?').join(',');
      for(const id of await ids(`SELECT DISTINCT p.id FROM parents p JOIN parent_student_links l ON l.parent_id=p.id AND l.status='approved' WHERE l.student_id IN (${marks}) AND COALESCE(p.is_active,1)=1`,studentIds)) add('parent',id);
    }
  }
  return list;
}
async function notifyStudentAndParents(env, studentId, payload, ctx){
  const id=Number(studentId);
  if(!id) return 0;
  const recipients=[{type:'student',id}];
  try{
    const rows=await env.DB.prepare(`SELECT parent_id FROM parent_student_links WHERE student_id=? AND status='approved'`).bind(id).all();
    for(const row of rows.results||[]) recipients.push({type:'parent',id:Number(row.parent_id)});
  }catch(error){ console.error('NOTIFY_LINKS_FAILED',error?.message||error); }
  return notifyUsers(env,recipients,payload,ctx);
}
// Every notice notifyAdmins writes is an admin-queue event: a device, a registration, an order,
// an exam, content, a join request, a delete request. A teacher is an admin_users row but is never
// a reviewer, so none of these may sit in a teacher's bell, including rows written before the role
// rule existed. Keep this list in step with the notifyAdmins call sites: a test fails when a title
// is missing from it.
const ADMIN_QUEUE_TITLES = [
  'جهاز جديد بانتظار موافقتك',
  'تم اعتماد طلب جهاز',
  'تم رفض طلب جهاز',
  'طلب حذف إشعار',
  'تم اعتماد طلب تسجيل',
  'تم رفض طلب تسجيل',
  'طلب تسجيل جديد بانتظار موافقتك',
  'طلب شراء جديد بانتظار الاعتماد',
  'اختبار جديد بانتظار المراجعة',
  'محتوى جديد بانتظار المراجعة',
  'طلب انضمام جديد لمدرس',
  'تم اعتماد طلب انضمام',
  'تم رفض طلب انضمام',
  'طلب فتح مشاهدة إضافية',
  'رد المدرس على تكملة الكارت',
  'طلب نقل صف بانتظار موافقتك',
  'طلب طباعة جديد'
];
async function notifyAdmins(env, payload, perm, ctx, excludeAdminId){
  try{
    const rows=await env.DB.prepare(`SELECT id,role FROM admin_users WHERE COALESCE(is_active,1)=1`).all();
    const skip=Number(excludeAdminId)||0;
    // A teacher is an admin_users row but is never a reviewer. Teacher accounts are only ever
    // notified about their own account (approved, device decisions), never about admin queues,
    // so every admin broadcast excludes the teacher role no matter which permission is asked for.
    const recipients=(rows.results||[])
      .filter(a=>Number(a.id)!==skip&&String(a.role||'')!=='teacher'&&(!perm||hasPerm(a.role,perm)))
      .map(a=>({type:'admin',id:Number(a.id)}));
    return notifyUsers(env,recipients,payload,ctx);
  }catch(error){ console.error('NOTIFY_ADMINS_FAILED',error?.message||error); return 0; }
}
// Print requests: the student never downloads the note. Pressing print only
// files a request here; the admin sends the file itself to the library from
// his own WhatsApp and the request is then marked completed.
async function ensureServiceColumn(env, table, column, ddl){
  try { await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`).run(); }
  catch (e) { if (!/duplicate column|already exists/i.test(String(e?.message||e))) throw e; }
}
async function ensurePrintRequests(env){
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS print_requests (id INTEGER PRIMARY KEY AUTOINCREMENT,student_id INTEGER NOT NULL,material_id INTEGER NOT NULL,student_name TEXT NOT NULL DEFAULT '',student_phone TEXT NOT NULL DEFAULT '',material_title TEXT NOT NULL DEFAULT '',subject_name TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL DEFAULT '',library_name TEXT NOT NULL DEFAULT '',library_whatsapp TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'pending',created_at TEXT NOT NULL DEFAULT (datetime('now')),completed_at TEXT,completed_by TEXT,sent_to_name TEXT NOT NULL DEFAULT '',sent_to_whatsapp TEXT NOT NULL DEFAULT '',price REAL NOT NULL DEFAULT 0,payment_method TEXT NOT NULL DEFAULT '',payment_reference TEXT NOT NULL DEFAULT '',payment_proof TEXT,payment_status TEXT NOT NULL DEFAULT 'not_required')`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_print_requests_status ON print_requests(status,id DESC)`).run();
  for (const [col, def] of [['price',"REAL NOT NULL DEFAULT 0"],['payment_method',"TEXT NOT NULL DEFAULT ''"],['payment_reference',"TEXT NOT NULL DEFAULT ''"],['payment_proof','TEXT'],['payment_status',"TEXT NOT NULL DEFAULT 'not_required'"]]) {
    await ensureServiceColumn(env, 'print_requests', col, def);
  }
  // One-time server print links: only the hash of the token is stored. The
  // file itself stays in storage (whoever uploaded it, admin or teacher) and
  // is streamed by this Worker to the library; it never has to land on the
  // admin's or the student's phone first.
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS print_file_links (id INTEGER PRIMARY KEY AUTOINCREMENT,print_request_id INTEGER NOT NULL,material_id INTEGER NOT NULL,token_hash TEXT NOT NULL UNIQUE,created_by TEXT NOT NULL DEFAULT '',sent_to_name TEXT NOT NULL DEFAULT '',sent_to_whatsapp TEXT NOT NULL DEFAULT '',expires_at INTEGER NOT NULL,used_at INTEGER,used_ip TEXT NOT NULL DEFAULT '',used_ua_hash TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_print_file_links_request ON print_file_links(print_request_id,id DESC)`).run();
  // Small auto-compressed print copy of a material (prepared automatically
  // when the note is uploaded or a print request arrives). The original
  // file_key stays untouched for students; only the one-time library print
  // link serves this copy, so the whole file arrives in seconds.
  await ensureMaterialPrintColumns(env);
}
async function ensureMaterialPrintColumns(env){
  try {
    await ensureServiceColumn(env, 'materials', 'print_file_key', 'TEXT');
    await ensureServiceColumn(env, 'materials', 'print_file_size', 'INTEGER');
  } catch (e) { /* materials table not created yet on a fresh database */ }
}
function cleanPrintKey(value){
  const key = clean(value, 500);
  return /^(materials|media)\/[A-Za-z0-9._\/-]+\.(pdf|jpg|jpeg)$/i.test(key) && !key.includes('..') ? key : null;
}
const PRINT_LINK_TTL_SECONDS = 2 * 60 * 60;
function printLinkEscape(value){
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function printLinkPage({title, body, status = 200, action = '', button = '', preloadPdf = false}){
  const form = action ? `<form method="post" action="${printLinkEscape(action)}"><button type="submit">${printLinkEscape(button || 'افتح ملف الطباعة')}</button></form>` : '';
  const preload = preloadPdf ? '<link rel="preconnect" href="https://ziadmohsen2410-zm.github.io" crossorigin><link rel="preload" as="script" href="https://ziadmohsen2410-zm.github.io/ZM-Academy/assets/pdfjs/pdf.min.js"><link rel="preload" as="fetch" crossorigin href="https://ziadmohsen2410-zm.github.io/ZM-Academy/assets/pdfjs/pdf.worker.min.js">' : '';
  return new Response(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${printLinkEscape(title)} — ZM Academy</title>${preload}<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0a08;color:#f7ead2;font-family:Tahoma,Arial,sans-serif;padding:20px;box-sizing:border-box}.card{max-width:520px;width:100%;background:#171310;border:1px solid #8a6d2f;border-radius:22px;padding:28px;box-sizing:border-box;text-align:center}h1{color:#e8c66a;font-size:26px;margin:0 0 14px}p{line-height:1.9;color:#eadfc8}button{font:inherit;font-weight:bold;width:100%;padding:16px;border:0;border-radius:14px;background:linear-gradient(110deg,#c9a227,#e8c66a);color:#171310;cursor:pointer}.warn{color:#ffb4a2}</style></head><body><main class="card"><h1>${printLinkEscape(title)}</h1>${body}${form}</main></body></html>`, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src https://ziadmohsen2410-zm.github.io; connect-src https://ziadmohsen2410-zm.github.io; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

function printOnlyPage({token, title, studentName, ext}){
  const safeTitle = printLinkEscape(title);
  const safeStudent = printLinkEscape(studentName || '-');
  const isPdf = ext === 'pdf' ? 'true' : 'false';
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>طباعة فقط — ZM Academy</title><link rel="preconnect" href="https://ziadmohsen2410-zm.github.io" crossorigin><link rel="preload" as="script" href="https://ziadmohsen2410-zm.github.io/ZM-Academy/assets/pdfjs/pdf.min.js"><link rel="preload" as="fetch" crossorigin href="https://ziadmohsen2410-zm.github.io/ZM-Academy/assets/pdfjs/pdf.worker.min.js"><style>
*{box-sizing:border-box}body{margin:0;background:#111;color:#f7ead2;font-family:Tahoma,Arial,sans-serif;-webkit-user-select:none;user-select:none}
header{position:sticky;top:0;z-index:5;background:#171310;border-bottom:1px solid #8a6d2f;padding:14px 16px;text-align:center}
h1{color:#e8c66a;font-size:22px;margin:0 0 6px}p{margin:4px 0;line-height:1.8}
#printBtn{font:inherit;font-weight:bold;font-size:20px;padding:14px 42px;border:0;border-radius:14px;background:linear-gradient(110deg,#c9a227,#e8c66a);color:#171310;cursor:pointer;margin-top:8px}
#printBtn:disabled{opacity:.45;cursor:wait}.warn{color:#ffb4a2}
#pages{padding:16px;display:flex;flex-direction:column;align-items:center;gap:16px}
.page{position:relative;background:#fff;box-shadow:0 4px 24px #0009;line-height:0;max-width:100%}
.page canvas{max-width:100%;height:auto;display:block}
.wm{position:absolute;inset:0;display:grid;place-items:center;pointer-events:none;overflow:hidden}
.wm span{transform:rotate(-28deg);font-size:34px;font-weight:bold;color:rgba(160,30,30,.16);white-space:nowrap;line-height:1.4;text-align:center}
@media print{header{display:none!important}body{background:#fff}#pages{padding:0;gap:0}.page{box-shadow:none;width:100%;page-break-after:always;break-after:page}.page:last-child{page-break-after:auto;break-after:auto}.page canvas{width:100%!important;height:auto!important}@page{margin:0}}
</style></head><body>
<header id="bar"><h1>طباعة فقط — ${safeTitle}</h1>
<p>الطالب: ${safeStudent}</p>
<p id="status">جاري تجهيز الصفحات للطباعة…</p>
<p class="warn">الرابط ده مرة واحدة: أول دخول بيقفله، وبعد دوسة الطباعة الصفحة بتتقفل. مفيش تنزيل للملف. يرجى عدم إرسال الملف لأحد.</p>
<button id="printBtn" type="button" disabled>اطبع</button></header>
<main id="pages"></main>
<script>
(function(){
'use strict';
var isPdf=${isPdf};
var statusEl=document.getElementById('status');
var btn=document.getElementById('printBtn');
var pagesEl=document.getElementById('pages');
var ready=false,closed=false;
document.addEventListener('contextmenu',function(e){e.preventDefault();});
document.addEventListener('dragstart',function(e){e.preventDefault();});
document.addEventListener('selectstart',function(e){e.preventDefault();});
document.addEventListener('keydown',function(e){
  var k=String(e.key||'').toLowerCase();
  if((e.ctrlKey||e.metaKey)&&(k==='s'||k==='u')){e.preventDefault();}
});
function closePrint(){
  if(closed)return;closed=true;ready=false;
  pagesEl.innerHTML='';
  btn.disabled=true;btn.textContent='انتهت مهلة الرابط';
  statusEl.textContent='خلاص، الرابط اتقفل وانتهى. لو الطباعة ما تمتش اطلب رابطًا جديدًا من إدارة ZM Academy.';
  document.title='رابط الطباعة انتهى — ZM Academy';
}
window.addEventListener('afterprint',closePrint);
btn.addEventListener('click',function(){
  if(!ready||closed)return;
  window.print();
});
var CHUNK=65536;
function makePageBox(){
  var box=document.createElement('div');box.className='page';
  var wm=document.createElement('div');wm.className='wm';
  var span=document.createElement('span');span.textContent='ZM Academy — ${safeStudent}';
  wm.appendChild(span);box.appendChild(wm);pagesEl.appendChild(box);
  return box;
}
function fillPage(box,canvas){box.insertBefore(canvas,box.firstChild);}
function addPage(canvas){fillPage(makePageBox(),canvas);}
function loadScript(src){
  return new Promise(function(resolve,reject){
    var s=document.createElement('script');s.src=src;s.onload=resolve;s.onerror=reject;document.head.appendChild(s);
  });
}
async function preparePdfJs(){
  var base='https://ziadmohsen2410-zm.github.io/ZM-Academy/assets/pdfjs/';
  var scriptP=loadScript(base+'pdf.min.js');
  var workerP=fetch(base+'pdf.worker.min.js',{cache:'force-cache',credentials:'omit'}).then(function(r){return r.text();}).catch(function(){return null;});
  await scriptP;
  var workerText=await workerP;
  if(workerText){
    window.pdfjsLib.GlobalWorkerOptions.workerSrc=URL.createObjectURL(new Blob([workerText],{type:'text/javascript'}));
  }else{
    window.pdfjsLib.GlobalWorkerOptions.workerSrc=base+'pdf.worker.min.js';
  }
}
function sleep(ms){return new Promise(function(r){setTimeout(r,ms);});}
async function fetchRange(begin,end){
  var lastError=null;
  for(var attempt=0;attempt<3;attempt++){
    try{
      var res=await fetch(location.pathname,{method:'POST',cache:'no-store',credentials:'omit',
        headers:{'X-ZM-Print-Bytes':'1','Range':'bytes='+begin+'-'+(end-1)}});
      if(res.status===206){
        var cr=res.headers.get('Content-Range')||'';
        var total=Number((cr.split('/')[1]||'').trim())||0;
        return {buffer:await res.arrayBuffer(),total:total,full:false};
      }
      if(res.ok){
        var buffer=await res.arrayBuffer();
        return {buffer:buffer,total:buffer.byteLength,full:true};
      }
      if(res.status===410||res.status===416)throw new Error('link-used');
      lastError=new Error('range-'+res.status);
    }catch(e){
      if(String(e&&e.message)==='link-used')throw e;
      lastError=e;
    }
    await sleep(350*(attempt+1));
  }
  throw lastError||new Error('range-failed');
}
async function fetchBytes(){
  var res=await fetch(location.pathname,{method:'POST',headers:{'X-ZM-Print-Bytes':'1'},cache:'no-store',credentials:'omit'});
  if(!res.ok)throw new Error('link-used');
  return await res.arrayBuffer();
}
function nextFrame(){return new Promise(function(r){requestAnimationFrame(function(){requestAnimationFrame(r);});});}
async function renderPdf(){
  // Library, worker and the first megabyte all travel in parallel; PDF.js
  // then pulls only the chunks each page needs (tail first), so page one
  // appears long before a big note has fully arrived.
  var initialP=fetchRange(0,CHUNK);
  var pdfJsP=preparePdfJs();
  var initial=await initialP;
  await pdfJsP;
  var pdf;
  if(initial.full||!initial.total||initial.total<=initial.buffer.byteLength){
    pdf=await window.pdfjsLib.getDocument({data:new Uint8Array(initial.buffer)}).promise;
  }else{
    var Transport=class extends window.pdfjsLib.PDFDataRangeTransport{
      constructor(){super(initial.total,new Uint8Array(initial.buffer),true);}
      requestDataRange(begin,end){
        var self=this;
        fetchRange(begin,end).then(function(part){
          var bytes=new Uint8Array(part.buffer);
          if(part.full)bytes=bytes.subarray(begin,end);
          self.onDataRange(begin,bytes);
        }).catch(function(){
          statusEl.textContent='الاتصال قطع أثناء تجهيز الصفحات. استنى ثواني، ولو ما كملش اطلب رابطًا جديدًا.';
        });
      }
    };
    pdf=await window.pdfjsLib.getDocument({range:new Transport(),rangeChunkSize:CHUNK,disableAutoFetch:true}).promise;
  }
  var totalPages=pdf.numPages;
  var boxes=[];
  for(var i=0;i<totalPages;i++)boxes.push(makePageBox());
  var done=0;
  async function renderPage(n){
    var page=await pdf.getPage(n);
    var base=page.getViewport({scale:1});
    var target=Math.min(1240,Math.max(1000,Math.ceil(window.innerWidth*Math.min(window.devicePixelRatio||1,2))));
    var scale=Math.min(2.2,target/base.width);
    var viewport=page.getViewport({scale:scale});
    var canvas=document.createElement('canvas');
    canvas.width=Math.floor(viewport.width);canvas.height=Math.floor(viewport.height);
    await page.render({canvasContext:canvas.getContext('2d',{alpha:false}),viewport:viewport}).promise;
    fillPage(boxes[n-1],canvas);
    done++;
    if(done<totalPages)statusEl.textContent='الصفحة الأولى ظهرت، جاري تجهيز باقي الصفحات '+done+' من '+totalPages+'…';
  }
  await renderPage(1);
  await nextFrame();
  var next=2;
  async function lane(){
    while(next<=totalPages){var n=next++;await renderPage(n);}
  }
  await Promise.all([lane(),lane(),lane()]);
  try{await pdf.destroy();}catch(e){}
}
async function render(){
  try{
    if(isPdf){
      await renderPdf();
    }else{
      var buffer=await fetchBytes();
      var bitmap=await createImageBitmap(new Blob([buffer]));
      if(bitmap.width>1800){
        var resized=await createImageBitmap(bitmap,{resizeWidth:1800,resizeQuality:'high'});
        bitmap.close();bitmap=resized;
      }
      var c=document.createElement('canvas');c.width=bitmap.width;c.height=bitmap.height;
      c.getContext('2d',{alpha:false}).drawImage(bitmap,0,0);addPage(c);
      buffer=null;
    }
    ready=true;btn.disabled=false;
    statusEl.textContent='جاهز للطباعة. دوس «اطبع» — بعدها الصفحة هتتقفل والرابط انتهى.';
  }catch(e){
    pagesEl.innerHTML='';btn.disabled=true;btn.textContent='انتهت مهلة الرابط';
    statusEl.textContent='الرابط اتقفل أو انتهى، ومش هيحمّل تاني. اطلب رابطًا جديدًا من إدارة ZM Academy.';
  }
}
render();
})();
</script></body></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline' https://ziadmohsen2410-zm.github.io; connect-src 'self' https://ziadmohsen2410-zm.github.io; worker-src blob:; img-src blob: data:; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    },
  });
}
function printSliceStream(body, start, end){
  const reader = body.getReader();
  let pos = 0;
  return new ReadableStream({
    async pull(controller){
      for (;;) {
        const {done, value} = await reader.read();
        if (done) { controller.close(); return; }
        const chunkStart = pos;
        pos += value.byteLength;
        if (pos <= start) continue;
        const from = Math.max(0, start - chunkStart);
        const to = Math.min(value.byteLength, end - chunkStart + 1);
        if (to > from) controller.enqueue(value.subarray(from, to));
        if (pos > end) { controller.close(); try { await reader.cancel(); } catch (e) {} return; }
        return;
      }
    },
    cancel(){ return reader.cancel().catch(() => {}); },
  });
}
async function servePrintFileLink(request, env, token){
  await ensurePrintRequests(env);
  const tokenHash = await sha256(token);
  const row = await env.DB.prepare(
    `SELECT l.id,l.print_request_id,l.material_id,l.sent_to_name,l.expires_at,l.used_at,l.used_ip,l.used_ua_hash,
            r.student_name,r.material_title,r.subject_name,r.grade,m.title AS material_db_title,m.file_key,m.print_file_key
     FROM print_file_links l
     JOIN print_requests r ON r.id=l.print_request_id
     JOIN materials m ON m.id=l.material_id
     WHERE l.token_hash=?`
  ).bind(tokenHash).first();
  const now = Math.floor(Date.now() / 1000);
  const ip = clean(request.headers.get('CF-Connecting-IP'), 80) || 'unknown';
  const uaHash = await sha256(clean(request.headers.get('user-agent'), 300));
  if (!row || Number(row.expires_at) <= now) {
    return printLinkPage({title:'رابط الطباعة انتهى', status:410,
      body:'<p>الرابط ده مؤقت ومرة واحدة، وخلاص انتهى أو مش موجود.</p><p>اطلب من إدارة ZM Academy تبعت رابط طباعة جديد.</p>'});
  }
  const usedAt = Number(row.used_at || 0);
  if (request.method === 'GET' || request.method === 'HEAD') {
    // A plain open (including a WhatsApp preview fetch) never burns the
    // one-time link; only the library's own button press does.
    if (usedAt) {
      return printLinkPage({title:'رابط الطباعة اتستخدم', status:410,
        body:'<p>الملف اتفتح قبل كده من الرابط ده، والرابط مرة واحدة بس.</p><p>لو الطباعة ما تمتش، اطلب من إدارة ZM Academy رابطًا جديدًا.</p>'});
    }
    if (request.method === 'HEAD') return new Response(null, {status:200, headers:{'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow'}});
    const title = clean(row.material_title || row.material_db_title, 160) || 'مذكرة';
    return printLinkPage({title:'ملف طباعة ZM Academy', action:`/api/print-file/${encodeURIComponent(token)}`, button:'افتح صفحة الطباعة فقط', preloadPdf: (clean(row.print_file_key || row.file_key,500).toLowerCase().endsWith('.pdf')),
      body:`<p><strong>${printLinkEscape(title)}</strong>${row.subject_name ? `<br>${printLinkEscape(row.subject_name)}${row.grade ? ' — ' + printLinkEscape(row.grade) : ''}` : ''}</p><p>الطالب: ${printLinkEscape(row.student_name || '-')}</p><p>الرابط مرة واحدة بس: أول دخول بيقفله نهائيًا، ولو اتبعت لحد تاني مش هيفتح عنده. الصفحة للطباعة فقط ومفيهاش تنزيل للملف.</p><p class="warn">يرجى عدم إرسال الملف لأحد.</p>`});
  }
  if (request.method !== 'POST') return printLinkPage({title:'رابط الطباعة', status:405, body:'<p>طريقة فتح غير صالحة.</p>'});
  const wantsBytes = request.headers.get('X-ZM-Print-Bytes') === '1';
  const fileKeyEarly = clean(row.print_file_key || row.file_key, 500);
  const extEarly = fileKeyEarly.toLowerCase().split('.').pop() || '';
  if (!wantsBytes) {
    // The library's button press opens the print-only page. The page itself
    // immediately claims the link when it fetches the bytes, so this is the
    // one and only entry: any later entry, by anyone, finds it dead.
    if (usedAt) {
      return printLinkPage({title:'رابط الطباعة اتستخدم', status:410,
        body:'<p>الرابط اتفتح قبل كده واتقفل خلاص، ومش هيحمّل تاني عند أي حد.</p><p>لو الطباعة ما تمتش، اطلب من إدارة ZM Academy رابطًا جديدًا.</p>'});
    }
    if (!['pdf','jpg','jpeg','png','webp'].includes(extEarly)) {
      return printLinkPage({title:'الملف مش جاهز للطباعة', status:415,
        body:'<p>صفحة الطباعة فقط بتطبع ملفات PDF والصور. اطلب من إدارة ZM Academy تحويل الملف إلى PDF وبعت رابط جديد.</p>'});
    }
    const title = clean(row.material_title || row.material_db_title, 160) || 'مذكرة';
    return printOnlyPage({token, title, studentName: row.student_name || '-', ext: extEarly});
  }
  const rangeMatch = /^bytes=(\d+)-(\d*)$/.exec(String(request.headers.get('Range') || ''));
  const rangeStart = rangeMatch ? Number(rangeMatch[1]) : null;
  const rangeEnd = rangeMatch && rangeMatch[2] !== '' ? Number(rangeMatch[2]) : null;
  let newlyClaimed = false;
  if (usedAt) {
    // Internal chunk fetches of the one entry already in progress: same
    // device fingerprint, short window, range requests only. The landing
    // and page shell above stay dead for everyone, including this device,
    // so the link can never be re-entered or forwarded.
    const sameEntry = rangeMatch && ip === row.used_ip && uaHash === row.used_ua_hash && now - usedAt <= 900;
    if (!sameEntry) {
      return printLinkPage({title:'رابط الطباعة اتستخدم', status:410,
        body:'<p>الملف اتفتح قبل كده من الرابط ده، والرابط مرة واحدة بس.</p><p>لو الطباعة ما تمتش، اطلب من إدارة ZM Academy رابطًا جديدًا.</p>'});
    }
  } else {
    const claim = await env.DB.prepare(
      `UPDATE print_file_links SET used_at=?,used_ip=?,used_ua_hash=? WHERE id=? AND used_at IS NULL AND expires_at>?`
    ).bind(now, ip, uaHash, row.id, now).run();
    if (!claim.meta?.changes) {
      return printLinkPage({title:'رابط الطباعة اتستخدم', status:410,
        body:'<p>الملف اتفتح قبل كده من الرابط ده، والرابط مرة واحدة بس.</p><p>لو الطباعة ما تمتش، اطلب من إدارة ZM Academy رابطًا جديدًا.</p>'});
    }
    newlyClaimed = true;
  }
  const fileKey = clean(row.print_file_key || row.file_key, 500);
  const releaseClaim = async () => {
    if (newlyClaimed) await env.DB.prepare(`UPDATE print_file_links SET used_at=NULL,used_ip='',used_ua_hash='' WHERE id=? AND used_at=?`).bind(row.id, now).run().catch(() => {});
  };
  if (!fileKey || !/^(materials|media)\//.test(fileKey) || fileKey.includes('..') || fileKey.includes('\\') || !env.GITHUB_STORAGE_TOKEN) {
    await releaseClaim();
    return printLinkPage({title:'الملف مش جاهز', status:503, body:'<p>تعذر تجهيز ملف الطباعة من السيرفر دلوقتي. جرّب تاني بعد شوية، الرابط لسه شغال.</p>'});
  }
  const ext = fileKey.toLowerCase().split('.').pop() || 'bin';
  if (!['pdf','jpg','jpeg','png','webp'].includes(ext)) { await releaseClaim(); return printLinkPage({title:'الملف مش جاهز للطباعة', status:415, body:'<p>صفحة الطباعة فقط بتطبع ملفات PDF والصور.</p>'}); }
  const upstreamHeaders = githubHeaders(env, 'application/vnd.github.raw');
  if (rangeMatch) upstreamHeaders.Range = `bytes=${rangeStart}-${rangeEnd === null ? '' : rangeEnd}`;
  let stored;
  try {
    stored = await fetch(githubContentsUrl(fileKey), {headers: upstreamHeaders});
  } catch (error) {
    await releaseClaim();
    return printLinkPage({title:'الملف مش جاهز', status:502, body:'<p>تعذر جلب ملف الطباعة من السيرفر دلوقتي. جرّب تاني بعد شوية، الرابط لسه شغال.</p>'});
  }
  if (!stored.ok && stored.status !== 206) {
    await releaseClaim();
    if (stored.status === 416) return new Response(null, {status:416, headers:{'Cache-Control':'private, no-store','Content-Range': stored.headers.get('Content-Range') || 'bytes */*'}});
    return printLinkPage({title:'الملف مش جاهز', status:502, body:'<p>تعذر جلب ملف الطباعة من السيرفر دلوقتي. جرّب تاني بعد شوية، الرابط لسه شغال.</p>'});
  }
  // Bytes go only to the print-only page's own fetch: no filename, no
  // download disposition, nothing for the browser to save as a file.
  const headers = {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': 'inline',
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Content-Type-Options': 'nosniff',
  };
  headers['Accept-Ranges'] = 'bytes';
  if (rangeMatch && stored.status === 206) {
    const contentRange = stored.headers.get('Content-Range');
    const length = stored.headers.get('Content-Length');
    if (contentRange) headers['Content-Range'] = contentRange;
    if (length) headers['Content-Length'] = length;
    return new Response(stored.body, {status: 206, headers});
  }
  if (rangeMatch && stored.ok) {
    // Upstream ignored the range: slice while streaming so the library
    // still receives only the chunk it asked for, as soon as it arrives.
    const total = Number(stored.headers.get('Content-Length') || 0);
    if (total > 0) {
      if (rangeStart >= total) { try { await stored.body?.cancel(); } catch (e) {} return new Response(null, {status:416, headers:{'Cache-Control':'private, no-store','Content-Range':`bytes */${total}`}}); }
      const end = Math.min(rangeEnd === null ? total - 1 : rangeEnd, total - 1);
      headers['Content-Range'] = `bytes ${rangeStart}-${end}/${total}`;
      headers['Content-Length'] = String(end - rangeStart + 1);
      return new Response(printSliceStream(stored.body, rangeStart, end), {status: 206, headers});
    }
  }
  const length = stored.headers.get('Content-Length');
  if (length) headers['Content-Length'] = length;
  return new Response(stored.body, {status: 200, headers});
}
// Same payment shape as buying a note: wallet or cash, an optional transfer
// reference and an optional proof photo, reviewed by the admin before the
// print is sent or the extra views open. Prices come from admin settings;
// zero/unset means Ziad has not set a price yet, so nothing is charged.
function parseServicePayment(body, price){
  const amount = Math.max(0, Number(price) || 0);
  const method = clean(body?.payment_method, 30);
  const reference = clean(body?.payment_reference, 100);
  const proof = String(body?.payment_proof || '').trim();
  if (proof) {
    if (!/^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(proof)) return {error:'صورة إثبات الدفع غير صالحة. اختار صورة JPG أو PNG.'};
    if (proof.length > 2000000) return {error:'صورة إثبات الدفع كبيرة. اختار صورة أصغر.'};
  }
  if (amount > 0 && !['cash','wallet'].includes(method)) return {error:'اختار طريقة الدفع الأول: محفظة إلكترونية أو كاش في اليد.'};
  return {price: amount, method: amount > 0 ? method : '', reference, proof: proof || null,
    status: amount > 0 ? 'pending' : 'not_required'};
}
async function generalSettingsRow(env){
  try {
    const row = await env.DB.prepare(`SELECT value_json FROM platform_settings WHERE key='general'`).first();
    return row ? JSON.parse(row.value_json || '{}') : {};
  } catch (e) { return {}; }
}
async function notifyParentsOfStudent(env, studentId, payload, ctx){
  const id=Number(studentId);
  if(!id) return 0;
  try{
    const rows=await env.DB.prepare(`SELECT parent_id FROM parent_student_links WHERE student_id=? AND status='approved'`).bind(id).all();
    const recipients=(rows.results||[]).map(row=>({type:'parent',id:Number(row.parent_id)}));
    return await notifyUsers(env,recipients,payload,ctx);
  }catch(error){ console.error('NOTIFY_PARENTS_FAILED',error?.message||error); return 0; }
}
async function notifyExamPublished(env, examId, title, grade, ctx){
  try{
    const targetGrade=clean(grade,40);
    if(!targetGrade) return 0;
    const rows=await env.DB.prepare(`SELECT id FROM students WHERE TRIM(grade)=TRIM(?)`).bind(targetGrade).all();
    const examTitle=clean(title,160);
    let sent=0;
    for(const student of rows.results||[]){
      sent+=await notifyStudentAndParents(env, student.id, {
        title:'اختبار جديد في جدولك',
        body:`تم نشر اختبار «${examTitle}» في ${targetGrade}. افتح قسم الاختبارات لمعرفة الموعد والتفاصيل.`,
        type:'exam',
        link:'exams',
        important:1,
        dedupe:`exam:${Number(examId)}:published`
      }, ctx);
    }
    return sent;
  }catch(error){ console.error('NOTIFY_EXAM_FAILED',error?.message||error); return 0; }
}
// A bell holds two kinds of message: rows written for this account alone, and broadcasts
// addressed to it. The bell used to read only the first, so an announcement a student had
// just been pushed never appeared in their bell.
// A schema ensure that fails must never take down the route in front of it. The route degrades, the
// failure is logged with its label (never swallowed silently), and the caller decides what to say.
async function ensureOrDegrade(env, label, fn){
  try{ await fn(); return {ok:true,label}; }
  catch(error){
    console.error('ENSURE_FAILED', label, error?.message||error);
    return {ok:false,label};
  }
}
async function ensureExamRetakeRequests(env){
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS exam_retake_requests(id INTEGER PRIMARY KEY AUTOINCREMENT,exam_id INTEGER NOT NULL,student_id INTEGER NOT NULL,reason TEXT,status TEXT NOT NULL DEFAULT 'pending',requested_at TEXT NOT NULL DEFAULT (datetime('now')),reviewed_by INTEGER,reviewed_role TEXT,reviewed_at TEXT,review_note TEXT,used_attempt_id INTEGER,used_at TEXT)`).run();
}
async function ensureNotificationDismissals(env){
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS notification_dismissals(id INTEGER PRIMARY KEY AUTOINCREMENT,notification_id INTEGER NOT NULL,user_type TEXT NOT NULL,user_id INTEGER NOT NULL,created_at TEXT NOT NULL DEFAULT (datetime('now')),UNIQUE(notification_id,user_type,user_id))`).run();
}
async function broadcastInboxRows(env, userType, userId, limit, role){
  await ensureNotificationDismissals(env);
  if(userType==='parent') await env.DB.prepare(`CREATE TABLE IF NOT EXISTS parent_student_links(id INTEGER PRIMARY KEY AUTOINCREMENT,parent_id INTEGER NOT NULL,student_id INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',requested_at TEXT NOT NULL DEFAULT (datetime('now')),reviewed_at TEXT,reviewed_by TEXT,note TEXT,UNIQUE(parent_id,student_id))`).run();
  let audience='1=1'; let params=[];
  if(userType==='student'){
    // 'students' is the value the admin composer writes for "كل الطلاب"; it carries no
    // audience_value, so it matches every student. The single-student value is compared as
    // text on both sides: a number bound by the driver could otherwise read back as '7.0'.
    audience=`(n.audience_type IN ('all','students') OR (n.audience_type='student' AND TRIM(COALESCE(n.audience_value,''))=?) OR (n.audience_type='grade' AND EXISTS(SELECT 1 FROM students s WHERE s.id=? AND s.grade=n.audience_value)))`;
    params=[String(Number(userId)),Number(userId)];
  }else if(userType==='parent'){
    // Student/grade notices show only to that student's approved linked parents.
    audience=`(n.audience_type IN ('parents','all') OR (n.audience_type='student' AND EXISTS(SELECT 1 FROM parent_student_links l WHERE l.parent_id=? AND l.status='approved' AND TRIM(CAST(l.student_id AS TEXT))=TRIM(COALESCE(n.audience_value,'')))) OR (n.audience_type='grade' AND EXISTS(SELECT 1 FROM parent_student_links l JOIN students s ON s.id=l.student_id WHERE l.parent_id=? AND l.status='approved' AND s.grade=n.audience_value)))`;
    params=[Number(userId),Number(userId)];
  }else if(role==='teacher'){
    // The composer's audiences are «الطلاب وأولياء الأمور» (all), «كل الطلاب», «أولياء الأمور»,
    // a single student, or a grade. "all" is students and parents together, so it is not a teacher
    // audience: a teacher bell that read it made the label lie. Nothing writes a teacher audience
    // today, so a teacher bell holds only the rows written for that account.
    audience=`n.audience_type='teachers'`;
  }
  const rows=await env.DB.prepare(`SELECT n.id,n.title,n.body,n.type,n.is_important,n.created_at,(SELECT r.id FROM notification_reads r WHERE r.notification_id=n.id AND r.user_type=? AND r.user_id=? LIMIT 1) AS read_marker FROM notifications n WHERE ${audience} AND (n.scheduled_at IS NULL OR datetime(n.scheduled_at)<=datetime('now')) AND NOT EXISTS(SELECT 1 FROM notification_dismissals d WHERE d.notification_id=n.id AND d.user_type=? AND d.user_id=?) ORDER BY n.id DESC LIMIT ?`).bind(userType,Number(userId),...params,userType,Number(userId),Math.min(100,Math.max(1,Number(limit)||50))).all();
  return rows.results||[];
}
async function notificationInbox(env, userType, userId, limit, role){
  await ensureUserNotifications(env);
  const cap=Math.min(100,Math.max(1,Number(limit)||50));
  const rows=await env.DB.prepare(`SELECT id,title,body,type,link_section,is_important,created_at,read_at FROM user_notifications WHERE user_type=? AND user_id=? ORDER BY id DESC LIMIT ?`).bind(userType,Number(userId),cap).all();
  const unread=await env.DB.prepare(`SELECT COUNT(*) AS c FROM user_notifications WHERE user_type=? AND user_id=? AND read_at IS NULL`).bind(userType,Number(userId)).first();
  const items=(rows.results||[]).map(row=>({...row,source:'bell'}));
  try{
    for(const row of await broadcastInboxRows(env,userType,userId,cap,role)){
      items.push({id:Number(row.id),title:row.title,body:row.body,type:row.type,link_section:null,is_important:row.is_important,created_at:row.created_at,read_at:row.read_marker?'seen':null,source:'broadcast'});
    }
  }catch(error){ console.error('INBOX_BROADCAST_FAILED',error?.message||error); }
  // Recipient resolution enforces the role rule on read as well as on send: a teacher never sees
  // an admin-queue notice, not even one written before the rule existed.
  let teacherHiddenUnread = 0;
  if(userType==='admin'&&role==='teacher'){
    const kept=[];
    for(const item of items){
      if(ADMIN_QUEUE_TITLES.includes(String(item.title||'').trim())){ if(!item.read_at) teacherHiddenUnread+=1; continue; }
      kept.push(item);
    }
    items.length=0; items.push(...kept);
  }
  items.sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||''))||(Number(b.id)-Number(a.id)));
  try{
    await ensureNotificationDeleteRequests(env);
    const requests=await env.DB.prepare('SELECT notification_id,notification_source,status FROM notification_delete_requests WHERE user_type=? AND user_id=?').bind(userType,Number(userId)).all();
    const state={};
    for(const row of requests.results||[]) state[row.notification_source+':'+row.notification_id]=row.status;
    for(const item of items) item.delete_request=state[item.source+':'+item.id]||null;
  }catch(error){ console.error('INBOX_REQUEST_STATE_FAILED',error?.message||error); }
  return { notifications: items.slice(0,cap), unread: Math.max(0, Number(unread?.c||0)-teacherHiddenUnread) };
}
async function ensureNotificationDeleteRequests(env){
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS notification_delete_requests(id INTEGER PRIMARY KEY AUTOINCREMENT,notification_id INTEGER NOT NULL,notification_source TEXT NOT NULL DEFAULT 'bell',user_type TEXT NOT NULL,user_id INTEGER NOT NULL,requester_name TEXT,notification_title TEXT,status TEXT NOT NULL DEFAULT 'pending',created_at TEXT NOT NULL DEFAULT (datetime('now')),reviewed_at TEXT,reviewed_by TEXT,note TEXT,UNIQUE(notification_id,notification_source,user_type,user_id))`).run();
}
async function requesterName(env, userType, userId){
  try{
    if(userType==='student'){ const r=await env.DB.prepare('SELECT name FROM students WHERE id=?').bind(userId).first(); return clean(r?.name,120); }
    if(userType==='parent'){ const r=await env.DB.prepare('SELECT name FROM parents WHERE id=?').bind(userId).first(); return clean(r?.name,120); }
    if(userType==='admin'){ const r=await env.DB.prepare('SELECT COALESCE(display_name,username) AS name FROM admin_users WHERE id=?').bind(userId).first(); return clean(r?.name,120); }
  }catch(error){ console.error('REQUESTER_NAME_FAILED',error?.message||error); }
  return '';
}
// A student or a parent cannot remove a notification themselves: a notification can be
// important (an exam, a payment date), so their tap opens a request an admin decides.
// Approving hides it for that one account; the message itself is untouched.
async function requestInboxDelete(env, userType, userId, body, ctx){
  const id=Number(body?.id||0);
  const source=clean(body?.source,20)==='broadcast'?'broadcast':'bell';
  if(!id) return {success:false,error:'إشعار غير صحيح'};
  await ensureNotificationDeleteRequests(env);
  let title='';
  if(source==='bell'){
    const row=await env.DB.prepare('SELECT title FROM user_notifications WHERE id=? AND user_type=? AND user_id=?').bind(id,userType,Number(userId)).first();
    if(!row) return {success:false,error:'الإشعار غير موجود'};
    title=clean(row.title,200);
  }else{
    const visible=(await broadcastInboxRows(env,userType,userId,100)).some((row)=>Number(row.id)===id);
    if(!visible) return {success:false,error:'الإشعار غير موجود'};
    const row=await env.DB.prepare('SELECT title FROM notifications WHERE id=?').bind(id).first();
    title=clean(row?.title,200);
  }
  const name=await requesterName(env,userType,Number(userId));
  const existing=await env.DB.prepare('SELECT id,status FROM notification_delete_requests WHERE notification_id=? AND notification_source=? AND user_type=? AND user_id=?').bind(id,source,userType,Number(userId)).first();
  if(existing){
    if(existing.status==='pending') return {success:true,status:'pending',already:true};
    if(existing.status==='approved') return {success:true,status:'approved'};
    await env.DB.prepare("UPDATE notification_delete_requests SET status='pending',created_at=datetime('now'),reviewed_at=NULL,reviewed_by=NULL,note=NULL,notification_title=? WHERE id=?").bind(title,existing.id).run();
    await notifyAdmins(env,{title:'طلب حذف إشعار',body:`${name||(userType==='student'?'طالب':'ولي أمر')} طلب حذف إشعار «${title}».`,type:'notifications',link:'notifications',important:1},'notifications',ctx);
    return {success:true,status:'pending'};
  }
  await env.DB.prepare('INSERT INTO notification_delete_requests(notification_id,notification_source,user_type,user_id,requester_name,notification_title) VALUES(?,?,?,?,?,?)').bind(id,source,userType,Number(userId),name,title).run();
  // The admin hears about the request without opening the panel: a bell row and a push.
  await notifyAdmins(env,{title:'طلب حذف إشعار',body:`${name||(userType==='student'?'طالب':'ولي أمر')} طلب حذف إشعار «${title}».`,type:'notifications',link:'notifications',important:1},'notifications',ctx);
  return {success:true,status:'pending'};
}
// The admin's own bell row goes away immediately. A broadcast is never deleted per account:
// the panel deletes it once and it leaves every bell it reached.
async function deleteInboxItem(env, userType, userId, body){
  const id=Number(body?.id||0); const source=clean(body?.source,20)||'bell';
  if(!id) return {removed:0};
  if(source==='broadcast'){
    await ensureNotificationDismissals(env);
    await env.DB.prepare('INSERT OR IGNORE INTO notification_dismissals(notification_id,user_type,user_id) VALUES(?,?,?)').bind(id,userType,Number(userId)).run();
    return {removed:1,source:'broadcast'};
  }
  const res=await env.DB.prepare('DELETE FROM user_notifications WHERE id=? AND user_type=? AND user_id=?').bind(id,userType,Number(userId)).run();
  return {removed:Number(res.meta?.changes||0),source:'bell'};
}
async function markNotificationsRead(env, userType, userId, notificationId){
  await ensureUserNotifications(env);
  if(notificationId){
    await env.DB.prepare(`UPDATE user_notifications SET read_at=datetime('now') WHERE id=? AND user_type=? AND user_id=? AND read_at IS NULL`).bind(Number(notificationId),userType,Number(userId)).run();
    return;
  }
  await env.DB.prepare(`UPDATE user_notifications SET read_at=datetime('now') WHERE user_type=? AND user_id=? AND read_at IS NULL`).bind(userType,Number(userId)).run();
}

// ---- web push (step 2: free browser push with VAPID; no Firebase, no paid gateway) ----
// A student opts in from the notifications sheet. The subscription lives in D1 and every
// in-app notification is mirrored to it. Keys are generated by the Worker on first use and
// kept in app_secrets, unless a real VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY secret is set.
const NOTIFY_RECIPIENT_TYPES_LOCAL = NOTIFY_RECIPIENT_TYPES;
async function ensurePushTables(env){
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS push_subscriptions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_type TEXT NOT NULL, user_id INTEGER NOT NULL, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, user_agent TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), last_success_at TEXT, fail_count INTEGER NOT NULL DEFAULT 0)`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_type,user_id)`).run();
}
const pushBytes = (text) => new TextEncoder().encode(text);
function b64urlBytes(bytes){
  let binary='';
  for(const b of bytes) binary+=String.fromCharCode(b);
  return btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
function b64urlToBytes(value){
  const normalised=String(value||'').replace(/-/g,'+').replace(/_/g,'/');
  const padded=normalised+'='.repeat((4-(normalised.length%4))%4);
  const binary=atob(padded);
  const out=new Uint8Array(binary.length);
  for(let i=0;i<binary.length;i++) out[i]=binary.charCodeAt(i);
  return out;
}
function concatBytes(...parts){
  const total=parts.reduce((n,p)=>n+p.length,0);
  const out=new Uint8Array(total);
  let offset=0;
  for(const part of parts){ out.set(part,offset); offset+=part.length; }
  return out;
}
function u32be(value){ return new Uint8Array([(value>>>24)&255,(value>>>16)&255,(value>>>8)&255,value&255]); }
function jwkRawPublic(jwk){ return concatBytes(new Uint8Array([4]), b64urlToBytes(jwk.x), b64urlToBytes(jwk.y)); }
async function hkdfSha256(salt, ikm, info, length){
  const key=await crypto.subtle.importKey('raw',ikm,'HKDF',false,['deriveBits']);
  const bits=await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt,info},key,length*8);
  return new Uint8Array(bits);
}
// RFC 8291 aes128gcm payload encryption.
async function encryptWebPushPayload(keys, payloadBytes){
  const uaPublic=b64urlToBytes(keys.p256dh);
  const authSecret=b64urlToBytes(keys.auth);
  const ephemeral=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
  const asPublic=new Uint8Array(await crypto.subtle.exportKey('raw',ephemeral.publicKey));
  const uaKey=await crypto.subtle.importKey('raw',uaPublic,{name:'ECDH',namedCurve:'P-256'},false,[]);
  const shared=new Uint8Array(await crypto.subtle.deriveBits({name:'ECDH',public:uaKey},ephemeral.privateKey,256));
  const ikm=await hkdfSha256(authSecret,shared,concatBytes(pushBytes('WebPush: info\0'),uaPublic,asPublic),32);
  const salt=crypto.getRandomValues(new Uint8Array(16));
  const cek=await hkdfSha256(salt,ikm,pushBytes('Content-Encoding: aes128gcm\0'),16);
  const nonce=await hkdfSha256(salt,ikm,pushBytes('Content-Encoding: nonce\0'),12);
  const aesKey=await crypto.subtle.importKey('raw',cek,'AES-GCM',false,['encrypt']);
  const record=concatBytes(payloadBytes,new Uint8Array([2]));
  const cipher=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,tagLength:128},aesKey,record));
  return concatBytes(salt,u32be(4096),new Uint8Array([asPublic.length]),asPublic,cipher);
}
// RFC 8292 VAPID authorisation header.
async function vapidAuthorization(endpoint, publicJwk, privateJwk, subject, nowSeconds){
  const header={typ:'JWT',alg:'ES256'};
  const claims={aud:new URL(endpoint).origin, exp:Number(nowSeconds)+12*3600, sub:subject};
  const signingInput=b64urlBytes(pushBytes(JSON.stringify(header)))+'.'+b64urlBytes(pushBytes(JSON.stringify(claims)));
  const key=await crypto.subtle.importKey('jwk',privateJwk,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
  const signature=new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,pushBytes(signingInput)));
  return `vapid t=${signingInput}.${b64urlBytes(signature)}, k=${b64urlBytes(jwkRawPublic(publicJwk))}`;
}
async function ensureAppSecrets(env){
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS app_secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
}
async function pushVapidKeys(env){
  const subject=clean(env.VAPID_SUBJECT||'',300)||'https://ziadmohsen2410-zm.github.io/ZM-Academy/';
  const envPublic=clean(env.VAPID_PUBLIC_KEY||'',600);
  const envPrivate=clean(env.VAPID_PRIVATE_KEY||'',900);
  if(envPublic&&envPrivate){
    try{ return {publicJwk:JSON.parse(envPublic), privateJwk:JSON.parse(envPrivate), subject}; }
    catch(error){ console.error('VAPID_ENV_INVALID',error?.message||error); }
  }
  await ensureAppSecrets(env);
  let row=await env.DB.prepare(`SELECT value FROM app_secrets WHERE name='vapid_keys'`).first();
  if(!row){
    const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
    const publicJwk=await crypto.subtle.exportKey('jwk',pair.publicKey);
    const privateJwk=await crypto.subtle.exportKey('jwk',pair.privateKey);
    await env.DB.prepare(`INSERT OR IGNORE INTO app_secrets(name,value) VALUES('vapid_keys',?)`).bind(JSON.stringify({public:publicJwk,private:privateJwk})).run();
    row=await env.DB.prepare(`SELECT value FROM app_secrets WHERE name='vapid_keys'`).first();
  }
  const stored=JSON.parse(row.value);
  return {publicJwk:stored.public, privateJwk:stored.private, subject};
}
async function pushPublicKey(env){
  try{
    const keys=await pushVapidKeys(env);
    return b64urlBytes(jwkRawPublic(keys.publicJwk));
  }catch(error){ console.error('PUSH_PUBLIC_KEY_FAILED',error?.message||error); return ''; }
}
async function sendWebPushForRecipients(env, recipients, payload, ctx){
  try{
    const list=(recipients||[]).filter(r=>r&&NOTIFY_RECIPIENT_TYPES_LOCAL.includes(r.type)&&Number(r.id)>0);
    if(!list.length) return 0;
    await ensurePushTables(env);
    const byType={};
    for(const r of list){ const bucket=byType[r.type]||(byType[r.type]=new Set()); bucket.add(Number(r.id)); }
    const subscriptions=[];
    for(const [type,ids] of Object.entries(byType)){
      const values=[...ids];
      for(let i=0;i<values.length;i+=80){
        const chunk=values.slice(i,i+80);
        const query=`SELECT id,user_type,user_id,endpoint,p256dh,auth FROM push_subscriptions WHERE user_type=? AND user_id IN (${chunk.map(()=>'?').join(',')}) LIMIT 500`;
        const rows=await env.DB.prepare(query).bind(type,...chunk).all();
        for(const row of rows.results||[]) subscriptions.push(row);
      }
    }
    if(!subscriptions.length) return 0;
    const keys=await pushVapidKeys(env);
    const payloadBytes=pushBytes(JSON.stringify(payload));
    const delivery=(async()=>{
      let delivered=0;
      for(const sub of subscriptions){
        try{
          const body=await encryptWebPushPayload({p256dh:sub.p256dh, auth:sub.auth}, payloadBytes);
          const authorization=await vapidAuthorization(sub.endpoint, keys.publicJwk, keys.privateJwk, keys.subject, Math.floor(Date.now()/1000));
          const response=await fetch(sub.endpoint, {
            method:'POST',
            headers:{
              'TTL':'86400',
              'Content-Encoding':'aes128gcm',
              'Content-Type':'application/octet-stream',
              'Authorization':authorization,
              'Urgency':payload?.important?'high':'normal'
            },
            body
          });
          if(response.status===404||response.status===410){
            await env.DB.prepare(`DELETE FROM push_subscriptions WHERE id=?`).bind(sub.id).run();
          } else if(response.ok){
            delivered++;
            await env.DB.prepare(`UPDATE push_subscriptions SET last_success_at=datetime('now'), fail_count=0 WHERE id=?`).bind(sub.id).run();
          } else {
            await env.DB.prepare(`UPDATE push_subscriptions SET fail_count=fail_count+1 WHERE id=?`).bind(sub.id).run();
            console.error('PUSH_SEND_FAILED',response.status,String(sub.endpoint).slice(0,80));
          }
        }catch(error){ console.error('PUSH_SEND_ERROR',error?.message||error); }
      }
      return delivered;
    })();
    if(ctx&&typeof ctx.waitUntil==='function'){ ctx.waitUntil(delivery); return subscriptions.length; }
    return await delivery;
  }catch(error){ console.error('PUSH_FAILED',error?.message||error); return 0; }
}
async function savePushSubscription(env, userType, userId, request, body){
  const subscription=body?.subscription||body||{};
  const endpoint=clean(subscription?.endpoint,700);
  const p256dh=clean(subscription?.keys?.p256dh,200);
  const authKey=clean(subscription?.keys?.auth,120);
  if(!endpoint||!p256dh||!authKey) return {error:'بيانات الاشتراك غير مكتملة.', status:400};
  if(!/^https:\/\//i.test(endpoint)) return {error:'رابط الاشتراك غير صالح.', status:400};
  await ensurePushTables(env);
  await env.DB.prepare(`INSERT INTO push_subscriptions(user_type,user_id,endpoint,p256dh,auth,user_agent) VALUES(?,?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_type=excluded.user_type, user_id=excluded.user_id, p256dh=excluded.p256dh, auth=excluded.auth, user_agent=excluded.user_agent, fail_count=0`).bind(userType,Number(userId),endpoint,p256dh,authKey,clean(request.headers.get('user-agent')||'',200)).run();
  return {status:201, message:'تم تشغيل الإشعارات على هذا الجهاز.'};
}
async function removePushSubscription(env, userType, userId, body){
  const endpoint=clean(body?.endpoint,700);
  await ensurePushTables(env);
  if(endpoint) await env.DB.prepare(`DELETE FROM push_subscriptions WHERE user_type=? AND user_id=? AND endpoint=?`).bind(userType,Number(userId),endpoint).run();
  else await env.DB.prepare(`DELETE FROM push_subscriptions WHERE user_type=? AND user_id=?`).bind(userType,Number(userId)).run();
  return {message:'تم إيقاف الإشعارات على هذا الجهاز.'};
}
// ---- Firebase Cloud Messaging (notifications from inside the installed app) ----
// Off unless FCM_ENABLED=1 AND a service-account key sits in app_secrets. Until
// both are in place every function here is a no-op, so nothing changes for anyone.
const fcmTokenCache = new Map();
async function ensureFcmTables(env){
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS fcm_tokens (id INTEGER PRIMARY KEY AUTOINCREMENT,user_type TEXT NOT NULL,user_id INTEGER NOT NULL,token TEXT NOT NULL,platform TEXT NOT NULL DEFAULT 'android',user_agent TEXT,created_at TEXT NOT NULL DEFAULT (datetime('now')),last_success_at TEXT,fail_count INTEGER NOT NULL DEFAULT 0,UNIQUE(user_type,user_id,token))`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_fcm_tokens_user ON fcm_tokens(user_type,user_id)`).run();
}
function fcmEnabled(env){ return String(env?.FCM_ENABLED||'0')==='1'; }
function fcmBase64Url(input){
  const bytes=input instanceof ArrayBuffer?new Uint8Array(input):input;
  let binary='';
  for(let i=0;i<bytes.length;i++) binary+=String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
function fcmPemToBuffer(pem){
  const body=String(pem||'').replace(/-----BEGIN [^-]+-----/g,'').replace(/-----END [^-]+-----/g,'').replace(/\s+/g,'');
  if(!body) return null;
  const raw=atob(body);
  const out=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++) out[i]=raw.charCodeAt(i);
  return out.buffer;
}
async function fcmServiceAccount(env){
  try{
    await ensurePushTables(env);
    const row=await env.DB.prepare(`SELECT value FROM app_secrets WHERE name='fcm_service_account'`).first();
    if(!row?.value) return null;
    const account=JSON.parse(row.value);
    if(!account?.client_email||!account?.private_key) return null;
    return account;
  }catch(error){ console.error('FCM_SERVICE_ACCOUNT_FAILED',error?.message||error); return null; }
}
async function fcmSignedJwt(account, nowSeconds){
  try{
  const now=Number(nowSeconds)||Math.floor(Date.now()/1000);
  const encoder=new TextEncoder();
  const header=fcmBase64Url(encoder.encode(JSON.stringify({alg:'RS256',typ:'JWT'})));
  const claims=fcmBase64Url(encoder.encode(JSON.stringify({
    iss:account.client_email,
    scope:'https://www.googleapis.com/auth/firebase.messaging',
    aud:'https://oauth2.googleapis.com/token',
    iat:now,
    exp:now+3600
  })));
  const keyBuffer=fcmPemToBuffer(account.private_key);
  if(!keyBuffer) return null;
  const key=await crypto.subtle.importKey('pkcs8',keyBuffer,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
  const signature=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,encoder.encode(`${header}.${claims}`));
  return `${header}.${claims}.${fcmBase64Url(signature)}`;
  }catch(error){ console.error('FCM_JWT_FAILED',error?.message||error); return null; }
}
async function fcmAccessToken(env, account){
  try{
    const now=Math.floor(Date.now()/1000);
    const cached=fcmTokenCache.get(account.client_email);
    if(cached&&cached.expires>now+60) return cached.token;
    const assertion=await fcmSignedJwt(account, now);
    if(!assertion) return null;
    const res=await fetch('https://oauth2.googleapis.com/token',{
      method:'POST',
      headers:{'content-type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion}).toString()
    });
    if(!res.ok){ console.error('FCM_TOKEN_HTTP',res.status,(await res.text()).slice(0,200)); return null; }
    const data=await res.json().catch(()=>({}));
    const token=clean(data?.access_token,4000);
    if(!token) return null;
    fcmTokenCache.set(account.client_email,{token,expires:now+Number(data?.expires_in||3600)});
    return token;
  }catch(error){ console.error('FCM_TOKEN_FAILED',error?.message||error); return null; }
}
async function sendFcmForRecipients(env, recipients, payload, ctx){
  try{
    if(!fcmEnabled(env)) return 0;
    const list=(recipients||[]).filter(r=>r&&NOTIFY_RECIPIENT_TYPES_LOCAL.includes(r.type)&&Number(r.id)>0);
    if(!list.length) return 0;
    const account=await fcmServiceAccount(env);
    if(!account) return 0;
    await ensureFcmTables(env);
    const tokens=[];
    for(const r of list){
      const rows=await env.DB.prepare(`SELECT token FROM fcm_tokens WHERE user_type=? AND user_id=? LIMIT 20`).bind(r.type,Number(r.id)).all();
      for(const row of rows.results||[]) if(row.token) tokens.push(row.token);
    }
    const unique=[...new Set(tokens)];
    if(!unique.length) return 0;
    const accessToken=await fcmAccessToken(env,account);
    if(!accessToken) return 0;
    const projectId=clean(env.FCM_PROJECT_ID||account.project_id,80);
    if(!projectId) return 0;
    const endpoint=`https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;
    const delivery=(async()=>{
      let delivered=0;
      for(const token of unique){
        try{
          const res=await fetch(endpoint,{
            method:'POST',
            headers:{authorization:'Bearer '+accessToken,'content-type':'application/json'},
            body:JSON.stringify({message:{
              token,
              notification:{title:payload.title,body:payload.body},
              data:{type:String(payload.type||'general'),link:String(payload.link||''),tag:String(payload.tag||'')},
              android:{priority:payload.important?'HIGH':'NORMAL',notification:{channel_id:'zm_academy'}}
            }})
          });
          if(res.ok){
            delivered++;
            await env.DB.prepare(`UPDATE fcm_tokens SET last_success_at=datetime('now'), fail_count=0 WHERE token=?`).bind(token).run();
            continue;
          }
          const detail=(await res.text().catch(()=>'')).slice(0,300);
          if(res.status===404||/UNREGISTERED|NOT_FOUND|INVALID_ARGUMENT/.test(detail)){
            await env.DB.prepare(`DELETE FROM fcm_tokens WHERE token=?`).bind(token).run();
          }else{
            await env.DB.prepare(`UPDATE fcm_tokens SET fail_count=fail_count+1 WHERE token=?`).bind(token).run();
          }
          console.error('FCM_SEND_FAILED',res.status,detail);
        }catch(error){ console.error('FCM_SEND_ERROR',error?.message||error); }
      }
      return delivered;
    })();
    if(ctx&&typeof ctx.waitUntil==='function'){ ctx.waitUntil(delivery); return unique.length; }
    return await delivery;
  }catch(error){ console.error('FCM_FAILED',error?.message||error); return 0; }
}
async function saveFcmToken(env, userType, userId, request, body){
  const token=clean(body?.token,4000);
  if(!token||token.length<20) return {error:'رمز الجهاز غير صالح.', status:400};
  if(!fcmEnabled(env)) return {error:'إشعارات التطبيق غير مفعّلة على السيرفر بعد.', status:503};
  await ensureFcmTables(env);
  await env.DB.prepare(`INSERT INTO fcm_tokens(user_type,user_id,token,platform,user_agent) VALUES(?,?,?,?,?) ON CONFLICT(user_type,user_id,token) DO UPDATE SET platform=excluded.platform, user_agent=excluded.user_agent, fail_count=0`).bind(userType,Number(userId),token,clean(body?.platform,20)||'android',clean(request.headers.get('user-agent')||'',200)).run();
  return {status:201, message:'تم ربط إشعارات التطبيق بالجهاز ده.'};
}
async function removeFcmToken(env, userType, userId, body){
  const token=clean(body?.token,4000);
  await ensureFcmTables(env);
  if(token) await env.DB.prepare(`DELETE FROM fcm_tokens WHERE user_type=? AND user_id=? AND token=?`).bind(userType,Number(userId),token).run();
  else await env.DB.prepare(`DELETE FROM fcm_tokens WHERE user_type=? AND user_id=?`).bind(userType,Number(userId)).run();
  return {message:'تم فصل إشعارات التطبيق عن الجهاز ده.'};
}
async function pushStatus(env, userType, userId, request){
  await ensurePushTables(env);
  await ensureFcmTables(env);
  const row=await env.DB.prepare(`SELECT COUNT(*) AS devices, MAX(created_at) AS latest FROM push_subscriptions WHERE user_type=? AND user_id=?`).bind(userType,Number(userId)).first();
  const app=await env.DB.prepare(`SELECT COUNT(*) AS devices, MAX(created_at) AS latest FROM fcm_tokens WHERE user_type=? AND user_id=?`).bind(userType,Number(userId)).first();
  // The app has no per-device id to quote, so "this phone" means a token row recorded
  // under the same user agent the app sends. That is enough to stop the bell screen
  // telling a phone it is off while it is already receiving pushes.
  const agent=clean(request?.headers.get('user-agent')||'',200);
  const mine=agent?await env.DB.prepare(`SELECT COUNT(*) AS devices FROM fcm_tokens WHERE user_type=? AND user_id=? AND (user_agent=? OR substr(user_agent,1,100)=substr(?,1,100))`).bind(userType,Number(userId),agent,agent).first():null;
  return {devices:Number(row?.devices||0), latest:row?.latest||null, app_devices:Number(app?.devices||0), app_latest:app?.latest||null, same_device:Number(mine?.devices||0)};
}

async function adminSession(request, env) {
  const token = bearer(request);
  if (!token) return null;
  await ensureAccountDevices(env);
  const tokenHash = await sha256(token);
  const hasArchiveColumn = await hasDatabaseColumnCached(env, "admin_users", "archived_at");
  const archiveFilter = hasArchiveColumn ? "AND a.archived_at IS NULL" : "";
  const row = await env.DB.prepare(
    `SELECT s.id, s.admin_id, a.username
     FROM admin_sessions s
     JOIN admin_users a ON a.id = s.admin_id
     LEFT JOIN account_devices d ON d.account_type='teacher' AND d.account_id=a.id
       AND d.device_token_hash=s.device_token_hash AND d.status='approved'
     WHERE s.token_hash = ? AND s.expires_at > datetime('now')
       ${archiveFilter}
       AND (COALESCE(a.role,'super_admin') <> 'teacher' OR d.id IS NOT NULL)`
  ).bind(tokenHash).first();

  if (!row) return null;

  // Sliding session: keep an actively used admin session alive for seven days.
  await env.DB.prepare(
    "UPDATE admin_sessions SET expires_at = datetime('now', ?) WHERE id = ?"
  ).bind(`+${SESSION_DAYS} days`, row.id).run();

  return { ...row, tokenHash };
}

async function requireAdmin(request, env) {
  return await adminSession(request, env);
}

const tableColumnsPromises = new WeakMap();

// One PRAGMA table_info per table per isolate, shared by every schema check.
function tableColumns(env, table) {
  let perDb = tableColumnsPromises.get(env.DB);
  if (!perDb) {
    perDb = new Map();
    tableColumnsPromises.set(env.DB, perDb);
  }
  if (!perDb.has(table)) {
    const probe = env.DB.prepare(`PRAGMA table_info(${table})`)
      .all()
      .then((result) => (result.results || []).map((item) => item.name))
      .catch((error) => {
        perDb.delete(table);
        throw error;
      });
    perDb.set(table, probe);
  }
  return perDb.get(table);
}

// A concurrent cold isolate can create the very column this isolate is about to add.
// When that happens the cached PRAGMA list is stale, so it is dropped before the
// migration is re-checked; otherwise a column that exists would read as missing and
// the request would fail with an opaque 500.
function forgetTableColumns(env, table) {
  const perDb = tableColumnsPromises.get(env.DB);
  if (perDb) perDb.delete(table);
  const known = knownSchemaColumns.get(env.DB);
  if (known) for (const key of [...known]) if (key.startsWith(table + '.')) known.delete(key);
}

async function hasDatabaseColumn(env, table, column) {
  const allowed = new Set(["admin_users", "students", "parents"]);
  if (!allowed.has(table) || !/^[a-z_]+$/.test(column)) return false;
  const columns = await tableColumns(env, table);
  return columns.includes(column);
}

// Schema lookups stay valid for the life of an isolate, so remember the columns
// already confirmed instead of re-reading PRAGMA table_info on every request.
// A column that is missing is never remembered, so a later migration is still
// picked up on the next request.
const knownSchemaColumns = new WeakMap();
const pendingSchemaColumns = new WeakMap();

function knownSchemaSet(db) {
  let set = knownSchemaColumns.get(db);
  if (!set) {
    set = new Set();
    knownSchemaColumns.set(db, set);
  }
  return set;
}

async function hasDatabaseColumnCached(env, table, column) {
  const key = `${table}.${column}`;
  const known = knownSchemaSet(env.DB);
  if (known.has(key)) return true;
  let pending = pendingSchemaColumns.get(env.DB);
  if (!pending) {
    pending = new Map();
    pendingSchemaColumns.set(env.DB, pending);
  }
  if (pending.has(key)) return pending.get(key);
  const probe = hasDatabaseColumn(env, table, column).then(
    (exists) => {
      if (exists) known.add(key);
      pending.delete(key);
      return exists;
    },
    (error) => {
      pending.delete(key);
      throw error;
    }
  );
  pending.set(key, probe);
  return probe;
}

async function studentSession(request, env) {
  await ensureAccountDevices(env);
  const token = bearer(request);
  if (!token) return null;

  const tokenHash = await sha256(token);
  const hasApprovalColumn = await hasDatabaseColumnCached(env, "students", "approval_status");
  const approvalField = hasApprovalColumn ? "s.approval_status" : "'approved' AS approval_status";
  const hasActiveColumn = await hasDatabaseColumnCached(env, "students", "is_active");
  const activeFilter = hasActiveColumn ? "AND COALESCE(s.is_active, 1) <> 0" : "";
  const hasStudentArchiveColumn = await hasDatabaseColumnCached(env, "students", "archived_at");
  const archiveFilter = hasStudentArchiveColumn ? "AND s.archived_at IS NULL" : "";

  const row = await env.DB.prepare(
    `SELECT ss.id, ss.student_id, ss.expires_at AS session_expires_at, s.name, s.phone, ${approvalField}
     FROM student_sessions ss
     JOIN students s ON s.id = ss.student_id
     JOIN account_devices d
       ON d.account_type = 'student'
      AND d.account_id = ss.student_id
      AND d.device_token_hash = ss.device_token_hash
      AND d.status = 'approved'
     WHERE ss.token_hash = ?
       AND ss.expires_at > datetime('now')
       ${activeFilter}
       ${archiveFilter}`
  )
    .bind(tokenHash)
    .first();

  if (!row || row.approval_status !== 'approved') return null;
  // Sliding session: an active student session stays valid for seven days after
  // each authenticated request. Rewriting the expiry on every request spent a
  // database write per call, so only renew it once the session has less than
  // SESSION_DAYS - 1 days left. That keeps the same seven-day window while
  // costing at most one write per student per day.
  const refreshBefore = Date.now() + (SESSION_DAYS - 1) * 86400000;
  const expiresAtMs = Date.parse(String(row.session_expires_at || "").replace(" ", "T") + "Z");
  if (!Number.isFinite(expiresAtMs) || expiresAtMs < refreshBefore) {
    await env.DB.prepare("UPDATE student_sessions SET expires_at = datetime('now', ?) WHERE id = ?")
      .bind(`+${SESSION_DAYS} days`, row.id).run();
  }
  return { ...row, tokenHash };
}

async function purgeExpiredSessions(env) {
  try {
    await Promise.all([
      env.DB.prepare(
        "DELETE FROM admin_sessions WHERE expires_at <= datetime('now')"
      ).run(),
      env.DB.prepare(
        "DELETE FROM student_sessions WHERE expires_at <= datetime('now')"
      ).run(),
    ]);
  } catch (error) {
    console.error("SESSION_PURGE_ERROR:", error?.message || error);
  }
}

// A file an advertisement or a published post points at is public by design (a video ad
// plays for visitors), so that one file keeps working through /api/media. Nothing else
// that is not an image is served there.
async function publicPostMediaType(env, fileKey) {
  const ext = fileKey.toLowerCase().split(".").pop();
  const type = ext === "mp4" ? "video/mp4" : ext === "pdf" ? "application/pdf" : "";
  if (!type) return "";
  const needle = "%" + encodeURIComponent(fileKey);
  for (const sql of [
    "SELECT id FROM ads WHERE image_url LIKE ? LIMIT 1",
    "SELECT id FROM academy_posts WHERE image_url LIKE ? LIMIT 1",
  ]) {
    try {
      const row = await env.DB.prepare(sql).bind(needle).first();
      if (row) return type;
    } catch (error) {
      // A missing table means no public post can be pointing at this file: fail closed.
      console.error("PUBLIC_MEDIA_LOOKUP_FAILED", error?.message || error);
    }
  }
  return "";
}

function githubContentsUrl(fileKey) {
  const encodedPath = fileKey.split("/").map(encodeURIComponent).join("/");
  return `${GITHUB_API}/${encodedPath}`;
}

function githubHeaders(env, accept = "application/vnd.github+json") {
  return {
    Authorization: `Bearer ${env.GITHUB_STORAGE_TOKEN}`,
    Accept: accept,
    "User-Agent": "ZM-Academy",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

async function uploadToGitHub(env, fileBytes, fileName, contentType) {
  if (!env.GITHUB_STORAGE_TOKEN) {
    throw new Error("GitHub storage token is missing.");
  }

  const allowedTypes = [
    "application/pdf",
    "image/jpeg",
    "image/png",
    "image/webp",
    "video/mp4",
  ];

  if (!allowedTypes.includes(contentType)) {
    throw new Error("File type is not allowed.");
  }

  if (fileBytes.length > MAX_FILE_SIZE) {
    throw new Error("File size must not exceed 50 MB.");
  }

  const safeName =
    fileName
      .replace(/[^a-zA-Z0-9._-]/g, "_")
      .slice(-100) || "file";

  const folder = (contentType.startsWith('image/') || contentType.startsWith('video/')) ? 'media' : 'materials';
  const path = `${folder}/${crypto.randomUUID()}-${safeName}`;

  const response = await fetch(githubContentsUrl(path), {
    method: "PUT",
    headers: {
      ...githubHeaders(env),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      message: `Upload academy file: ${safeName}`,
      content: bytesToBase64(fileBytes),
    }),
  });

  if (!response.ok) {
    const responseText = await response.text();
    console.error("GitHub status:", response.status);
    console.error("GitHub response:", responseText.slice(0, 500));

    throw new Error(
      "GitHub storage upload failed: " +
        response.status +
        " - " +
        responseText.slice(0, 500)
    );
  }

  return path;
}

async function deleteFromGitHub(env, fileKey) {
  if (!fileKey || !/^(materials|media)\//.test(fileKey) || fileKey.includes("..")) {
    return { deleted: false, skipped: true };
  }
  if (!env.GITHUB_STORAGE_TOKEN) {
    throw new Error("GitHub storage token is missing; file cleanup is pending.");
  }

  const url = githubContentsUrl(fileKey);
  const current = await fetch(url, { headers: githubHeaders(env) });
  if (current.status === 404) return { deleted: true, alreadyMissing: true };
  if (!current.ok) {
    throw new Error(`GitHub file lookup failed: HTTP ${current.status}`);
  }

  const meta = await current.json();
  if (!meta?.sha) throw new Error("GitHub file metadata did not include a SHA.");

  const removed = await fetch(url, {
    method: "DELETE",
    headers: { ...githubHeaders(env), "Content-Type": "application/json" },
    body: JSON.stringify({ message: `Delete academy file: ${fileKey}`, sha: meta.sha }),
  });
  if (!removed.ok && removed.status !== 404) {
    const details = await removed.text().catch(() => "");
    throw new Error(`GitHub file deletion failed: HTTP ${removed.status} ${details.slice(0, 200)}`);
  }
  return { deleted: true };
}

async function uploadStudentPhotoToGitHub(env, fileBytes, contentType, studentId) {
  if (!env.GITHUB_STORAGE_TOKEN) {
    throw new Error("GitHub storage token is missing.");
  }

  const extensions = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
  };

  const extension = extensions[contentType];

  if (!extension) {
    throw new Error("نوع الصورة غير مسموح.");
  }

  if (!fileBytes || fileBytes.length < 1 || fileBytes.length > 5 * 1024 * 1024) {
    throw new Error("حجم الصورة يجب ألا يتجاوز 5 ميجابايت.");
  }

  const fileKey =
    `student-photos/${studentId}/${crypto.randomUUID()}.${extension}`;

  const response = await fetch(githubContentsUrl(fileKey), {
    method: "PUT",
    headers: {
      ...githubHeaders(env),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      message: `Upload student photo: ${studentId}`,
      content: bytesToBase64(fileBytes),
    }),
  });

  if (!response.ok) {
    const details = await response.text();
    console.error("Student photo upload failed:", response.status, details.slice(0, 300));
    throw new Error("تعذر رفع الصورة إلى التخزين.");
  }

  return fileKey;
}

async function deleteStudentPhotoFromGitHub(env, fileKey, studentId) {
  const prefix = `student-photos/${studentId}/`;

  if (
    !env.GITHUB_STORAGE_TOKEN ||
    !fileKey ||
    !fileKey.startsWith(prefix) ||
    fileKey.includes("..")
  ) {
    return;
  }

  const fileUrl = githubContentsUrl(fileKey);
  const current = await fetch(fileUrl, {
    headers: githubHeaders(env),
  });

  if (!current.ok) return;

  const metadata = await current.json();
  if (!metadata?.sha) return;

  const removed = await fetch(fileUrl, {
    method: "DELETE",
    headers: {
      ...githubHeaders(env),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      message: `Delete old student photo: ${studentId}`,
      sha: metadata.sha,
    }),
  });

  if (!removed.ok) {
    console.error("Old student photo delete failed:", removed.status);
  }
}

function validStudentPhoto(bytes, contentType) {
  if (contentType === "image/jpeg") {
    return bytes.length >= 3 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff;
  }

  if (contentType === "image/png") {
    return bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a;
  }

  if (contentType === "image/webp") {
    return bytes.length >= 12 &&
      String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
      String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
  }

  return false;
}

// إنشاء جدول أرشيف المواد الدراسية
async function ensureHomepageSettingsTable(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS homepage_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      draft_json TEXT NOT NULL DEFAULT '{}',
      published_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'published',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `).run();

  await env.DB.prepare(`
    INSERT OR IGNORE INTO homepage_settings
      (id, draft_json, published_json, status)
    VALUES (1, '{}', '{}', 'published')
  `).run();
}

function parseHomepageJson(value) {
  try {
    const parsed = JSON.parse(String(value || '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}

function sanitizeHomepageSettings(value) {
  const source=value&&typeof value==='object'&&!Array.isArray(value)?value:{};
  const text=(v,max=2000)=>String(v??'').trim().slice(0,max);
  const safeLink=(v)=>{
    const raw=text(v,1000);
    if(!raw||raw.startsWith('//'))return '';
    if(/^https:\/\/[^\s]+$/i.test(raw)||raw.startsWith('/')||raw.startsWith('./')||raw.startsWith('#'))return raw;
    return '';
  };
  const safeImage=(v)=>{
    const raw=text(v,1000);
    if(!raw||raw.startsWith('//'))return '';
    if(/^\/assets\/[a-z0-9_./-]+$/i.test(raw)||/^\/api\/media\/\d+$/.test(raw))return raw;
    try {
      const url=new URL(raw);
      const forbidden=['"',"'",'(',')',';','\\','<','>'];
      if(url.protocol==='https:'&&url.hostname&&!url.username&&!url.password&&!forbidden.some(ch=>raw.includes(ch)))return url.href;
    } catch {}
    return '';
  };
  const out={...source};
  out.brandName=text(source.brandName,80);
  out.tagline=text(source.tagline,180);
  const theme=source.theme&&typeof source.theme==='object'?source.theme:{};
  const color=(v,fallback)=>/^#[0-9a-f]{6}$/i.test(String(v||''))?String(v):fallback;
  out.theme={...theme,mode:['dark','light','system'].includes(theme.mode)?theme.mode:'dark',template:['future','glass','minimal','luxury','editorial'].includes(theme.template)?theme.template:'future',primary:color(theme.primary,'#D4AF62'),secondary:color(theme.secondary,'#A9823D'),background:color(theme.background,'#070707'),surface:color(theme.surface,'#121212'),text:color(theme.text,'#FFFFFF'),muted:color(theme.muted,'#9AA9C4'),font:['cairo','tajawal','system','georgia'].includes(theme.font)?theme.font:'cairo',corners:['round','normal','sharp'].includes(theme.corners)?theme.corners:'normal',buttons:['gradient','solid','outline'].includes(theme.buttons)?theme.buttons:'gradient',cards:['solid','glass','outline'].includes(theme.cards)?theme.cards:'solid',motion:theme.motion==='off'?'off':'on'};
  const hero=source.hero&&typeof source.hero==='object'?source.hero:{};
  out.hero={...hero,eyebrow:text(hero.eyebrow,100),title:text(hero.title,180),highlight:text(hero.highlight,100),description:text(hero.description,1000),primaryText:text(hero.primaryText,80),primaryUrl:safeLink(hero.primaryUrl),secondaryText:text(hero.secondaryText,80),secondaryUrl:safeLink(hero.secondaryUrl)};
  const about=source.about&&typeof source.about==='object'?source.about:{};
  out.about={...about,title:text(about.title,120),description:text(about.description,1500)};
  const branding=source.branding&&typeof source.branding==='object'?source.branding:{};
  out.branding={...branding,logoUrl:safeImage(branding.logoUrl),heroImageUrl:safeImage(branding.heroImageUrl),portraitUrl:safeImage(branding.portraitUrl),whatsapp:text(branding.whatsapp,20).replace(/\D/g,'').slice(0,15),facebook:safeLink(branding.facebook),youtube:safeLink(branding.youtube),telegram:safeLink(branding.telegram)};
  const announcement=source.announcement&&typeof source.announcement==='object'?source.announcement:{};
  out.announcement={...announcement,enabled:!!announcement.enabled,text:text(announcement.text,300),buttonText:text(announcement.buttonText,80),url:safeLink(announcement.url)};
  const sections=source.sections&&typeof source.sections==='object'?source.sections:{};
  out.sections={...sections,subjects:sections.subjects!==false,curriculum:sections.curriculum!==false,library:sections.library!==false,about:sections.about!==false,join:sections.join!==false};
  const refs=Array.isArray(source.officialReferences)?source.officialReferences:[
    {id:'philosophy-1sec',tag:'مرجع رسمي من وزارة التربية والتعليم • الصف الأول الثانوي • الفصل الدراسي الأول',grade:'الصف الأول الثانوي',term:'الفصل الدراسي الأول',title:'كتاب الفلسفة والمنطق',pdfUrl:'https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry1/Term1/StudentBook/Philosophy_and_Logic_Tr1_1sec.pdf',units:[{title:'الوحدة الأولى: الفلسفة',topics:'التفكير الإنساني؛ الفلسفة وطبيعة الموقف الفلسفي'},{title:'الوحدة الثانية: المنطق',topics:'مبادئ المنطق (الحدود والقضايا)؛ الاستدلال (تعريفه وأنواعه)'}]},
    {id:'psychology-2sec',tag:'ضمن المرجع الرسمي • الصف الثاني الثانوي • الفصل الدراسي الأول',grade:'الصف الثاني الثانوي',term:'الفصل الدراسي الأول',title:'موضوعات علم النفس',units:[{title:'الوحدة الأولى: أساسيات فهم علم النفس',topics:'النشأة والتطور، التعريف والأهداف، المجالات والفروع، مناهج البحث.'},{title:'الوحدة الثانية: الدوافع والانفعالات',topics:'دوافع السلوك، الانفعالات، أساليب التوافق، حل الصراعات ومواجهة الإحباطات.'},{title:'الوحدة الثالثة: العمليات المعرفية',topics:'الإحساس، الانتباه، الإدراك، الذاكرة، التفكير.'},{title:'الوحدة الرابعة: نظريات التعلم',topics:'النظريات وتطبيقاتها، مبادئ التعلم الجيد والاستذكار الفعال.'}]},
    {id:'psychology-sociology-2sec',tag:'مرجع رسمي من وزارة التربية والتعليم • الصف الثاني الثانوي • الفصل الدراسي الأول',grade:'الصف الثاني الثانوي',term:'الفصل الدراسي الأول',title:'كتاب علم النفس والاجتماع',pdfUrl:'https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry2/Term1/StudentBook/Psychologyand_sociology_Sec2_Tr1.pdf',units:[{title:'الوحدة الأولى',topics:'تعريف علم الاجتماع ورواده ومنهجية دراسته وفروعه.'},{title:'الوحدة الثانية',topics:'البناء الاجتماعي، الجماعات والنظم، التغير، التنشئة والضبط الاجتماعي.'},{title:'الوحدة الثالثة',topics:'الثقافة، ثقافة العمل التطوعي، وثقافة العمل الحر.'},{title:'الوحدة الرابعة',topics:'العولمة والمشكلات الاجتماعية.'}]}
  ];
  out.officialReferences=refs.slice(0,50).map((item,i)=>{const r=item&&typeof item==='object'?item:{};const safePdf=(v)=>{const raw=text(v,1200);if(!raw||raw.startsWith('//'))return '';try{const u=new URL(raw);return u.protocol==='https:'?u.href:'';}catch{return '';}};const units=Array.isArray(r.units)?r.units.slice(0,30).map(unit=>({title:text(unit&&unit.title,180),topics:text(unit&&unit.topics,1600)})).filter(unit=>unit.title||unit.topics):[];return {id:text(r.id,60)||('reference-'+(i+1)),tag:text(r.tag,220),grade:text(r.grade,100),term:text(r.term,100),title:text(r.title,180),units:units,pdfUrl:safePdf(r.pdfUrl),pdfLabel:text(r.pdfLabel,80)||'فتح كتاب الوزارة PDF',visible:r.visible!==false};});
  return out;
}


// إنشاء جدول أرشيف الدروس
async function ensureArchivedMaterialsTable(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS archived_materials (
      material_id INTEGER PRIMARY KEY,
      archived_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `).run();
}

// إنشاء جدول أرشيف المواد الدراسية الرئيسية
async function ensureArchivedSubjectsTable(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS archived_subjects (
      subject_id INTEGER PRIMARY KEY,
      archived_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `).run();
}

// إنشاء جدول العناصر التي أخفاها الطالب من سجل مشترياته
async function ensureStudentHiddenPurchasesTable(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS student_hidden_purchases (
      student_id INTEGER NOT NULL,
      order_id INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (student_id, order_id)
    )
  `).run();
}
async function ensurePasswordResetRequestsTable(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS password_reset_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      username TEXT NOT NULL,
      phone TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      reviewed_at TEXT,
      reviewed_by INTEGER
    )
  `).run();

  // New flow: the person chooses their own password, the admin only approves.
  const cols = ((await env.DB.prepare(`PRAGMA table_info(password_reset_requests)`).all()).results) || [];
  const has = (name) => cols.some((c) => c.name === name);
  const addColumn = async (name, ddl) => {
    if (!has(name)) {
      await env.DB.prepare(`ALTER TABLE password_reset_requests ADD COLUMN ${name} ${ddl}`).run();
    }
  };
  await addColumn("role", "TEXT NOT NULL DEFAULT 'student'");
  await addColumn("reference", "TEXT");
  await addColumn("account_id", "INTEGER");
  await addColumn("account_name", "TEXT");
  await addColumn("new_password_hash", "TEXT");
}

const PASSWORD_RESET_REFERENCE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function newPasswordResetReference() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += PASSWORD_RESET_REFERENCE_ALPHABET[bytes[i] % PASSWORD_RESET_REFERENCE_ALPHABET.length];
  }
  return `ZMA-${out}`;
}

function digitsOnly(value) {
  return String(value == null ? "" : value).replace(/[^\d]/g, "");
}

// إنشاء جدول صور الطلاب
async function ensureStudentPhotosTable(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS student_photos (
      student_id INTEGER PRIMARY KEY,
      file_key TEXT NOT NULL,
      content_type TEXT NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `).run();
}

// جداول متابعة تقدم الطالب والمفضلة وأيام النشاط
async function ensureStudentLearningTables(env) {
  await env.DB.batch([
    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS student_material_progress (
        student_id INTEGER NOT NULL,
        material_id INTEGER NOT NULL,
        last_page INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        completed_at TEXT,
        PRIMARY KEY (student_id, material_id)
      )
    `),
    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS student_favorites (
        student_id INTEGER NOT NULL,
        material_id INTEGER NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (student_id, material_id)
      )
    `),
    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS student_activity_days (
        student_id INTEGER NOT NULL,
        activity_date TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (student_id, activity_date)
      )
    `)
  ]);
  // Upgrade legacy tables safely: older installs may not have these columns.
  const ensureLocalColumn = async (table, column, ddl) => {
    let info = { results: (await tableColumns(env, table)).map((name) => ({ name })) };
    if ((info.results || []).some(item => item.name === column)) return;
    try {
      await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`).run();
      knownSchemaSet(env.DB).add(`${table}.${column}`);
      const cached = tableColumnsPromises.get(env.DB);
      if (cached && cached.has(table)) {
        const names = await cached.get(table).catch(() => null);
        if (names && !names.includes(column)) names.push(column);
      }
    } catch (error) {
      info = { results: (await tableColumns(env, table)).map((name) => ({ name })) };
      if (!(info.results || []).some(item => item.name === column)) throw error;
    }
    info = { results: (await tableColumns(env, table)).map((name) => ({ name })) };
    if (!(info.results || []).some(item => item.name === column)) {
      throw new Error(`Student learning schema verification failed: ${table}.${column}`);
    }
  };
  await ensureLocalColumn("student_material_progress", "completed_at", "TEXT");
  await ensureLocalColumn("student_favorites", "created_at", "TEXT");
  await env.DB.prepare(`
    UPDATE student_favorites
    SET created_at = COALESCE(NULLIF(created_at, ''), CURRENT_TIMESTAMP)
    WHERE created_at IS NULL OR created_at = ''
  `).run();
}

async function route(request, env, ctx) {
  const method = request.method.toUpperCase();

  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders(request, env),
    });
  }

  if (!env.DB) {
    return reply(
      request,
      env,
      {
        success: false,
        error: "Database binding DB is missing.",
      },
      500
    );
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  const videoStreamMatch = path.match(/^\/api\/video\/(\d+)\/stream$/);
  if (method === "GET" && videoStreamMatch) {
    return await streamVideoSection(request, env, Number(videoStreamMatch[1]));
  }

  if (method === "GET" && path === "/api/health") {
    try {
      await env.DB.prepare("SELECT 1").first();

      return reply(request, env, {
        success: true,
        database: "connected",
      });
    } catch {
      return reply(
        request,
        env,
        {
          success: false,
          database: "error",
        },
        500
      );
    }
  }

  const printFileLinkMatch = path.match(/^\/api\/print-file\/([A-Za-z0-9_-]{32,128})$/);
  if (printFileLinkMatch && ['GET','HEAD','POST'].includes(method)) {
    const ip = request.headers.get('CF-Connecting-IP') || '*';
    if (!(await consumeApiRateLimit(env, request, 'print-file-link', ip, 60, 3600))) {
      return printLinkPage({title:'محاولات كتير', status:429, body:'<p>استنى شوية وجرّب تاني.</p>'});
    }
    return await servePrintFileLink(request, env, printFileLinkMatch[1]);
  }

  // Public teacher application: candidates request access; accounts are created only after admin approval.
  if (method === "GET" && path === "/api/public/teachers") {
    await ensureTeacherDirectoryProfiles(env);
    const rows=await env.DB.prepare("SELECT id,display_name,subject,grade,photo_url FROM academy_teacher_profiles WHERE is_active=1 AND display_name NOT LIKE '%تجريب%' AND display_name NOT LIKE '%اختبار%' AND LOWER(display_name) NOT LIKE '%test%' AND LOWER(display_name) NOT LIKE '%delete me%' ORDER BY sort_order,id LIMIT 100").all();
    return reply(request,env,{success:true,teachers:rows.results||[]});
  }
  if (method === "GET" && path === "/api/teacher/subjects") {
    await ensureArchivedSubjectsTable(env);
    const rows = await env.DB.prepare(`SELECT DISTINCT grade, name AS subject
      FROM subjects WHERE id NOT IN (SELECT subject_id FROM archived_subjects)
      ORDER BY grade, name`).all();
    return reply(request, env, { success: true, subjects: rows.results || [] });
  }
  if (method === "POST" && path === "/api/teacher/applications/photo") {
    const ip = request.headers.get("CF-Connecting-IP") || "*";
    if (!(await consumeApiRateLimit(env, request, "teacher-application-photo", ip, 8, 3600)))
      return reply(request, env, {success:false,error:"محاولات رفع كثيرة. حاول لاحقًا."}, 429);
    const declaredLength = Number(request.headers.get("Content-Length") || 0);
    if (declaredLength > 6 * 1024 * 1024) return reply(request, env, {success:false,error:"حجم الصورة يجب ألا يتجاوز 5 ميجابايت."}, 413);
    try {
      const form = await request.formData();
      const file = form.get("photo");
      if (!file || typeof file.arrayBuffer !== "function" || file.size < 1 || file.size > 5 * 1024 * 1024)
        return reply(request, env, {success:false,error:"اختر صورة شخصية لا يتجاوز حجمها 5 ميجابايت."}, 400);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const jpeg = bytes.length >= 3 && bytes[0]===0xff && bytes[1]===0xd8 && bytes[2]===0xff;
      const png = bytes.length >= 8 && bytes[0]===0x89 && new TextDecoder().decode(bytes.slice(1,4))==="PNG";
      const webp = bytes.length >= 12 && new TextDecoder().decode(bytes.slice(0,4))==="RIFF" && new TextDecoder().decode(bytes.slice(8,12))==="WEBP";
      const type = jpeg ? "image/jpeg" : png ? "image/png" : webp ? "image/webp" : "";
      if (!type) return reply(request, env, {success:false,error:"الصورة يجب أن تكون JPG أو PNG أو WEBP صحيحة."}, 415);
      const key = await uploadToGitHub(env, bytes, file.name || "teacher-photo", type);
      const photoUrl = new URL(request.url).origin + "/api/media/" + encodeURIComponent(key);
      return reply(request, env, {success:true,photo_url:photoUrl}, 201);
    } catch (error) {
      console.error("TEACHER_APPLICATION_PHOTO_ERROR:", error?.message || error);
      return reply(request, env, {success:false,error:"تعذر رفع الصورة الشخصية. حاول مرة أخرى."}, 500);
    }
  }

  if (method === "POST" && path === "/api/teacher/applications") {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS teacher_applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      display_name TEXT NOT NULL, username TEXT NOT NULL, password_hash TEXT NOT NULL,
      email TEXT, phone TEXT, assignments_json TEXT NOT NULL, photo_url TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
      review_note TEXT, reviewed_by INTEGER, reviewed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`).run();
    await ensureColumn(env, "teacher_applications", "photo_url", "TEXT");
    const body = await readBody(request);
    const photoUrl = clean(body?.photo_url, 1000);
    if (!photoUrl || !photoUrl.startsWith(new URL(request.url).origin + "/api/media/")) return reply(request, env, {success:false,error:"ارفع صورة شخصية صالحة من خلال النموذج."}, 400);
    const displayName = clean(body?.display_name, 120);
    const username = clean(body?.username, 60);
    const password = String(body?.password || '');
    const email = clean(body?.email, 120).toLowerCase();
    const phone = clean(body?.phone, 30);
    const rawAssignments = Array.isArray(body?.assignments) ? body.assignments.slice(0, 30) : [];
    if (displayName.length < 2 || !/^[A-Za-z0-9_.-]{3,60}$/.test(username) || password.length < 12 || password.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^[+0-9()-]{8,20}$/.test(phone) || !rawAssignments.length) {
      return reply(request, env, {success:false, error:'أكمل الاسم واسم المستخدم وكلمة المرور والبريد الإلكتروني ورقم الهاتف، وأضف صفًا ومادة واحدة على الأقل. تأكد من صحة البريد والهاتف.'}, 400);
    }
    const teacherApplicationIpAllowed = await consumeApiRateLimit(env, request, 'teacher-application-ip', '*', 10, 3600);
    const teacherApplicationUserAllowed = await consumeApiRateLimit(env, request, 'teacher-application-user', username, 3, 3600);
    if (!teacherApplicationIpAllowed || !teacherApplicationUserAllowed) {
      return reply(request, env, { success:false, error:'وصلت للحد المسموح من طلبات الانضمام. حاول لاحقًا.' }, 429);
    }
    const existing = await env.DB.prepare('SELECT id FROM admin_users WHERE LOWER(username)=LOWER(?)').bind(username).first();
    if (existing) return reply(request, env, { success:false, error:'اسم المستخدم مستخدم بالفعل.' }, 409);
    const pending = await env.DB.prepare("SELECT id FROM teacher_applications WHERE LOWER(username)=LOWER(?) AND status='pending'").bind(username).first();
    if (pending) return reply(request, env, { success:false, error:'يوجد طلب قيد المراجعة بنفس اسم المستخدم.' }, 409);
    const assignments = [];
    for (const item of rawAssignments) {
      const grade = clean(item?.grade, 80), subject = clean(item?.subject, 120);
      if (!['الصف الأول الثانوي','الصف الثاني الثانوي','الصف الثالث الثانوي'].includes(grade) || !subject)
        return reply(request, env, { success:false, error:'اختر الصف الأول أو الثاني أو الثالث الثانوي واكتب المادة.' }, 400);
      if (!assignments.some(x => x.grade === grade && x.subject === subject)) assignments.push({ grade, subject });
    }
    const hash = await passwordHash(password);
    const saved = await env.DB.prepare(`INSERT INTO teacher_applications
      (display_name,username,password_hash,email,phone,assignments_json,photo_url,status)
      VALUES(?,?,?,?,?,?,?,'pending')`).bind(displayName, username, hash, email || null, phone || null, JSON.stringify(assignments), photoUrl || null).run();
    return reply(request, env, { success:true, id:saved.meta?.last_row_id, status:'pending', message:'تم استلام طلبك. سيتم تفعيل الحساب بعد مراجعة الإدارة.' }, 201);
  }

  // Public image delivery for academy media stored in the private GitHub storage repo.
  if (method === "GET" && path.startsWith("/api/media/")) {
    try {
      const fileKey = decodeURIComponent(path.slice("/api/media/".length));
      if (!fileKey.startsWith("media/") || fileKey.includes("..") || fileKey.includes("\\")) {
        return reply(request, env, { success: false, error: "Invalid media path." }, 400);
      }
      if (!env.GITHUB_STORAGE_TOKEN) {
        return reply(request, env, { success: false, error: "Storage is not configured." }, 503);
      }
      const ext = fileKey.toLowerCase().split(".").pop();
      // This route answers anyone, with no login, so it may only serve what is public by
      // design: images (logos, photos, artwork) and the media an advertisement or a
      // published post itself points at. Course files are never here: a note goes through
      // the authenticated material route, a lesson video through the signed playback link,
      // so a guessed or forwarded /api/media address cannot hand out paid material.
      const type = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : "";
      const publicPostType = type ? "" : await publicPostMediaType(env, fileKey);
      const servedType = type || publicPostType;
      if (!servedType) return reply(request, env, { success: false, error: "هذا الملف مش متاح من الرابط ده." }, 403);
      // GitHub's JSON Contents response omits base64 content for files over 1 MB.
      // Request the raw representation and stream it through the Worker instead.
      const stored = await fetch(githubContentsUrl(fileKey), { headers: githubHeaders(env, "application/vnd.github.raw") });
      if (!stored.ok) return reply(request, env, { success: false, error: "Media not found." }, 404);
      return new Response(stored.body, { status: 200, headers: {
        ...corsHeaders(request, env), "Content-Type": servedType,
        "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
        "X-Content-Type-Options": "nosniff"
      }});
    } catch (error) {
      console.error("MEDIA_DELIVERY_ERROR:", error?.message || error);
      return reply(request, env, { success: false, error: "Unable to load media." }, 500);
    }
  }

  // إعدادات الصفحة الرئيسية المنشورة للزوار
  if (method === "GET" && path === "/api/homepage") {
    try {
      await ensureHomepageSettingsTable(env);

      const row = await env.DB.prepare(`
        SELECT published_json
        FROM homepage_settings
        WHERE id = 1
      `).first();

      return reply(request, env, {
        success: true,
        settings: sanitizeHomepageSettings(parseHomepageJson(row?.published_json))
      });
    } catch (error) {
      return reply(request, env, {
        success: false,
        error: "تعذر تحميل إعدادات الصفحة الرئيسية."
      }, 500);
    }
  }

  // إنشاء حساب الإدارة لأول مرة
  if (method === "POST" && path === "/api/admin/setup") {
    if (!(await consumeApiRateLimit(env, request, "admin-setup", "initial-setup", 5, 900))) {
      return reply(request, env, { success: false, error: "محاولات كثيرة لإعداد الإدارة. حاول بعد 15 دقيقة." }, 429);
    }
    const setupKey = String(env.ADMIN_SETUP_KEY || "").trim();
    if (!setupKey) {
      return reply(
        request,
        env,
        {
          success: false,
          error: "Admin setup is not configured.",
        },
        503
      );
    }

    const body = await readBody(request);

    if (!safeEqual(clean(body?.setupKey, 300), setupKey)) {
      return reply(
        request,
        env,
        {
          success: false,
          error: "Invalid setup key.",
        },
        403
      );
    }

    const username = clean(body?.username, 60);
    const password = typeof body?.password === "string" ? body.password : "";

    if (
      !/^[A-Za-z0-9_.-]{3,60}$/.test(username) ||
      password.length < 12 ||
      password.length > 200
    ) {
      return reply(
        request,
        env,
        {
          success: false,
          error:
            "Username must be 3-60 characters; password must be at least 12 characters.",
        },
        400
      );
    }

    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM admin_users"
    ).first();

    if ((count?.n || 0) > 0) {
      return reply(
        request,
        env,
        {
          success: false,
          error: "An admin already exists. Setup is closed.",
        },
        409
      );
    }


    const hash = await passwordHash(password);

    try {
      const result = await env.DB.prepare(
        `INSERT INTO admin_users (username, password_hash)
         SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM admin_users)`
      )
        .bind(username, hash)
        .run();

      if (!(result.meta?.changes || 0)) {
        return reply(
          request,
          env,
          {
            success: false,
            error: "An admin already exists. Setup is closed.",
          },
          409
        );
      }

      return reply(
        request,
        env,
        {
          success: true,
          message: "Admin account created. You can now sign in.",
        },
        201
      );
    } catch {
      return reply(
        request,
        env,
        {
          success: false,
          error: "Could not create admin account.",
        },
        500
      );
    }
  }

  // تسجيل دخول الإدارة
  if (method === "POST" && path === "/api/admin/login") {
    await purgeExpiredSessions(env);

    const body = await readBody(request);
    const username = clean(body?.username, 60);
    const password = typeof body?.password === "string" ? body.password : "";

    if (!username || !password) {
      return reply(
        request,
        env,
        {
          success: false,
          error: "Username and password are required.",
        },
        400
      );
    }

    const adminIpAllowed = await consumeApiRateLimit(env, request, "admin-login-ip", "*", 60, 900);
    const adminUserAllowed = await consumeApiRateLimit(env, request, "admin-login-user", username, 8, 900);
    if (!adminIpAllowed || !adminUserAllowed) {
      return reply(request, env, {
        success: false,
        error: "محاولات تسجيل الدخول كثيرة. انتظر 15 دقيقة ثم حاول مرة أخرى.",
      }, 429);
    }

    const hasAdminActiveColumn = await hasDatabaseColumn(env, "admin_users", "is_active");
    const hasAdminArchiveColumn = await hasDatabaseColumn(env, "admin_users", "archived_at");
    const admin = await env.DB.prepare(
      `SELECT id, username, password_hash${hasAdminActiveColumn ? ", is_active" : ""}${hasAdminArchiveColumn ? ", archived_at" : ""} FROM admin_users WHERE username = ?`
    )
      .bind(username)
      .first();

    if (!admin || !(await verifyPassword(password, admin.password_hash))) {
      return reply(
        request,
        env,
        {
          success: false,
          error: "Invalid username or password.",
        },
        401
      );
    }

    if (admin.archived_at) {
      return reply(request, env, {
        success: false,
        code: "ACCOUNT_ARCHIVED",
        error: "هذا الحساب مؤرشف. تواصل مع المدير الأعلى لاستعادته.",
      }, 403);
    }

    if (hasAdminActiveColumn && Number(admin.is_active) === 0) {
      return reply(request, env, {
        success: false,
        error: "هذا الحساب الإداري موقوف. تواصل مع المدير الأعلى.",
      }, 403);
    }

    if (await hasDatabaseColumn(env, "admin_users", "last_login_at")) {
      await env.DB.prepare("UPDATE admin_users SET last_login_at = datetime('now') WHERE id = ?")
        .bind(admin.id).run();
    }

    const token = randomToken();
    const tokenHash = await sha256(token);

    const adminRole = (await env.DB.prepare("SELECT role FROM admin_users WHERE id=?").bind(admin.id).first())?.role || "super_admin";
    let teacherDeviceHash = null;
    if (adminRole === "teacher") {
      const deviceToken = typeof body?.deviceToken === "string" ? body.deviceToken.trim() : "";
      const deviceName = clean(body?.deviceName, 100) || "جهاز المدرس";
      if (deviceToken.length < 32 || deviceToken.length > 200) return reply(request, env, {success:false,error:"تعذر التعرف على الجهاز. حدّث الصفحة وحاول مرة أخرى."},400);
      teacherDeviceHash = await sha256(deviceToken);
      const deviceState = await requestAccountDevice(env, "teacher", admin.id, teacherDeviceHash, deviceName, ctx);
      if (deviceState !== "approved") return reply(request, env, {success:false,code:"DEVICE_APPROVAL_REQUIRED",error:"تم إيقاف الجلسات مؤقتًا لحين مراجعة طلب اعتماد الجهاز الجديد."},403);
    }
    await ensureAccountDevices(env);
    await env.DB.prepare(
      `INSERT INTO admin_sessions (token_hash, expires_at, admin_id, device_token_hash)
       VALUES (?, datetime('now', ?), ?, ?)`
    ).bind(tokenHash, `+${SESSION_DAYS} days`, admin.id, teacherDeviceHash).run();

    return reply(request, env, {
      success: true,
      token,
      expiresInDays: SESSION_DAYS,
      admin: {
        id: admin.id,
        username: admin.username,
      },
    });
  }

  // طلب استعادة كلمة المرور: الشخص يختار كلمة مرور جديدة، والإدارة توافق فقط
  if (method === "POST" && path === "/api/password-reset/request") {
    await ensurePasswordResetRequestsTable(env);

    const reference = newPasswordResetReference();
    // Same answer and same reference shape whether or not the phone is registered.
    const quietReply = () => reply(request, env, {
      success: true,
      message: "تم إرسال طلبك للإدارة للمراجعة. احتفظ برقم الطلب.",
      reference,
    });

    const body = await readBody(request);
    const role = ["student", "parent", "teacher"].includes(String(body?.role || ""))
      ? String(body.role)
      : "student";
    const phoneDigits = digitsOnly(body?.phone);
    const newPassword = String(body?.password || "");

    if (phoneDigits.length < 8 || phoneDigits.length > 20) {
      return reply(request, env, { success: false, error: "تأكد من كتابة رقم الهاتف بشكل صحيح." }, 400);
    }
    if (newPassword.length < 8 || newPassword.length > 100) {
      return reply(request, env, { success: false, error: "كلمة المرور الجديدة يجب أن تكون من 8 إلى 100 حرف." }, 400);
    }

    const ipAllowed = await consumeApiRateLimit(env, request, "password-reset-ip", "*", 10, 3600);
    const phoneAllowed = await consumeApiRateLimit(env, request, "password-reset-phone", phoneDigits.slice(-9), 5, 3600);
    if (!ipAllowed || !phoneAllowed) return quietReply();

    const phoneTail = `%${phoneDigits.slice(-9)}`;
    const digitsOf = (col) => `REPLACE(REPLACE(REPLACE(REPLACE(${col},' ',''),'-',''),'(',''),')','')`;

    let account = null;
    if (role === "parent") {
      account = await env.DB.prepare(`
        SELECT id AS account_id, username AS username, name AS account_name
        FROM parents
        WHERE ${digitsOf("phone")} LIKE ?
        ORDER BY id DESC
        LIMIT 1
      `).bind(phoneTail).first();
    } else if (role === "teacher") {
      account = await env.DB.prepare(`
        SELECT u.id AS account_id, u.username AS username, t.display_name AS account_name
        FROM teacher_applications t
        JOIN admin_users u ON LOWER(u.username) = LOWER(t.username) AND u.role = 'teacher'
        WHERE t.status = 'approved'
          AND ${digitsOf("t.phone")} LIKE ?
        ORDER BY t.id DESC
        LIMIT 1
      `).bind(phoneTail).first();
    } else {
      account = await env.DB.prepare(`
        SELECT a.student_id AS account_id, a.username AS username, s.name AS account_name
        FROM student_accounts a
        JOIN students s ON s.id = a.student_id
        WHERE ${digitsOf("s.phone")} LIKE ?
        ORDER BY a.student_id DESC
        LIMIT 1
      `).bind(phoneTail).first();
    }

    if (!account || !account.account_id) return quietReply();

    // An unapproved or old request must never grant access: drop stale pending rows first.
    await env.DB.prepare(`
      DELETE FROM password_reset_requests
      WHERE status = 'pending' AND role = ? AND account_id = ?
        AND created_at < datetime('now', '-7 days')
    `).bind(role, account.account_id).run();

    const newHash = await passwordHash(newPassword);
    const openRequest = await env.DB.prepare(`
      SELECT id FROM password_reset_requests
      WHERE status = 'pending' AND role = ? AND account_id = ?
      ORDER BY id DESC
      LIMIT 1
    `).bind(role, account.account_id).first();

    if (openRequest) {
      // One open request per account: the newest attempt replaces the older one.
      await env.DB.prepare(`
        UPDATE password_reset_requests
        SET reference = ?, new_password_hash = ?, phone = ?, username = ?, account_name = ?
        WHERE id = ? AND status = 'pending'
      `).bind(
        reference,
        newHash,
        phoneDigits,
        account.username || "",
        account.account_name || "",
        openRequest.id
      ).run();
    } else {
      await env.DB.prepare(`
        INSERT INTO password_reset_requests
          (student_id, username, phone, status, role, reference, account_id, account_name, new_password_hash)
        VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?)
      `).bind(
        role === "student" ? account.account_id : 0,
        account.username || "",
        phoneDigits,
        role,
        reference,
        account.account_id,
        account.account_name || "",
        newHash
      ).run();
    }

    await logAudit(env, {
      actor_type: "public",
      actor_id: null,
      actor_label: `password-reset:${role}`,
      action: "password_reset_requested",
      entity_type: "password_reset_request",
      entity_id: reference,
      details_json: JSON.stringify({ role, phone_last4: phoneDigits.slice(-4) }),
      ip: request.headers.get("cf-connecting-ip") || null,
      user_agent: request.headers.get("user-agent") || null,
    });

    return quietReply();
  }

  // تسجيل خروج الإدارة
  if (method === "POST" && path === "/api/admin/logout") {
    const session = await adminSession(request, env);

    if (session) {
      await env.DB.prepare(
        "DELETE FROM admin_sessions WHERE token_hash = ?"
      )
        .bind(session.tokenHash)
        .run();
    }

    return reply(request, env, { success: true });
  }

  // جميع مسارات الإدارة محمية (platform routes have their own auth/roles)
  if (
    (path.startsWith("/api/admin/") && !path.startsWith("/api/admin/platform/")) ||
    (path === "/api/subjects" && ["POST", "PUT", "DELETE"].includes(method))
  ) {
    const legacyPermission =
      path === "/api/admin/me" ? "dashboard" :
      path === "/api/admin/students" && method === "GET" ? "students.view" :
      path.startsWith("/api/admin/students") || path.startsWith("/api/admin/password-reset-requests") ? "students" :
      path.startsWith("/api/admin/orders") ? "orders" :
      path.startsWith("/api/admin/device-requests") ? "devices" :
      path.startsWith("/api/admin/subjects") || path.startsWith("/api/admin/materials") || path === "/api/subjects" ? "content" :
      path.startsWith("/api/admin/homepage") ? "page_builder" :
      path.startsWith("/api/admin/upload") ? null : "settings";
    const auth = await requireAdminRole(request, env, legacyPermission);
    if (auth.error) return auth.error;
    const session = auth.session;
    if (path.startsWith("/api/admin/upload") &&
        !hasPerm(auth.admin.role, "media") &&
        !hasPerm(auth.admin.role, "content")) {
      return reply(request, env, { success: false, error: "Forbidden" }, 403);
    }
    
    // إدارة إعدادات الصفحة الرئيسية
    if (
      path === "/api/admin/homepage" &&
      method === "GET"
    ) {
      await ensureHomepageSettingsTable(env);

      const row = await env.DB.prepare(`
        SELECT draft_json, published_json, status, updated_at
        FROM homepage_settings
        WHERE id = 1
      `).first();

      return reply(request, env, {
        success: true,
        draft: sanitizeHomepageSettings(parseHomepageJson(row?.draft_json)),
        published: sanitizeHomepageSettings(parseHomepageJson(row?.published_json)),
        status: row?.status || "published",
        updated_at: row?.updated_at || null
      });
    }

    // حفظ مسودة الصفحة الرئيسية
    if (
      path === "/api/admin/homepage" &&
      method === "PUT"
    ) {
      await ensureHomepageSettingsTable(env);

      const body = await readBody(request);
      const settings = sanitizeHomepageSettings(body?.settings);

      if (
        !settings ||
        typeof settings !== "object" ||
        Array.isArray(settings)
      ) {
        return reply(request, env, {
          success: false,
          error: "إعدادات الصفحة غير صحيحة."
        }, 400);
      }

      const json = JSON.stringify(settings);

      if (json.length > 50000) {
        return reply(request, env, {
          success: false,
          error: "حجم إعدادات الصفحة كبير جدًا."
        }, 413);
      }

      await env.DB.prepare(`
        UPDATE homepage_settings
        SET draft_json = ?,
            status = 'draft',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = 1
      `).bind(json).run();

      return reply(request, env, {
        success: true,
        message: "تم حفظ المسودة."
      });
    }

    // نشر المسودة للزوار
    if (
      path === "/api/admin/homepage/publish" &&
      method === "POST"
    ) {
      await ensureHomepageSettingsTable(env);

      await env.DB.prepare(`
        UPDATE homepage_settings
        SET published_json = draft_json,
            status = 'published',
            updated_at = CURRENT_TIMESTAMP
        WHERE id = 1
      `).run();

      return reply(request, env, {
        success: true,
        message: "تم نشر الصفحة الرئيسية."
      });
    }

    // عرض طلبات استعادة كلمات المرور
if (method === "GET" && path === "/api/admin/password-reset-requests") {
  await ensurePasswordResetRequestsTable(env);

  const result = await env.DB.prepare(`
    SELECT
      r.id,
      r.reference,
      r.role,
      r.account_name,
      r.username,
      r.phone,
      r.created_at,
      s.grade
    FROM password_reset_requests r
    LEFT JOIN students s ON s.id = r.student_id
    WHERE r.status = 'pending'
    ORDER BY r.id DESC
  `).all();

  return reply(request, env, {
    success: true,
    requests: result.results || [],
  });
}

// موافقة الإدارة على الطلب: تفعيل كلمة المرور التي اختارها صاحب الحساب
const approvePasswordMatch = path.match(
  /^\/api\/admin\/password-reset-requests\/(\d+)\/approve$/
);

if (method === "POST" && approvePasswordMatch) {
  await ensurePasswordResetRequestsTable(env);

  const requestId = Number(approvePasswordMatch[1]);
  const row = await env.DB.prepare(`
    SELECT id, reference, role, account_id, new_password_hash, created_at
    FROM password_reset_requests
    WHERE id = ? AND status = 'pending'
    LIMIT 1
  `).bind(requestId).first();

  if (!row || !row.new_password_hash) {
    return reply(request, env, {
      success: false,
      error: "الطلب غير موجود أو تمت مراجعته بالفعل.",
    }, 404);
  }

  const ageRow = await env.DB.prepare(`
    SELECT (julianday('now') - julianday(?)) * 24 AS hours
  `).bind(row.created_at || "").first();
  if (Number(ageRow?.hours || 0) > 24 * 7) {
    return reply(request, env, {
      success: false,
      error: "الطلب قديم ولا يمكن اعتماده. اطلب من صاحب الحساب إرسال طلب جديد.",
    }, 410);
  }

  const statements = [];
  if (row.role === "parent") {
    statements.push(env.DB.prepare(
      "UPDATE parents SET password_hash = ?, updated_at = datetime('now') WHERE id = ?"
    ).bind(row.new_password_hash, row.account_id));
    statements.push(env.DB.prepare(
      "DELETE FROM parent_sessions WHERE parent_id = ?"
    ).bind(row.account_id));
  } else if (row.role === "teacher") {
    statements.push(env.DB.prepare(
      "UPDATE admin_users SET password_hash = ? WHERE id = ? AND role = 'teacher'"
    ).bind(row.new_password_hash, row.account_id));
    statements.push(env.DB.prepare(
      "DELETE FROM admin_sessions WHERE admin_id = ?"
    ).bind(row.account_id));
  } else {
    statements.push(env.DB.prepare(
      "UPDATE student_accounts SET password_hash = ? WHERE student_id = ?"
    ).bind(row.new_password_hash, row.account_id));
    statements.push(env.DB.prepare(
      "DELETE FROM student_sessions WHERE student_id = ?"
    ).bind(row.account_id));
  }
  statements.push(env.DB.prepare(`
    UPDATE password_reset_requests
    SET status = 'approved',
        new_password_hash = NULL,
        reviewed_at = CURRENT_TIMESTAMP,
        reviewed_by = ?
    WHERE id = ? AND status = 'pending'
  `).bind(session.admin_id, requestId));

  const approveResults = await env.DB.batch(statements);
  const closed = approveResults[approveResults.length - 1]?.meta?.changes || 0;
  if (!closed) {
    return reply(request, env, {
      success: false,
      error: "تمت مراجعة الطلب بالفعل. حدّث القائمة وحاول مرة أخرى.",
    }, 409);
  }

  await logAudit(env, {
    actor_type: "admin",
    actor_id: session.admin_id,
    actor_label: null,
    action: "password_reset_approved",
    entity_type: "password_reset_request",
    entity_id: row.reference || String(requestId),
    details_json: JSON.stringify({ role: row.role, account_id: row.account_id }),
    ip: request.headers.get("cf-connecting-ip") || null,
    user_agent: request.headers.get("user-agent") || null,
  });

  return reply(request, env, {
    success: true,
    message: "تم تفعيل كلمة المرور الجديدة وإنهاء الجلسات القديمة.",
  });
}

// تعيين كلمة مرور جديدة للطالب
const resetPasswordMatch = path.match(
  /^\/api\/admin\/password-reset-requests\/(\d+)\/reset$/
);

if (method === "POST" && resetPasswordMatch) {
  await ensurePasswordResetRequestsTable(env);

  const requestId = Number(resetPasswordMatch[1]);
  const body = await readBody(request);
  const newPassword = String(body?.password || "");

  if (newPassword.length < 8 || newPassword.length > 100) {
    return reply(request, env, {
      success: false,
      error: "كلمة المرور يجب أن تكون من 8 إلى 100 حرف.",
    }, 400);
  }

  const resetRequest = await env.DB.prepare(`
    SELECT id, student_id
    FROM password_reset_requests
    WHERE id = ? AND status = 'pending'
    LIMIT 1
  `).bind(requestId).first();

  if (!resetRequest) {
    return reply(request, env, {
      success: false,
      error: "الطلب غير موجود أو تمت مراجعته بالفعل.",
    }, 404);
  }

  const newHash = await passwordHash(newPassword);

  // Change the password, revoke old sessions, and close the request atomically.
  const resetResults = await env.DB.batch([
    env.DB.prepare(`
      UPDATE student_accounts
      SET password_hash = ?
      WHERE student_id = ?
    `).bind(newHash, resetRequest.student_id),
    env.DB.prepare(`
      DELETE FROM student_sessions
      WHERE student_id = ?
    `).bind(resetRequest.student_id),
    env.DB.prepare(`
      UPDATE password_reset_requests
      SET status = 'completed',
          reviewed_at = CURRENT_TIMESTAMP,
          reviewed_by = ?
      WHERE id = ? AND status = 'pending'
    `).bind(session.admin_id, requestId)
  ]);
  if (!(resetResults[2]?.meta?.changes || 0)) {
    return reply(request, env, {
      success: false,
      error: "تمت مراجعة الطلب بالفعل. حدّث القائمة وحاول مرة أخرى.",
    }, 409);
  }

  return reply(request, env, {
    success: true,
    message: "تم تغيير كلمة مرور الطالب وإنهاء جلساته القديمة.",
  });
}

// رفض طلب استعادة كلمة المرور
const rejectPasswordMatch = path.match(
  /^\/api\/admin\/password-reset-requests\/(\d+)\/reject$/
);

if (method === "POST" && rejectPasswordMatch) {
  await ensurePasswordResetRequestsTable(env);

  const requestId = Number(rejectPasswordMatch[1]);

  const result = await env.DB.prepare(`
    UPDATE password_reset_requests
    SET status = 'rejected',
        reviewed_at = CURRENT_TIMESTAMP,
        reviewed_by = ?
    WHERE id = ? AND status = 'pending'
  `).bind(session.admin_id, requestId).run();

  if (!result.meta || result.meta.changes === 0) {
    return reply(request, env, {
      success: false,
      error: "الطلب غير موجود أو تمت مراجعته بالفعل.",
    }, 404);
  }

  return reply(request, env, {
    success: true,
    message: "تم رفض طلب استعادة كلمة المرور.",
  });
}

        // عرض طلبات اعتماد الأجهزة المعلقة
    if (method === "GET" && path === "/api/admin/device-requests") {
      const rows = await env.DB.prepare(`
        SELECT d.id, d.account_type, d.account_id, d.device_name, d.status, d.created_at,
          CASE WHEN d.account_type='student' THEN s.name WHEN d.account_type='parent' THEN p.name ELSE COALESCE(t.display_name,t.username) END AS account_name,
          CASE WHEN d.account_type='student' THEN sa.username WHEN d.account_type='parent' THEN p.username ELSE t.username END AS username,
          d.previous_device_id
        FROM account_devices d
        LEFT JOIN students s ON d.account_type='student' AND s.id=d.account_id
        LEFT JOIN student_accounts sa ON d.account_type='student' AND sa.student_id=d.account_id
        LEFT JOIN parents p ON d.account_type='parent' AND p.id=d.account_id
        LEFT JOIN admin_users t ON d.account_type='teacher' AND t.id=d.account_id
        WHERE d.status = 'pending'
        ORDER BY d.created_at DESC, d.id DESC
        LIMIT 500
      `).all();

      return reply(request, env, {success:true,requests:rows.results||[]});
    }

    const deviceDecision = path.match(
      /^\/api\/admin\/device-requests\/(\d+)\/(approve|reject)$/
    );

    if (method === "POST" && deviceDecision) {
      const deviceId = Number(deviceDecision[1]);
      const decision = deviceDecision[2];

      const device = await env.DB.prepare(
        "SELECT id, account_type, account_id, device_token_hash, previous_device_id, device_name FROM account_devices WHERE id=? AND status='pending'"
      ).bind(deviceId).first();
      if (!device) return reply(request, env, {success:false,error:"طلب الجهاز غير موجود أو تمت مراجعته."},404);
      if (decision === "approve") {
        const decisions = [
          env.DB.prepare("UPDATE account_devices SET status='approved', reviewed_at=CURRENT_TIMESTAMP, reviewed_by=? WHERE id=? AND status='pending'").bind(session.admin_id,deviceId),
          env.DB.prepare("UPDATE account_devices SET status='revoked', reviewed_at=CURRENT_TIMESTAMP, reviewed_by=? WHERE id=? AND status='suspended'").bind(session.admin_id,device.previous_device_id || -1)
        ];
        // Revoke every session tied to the previous device (including legacy sessions
        // without a device fingerprint). Keep only sessions created by the newly approved device.
        if (device.account_type === "student") decisions.push(env.DB.prepare(
          "DELETE FROM student_sessions WHERE student_id=? AND (device_token_hash IS NULL OR device_token_hash<>?)"
        ).bind(device.account_id,device.device_token_hash));
        if (device.account_type === "teacher") decisions.push(env.DB.prepare(
          "DELETE FROM admin_sessions WHERE admin_id=? AND (device_token_hash IS NULL OR device_token_hash<>?)"
        ).bind(device.account_id,device.device_token_hash));
        if (device.account_type === "parent") decisions.push(env.DB.prepare(
          "DELETE FROM parent_sessions WHERE parent_id=? AND (device_token_hash IS NULL OR device_token_hash<>?)"
        ).bind(device.account_id,device.device_token_hash));
        await env.DB.batch(decisions);
        try{
          const info=await deviceAccountInfo(env,device.account_type,device.account_id);
          await notifyUsers(env,info.recipients,{
            title:'تم اعتماد جهازك',
            body:`تم اعتماد جهاز «${clean(device.device_name,60)||'الجديد'}» وتقدر تدخل من عليه دلوقتي.`,
            type:'account',
            link:'dashboard',
            important:1,
            dedupe:`device:${deviceId}:approved`
          },ctx);
          await notifyAdmins(env,{
            title:'تم اعتماد طلب جهاز',
            body:`اعتمدت طلب جهاز ${info.label}${info.name?` «${info.name}»`:''}.`,
            type:'account',
            link:'devices',
            dedupe:`device:${deviceId}:approved:admin`
          },'devices',ctx,session.admin_id);
        }catch(error){ console.error('NOTIFY_DEVICE_APPROVED_FAILED',error?.message||error); }
        return reply(request, env, {success:true,message:"تم اعتماد الجهاز الجديد وإلغاء اعتماد الجهاز السابق."});
      }
      await env.DB.batch([
        env.DB.prepare("UPDATE account_devices SET status='rejected', reviewed_at=CURRENT_TIMESTAMP, reviewed_by=? WHERE id=? AND status='pending'").bind(session.admin_id,deviceId),
        env.DB.prepare("UPDATE account_devices SET status='approved', reviewed_at=NULL, reviewed_by=NULL WHERE id=? AND status='suspended'").bind(device.previous_device_id || -1)
      ]);
      try{
        const info=await deviceAccountInfo(env,device.account_type,device.account_id);
        await notifyUsers(env,info.recipients,{
          title:'تم رفض الجهاز الجديد',
          body:`جهاز «${clean(device.device_name,60)||'الجديد'}» لم يُعتمد، ورجّعنا تفعيل جهازك السابق.`,
          type:'account',
          link:'dashboard',
          dedupe:`device:${deviceId}:rejected`
        },ctx);
        await notifyAdmins(env,{
          title:'تم رفض طلب جهاز',
          body:`رفضت طلب جهاز ${info.label}${info.name?` «${info.name}»`:''}.`,
          type:'account',
          link:'devices',
          dedupe:`device:${deviceId}:rejected:admin`
        },'devices',ctx,session.admin_id);
      }catch(error){ console.error('NOTIFY_DEVICE_REJECTED_FAILED',error?.message||error); }
      return reply(request, env, {success:true,message:"تم رفض الجهاز الجديد وإعادة تفعيل الجهاز السابق."});
    }

    if (method === "GET" && path === "/api/admin/me") {
      return reply(request, env, {
        success: true,
        admin: {
          id: session.admin_id,
          username: session.username,
        },
      });
    }

    // الطلبات
    if (method === "GET" && path === "/api/admin/orders") {
      await ensureColumn(env, "orders", "payment_method", "TEXT NOT NULL DEFAULT 'cash'");
      await ensureColumn(env, "orders", "payment_reference", "TEXT");
    await ensureColumn(env, "orders", "payment_proof", "TEXT");
      const rows = await env.DB.prepare(`
        SELECT o.id, o.status, o.created_at, o.payment_method, o.payment_reference, o.payment_proof,
               s.name AS student_name, s.phone,
               m.title AS material_title, m.price
        FROM orders o
        JOIN students s ON s.id = o.student_id
        JOIN materials m ON m.id = o.material_id
        WHERE o.status = 'pending'
        ORDER BY o.id DESC
        LIMIT 500
      `).all();

      return reply(request, env, {
        success: true,
        orders: rows.results || [],
      });
    }

    // تحديث حالة الطلب
    const orderStatus = path.match(/^\/api\/admin\/orders\/(\d+)$/);

    if (method === "PATCH" && orderStatus) {
      const body = await readBody(request);
      const status = clean(body?.status, 30);

      if (!["pending", "approved", "rejected", "completed"].includes(status)) {
        return reply(
          request,
          env,
          {
            success: false,
            error: "Invalid order status.",
          },
          400
        );
      }

      const orderId = Number(orderStatus[1]);
      if (status === "approved" || status === "completed") {
        await ensureColumn(env, "materials", "teacher_admin_id", "INTEGER");
        await ensureTeacherDirectoryProfiles(env);
        await ensureColumn(env, "academy_teacher_profiles", "teacher_admin_id", "INTEGER");
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS student_teacher_requests (id INTEGER PRIMARY KEY AUTOINCREMENT,student_id INTEGER NOT NULL,teacher_profile_id INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',requested_at TEXT NOT NULL DEFAULT (datetime('now')),reviewed_by INTEGER,reviewed_at TEXT,review_note TEXT,UNIQUE(student_id,teacher_profile_id))").run();
        const pendingOrder = await env.DB.prepare("SELECT o.student_id,m.teacher_admin_id FROM orders o JOIN materials m ON m.id=o.material_id WHERE o.id=? AND o.status='pending'").bind(orderId).first();
        if (!pendingOrder) return reply(request,env,{success:false,error:"Order not found."},404);
        if (pendingOrder.teacher_admin_id !== null && pendingOrder.teacher_admin_id !== undefined) {
          const approvedLink = await env.DB.prepare(`SELECT 1 FROM academy_teacher_profiles tp JOIN student_teacher_requests tr ON tr.teacher_profile_id=tp.id
            WHERE tp.teacher_admin_id=? AND tp.is_active=1 AND tr.student_id=? AND tr.status='approved' LIMIT 1`).bind(pendingOrder.teacher_admin_id,pendingOrder.student_id).first();
          if (!approvedLink) return reply(request,env,{success:false,error:"لا يمكن اعتماد الشراء قبل وجود ارتباط معتمد بين الطالب والمدرس."},409);
        }
      }
      let result;
      if (status === "rejected") {
        // Keep the rejection visible to the student, but remove it from the admin pending queue.
        // The order-creation guard excludes rejected rows, so the student may submit again.
        result = await env.DB.prepare(
          "UPDATE orders SET status = 'rejected' WHERE id = ? AND status = 'pending'"
        ).bind(orderId).run();
      } else {
        // Approved orders remain as purchase entitlements so the student keeps access
        // and duplicate-request checks continue to block another purchase.
        result = await env.DB.prepare(
          "UPDATE orders SET status = ? WHERE id = ? AND status = 'pending'"
        ).bind(status, orderId).run();
      }

      if (!(result.meta?.changes || 0)) {
        return reply(
          request,
          env,
          {
            success: false,
            error: "Order not found.",
          },
          404
        );
      }

      if (status === 'approved' || status === 'completed') {
        const approvedOrder = await env.DB.prepare(`SELECT o.student_id, m.title FROM orders o LEFT JOIN materials m ON m.id=o.material_id WHERE o.id=?`).bind(orderId).first();
        if (approvedOrder) {
          await notifyStudentAndParents(env, approvedOrder.student_id, {
            title: 'تم اعتماد عملية الشراء',
            body: approvedOrder.title ? `تم اعتماد طلبك لمحتوى «${clean(approvedOrder.title,120)}». يمكنك فتح المحتوى الآن.` : 'تم اعتماد طلبك. يمكنك فتح المحتوى الآن.',
            type: 'order',
            link: 'library',
            important: 1,
            dedupe: `order:${orderId}:approved`
          }, ctx);
        }
      }
      if (status === 'rejected') {
        const rejectedOrder = await env.DB.prepare(`SELECT o.student_id, m.title FROM orders o LEFT JOIN materials m ON m.id=o.material_id WHERE o.id=?`).bind(orderId).first();
        if (rejectedOrder) {
          await notifyStudentAndParents(env, rejectedOrder.student_id, {
            title: 'طلب الشراء لم يُعتمد',
            body: rejectedOrder.title ? `لم يتم اعتماد طلبك لمحتوى «${clean(rejectedOrder.title,120)}». راجع الإدارة أو أعد المحاولة ببيانات دفع صحيحة.` : 'لم يتم اعتماد طلب الشراء. راجع الإدارة أو أعد المحاولة.',
            type: 'order',
            link: 'orders',
            important: 1,
            dedupe: `order:${orderId}:rejected`
          }, ctx);
        }
      }
      return reply(request, env, {
        success: true,
        changed: result.meta?.changes || 0,
        action: status === "rejected" ? "deleted" : "approved",
      });
    }

    const studentApprovalMatch = path.match(/^\/api\/admin\/students\/(\d+)\/approval$/);
    if (method === "POST" && studentApprovalMatch) {
      const approvalActor = await env.DB.prepare("SELECT display_name, username, role FROM admin_users WHERE id=?").bind(session.admin_id).first();
      if (!hasPerm(approvalActor?.role || 'invalid', 'students')) return reply(request, env, { success: false, error: 'Forbidden' }, 403);
      await ensureColumn(env, "students", "approval_status", "TEXT NOT NULL DEFAULT 'approved'");
      const id=Number(studentApprovalMatch[1]); const b=await readBody(request); const decision=clean(b?.decision,20);
      if (!["approved","rejected"].includes(decision)) return reply(request,env,{success:false,error:"قرار غير صالح"},400);
      const before=await env.DB.prepare("SELECT name, phone, grade, COALESCE(approval_status,'approved') AS approval_status FROM students WHERE id=?").bind(id).first();
      if (!before) return reply(request,env,{success:false,error:"الطالب غير موجود"},404);
      const result=await env.DB.prepare("UPDATE students SET approval_status=? WHERE id=?").bind(decision,id).run();
      if (!result.meta?.changes) return reply(request,env,{success:false,error:"الطالب غير موجود"},404);
      if (decision==="rejected") await env.DB.prepare("DELETE FROM student_sessions WHERE student_id=?").bind(id).run();
      await logAudit(env, { actor_type:'admin', actor_id:session.admin_id, actor_label:approvalActor.display_name||approvalActor.username, action: decision==='approved' ? 'student.account.approved' : 'student.account.rejected', entity_type:'student', entity_id:id, details_json:{ name:before.name, phone:before.phone, grade:before.grade, previous:before.approval_status, decision } });
      try{
        const studentName=clean(before.name,80)||'الطالب';
        const studentGrade=clean(before.grade,40);
        if(decision==='approved'){
          await notifyStudentAndParents(env, id, {
            title:'تم تفعيل حسابك',
            body:`تمت الموافقة على تسجيلك${studentGrade?` في ${studentGrade}`:''}. تقدر تدخل المنصة وتشوف الدروس دلوقتي.`,
            type:'account',
            link:'dashboard',
            important:1,
            dedupe:`student:${id}:approval:approved`
          },ctx);
        }else{
          await notifyStudentAndParents(env, id, {
            title:'طلب تسجيلك لم يُعتمد',
            body:`طلب تسجيلك${studentGrade?` في ${studentGrade}`:''} لم يُعتمد. كلّم الإدارة لو محتاج تعرف السبب.`,
            type:'account',
            link:'dashboard',
            dedupe:`student:${id}:approval:rejected`
          },ctx);
        }
        await notifyAdmins(env,{
          title: decision==='approved' ? 'تم اعتماد طلب تسجيل' : 'تم رفض طلب تسجيل',
          body: `${decision==='approved'?'اعتمدت':'رفضت'} تسجيل الطالب «${studentName}»${studentGrade?` في ${studentGrade}`:''}.`,
          type:'account',
          link:'pending-accounts',
          dedupe:`student:${id}:approval:${decision}:admin`
        },'students',ctx,session.admin_id);
      }catch(error){ console.error('NOTIFY_STUDENT_APPROVAL_FAILED',error?.message||error); }
      return reply(request,env,{success:true,status:decision});
    }

    // قائمة الطلاب بالتفاصيل الصحيحة
    if (method === "GET" && path === "/api/admin/students") {
      await ensureColumn(env, "students", "approval_status", "TEXT NOT NULL DEFAULT 'approved'");
      await ensureAccountArchiveColumns(env);
      const hasActiveColumn = await hasDatabaseColumn(env, "students", "is_active");
      const activeField = hasActiveColumn ? ", COALESCE(is_active, 1) AS is_active" : "";
      const rows = await env.DB.prepare(`
        SELECT id, name, phone, parent_phone,
               grade, school, governorate, created_at, COALESCE(approval_status, 'approved') AS approval_status,
               archived_at ${activeField}
        FROM students
        ORDER BY (archived_at IS NOT NULL) ASC, id DESC
        LIMIT 500
      `).all();

      return reply(request, env, {
        success: true,
        students: rows.results || [],
      });
    }

    const studentDetailsMatch = path.match(/^\/api\/admin\/students\/(\d+)$/);
    if (method === "GET" && studentDetailsMatch) {
      const studentId = Number(studentDetailsMatch[1]);
      const hasActiveColumn = await hasDatabaseColumn(env, "students", "is_active");
      const activeField = hasActiveColumn ? ", COALESCE(s.is_active, 1) AS is_active" : "";
      const student = await env.DB.prepare(`
        SELECT s.id, s.name, s.phone, s.parent_phone, s.grade,
               s.school, s.governorate, s.created_at ${activeField}
        FROM students s WHERE s.id = ?
      `).bind(studentId).first();
      if (!student) return reply(request, env, { success: false, error: "الطالب غير موجود." }, 404);

      await ensureStudentLearningTables(env);
      const [subjects, orders, devices, progress] = await Promise.all([
        env.DB.prepare(`SELECT sub.id, sub.name, sub.grade FROM student_subjects ss JOIN subjects sub ON sub.id=ss.subject_id WHERE ss.student_id=? ORDER BY sub.name`).bind(studentId).all(),
        env.DB.prepare(`SELECT o.id, o.status, o.created_at, m.title AS material_title, m.price FROM orders o LEFT JOIN materials m ON m.id=o.material_id WHERE o.student_id=? ORDER BY o.id DESC LIMIT 100`).bind(studentId).all(),
        env.DB.prepare(`SELECT id, device_name, status, created_at, reviewed_at FROM account_devices WHERE account_type='student' AND account_id=? ORDER BY id DESC LIMIT 30`).bind(studentId).all(),
        env.DB.prepare(`SELECT p.material_id, p.last_page, p.completed_at, p.updated_at, m.title AS material_title FROM student_material_progress p LEFT JOIN materials m ON m.id=p.material_id WHERE p.student_id=? ORDER BY p.updated_at DESC LIMIT 100`).bind(studentId).all()
      ]);
      return reply(request, env, {
        success: true, student,
        subjects: subjects.results || [],
        orders: orders.results || [],
        devices: devices.results || [],
        progress: progress.results || []
      });
    }

    if (method === "PATCH" && studentDetailsMatch) {
      const body = await readBody(request);
      if (typeof body?.is_active !== "boolean") {
        return reply(request, env, { success: false, error: "حالة حساب الطالب غير صالحة." }, 400);
      }
      if (!(await hasDatabaseColumn(env, "students", "is_active"))) {
        return reply(request, env, { success: false, error: "حقل حالة الحساب غير مهيأ. حدّث إعدادات المنصة أولًا." }, 503);
      }
      const studentId = Number(studentDetailsMatch[1]);
      const statements = [
        env.DB.prepare("UPDATE students SET is_active = ? WHERE id = ?").bind(body.is_active ? 1 : 0, studentId)
      ];
      if (!body.is_active) statements.push(env.DB.prepare("DELETE FROM student_sessions WHERE student_id = ?").bind(studentId));
      const results = await env.DB.batch(statements);
      if (!(results[0]?.meta?.changes || 0)) return reply(request, env, { success: false, error: "الطالب غير موجود." }, 404);
      return reply(request, env, { success: true, is_active: body.is_active });
    }

    // حذف الطالب نهائيًا: متاح بعد الأرشفة فقط، ويمر عبر مسار بيانات المستخدم نفسه
    // حتى يُحذف بالضبط ما ظهر في الشاشة (بما فيه الطلبات والمدفوعات والنتائج).
    if (method === "DELETE" && /^\/api\/admin\/students\/\d+$/.test(path)) {
      const studentId = Number(path.split("/").pop());
      const account = await readAccount(env, "student", studentId);
      if (!account) {
        return reply(request, env, { success: false, error: "الطالب غير موجود." }, 404);
      }
      if (!account.archived_at) {
        return reply(request, env, { success: false, error: "أرشف الحساب أولًا، ثم احذفه نهائيًا." }, 409);
      }
      const tables = await existingTables(env);
      const removal = await accountRemovalList(env, "student", studentId, tables);
      const oldPhoto = tables.has("student_photos")
        ? (await safeRows(env, "SELECT file_key FROM student_photos WHERE student_id=?", studentId))[0]
        : null;
      await deleteAccountRows(env, "student", studentId, tables);
      if (oldPhoto?.file_key) {
        try {
          await deleteStudentPhotoFromGitHub(env, oldPhoto.file_key, studentId);
        } catch (error) {
          console.error("Student photo cleanup failed:", error?.message || error);
        }
      }
      return reply(request, env, { success: true, deleted: studentId, removed: removal });
    }

    // عرض المواد للإدارة بما فيها المؤرشفة
    if (method === "GET" && path === "/api/admin/subjects") {
      await ensureArchivedSubjectsTable(env);

      const rows = await env.DB.prepare(`
        SELECT s.id, s.name, s.grade,
               CASE WHEN a.subject_id IS NULL THEN 0 ELSE 1 END AS is_archived
        FROM subjects s
        LEFT JOIN archived_subjects a ON a.subject_id = s.id
        ORDER BY is_archived ASC, s.grade, s.name
      `).all();

      return reply(request, env, {
        success: true,
        subjects: rows.results || [],
      });
    }

    // أرشفة مادة أو استعادتها
    const subjectArchiveMatch = path.match(
      /^\/api\/admin\/subjects\/(\d+)\/(archive|restore)$/
    );

    if (method === "POST" && subjectArchiveMatch) {
      await ensureArchivedSubjectsTable(env);

      const subjectId = Number(subjectArchiveMatch[1]);
      const action = subjectArchiveMatch[2];

      const subject = await env.DB.prepare(
        "SELECT id FROM subjects WHERE id = ?"
      ).bind(subjectId).first();

      if (!subject) {
        return reply(request, env, {
          success: false,
          error: "المادة غير موجودة.",
        }, 404);
      }

      if (action === "archive") {
        await env.DB.prepare(`
          INSERT OR IGNORE INTO archived_subjects (subject_id)
          VALUES (?)
        `).bind(subjectId).run();
      } else {
        await env.DB.prepare(
          "DELETE FROM archived_subjects WHERE subject_id = ?"
        ).bind(subjectId).run();
      }

      return reply(request, env, {
        success: true,
        message: action === "archive"
          ? "تمت أرشفة المادة بنجاح."
          : "تمت استعادة المادة بنجاح.",
      });
    }

    // إضافة مادة دراسية
    if (

    method === "POST" &&
      (path === "/api/admin/subjects" || path === "/api/subjects")
    ) {
      const body = await readBody(request);
      const name = clean(body?.name, 120);
      const grade = clean(body?.grade, 80);

      if (!name || !grade) {
        return reply(
          request,
          env,
          {
            success: false,
            error: "Subject name and grade are required.",
          },
          400
        );
      }

      const result = await env.DB.prepare(
        "INSERT INTO subjects (name, grade) VALUES (?, ?)"
      )
        .bind(name, grade)
        .run();

      return reply(
        request,
        env,
        {
          success: true,
          id: result.meta.last_row_id,
        },
        201
      );
    }

    // تعديل مادة دراسية
    if (method === "PUT" && path === "/api/subjects") {
      const body = await readBody(request);
      const id = Number(body?.id);
      const name = clean(body?.name, 120);
      const grade = clean(body?.grade, 80);

      if (!Number.isInteger(id) || id < 1 || !name || !grade) {
        return reply(
          request,
          env,
          {
            success: false,
            error: "بيانات المادة غير صحيحة.",
          },
          400
        );
      }

      const result = await env.DB.prepare(
        "UPDATE subjects SET name = ?, grade = ? WHERE id = ?"
      )
        .bind(name, grade, id)
        .run();

      if (!(result.meta?.changes || 0)) {
        return reply(
          request,
          env,
          {
            success: false,
            error: "المادة غير موجودة.",
          },
          404
        );
      }

      return reply(request, env, {
        success: true,
        message: "تم تعديل المادة بنجاح.",
      });
    }

    // حذف مادة دراسية دون حذف سجلات الطلاب أو المحتوى المرتبط بها
    if (method === "DELETE" && path === "/api/subjects") {
      const body = await readBody(request);
      // Accept the ID from the JSON body (normal admin UI) and as a query
      // fallback for clients/proxies that strip DELETE request bodies.
      const url = new URL(request.url);
      const id = Number(body?.id ?? url.searchParams.get("id"));

      if (!Number.isInteger(id) || id < 1) {
        return reply(
          request,
          env,
          {
            success: false,
            error: "رقم المادة غير صحيح.",
          },
          400
        );
      }

      const subject = await env.DB.prepare(
        "SELECT id FROM subjects WHERE id = ?"
      )
        .bind(id)
        .first();

      if (!subject) {
        return reply(
          request,
          env,
          {
            success: false,
            error: "المادة غير موجودة.",
          },
          404
        );
      }

      const [studentLinks, materials] = await Promise.all([
        env.DB.prepare(
          "SELECT COUNT(*) AS n FROM student_subjects WHERE subject_id = ?"
        )
          .bind(id)
          .first(),
        env.DB.prepare(
          "SELECT COUNT(*) AS n FROM materials WHERE subject_id = ?"
        )
          .bind(id)
          .first(),
      ]);

      if ((studentLinks?.n || 0) > 0 || (materials?.n || 0) > 0) {
        await ensureArchivedSubjectsTable(env);
        await env.DB.prepare(
          "INSERT OR IGNORE INTO archived_subjects (subject_id) VALUES (?)"
        ).bind(id).run();
        return reply(request, env, {
          success: true,
          archived: true,
          message: "المادة مرتبطة بطلاب أو دروس؛ تم إخفاؤها بأمان وأرشفتها مع الاحتفاظ بكل السجلات. يمكنك استعادتها لاحقًا.",
        });
      }

      await env.DB.prepare("DELETE FROM subjects WHERE id = ?").bind(id).run();
      return reply(request, env, { success: true, message: "تم حذف المادة بنجاح." });
    }

    // تنزيل ملف المادة على جهاز الإدارة. الملف بيتم من السيرفر للجهاز مباشرة،
    // ومفيش أي إشعار أو أثر بيظهر للمدرس. السجل هنا إداري فقط.
    const adminMaterialDownloadMatch = path.match(/^\/api\/admin\/materials\/(\d+)\/download$/);
    if (method === 'GET' && adminMaterialDownloadMatch) {
      if (!hasPerm(auth.admin.role, 'content')) return reply(request, env, {success:false,error:'Forbidden'}, 403);
      const downloadId = Number(adminMaterialDownloadMatch[1]);
      const material = await env.DB.prepare('SELECT id,title,file_key FROM materials WHERE id=?').bind(downloadId).first();
      if (!material) return reply(request, env, {success:false,error:'المادة غير موجودة.'}, 404);
      if (!material.file_key) return reply(request, env, {success:false,error:'المادة دي من غير ملف مرفوع على المنصة.'}, 409);
      if (!env.GITHUB_STORAGE_TOKEN) return reply(request, env, {success:false,error:'التخزين غير مُهيأ.'}, 503);
      const stored = await fetch(githubContentsUrl(material.file_key), { headers: githubHeaders(env, 'application/vnd.github.raw') });
      if (!stored.ok) return reply(request, env, {success:false,error:'تعذر جلب ملف المادة من التخزين.'}, 502);
      const ext = String(material.file_key).toLowerCase().split('.').pop() || 'bin';
      const mime = ext === 'pdf' ? 'application/pdf'
        : ext === 'mp4' ? 'video/mp4'
        : ext === 'png' ? 'image/png'
        : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg'
        : ext === 'webp' ? 'image/webp'
        : ext === 'docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : ext === 'pptx' ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
        : 'application/octet-stream';
      const safeTitle = String(material.title || ('material-' + downloadId)).replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || ('material-' + downloadId);
      await logAudit(env, { actor_type:'admin', actor_id:auth.admin.id, actor_label:auth.admin.username, action:'material.download', entity_type:'material', entity_id:downloadId, details_json:{title:String(material.title||'')}, ip: request.headers.get('CF-Connecting-IP') || null, user_agent: request.headers.get('user-agent') || null });
      return new Response(stored.body, { status: 200, headers: {
        ...corsHeaders(request, env),
        'Content-Type': mime,
        'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(safeTitle + '.' + ext),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      }});
    }

    // عرض جميع المحتويات للإدارة بما فيها المؤرشفة
    if (method === "GET" && path === "/api/admin/materials") {
      // Older D1 databases may predate file uploads and therefore lack materials.file_key.
      // Add the nullable column before selecting it so the admin content list remains readable.
      const materialsTableReady = await ensureColumn(env, "materials", "file_key", "TEXT");
      if (!materialsTableReady) throw new Error("The materials table is missing from the connected D1 database.");
      await ensureArchivedMaterialsTable(env);

      const rows = await env.DB.prepare(`
        SELECT m.id, m.subject_id, m.title, m.type, m.price, m.is_free,
               m.file_key, sub.name AS subject_name, sub.grade,
               CASE
                 WHEN a.material_id IS NULL THEN 0
                 ELSE 1
               END AS is_archived
        FROM materials m
        LEFT JOIN subjects sub ON sub.id = m.subject_id
        LEFT JOIN archived_materials a ON a.material_id = m.id
        ORDER BY is_archived ASC, m.id DESC
      `).all();

      return reply(request, env, {
        success: true,
        materials: rows.results || [],
      });
    }

    // أرشفة درس أو استعادته
    const materialArchiveMatch = path.match(
      /^\/api\/admin\/materials\/(\d+)\/(archive|restore)$/
    );

    if (method === "POST" && materialArchiveMatch) {
      await ensureArchivedMaterialsTable(env);

      const materialId = Number(materialArchiveMatch[1]);
      const action = materialArchiveMatch[2];

      const material = await env.DB.prepare(
        "SELECT id FROM materials WHERE id = ?"
      ).bind(materialId).first();

      if (!material) {
        return reply(request, env, {
          success: false,
          error: "الدرس غير موجود.",
        }, 404);
      }

      if (action === "archive") {
        await env.DB.prepare(`
          INSERT OR IGNORE INTO archived_materials (material_id)
          VALUES (?)
        `).bind(materialId).run();
      } else {
        await env.DB.prepare(
          "DELETE FROM archived_materials WHERE material_id = ?"
        ).bind(materialId).run();
      }

      return reply(request, env, {
        success: true,
        message: action === "archive"
          ? "تمت أرشفة الدرس بنجاح."
          : "تمت استعادة الدرس بنجاح.",
      });
    }

    // حذف محتوى دراسي
    if (method === "DELETE" && path === "/api/admin/materials") {
      const body = await readBody(request);
      const deleteUrl = new URL(request.url);
      const id = Number(body?.id ?? deleteUrl.searchParams.get("id"));

      if (!Number.isInteger(id) || id < 1) {
        return reply(
          request,
          env,
          {
            success: false,
            error: "Invalid material ID.",
          },
          400
        );
      }

      let existing = null;
      let deletionPlan = new Map();
      let deletionStage = "read-material-record";
      try {
        existing = await env.DB.prepare(
          "SELECT file_key FROM materials WHERE id = ?"
        )
          .bind(id)
          .first();

        if (!existing) {
          return reply(
            request,
            env,
            {
              success: false,
              error: "Material not found.",
            },
            404
          );
        }
      } catch (error) {
        console.error("MATERIAL_DELETE_PREFLIGHT_ERROR:", {
          materialId: id,
          stage: deletionStage,
          message: error?.message || String(error),
        });
        return reply(request, env, {
          success: false,
          error: "تعذر قراءة سجل المحتوى قبل الحذف.",
          code: "MATERIAL_DELETE_PREFLIGHT_FAILED",
          diagnostic_stage: deletionStage,
          diagnostic: String(error?.message || error || "Unknown database error").slice(0, 500),
        }, 409);
      }

      // Permanently remove the material and every dependent row, including
      // records that reference its purchase orders. Delete descendants first.
      deletionStage = "read-table-catalog";
      try {
        deletionStage = "read-table-catalog";
        // Read SQLite's catalog once, then inspect only tables whose CREATE
        // statement declares a foreign key. Scanning table_info + foreign_key_list
        // for every table made a single delete fan out into 100+ D1 metadata calls.
        const catalogResult = await env.DB.prepare(
          "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'"
        ).all();
        const catalogRows = catalogResult.results || [];
        const tableNames = new Set(catalogRows.map((item) => String(item.name || "")));
        const primaryKeys = new Map();
        const edgesByParent = new Map();

        const foreignKeyTables = catalogRows
          .filter((item) =>
            /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(item.name || "")) &&
            /\bREFERENCES\b/i.test(String(item.sql || ""))
          );
        const foreignKeysByTable = new Map();
        const foreignKeyRows = await Promise.all(foreignKeyTables.map(async (item) => ({
          tableName: String(item.name),
          foreignKeys: (await env.DB.prepare(
            `PRAGMA foreign_key_list("${String(item.name)}")`
          ).all()).results || [],
        })));
        const parentsNeedingPrimaryKey = new Set();
        for (const row of foreignKeyRows) {
          foreignKeysByTable.set(row.tableName, row.foreignKeys);
          for (const fk of row.foreignKeys) {
            if (!String(fk.to || "")) {
              const parent = String(fk.table || "");
              if (tableNames.has(parent) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(parent)) {
                parentsNeedingPrimaryKey.add(parent);
              }
            }
          }
        }
        const parentPrimaryKeys = await Promise.all([...parentsNeedingPrimaryKey].map(async (tableName) => {
          const columns = await env.DB.prepare(`PRAGMA table_info("${tableName}")`).all();
          return {
            tableName,
            primaryKey: (columns.results || []).find((column) => Number(column.pk) > 0),
          };
        }));
        for (const row of parentPrimaryKeys) {
          if (row.primaryKey) primaryKeys.set(row.tableName, String(row.primaryKey.name));
        }
        for (const [tableName, foreignKeys] of foreignKeysByTable) {
          for (const fk of foreignKeys) {
            const parent = String(fk.table || "");
            const childColumn = String(fk.from || "");
            const parentColumn = String(fk.to || primaryKeys.get(parent) || "");
            if (!tableNames.has(parent) ||
                !/^[A-Za-z_][A-Za-z0-9_]*$/.test(parent) ||
                !/^[A-Za-z_][A-Za-z0-9_]*$/.test(childColumn) ||
                !/^[A-Za-z_][A-Za-z0-9_]*$/.test(parentColumn)) continue;
            if (!edgesByParent.has(parent)) edgesByParent.set(parent, []);
            edgesByParent.get(parent).push({ child: tableName, childColumn, parentColumn });
          }
        }

        deletionPlan = new Map();
        const addDelete = (tableName, depth, condition) => {
          if (!tableNames.has(tableName) ||
              !/^[A-Za-z_][A-Za-z0-9_]*$/.test(tableName)) return;
          const entry = deletionPlan.get(tableName) || { depth, conditions: [] };
          entry.depth = Math.max(entry.depth, depth);
          if (!entry.conditions.includes(condition)) entry.conditions.push(condition);
          deletionPlan.set(tableName, entry);
        };

        const walkDependents = (parent, parentCondition, depth, visited) => {
          for (const edge of edgesByParent.get(parent) || []) {
            if (visited.has(edge.child)) continue;
            const childCondition = `"${edge.childColumn}" IN (SELECT "${edge.parentColumn}" FROM "${parent}" WHERE ${parentCondition})`;
            addDelete(edge.child, depth, childCondition);
            walkDependents(edge.child, childCondition, depth + 1, new Set([...visited, edge.child]));
          }
        };
        walkDependents("materials", `"id" = ${id}`, 1, new Set(["materials"]));

        // Tables created by older versions without declared foreign keys.
        addDelete("student_material_progress", 1, `"material_id" = ${id}`);
        addDelete("student_favorites", 1, `"material_id" = ${id}`);
        addDelete("archived_materials", 1, `"material_id" = ${id}`);
        // طلب حذف معلق على مادة اتحذفت نهائيًا مش المفروض يفضل في قائمة المراجعة.
        addDelete("teacher_content_deletion_requests", 1, `"material_id" = ${id} AND "status" = 'pending'`);
        addDelete("orders", 1, `"material_id" = ${id}`);
        addDelete(
          "student_hidden_purchases",
          2,
          `"order_id" IN (SELECT "id" FROM "orders" WHERE "material_id" = ${id})`
        );

        const orderedDeletes = [...deletionPlan.entries()]
          .sort((a, b) => b[1].depth - a[1].depth ||
            (a[0] === "student_hidden_purchases" ? -1 : b[0] === "student_hidden_purchases" ? 1 : 0))
          .map(([tableName, entry]) => env.DB.prepare(
            `DELETE FROM "${tableName}" WHERE ${entry.conditions.map((condition) => `(${condition})`).join(" OR ")}`
          ));

        // Keep the final row deletion in the same D1 batch so a constraint
        // failure rolls back the dependent cleanup instead of leaving partial data.
        // D1 enforces foreign keys by default. Defer the checks for this
        // single atomic batch so cyclic/indirect references can be removed
        // together; constraints are still enforced when the batch commits.
        deletionStage = "atomic-dependent-row-delete-batch";
        const results = await env.DB.batch([
          env.DB.prepare("PRAGMA defer_foreign_keys = ON"),
          ...orderedDeletes,
          env.DB.prepare("DELETE FROM materials WHERE id = ?").bind(id),
        ]);
        const finalResult = results[results.length - 1];
        if (!(finalResult?.meta?.changes || 0)) {
          return reply(request, env, { success: false, error: "Material not found." }, 404);
        }
      } catch (error) {
        console.error("MATERIAL_PERMANENT_DELETE_ERROR:", {
          materialId: id,
          stage: deletionStage,
          dependentTables: [...(deletionPlan?.keys?.() || [])],
          message: error?.message || String(error),
        });
        return reply(request, env, {
          success: false,
          error: "تعذر حذف المحتوى بسبب ارتباط ببيانات أخرى. لم يتم تأكيد الحذف.",
          code: "MATERIAL_DELETE_CONSTRAINT",
          diagnostic_stage: deletionStage,
          diagnostic: String(error?.message || error || "Unknown database error").slice(0, 500),
        }, 409);
      }

      if (existing.file_key) {
        try {
          await deleteFromGitHub(env, existing.file_key);
        } catch (error) {
          console.error("GITHUB_DELETE_ERROR:", error?.message || error);
          // The database row is already gone. Report storage cleanup separately.
          return reply(request, env, {
            success: true,
            message: "تم حذف سجل الدرس، لكن تعذر حذف الملف من التخزين.",
            storage_cleanup_pending: true,
          });
        }
      }

      return reply(request, env, {
        success: true,
        message: "Material deleted.",
      });
    }
        // رفع ملف PDF إلى التخزين الخاص
    if (method === "POST" && path === "/api/admin/upload") {
      // Bound upload frequency and reject oversized multipart requests before parsing.
      const uploadAllowed = await consumeApiRateLimit(env, request, "admin-upload", session.admin_id, 10, 3600);
      if (!uploadAllowed) {
        return reply(request, env, { success: false, error: "وصلت للحد المسموح لرفع الملفات. حاول مرة أخرى لاحقًا." }, 429);
      }
      const declaredLength = Number(request.headers.get("Content-Length") || 0);
      if (declaredLength > MAX_FILE_SIZE + 1024 * 1024) {
        return reply(request, env, { success: false, error: "حجم الطلب أكبر من الحد المسموح." }, 413);
      }
      try {
        const form = await request.formData();
        const file = form.get("file");

        if (!file || typeof file.arrayBuffer !== "function") {
          return reply(
            request,
            env,
            {
              success: false,
              error: "Please select a file.",
            },
            400
          );
        }

        if (file.size < 1 || file.size > MAX_FILE_SIZE) {
          return reply(
            request,
            env,
            {
              success: false,
              error: "Maximum file size is 50 MB.",
            },
            400
          );
        }

        const bytes = new Uint8Array(await file.arrayBuffer());
        const signature = new TextDecoder().decode(bytes.slice(0, 12));
        const isPDF = bytes.length >= 5 && signature.startsWith("%PDF-");
        const isJpeg = bytes.length >= 3 && bytes[0]===0xff && bytes[1]===0xd8 && bytes[2]===0xff;
        const isPng = bytes.length >= 8 && bytes[0]===0x89 && signature.slice(1,4)==="PNG";
        const isWebp = bytes.length >= 12 && signature.slice(0,4)==="RIFF" && signature.slice(8,12)==="WEBP";
        const isMp4 = bytes.length >= 12 && signature.slice(4,8)==="ftyp";
        const contentType = isPDF ? "application/pdf" : isJpeg ? "image/jpeg" : isPng ? "image/png" : isWebp ? "image/webp" : isMp4 ? "video/mp4" : "";
        if (!contentType) {
          return reply(request, env, {
            success: false,
            error: "الملف غير مدعوم أو تالف. ارفع PDF أو صورة JPG/PNG/WEBP أو فيديو MP4 صحيح.",
          }, 400);
        }

        const fileKey = await uploadToGitHub(env, bytes, file.name, contentType);
        const mediaUrl = `${new URL(request.url).origin}/api/media/${encodeURIComponent(fileKey)}`;

        return reply(
          request,
          env,
          {
            success: true,
            file_key: fileKey,
            url: mediaUrl,
            message: "File uploaded successfully.",
          },
          201
        );
      } catch (error) {
        console.error("File upload error:", error);

        return reply(
          request,
          env,
          {
            success: false,
            error:
              "تعذر رفع الملف إلى التخزين. تحقق من إعدادات التخزين وحاول مرة أخرى.",
          },
          500
        );
      }
    }

    // تعديل محتوى دراسي
    if (method === "PUT" && path === "/api/admin/materials") {
      const body = await readBody(request);
      const id = Number(body?.id);
      const subjectId = Number(body?.subject_id);
      const title = clean(body?.title, 180);
      const type = clean(body?.type, 40);
      const price = Number(body?.price ?? 0);
      const isFree =
        body?.is_free === false || Number(body?.is_free) === 0 ? 0 : 1;

      if (
        !Number.isInteger(id) ||
        id < 1 ||
        !Number.isInteger(subjectId) ||
        subjectId < 1 ||
        !title ||
        !type ||
        !Number.isFinite(price) ||
        price < 0 ||
        price > MAX_PRICE
      ) {
        return reply(
          request,
          env,
          {
            success: false,
            error: "Invalid material data.",
          },
          400
        );
      }

      const [existing, subject] = await Promise.all([
        env.DB.prepare("SELECT file_key, subject_id FROM materials WHERE id = ?")
          .bind(id)
          .first(),
        env.DB.prepare("SELECT id FROM subjects WHERE id = ?")
          .bind(subjectId)
          .first(),
      ]);

      if (!existing) {
        return reply(
          request,
          env,
          {
            success: false,
            error: "Material not found.",
          },
          404
        );
      }

      if (!subject) {
        return reply(
          request,
          env,
          {
            success: false,
            error: "Subject not found.",
          },
          404
        );
      }

      if (Number(existing.subject_id) !== subjectId) {
        const linkedOrders = await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM orders WHERE material_id = ?"
        ).bind(id).first();

        if (Number(linkedOrders?.n || 0) > 0) {
          return reply(request, env, {
            success: false,
            error: "لا يمكن نقل محتوى مرتبط بطلبات شراء إلى مادة أخرى.",
          }, 409);
        }
      }

      const newFileKey = clean(body?.file_key, 500);
      const fileKey = newFileKey || existing.file_key || null;
      await ensureMaterialPrintColumns(env);
      // A replaced file invalidates the old compressed print copy unless a
      // fresh one was prepared with this upload.
      const printKey = cleanPrintKey(body?.print_file_key);
      const printSize = printKey ? (Math.max(0, Math.floor(Number(body?.print_file_size) || 0)) || null) : null;

      await env.DB.prepare(
        `UPDATE materials
         SET subject_id = ?, title = ?, type = ?, price = ?,
             is_free = ?, file_key = ?,
             print_file_key = CASE WHEN ? IS NOT NULL THEN ? WHEN ? IS NOT NULL THEN NULL ELSE print_file_key END,
             print_file_size = CASE WHEN ? IS NOT NULL THEN ? WHEN ? IS NOT NULL THEN NULL ELSE print_file_size END
         WHERE id = ?`
      )
        .bind(subjectId, title, type, price, isFree, fileKey,
          printKey, printKey, newFileKey || null,
          printKey, printSize, newFileKey || null, id)
        .run();

      return reply(request, env, {
        success: true,
        message: "Material updated.",
      });
    }

    // إضافة محتوى دراسي
    if (method === "POST" && path === "/api/admin/materials") {
      const body = await readBody(request);
      const subjectId = Number(body?.subject_id);
      const title = clean(body?.title, 180);
      const type = clean(body?.type, 40);
      const price = Number(body?.price ?? 0);
      const isFree =
        body?.is_free === false || Number(body?.is_free) === 0 ? 0 : 1;

      if (
        !Number.isInteger(subjectId) ||
        subjectId < 1 ||
        !title ||
        !type ||
        !Number.isFinite(price) ||
        price < 0 ||
        price > MAX_PRICE
      ) {
        return reply(
          request,
          env,
          {
            success: false,
            error:
              "Valid subject_id, title, type and non-negative price are required.",
          },
          400
        );
      }

      const subject = await env.DB.prepare(
        "SELECT id FROM subjects WHERE id = ?"
      )
        .bind(subjectId)
        .first();

      if (!subject) {
        return reply(
          request,
          env,
          {
            success: false,
            error: "Subject not found.",
          },
          404
        );
      }

      await ensureMaterialPrintColumns(env);
      const createPrintKey = cleanPrintKey(body?.print_file_key);
      const result = await env.DB.prepare(
        `INSERT INTO materials
         (subject_id, title, type, price, is_free, file_key, print_file_key, print_file_size)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          subjectId,
          title,
          type,
          price,
          isFree,
          clean(body?.file_key, 500) || null,
          createPrintKey,
          createPrintKey ? (Math.max(0, Math.floor(Number(body?.print_file_size) || 0)) || null) : null
        )
        .run();

      return reply(
        request,
        env,
        {
          success: true,
          id: result.meta.last_row_id,
        },
        201
      );
    }

    return reply(
      request,
      env,
      {
        success: false,
        error: "Admin endpoint not found.",
      },
      404
    );
  }

  // المواد والصفوف المتاحة للتسجيل
  if (method === "GET" && path === "/api/subjects") {
    await ensureArchivedSubjectsTable(env);

    const rows = await env.DB.prepare(`
      SELECT id, name, grade
      FROM subjects
      WHERE id NOT IN (
        SELECT subject_id FROM archived_subjects
      )
      ORDER BY grade, name
    `).all();

    return reply(request, env, {
      success: true,
      subjects: rows.results || [],
    });
  }

  // المحتوى الدراسي المتاح للطالب المسجل
  if (method === "GET" && path === "/api/materials") {
    await ensureColumn(env, "materials", "external_url", "TEXT");
    await ensureColumn(env, "materials", "teacher_admin_id", "INTEGER");
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS academy_teacher_profiles (id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',photo_url TEXT,contact_url TEXT,is_active INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
    await ensureColumn(env, 'academy_teacher_profiles', 'teacher_admin_id', 'INTEGER');
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS student_teacher_requests (id INTEGER PRIMARY KEY AUTOINCREMENT,student_id INTEGER NOT NULL,teacher_profile_id INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',requested_at TEXT NOT NULL DEFAULT (datetime('now')),reviewed_by INTEGER,reviewed_at TEXT,review_note TEXT,UNIQUE(student_id,teacher_profile_id))").run();
    const session = await studentSession(request, env);

    if (!session) {
      return reply(
        request,
        env,
        {
          success: false,
          error: "يجب تسجيل الدخول لعرض المحتوى الدراسي.",
        },
        401
      );
    }

    await ensureArchivedSubjectsTable(env);
    await ensureArchivedMaterialsTable(env);

    const subjectId = Number(url.searchParams.get("subject_id") || 0);

    const rows = subjectId
      ? await env.DB.prepare(
          `SELECT m.id, m.subject_id, m.title, m.type, m.price, m.is_free, m.external_url
           FROM materials m
           JOIN student_subjects ss ON ss.subject_id = m.subject_id
           JOIN subjects subj ON subj.id = m.subject_id
           WHERE ss.student_id = ?
             AND m.subject_id = ?
             AND ${arabicNormSql('subj.grade')} = ${arabicNormSql('(SELECT grade FROM students WHERE id = ?)')}
             AND m.subject_id NOT IN (
               SELECT subject_id FROM archived_subjects
             )
             AND m.id NOT IN (
               SELECT material_id FROM archived_materials
             )
             AND (m.teacher_admin_id IS NULL OR EXISTS (
               SELECT 1 FROM academy_teacher_profiles tp JOIN student_teacher_requests tr ON tr.teacher_profile_id=tp.id
               WHERE tp.teacher_admin_id=m.teacher_admin_id AND tp.is_active=1 AND tr.student_id=ss.student_id AND tr.status='approved'
             ))
           ORDER BY m.id DESC`
        )
          .bind(session.student_id, subjectId, session.student_id)
          .all()
      : await env.DB.prepare(
          `SELECT m.id, m.subject_id, m.title, m.type, m.price, m.is_free, m.external_url
           FROM materials m
           JOIN student_subjects ss ON ss.subject_id = m.subject_id
           JOIN subjects subj ON subj.id = m.subject_id
           WHERE ss.student_id = ?
             AND ${arabicNormSql('subj.grade')} = ${arabicNormSql('(SELECT grade FROM students WHERE id = ?)')}
             AND m.subject_id NOT IN (
               SELECT subject_id FROM archived_subjects
             )
             AND m.id NOT IN (
               SELECT material_id FROM archived_materials
             )
             AND (m.teacher_admin_id IS NULL OR EXISTS (
               SELECT 1 FROM academy_teacher_profiles tp JOIN student_teacher_requests tr ON tr.teacher_profile_id=tp.id
               WHERE tp.teacher_admin_id=m.teacher_admin_id AND tp.is_active=1 AND tr.student_id=ss.student_id AND tr.status='approved'
             ))
           ORDER BY m.id DESC`
        )
          .bind(session.student_id, session.student_id)
          .all();

    return reply(request, env, {
      success: true,
      materials: rows.results || [],
    });
  }

  // تسجيل طالب جديد وإنشاء حسابه
  if (method === "POST" && path === "/api/students/register") {
    const body = await readBody(request);

    const name = clean(body?.name, 120);
    const phone = clean(body?.phone, 30).replace(/\s+/g, "");
    const parentPhone = clean(body?.parent_phone, 30).replace(/\s+/g, "");
    const grade = clean(body?.grade, 80);
    const school = clean(body?.school, 160);
    const governorate = clean(body?.governorate, 80);
    const username = clean(body?.username, 40).toLowerCase();

    const password = typeof body?.password === "string" ? body.password : "";

    const subjectIds = Array.isArray(body?.subjects)
      ? [
          ...new Set(
            body.subjects
              .map(Number)
              .filter((x) => Number.isInteger(x) && x > 0)
          ),
        ]
      : [];

    const teacherIds = Array.isArray(body?.teacher_ids) ? [...new Set(body.teacher_ids.map(Number).filter(x => Number.isInteger(x) && x > 0))].slice(0, 100) : [];

    if (
      name.length < 2 ||
      !/^[+0-9()-]{8,20}$/.test(phone) ||
      !/^[+0-9()-]{8,20}$/.test(parentPhone) ||
      !grade ||
      !school ||
      !governorate ||
      !/^[a-z0-9_.-]{3,40}$/.test(username) ||
      password.length < 8 ||
      password.length > 200 ||
      subjectIds.length < 1
    ) {
      return reply(
        request,
        env,
        {
          success: false,
          error:
            "تأكد من إدخال جميع البيانات بشكل صحيح، واختر مادة واحدة على الأقل. اسم المستخدم من 3 إلى 40 حرفًا إنجليزيًا أو رقمًا، وكلمة المرور 8 أحرف على الأقل.",
        },
        400
      );
    }

    const registrationIpAllowed = await consumeApiRateLimit(env, request, "student-register-ip", "*", 15, 3600);
    const registrationPhoneAllowed = await consumeApiRateLimit(env, request, "student-register-phone", phone, 3, 3600);
    const registrationUsernameAllowed = await consumeApiRateLimit(env, request, "student-register-username", username, 5, 3600);
    if (!registrationIpAllowed || !registrationPhoneAllowed || !registrationUsernameAllowed) {
      return reply(request, env, {
        success: false,
        error: "تم تجاوز عدد محاولات إنشاء الحساب. حاول مرة أخرى لاحقًا.",
      }, 429);
    }

    const existingPhone = await env.DB.prepare(
      "SELECT id FROM students WHERE phone = ?"
    )
      .bind(phone)
      .first();

    if (existingPhone) {
      return reply(
        request,
        env,
        {
          success: false,
          error: "رقم الطالب مسجل بالفعل. تواصل مع الإدارة للمساعدة.",
        },
        409
      );
    }

    const existingUsername = await env.DB.prepare(
      "SELECT id FROM student_accounts WHERE username = ?"
    )
      .bind(username)
      .first();

    if (existingUsername) {
      return reply(
        request,
        env,
        {
          success: false,
          error: "اسم المستخدم مستخدم بالفعل، اختر اسمًا آخر.",
        },
        409
      );
    }

    const placeholders = subjectIds.map(() => "?").join(",");

    await ensureArchivedSubjectsTable(env);

    const validSubjects = await env.DB.prepare(
      `SELECT id FROM subjects
       WHERE grade = ?
         AND id IN (${placeholders})
         AND id NOT IN (
           SELECT subject_id FROM archived_subjects
         )`
    )
      .bind(grade, ...subjectIds)
      .all();

    if ((validSubjects.results || []).length !== subjectIds.length) {
      return reply(
        request,
        env,
        {
          success: false,
          error: "يوجد اختيار مادة غير تابع للصف الدراسي المحدد.",
        },
        400
      );
    }
    if (teacherIds.length) {
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS academy_teacher_profiles (id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',photo_url TEXT,contact_url TEXT,is_active INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
      const activeTeachers=await env.DB.prepare("SELECT id FROM academy_teacher_profiles WHERE is_active=1 AND id IN ("+teacherIds.map(()=>"?").join(",")+")").bind(...teacherIds).all();
      if((activeTeachers.results||[]).length!==teacherIds.length)return reply(request,env,{success:false,error:"أحد المدرسين المختارين لم يعد متاحًا. حدّث الصفحة."},400);
    }
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS student_teacher_requests (id INTEGER PRIMARY KEY AUTOINCREMENT,student_id INTEGER NOT NULL,teacher_profile_id INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',requested_at TEXT NOT NULL DEFAULT (datetime('now')),reviewed_by INTEGER,reviewed_at TEXT,review_note TEXT,UNIQUE(student_id,teacher_profile_id))").run();


    let studentId = null;

    try {
      await ensureColumn(env, "students", "approval_status", "TEXT NOT NULL DEFAULT 'approved'");
      const studentResult = await env.DB.prepare(
        `INSERT INTO students
         (name, phone, parent_phone, grade, school, governorate, approval_status)
         VALUES (?, ?, ?, ?, ?, ?, 'pending')`
      )
        .bind(name, phone, parentPhone, grade, school, governorate)
        .run();

      studentId = studentResult.meta.last_row_id;

      const hash = await passwordHash(password);

      const statements = [
        env.DB.prepare(
          `INSERT INTO student_accounts
           (student_id, username, password_hash)
           VALUES (?, ?, ?)`
        ).bind(studentId, username, hash),

        ...subjectIds.map((subjectId) =>
          env.DB.prepare(
            `INSERT INTO student_subjects
             (student_id, subject_id)
             VALUES (?, ?)`
          ).bind(studentId, subjectId)
        ),
        ...teacherIds.map((teacherId) => env.DB.prepare("INSERT INTO student_teacher_requests(student_id,teacher_profile_id,status) VALUES(?,?, 'pending')").bind(studentId,teacherId)),
      ];

      await env.DB.batch(statements);

      // He asked to hear about a registration the moment it lands, not when he opens the page.
      await notifyAdmins(env, {
        title: 'طلب تسجيل جديد بانتظار موافقتك',
        body: `قدّم «${clean(name,80)}» طلب تسجيل في ${clean(grade,40)}. افتح «الحسابات الجديدة» لاعتماده أو رفضه.`,
        type: 'account',
        link: 'pending-accounts',
        important: 1,
        dedupe: `signup:${studentId}:pending`
      }, 'students', ctx);

      // A registration can carry teacher choices, and each of those is a join request in its own
      // right. It used to reach the admin only as a registration, and the chosen teacher not at
      // all, because the join notice lived only on the endpoint a signed-in student calls.
      if (teacherIds.length) {
        try {
          const chosen = await env.DB.prepare(
            'SELECT id,display_name,teacher_admin_id FROM academy_teacher_profiles WHERE id IN (' + teacherIds.map(()=>'?').join(',') + ')'
          ).bind(...teacherIds).all();
          const profiles = chosen.results || [];
          const names = profiles.map(row=>`«${clean(row.display_name,80)}»`).join(' و ');
          await notifyAdmins(env, {
            title: 'طلب انضمام جديد لمدرس',
            body: `أرسل «${clean(name,80)}» طلب انضمام إلى ${names||'مدرس'} مع تسجيله. افتح «طلبات الانضمام» لاعتماده أو رفضه.`,
            type: 'account',
            link: 'teacher-join-requests',
            important: 1,
            dedupe: `joinreq-signup:${studentId}:pending`
          }, 'roles', ctx);
          for (const profile of profiles) {
            const teacherAdminId = Number(profile.teacher_admin_id || 0);
            if (!teacherAdminId) continue;
            await notifyUsers(env, [{type:'admin', id:teacherAdminId}], {
              title: 'طلب انضمام جديد من طالب',
              body: `أرسل «${clean(name,80)}» طلب انضمام إليك مع تسجيله. افتح «طلبات الانضمام» لمراجعته.`,
              type: 'account',
              link: 'teacher-join-requests',
              important: 1,
              dedupe: `joinreq-signup-teacher:${studentId}:${teacherAdminId}`
            }, ctx);
          }
        } catch (error) {
          console.error('NOTIFY_SIGNUP_JOIN_FAILED', error?.message || error);
        }
      }

      return reply(
        request,
        env,
        {
          success: true,
          student_id: studentId,
          username,
          message: "تم إنشاء حسابك بنجاح.",
        },
        201
      );
    } catch (error) {
      console.error("STUDENT_REGISTER_ERROR:", error?.message || error);

      if (studentId) {
        try {
          await env.DB.batch([
            env.DB.prepare(
              "DELETE FROM student_subjects WHERE student_id = ?"
            ).bind(studentId),
            env.DB.prepare("DELETE FROM student_teacher_requests WHERE student_id = ?").bind(studentId),
            env.DB.prepare(
              "DELETE FROM student_accounts WHERE student_id = ?"
            ).bind(studentId),
            env.DB.prepare("DELETE FROM students WHERE id = ?").bind(
              studentId
            ),
          ]);
        } catch (cleanupError) {
          console.error(
            "STUDENT_CLEANUP_ERROR:",
            cleanupError?.message || cleanupError
          );
        }
      }

      return reply(
        request,
        env,
        {
          success: false,
          error:
            "تعذر إتمام التسجيل بسبب خطأ داخلي. حاول مرة أخرى أو تواصل مع الإدارة.",
        },
        500
      );
    }
  }

  // تسجيل دخول الطالب
  if (method === "POST" && path === "/api/students/login") {
    await purgeExpiredSessions(env);

    const body = await readBody(request);

    const username = clean(body?.username, 40).toLowerCase();
    const password = typeof body?.password === "string" ? body.password : "";
    const deviceToken =
      typeof body?.deviceToken === "string" ? body.deviceToken.trim() : "";
    const deviceName = clean(body?.deviceName, 100) || "جهاز غير معروف";

    if (!username || !password) {
      return reply(
        request,
        env,
        {
          success: false,
          error: "أدخل اسم المستخدم وكلمة المرور.",
        },
        400
      );
    }

    if (deviceToken.length < 32 || deviceToken.length > 200) {
      return reply(
        request,
        env,
        {
          success: false,
          error: "تعذر التعرف على الجهاز. حدّث الصفحة وحاول مرة أخرى.",
        },
        400
      );
    }

    const studentIpAllowed = await consumeApiRateLimit(env, request, "student-login-ip", "*", 100, 900);
    const studentUserAllowed = await consumeApiRateLimit(env, request, "student-login-user", username, 8, 900);
    if (!studentIpAllowed || !studentUserAllowed) {
      return reply(request, env, {
        success: false,
        error: "محاولات تسجيل الدخول كثيرة. انتظر 15 دقيقة ثم حاول مرة أخرى.",
      }, 429);
    }

    const account = await env.DB.prepare(
      `SELECT id, student_id, password_hash
       FROM student_accounts
       WHERE username = ?`
    )
      .bind(username)
      .first();

    if (!account || !(await verifyPassword(password, account.password_hash))) {
      return reply(
        request,
        env,
        {
          success: false,
          error: "اسم المستخدم أو كلمة المرور غير صحيحة.",
        },
        401
      );
    }

    await ensureColumn(env, "students", "approval_status", "TEXT NOT NULL DEFAULT 'approved'");
    const approval = await env.DB.prepare("SELECT approval_status FROM students WHERE id = ?").bind(account.student_id).first();
    if (approval?.approval_status !== "approved") return reply(request, env, {success:false,code:"ACCOUNT_APPROVAL_REQUIRED",error:approval?.approval_status === "rejected" ? "لم تتم الموافقة على طلبك. تواصل مع مستر زياد محسن عبر واتساب 01115336341." : "حسابك بانتظار موافقة الإدارة، ومش هتقدر تدخل المحتوى قبل ما يتم اعتماده. للاستفسار: واتساب 01115336341."},403);
    if (await hasDatabaseColumnCached(env, "students", "archived_at")) {
      const archivedStudent = await env.DB.prepare("SELECT archived_at FROM students WHERE id = ?")
        .bind(account.student_id).first();
      if (archivedStudent?.archived_at) {
        return reply(request, env, {
          success: false,
          code: "ACCOUNT_ARCHIVED",
          error: "هذا الحساب مؤرشف. اطلب من الإدارة استعادته.",
        }, 403);
      }
    }

    if (await hasDatabaseColumn(env, "students", "is_active")) {
      const studentStatus = await env.DB.prepare("SELECT is_active FROM students WHERE id = ?")
        .bind(account.student_id).first();
      if (!studentStatus || Number(studentStatus.is_active) === 0) {
        return reply(request, env, {
          success: false,
          error: "هذا الحساب موقوف حاليًا. تواصل مع الإدارة.",
        }, 403);
      }
    }

    const deviceTokenHash = await sha256(deviceToken);
    const deviceState = await requestAccountDevice(env, "student", account.student_id, deviceTokenHash, deviceName, ctx);
    if (deviceState !== "approved") {
      return reply(request, env, {success:false,code:"DEVICE_APPROVAL_REQUIRED",error:"تم إيقاف الجلسات مؤقتًا لحين مراجعة طلب اعتماد الجهاز الجديد."},403);
    }

    const token = randomToken();
    const tokenHash = await sha256(token);

    await env.DB.prepare(
      `INSERT INTO student_sessions
       (student_id, token_hash, device_token_hash, expires_at)
       VALUES (?, ?, ?, datetime('now', ?))`
    )
      .bind(
        account.student_id,
        tokenHash,
        deviceTokenHash,
        `+${SESSION_DAYS} days`
      )
      .run();

    return reply(request, env, {
      success: true,
      token,
      expiresInDays: SESSION_DAYS,
    });
          }
    // Student preferences must be handled before the generic /api/student/* fallback.
  if (path === '/api/student/preferences' && ['GET','PUT'].includes(method)) {
    const session = await studentSession(request, env);
    if (!session) return reply(request, env, {success:false,error:'يلزم تسجيل الدخول.'}, 401);
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS student_preferences (
        student_id INTEGER PRIMARY KEY,
        preferences_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `).run();
    const cleanPreferences = (value) => {
      const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
      const prefs = {};
      if (['dark','light'].includes(raw.mode)) prefs.mode = raw.mode;
      for (const key of ['primary','secondary','background','surface','text','muted']) {
        if (typeof raw[key] === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw[key])) prefs[key] = raw[key];
      }
      if (['normal','large','xlarge'].includes(raw.fontSize)) prefs.fontSize = raw.fontSize;
      return prefs;
    };
    if (method === 'GET') {
      const row = await env.DB.prepare(
        'SELECT preferences_json FROM student_preferences WHERE student_id=?'
      ).bind(session.student_id).first();
      let stored = {mode:'dark'};
      if (row?.preferences_json) {
        try { stored = JSON.parse(row.preferences_json); } catch { stored = {mode:'dark'}; }
      }
      return reply(request, env, {success:true, preferences:cleanPreferences(stored)});
    }
    const body = await readBody(request);
    const prefs = cleanPreferences(body?.preferences);
    await env.DB.prepare(`
      INSERT INTO student_preferences(student_id,preferences_json,updated_at)
      VALUES(?,?,datetime('now'))
      ON CONFLICT(student_id) DO UPDATE SET
        preferences_json=excluded.preferences_json,
        updated_at=datetime('now')
    `).bind(session.student_id, JSON.stringify(prefs)).run();
    return reply(request, env, {success:true, preferences:prefs});
  }

  // مسارات الطالب المحمية بتسجيل الدخول
  if (path.startsWith("/api/student/") && !path.startsWith("/api/student/platform/")) {
    const session = await studentSession(request, env);

    if (!session) {
      return reply(
        request,
        env,
        {
          success: false,
          error: "يلزم تسجيل الدخول.",
        },
        401
      );
    }

    const teacherMaterialRoute = path === "/api/student/print-requests" || path === "/api/student/progress" || path === "/api/student/favorites" || /^\/api\/student\/favorites\/\d+$/.test(path) || path === "/api/student/purchases" || /^\/api\/student\/materials\/\d+\/view$/.test(path);
    if (teacherMaterialRoute) {
      await ensureColumn(env, "materials", "teacher_admin_id", "INTEGER");
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS academy_teacher_profiles (id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',photo_url TEXT,contact_url TEXT,is_active INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
      await ensureColumn(env, "academy_teacher_profiles", "teacher_admin_id", "INTEGER");
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS student_teacher_requests (id INTEGER PRIMARY KEY AUTOINCREMENT,student_id INTEGER NOT NULL,teacher_profile_id INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',requested_at TEXT NOT NULL DEFAULT (datetime('now')),reviewed_by INTEGER,reviewed_at TEXT,review_note TEXT,UNIQUE(student_id,teacher_profile_id))").run();
    }

    // متابعة تقدم الطالب والمفضلة وأيام النشاط
    if (
      path === "/api/student/progress" ||
      path === "/api/student/favorites" ||
      /^\/api\/student\/favorites\/\d+$/.test(path)
    ) {
      let favoritesStage = "ensure-learning-tables";
      try {
      await ensureStudentLearningTables(env);
      favoritesStage = "ensure-archived-subjects";
      await ensureArchivedSubjectsTable(env);
      favoritesStage = "ensure-archived-materials";
      await ensureArchivedMaterialsTable(env);

      if (method === "GET" && path === "/api/student/progress") {
        const rows = await env.DB.prepare(`
          SELECT p.material_id, p.last_page, p.updated_at, p.completed_at,
                 m.title, m.type, sub.name AS subject_name
          FROM student_material_progress p
          JOIN materials m ON m.id = p.material_id
          JOIN subjects sub ON sub.id = m.subject_id
          JOIN student_subjects ss
            ON ss.student_id = p.student_id
           AND ss.subject_id = m.subject_id
          WHERE p.student_id = ?
            AND m.subject_id NOT IN (
              SELECT subject_id FROM archived_subjects
            )
            AND m.id NOT IN (
              SELECT material_id FROM archived_materials
            )
            AND (m.teacher_admin_id IS NULL OR EXISTS (
              SELECT 1 FROM academy_teacher_profiles tp JOIN student_teacher_requests tr ON tr.teacher_profile_id=tp.id
              WHERE tp.teacher_admin_id=m.teacher_admin_id AND tp.is_active=1 AND tr.student_id=p.student_id AND tr.status='approved'
            ))
            AND ${arabicNormSql('sub.grade')} = ${arabicNormSql('(SELECT grade FROM students WHERE id = ?)')}
          ORDER BY p.updated_at DESC
          LIMIT 100
        `).bind(session.student_id, session.student_id).all();

        return reply(request, env, {
          success: true,
          progress: rows.results || [],
        });
      }

      if (method === "GET" && path === "/api/student/favorites") {
        const rows = await env.DB.prepare(`
          SELECT f.material_id,
                 m.title, m.type, m.price, m.is_free,
                 sub.name AS subject_name
          FROM student_favorites f
          JOIN materials m ON m.id = f.material_id
          JOIN subjects sub ON sub.id = m.subject_id
          JOIN student_subjects ss
            ON ss.student_id = f.student_id
           AND ss.subject_id = m.subject_id
          WHERE f.student_id = ?
            AND m.subject_id NOT IN (
              SELECT subject_id FROM archived_subjects
            )
            AND m.id NOT IN (
              SELECT material_id FROM archived_materials
            )
            AND (m.teacher_admin_id IS NULL OR EXISTS (
              SELECT 1 FROM academy_teacher_profiles tp JOIN student_teacher_requests tr ON tr.teacher_profile_id=tp.id
              WHERE tp.teacher_admin_id=m.teacher_admin_id AND tp.is_active=1 AND tr.student_id=f.student_id AND tr.status='approved'
            ))
            AND ${arabicNormSql('sub.grade')} = ${arabicNormSql('(SELECT grade FROM students WHERE id = ?)')}
          ORDER BY f.rowid DESC
          LIMIT 200
        `).bind(session.student_id).all();

        return reply(request, env, {
          success: true,
          favorites: rows.results || [],
        });
      }

      const favoriteMatch = path.match(
        /^\/api\/student\/favorites\/(\d+)$/
      );

      if (favoriteMatch && ["POST", "DELETE"].includes(method)) {
        const materialId = Number(favoriteMatch[1]);

        const material = await env.DB.prepare(`
          SELECT m.id
          FROM materials m
          JOIN student_subjects ss ON ss.subject_id = m.subject_id
          WHERE m.id = ?
            AND ss.student_id = ?
            AND m.subject_id NOT IN (
              SELECT subject_id FROM archived_subjects
            )
            AND m.id NOT IN (
              SELECT material_id FROM archived_materials
            )
            AND (m.teacher_admin_id IS NULL OR EXISTS (
              SELECT 1 FROM academy_teacher_profiles tp JOIN student_teacher_requests tr ON tr.teacher_profile_id=tp.id
              WHERE tp.teacher_admin_id=m.teacher_admin_id AND tp.is_active=1 AND tr.student_id=ss.student_id AND tr.status='approved'
            ))
          LIMIT 1
        `).bind(materialId, session.student_id).first();

        if (!material) {
          return reply(request, env, {
            success: false,
            error: "المحتوى غير متاح لحسابك.",
          }, 404);
        }

        if (method === "POST") {
          await env.DB.prepare(`
            INSERT OR IGNORE INTO student_favorites
              (student_id, material_id)
            VALUES (?, ?)
          `).bind(session.student_id, materialId).run();

          return reply(request, env, {
            success: true,
            message: "تمت إضافة المحتوى إلى المفضلة.",
          }, 201);
        }

        await env.DB.prepare(`
          DELETE FROM student_favorites
          WHERE student_id = ? AND material_id = ?
        `).bind(session.student_id, materialId).run();

        return reply(request, env, {
          success: true,
          message: "تمت إزالة المحتوى من المفضلة.",
        });
      }

      } catch (error) {
        console.error("STUDENT_FAVORITES_ROUTE_ERROR:", {
          stage: favoritesStage,
          method,
          path,
          studentId: session.student_id,
          message: error?.message || String(error)
        });
        return reply(request, env, {
          success:false,
          error:"تعذر تنفيذ طلب المفضلة بسبب خطأ في قاعدة البيانات.",
          code:"STUDENT_FAVORITES_ERROR",
          stage:favoritesStage
        }, 500);
      }

      if (method === "POST" && path === "/api/student/progress") {
        const body = await readBody(request);
        const materialId = Number(body?.material_id);
        const lastPage = Number(body?.last_page);
        const completed = body?.completed === true || body?.completed === 1 || body?.completed === "1";

        if (
          !Number.isInteger(materialId) || materialId < 1 ||
          !Number.isInteger(lastPage) || lastPage < 1 || lastPage > 10000
        ) {
          return reply(request, env, {
            success: false,
            error: "بيانات تقدم المذاكرة غير صحيحة.",
          }, 400);
        }

        const material = await env.DB.prepare(`
          SELECT m.id, m.is_free
          FROM materials m
          JOIN student_subjects ss ON ss.subject_id = m.subject_id
          WHERE m.id = ?
            AND ss.student_id = ?
            AND m.subject_id NOT IN (
              SELECT subject_id FROM archived_subjects
            )
            AND m.id NOT IN (
              SELECT material_id FROM archived_materials
            )
            AND (m.teacher_admin_id IS NULL OR EXISTS (
              SELECT 1 FROM academy_teacher_profiles tp JOIN student_teacher_requests tr ON tr.teacher_profile_id=tp.id
              WHERE tp.teacher_admin_id=m.teacher_admin_id AND tp.is_active=1 AND tr.student_id=ss.student_id AND tr.status='approved'
            ))
          LIMIT 1
        `).bind(materialId, session.student_id).first();

        if (!material) {
          return reply(request, env, {
            success: false,
            error: "المحتوى غير متاح لحسابك.",
          }, 404);
        }

        if (Number(material.is_free) !== 1) {
          const purchase = await env.DB.prepare(`
            SELECT id FROM orders
            WHERE student_id = ?
              AND material_id = ?
              AND status IN ('approved', 'completed')
            LIMIT 1
          `).bind(session.student_id, materialId).first();

          if (!purchase) {
            return reply(request, env, {
              success: false,
              error: "يجب اعتماد شراء المحتوى أولًا.",
            }, 403);
          }
        }

        await env.DB.batch([
          env.DB.prepare(`
            INSERT INTO student_material_progress
              (student_id, material_id, last_page, completed_at, updated_at)
            VALUES (?, ?, ?, CASE WHEN ? = 1 THEN CURRENT_TIMESTAMP ELSE NULL END, CURRENT_TIMESTAMP)
            ON CONFLICT(student_id, material_id) DO UPDATE SET
              last_page = excluded.last_page,
              completed_at = CASE
                WHEN ? = 1 THEN COALESCE(student_material_progress.completed_at, CURRENT_TIMESTAMP)
                WHEN ? = 0 THEN NULL
                ELSE student_material_progress.completed_at
              END,
              updated_at = CURRENT_TIMESTAMP
          `).bind(session.student_id, materialId, lastPage, completed ? 1 : 0, completed ? 1 : 0, body?.completed === false ? 0 : 1),
          env.DB.prepare(`
            INSERT OR IGNORE INTO student_activity_days
              (student_id, activity_date)
            VALUES (?, date('now'))
          `).bind(session.student_id),
        ]);

        return reply(request, env, {
          success: true,
          material_id: materialId,
          last_page: lastPage,
          completed,
          message: completed ? "تم حفظ التقدم وتم تحديد الدرس كمكتمل." : "تم حفظ تقدمك الدراسي.",
        });
      }
    }

    // عرض صورة الطالب المحفوظة على حسابه
    if (method === "GET" && path === "/api/student/photo") {
      await ensureStudentPhotosTable(env);

      const photo = await env.DB.prepare(
        `SELECT file_key, content_type
         FROM student_photos
         WHERE student_id = ?`
      ).bind(session.student_id).first();

      if (!photo) {
        return reply(request, env, {
          success: true,
          photo_url: null,
        });
      }

      const expectedPrefix = `student-photos/${session.student_id}/`;

            if (
        !photo.file_key ||
        !photo.file_key.startsWith(expectedPrefix) ||
        photo.file_key.includes("..")
      ) {
        return reply(request, env, {
          success: false,
          error: "بيانات الصورة غير صالحة.",
        }, 400);
      }

      const imageResponse = await fetch(
        githubContentsUrl(photo.file_key),
        {
          headers: githubHeaders(env, "application/vnd.github.raw"),
        }
      );

      if (!imageResponse.ok) {
        console.error("Student photo fetch failed:", imageResponse.status);

        return reply(request, env, {
          success: false,
          error: "تعذر تحميل صورة الطالب.",
        }, 502);
      }

      const imageBytes = new Uint8Array(await imageResponse.arrayBuffer());

      return reply(request, env, {
        success: true,
        photo_url:
          `data:${photo.content_type};base64,${bytesToBase64(imageBytes)}`,
      });
    }

    // رفع صورة جديدة وحفظها على حساب الطالب
    if (method === "POST" && path === "/api/student/photo") {
      await ensureStudentPhotosTable(env);
      const photoUploadAllowed = await consumeApiRateLimit(env, request, "student-photo-upload", session.student_id, 5, 3600);
      if (!photoUploadAllowed) {
        return reply(request, env, { success: false, error: "وصلت للحد المؤقت لتغيير الصورة. حاول مرة أخرى لاحقًا." }, 429);
      }
      const declaredLength = Number(request.headers.get("Content-Length") || 0);
      if (declaredLength > 6 * 1024 * 1024) {
        return reply(request, env, { success: false, error: "حجم طلب الصورة أكبر من الحد المسموح." }, 413);
      }

      let form;

      try {
        form = await request.formData();
      } catch {
        return reply(request, env, {
          success: false,
          error: "تعذر قراءة ملف الصورة.",
        }, 400);
      }

      const file = form.get("photo");

      if (!file || typeof file.arrayBuffer !== "function") {
        return reply(request, env, {
          success: false,
          error: "لم يتم اختيار صورة.",
        }, 400);
      }

      if (file.size < 1 || file.size > 5 * 1024 * 1024) {
        return reply(request, env, {
          success: false,
          error: "حجم الصورة يجب ألا يتجاوز 5 ميجابايت.",
        }, 400);
      }

      const contentType = file.type;

      if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
        return reply(request, env, {
          success: false,
          error: "الصيغ المسموحة: JPG وPNG وWEBP فقط.",
        }, 400);
      }

      const fileBytes = new Uint8Array(await file.arrayBuffer());

      if (!validStudentPhoto(fileBytes, contentType)) {
        return reply(request, env, {
          success: false,
          error: "ملف الصورة غير صالح.",
        }, 400);
      }

      const oldPhoto = await env.DB.prepare(
        `SELECT file_key
         FROM student_photos
         WHERE student_id = ?`
      ).bind(session.student_id).first();

      let newFileKey;

      try {
        newFileKey = await uploadStudentPhotoToGitHub(
          env,
          fileBytes,
          contentType,
          session.student_id
        );

        await env.DB.prepare(`
          INSERT INTO student_photos
            (student_id, file_key, content_type, updated_at)
          VALUES (?, ?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(student_id) DO UPDATE SET
            file_key = excluded.file_key,
            content_type = excluded.content_type,
            updated_at = CURRENT_TIMESTAMP
        `).bind(
          session.student_id,
          newFileKey,
          contentType
        ).run();

      } catch (error) {
        if (newFileKey) {
          try {
            await deleteStudentPhotoFromGitHub(
              env,
              newFileKey,
              session.student_id
            );
          } catch (cleanupError) {
            console.error("New photo cleanup failed:", cleanupError);
          }
        }

        console.error("Student photo save failed:", error);

        return reply(request, env, {
          success: false,
          error: "تعذر حفظ الصورة. حاول مرة أخرى.",
        }, 500);
      }

      if (oldPhoto?.file_key && oldPhoto.file_key !== newFileKey) {
        try {
          await deleteStudentPhotoFromGitHub(
            env,
            oldPhoto.file_key,
            session.student_id
          );
        } catch (error) {
          console.error("Old photo cleanup failed:", error);
        }
      }

      return reply(request, env, {
        success: true,
        photo_url:
          `data:${contentType};base64,${bytesToBase64(fileBytes)}`,
        message: "تم حفظ الصورة على حسابك.",
      });
    }

    // طلب طباعة مذكرة: الطالب ما بينزّلش الملف على تليفونه أبدًا، الطلب بس
    // بيروح للإدارة وهي تبعت الملف نفسه للمكتبة من رقمها.
    if (method === "POST" && path === "/api/student/print-requests") {
      const body = await readBody(request);
      const materialId = Number(body?.material_id);
      if (!Number.isInteger(materialId) || materialId < 1) {
        return reply(request, env, {success:false,error:"افتح المذكرة الأول وبعدين اطلب الطباعة."}, 400);
      }
      // platform_settings is read directly here: getSetting lives in the
      // platform-route scope below and is not visible from student routes.
      let general = {};
      try {
        const settingRow = await env.DB.prepare(`SELECT value_json FROM platform_settings WHERE key='general'`).first();
        general = settingRow ? JSON.parse(settingRow.value_json || '{}') : {};
      } catch (e) { general = {}; }
      const printEnabled = general?.printEnabled === true || general?.printEnabled === 1 || general?.printEnabled === '1';
      if (!printEnabled) {
        return reply(request, env, {success:false,error:"الطباعة لسه مش مفعّلة من الأدمن."}, 403);
      }
      const libraryName = clean(body?.library_name, 120);
      let libraryWhatsapp = clean(body?.library_whatsapp, 30).replace(/\D/g, '');
      if (libraryWhatsapp.startsWith('00')) libraryWhatsapp = libraryWhatsapp.slice(2);
      if (libraryWhatsapp.startsWith('0')) libraryWhatsapp = '20' + libraryWhatsapp.slice(1);
      if (libraryWhatsapp && !/^\d{10,15}$/.test(libraryWhatsapp)) {
        return reply(request, env, {success:false,error:"رقم واتساب المكتبة مش مظبوط، اكتبه صح أو سيبه فاضي."}, 400);
      }
      await ensureArchivedSubjectsTable(env);
      await ensureArchivedMaterialsTable(env);
      const material = await env.DB.prepare(
        `SELECT m.id, m.title, m.is_free, m.file_key, sub.name AS subject_name, sub.grade AS subject_grade, st.grade AS student_grade
         FROM materials m
         JOIN subjects sub ON sub.id = m.subject_id
         JOIN student_subjects ss ON ss.subject_id = m.subject_id
         JOIN students st ON st.id = ss.student_id
         WHERE m.id = ?
           AND ss.student_id = ?
           AND m.subject_id NOT IN (SELECT subject_id FROM archived_subjects)
           AND m.id NOT IN (SELECT material_id FROM archived_materials)
           AND (m.teacher_admin_id IS NULL OR EXISTS (
             SELECT 1 FROM academy_teacher_profiles tp JOIN student_teacher_requests tr ON tr.teacher_profile_id=tp.id
             WHERE tp.teacher_admin_id=m.teacher_admin_id AND tp.is_active=1 AND tr.student_id=ss.student_id AND tr.status='approved'
           ))`
      ).bind(materialId, session.student_id).first();
      if (!material) {
        return reply(request, env, {success:false,error:"المحتوى غير متاح لحسابك."}, 404);
      }
      if (Number(material.is_free) !== 1) {
        const purchase = await env.DB.prepare(
          `SELECT id FROM orders WHERE student_id = ? AND material_id = ? AND status IN ('approved','completed') LIMIT 1`
        ).bind(session.student_id, materialId).first();
        if (!purchase) {
          return reply(request, env, {success:false,error:"هذا المحتوى غير متاح. يجب اعتماد طلب الشراء أولاً."}, 403);
        }
      }
      if (!clean(material.file_key, 500)) {
        return reply(request, env, {success:false,error:"لم يتم ربط ملف بهذا المحتوى بعد."}, 409);
      }
      const payment = parseServicePayment(body, general?.printPrice);
      if (payment.error) return reply(request, env, {success:false,error:payment.error}, 400);
      await ensurePrintRequests(env);
      const existing = await env.DB.prepare(
        `SELECT id FROM print_requests WHERE student_id=? AND material_id=? AND status='pending' ORDER BY id DESC LIMIT 1`
      ).bind(session.student_id, materialId).first();
      if (existing) {
        await env.DB.prepare(`UPDATE print_requests SET library_name=?, library_whatsapp=?, price=?, payment_method=?, payment_reference=?, payment_proof=COALESCE(?,payment_proof), payment_status=CASE WHEN payment_status='approved' THEN payment_status ELSE ? END WHERE id=?`)
          .bind(libraryName, libraryWhatsapp, payment.price, payment.method, payment.reference, payment.proof, payment.status, existing.id).run();
        return reply(request, env, {success:true,duplicate:true,request_id:Number(existing.id),price:payment.price,payment_status:payment.status,
          message: payment.price > 0 ? "طلب الطباعة ودفعك وصلوا للإدارة، وهيتراجع الدفع الأول وبعدين الملف يتبعت للمكتبة." : "طلب الطباعة بتاعك وصل للإدارة قبل كده ولسه بيتنفذ."});
      }
      const inserted = await env.DB.prepare(
        `INSERT INTO print_requests(student_id,material_id,student_name,student_phone,material_title,subject_name,grade,library_name,library_whatsapp,price,payment_method,payment_reference,payment_proof,payment_status)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).bind(session.student_id, materialId, clean(session.name,120), clean(session.phone,40),
        clean(material.title,200), clean(material.subject_name,160),
        clean(material.student_grade || material.subject_grade,80), libraryName, libraryWhatsapp,
        payment.price, payment.method, payment.reference, payment.proof, payment.status).run();
      const requestId = Number(inserted.meta?.last_row_id || 0);
      await notifyAdmins(env, {
        title:'طلب طباعة جديد',
        body:`${clean(session.name,80) || 'طالب'} طلب طباعة «${clean(material.title,120)}»${libraryName ? ` عند ${libraryName}` : ''}${payment.price > 0 ? ` ودفع ${payment.price} جنيه (${payment.method === 'wallet' ? 'محفظة' : 'كاش'}) مستني مراجعة الدفع` : ''}. افتح قسم الطباعة لإتمام الطباعة.`,
        type:'print', link:'settings', important:1, dedupe:`print-request:${requestId}`
      }, 'settings', ctx);
      return reply(request, env, {success:true,request_id:requestId,price:payment.price,payment_status:payment.status,
        message: payment.price > 0 ? "تمام، طلب الطباعة ودفعك وصلوا للإدارة، وهيتراجع الدفع الأول وبعدين الملف يتبعت للمكتبة." : "تمام، طلب الطباعة وصل للإدارة وهي هتبعت الملف نفسه للمكتبة."}, 201);
    }

    // عرض ملف PDF بعد التحقق من صلاحية الطالب وعدم أرشفة المحتوى
    const materialViewMatch = path.match(
      /^\/api\/student\/materials\/(\d+)\/view$/
    );

    if (method === "GET" && materialViewMatch) {
      const materialId = Number(materialViewMatch[1]);

      await ensureArchivedSubjectsTable(env);
      await ensureArchivedMaterialsTable(env);

      const material = await env.DB.prepare(
        `SELECT m.id, m.title, m.is_free, m.file_key
         FROM materials m
         JOIN student_subjects ss ON ss.subject_id = m.subject_id
         WHERE m.id = ?
           AND ss.student_id = ?
           AND m.subject_id NOT IN (
             SELECT subject_id FROM archived_subjects
           )
           AND m.id NOT IN (
             SELECT material_id FROM archived_materials
           )
           AND (m.teacher_admin_id IS NULL OR EXISTS (
             SELECT 1 FROM academy_teacher_profiles tp JOIN student_teacher_requests tr ON tr.teacher_profile_id=tp.id
             WHERE tp.teacher_admin_id=m.teacher_admin_id AND tp.is_active=1 AND tr.student_id=ss.student_id AND tr.status='approved'
           ))`
      )
        .bind(materialId, session.student_id)
        .first();

      if (!material) {
        return reply(
          request,
          env,
          {
            success: false,
            error: "المحتوى غير موجود.",
          },
          404
        );
      }

      const isFree = Number(material.is_free) === 1;
      let hasPurchase = false;

      if (!isFree) {
        const purchase = await env.DB.prepare(
          `SELECT id
           FROM orders
           WHERE student_id = ?
             AND material_id = ?
             AND status IN ('approved', 'completed')
           LIMIT 1`
        )
          .bind(session.student_id, materialId)
          .first();

        hasPurchase = Boolean(purchase);
      }

      if (!isFree && !hasPurchase) {
        return reply(
          request,
          env,
          {
            success: false,
            error: "هذا المحتوى غير متاح. يجب اعتماد طلب الشراء أولاً.",
          },
          403
        );
      }

      const fileKey = clean(material.file_key, 500);

      if (
        !fileKey ||
        !/^(materials|media)\//.test(fileKey) ||
        fileKey.includes("..") ||
        fileKey.includes("\\")
      ) {
        return reply(
          request,
          env,
          {
            success: false,
            error: "لم يتم ربط ملف PDF بهذا المحتوى بعد.",
          },
          404
        );
      }

      if (!env.GITHUB_STORAGE_TOKEN) {
        return reply(
          request,
          env,
          {
            success: false,
            error: "خدمة عرض الملفات غير مهيأة.",
          },
          503
        );
      }

      // The file is served whole. The storage API in front of it ignores Range, and measured
      // against the real 15 MB material, letting PDF.js ask for ranges cost more bytes and far
      // more round trips (45 requests, 12.8 MB) than one whole download. What made a material
      // slow was that every single open re-downloaded all of it, so the bytes are kept at the
      // edge now and the browser is allowed to keep them for ten minutes.
      const servedExtension = fileKey.toLowerCase().split(".").pop();
      const contentTypes = {
        pdf: "application/pdf",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        png: "image/png",
        webp: "image/webp",
      };
      const servedType = contentTypes[servedExtension];
      if (!servedType) {
        return reply(request, env, {success:false,error:"صيغة الملف المرتبط غير مدعومة."}, 415);
      }
      const servedName = servedExtension === "jpeg" ? "jpg" : servedExtension;

      // corsHeaders() carries a lowercase "cache-control: no-store" for API answers. Spreading it
      // next to the capitalised header below sent both, and no-store won, so the browser could
      // never keep the file and every open re-downloaded all of it. Drop it for this route.
      const materialCors = { ...corsHeaders(request, env) };
      delete materialCors["cache-control"];
      const clientHeaders = {
        ...materialCors,
        "Content-Type": servedType,
        "Content-Disposition": `inline; filename="zm-academy-material.${servedName}"`,
        "Cache-Control": "private, max-age=600, must-revalidate",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "cross-origin",
        "Access-Control-Expose-Headers": "Accept-Ranges, Content-Range, Content-Length, ETag",
      };

      // Access was already checked above, so a cache hit can only ever serve a file this
      // student is allowed to open. Keyed by file_key, which is unique per upload.
      const edgeCache = typeof caches !== "undefined" ? caches.default : null;
      const cacheKey = edgeCache
        ? new Request(`${new URL(request.url).origin}/__material-cache/${encodeURIComponent(fileKey)}`, { method: "GET" })
        : null;

      // Kept in this isolate's memory too: the edge cache is not dependable on a workers.dev
      // address, and a file key is unique per upload, so a held copy can never be a stale one.
      const clientEtag = request.headers.get("If-None-Match") || "";
      const held = MATERIAL_MEMORY.get(fileKey);
      if (held && Date.now() - held.at < 600000) {
        if (clientEtag && clientEtag === held.etag) {
          return new Response(null, { status: 304, headers: { ...clientHeaders, ETag: held.etag } });
        }
        if (!request.headers.get("Range")) {
          return new Response(held.bytes, {
            status: 200,
            headers: { ...clientHeaders, ETag: held.etag, "Content-Length": String(held.bytes.byteLength) },
          });
        }
      }

      if (edgeCache && cacheKey) {
        const hit = await edgeCache.match(cacheKey);
        if (hit) {
          const etag = hit.headers.get("ETag") || "";
          if (etag && request.headers.get("If-None-Match") === etag) {
            return new Response(null, { status: 304, headers: { ...clientHeaders, ETag: etag } });
          }
          const cachedBytes = await hit.arrayBuffer();
          return new Response(cachedBytes, {
            status: 200,
            headers: { ...clientHeaders, ETag: etag, "Content-Length": String(cachedBytes.byteLength) },
          });
        }
      }

      const requestedRange = request.headers.get("Range") || "";
      const rangeIsValid = /^bytes=\d*-\d*$/.test(requestedRange);
      const upstreamHeaders = githubHeaders(env, "application/vnd.github.raw");
      if (rangeIsValid) upstreamHeaders.Range = requestedRange;
      if (clientEtag && !rangeIsValid) upstreamHeaders["If-None-Match"] = clientEtag;
      const githubResponse = await fetch(githubContentsUrl(fileKey), {
        method: "GET",
        headers: upstreamHeaders,
      });

      // The phone already holds this exact file: answer without sending it again.
      if (githubResponse.status === 304 && clientEtag) {
        return new Response(null, { status: 304, headers: { ...clientHeaders, ETag: clientEtag } });
      }

      if (!githubResponse.ok) {
        const details = await githubResponse.text();
        console.error(
          "GitHub PDF view error:",
          githubResponse.status,
          details.slice(0, 300)
        );
        return reply(
          request,
          env,
          {
            success: false,
            error: "تعذر جلب ملف المذكرة من التخزين الخاص.",
          },
          502
        );
      }

      // A partial upstream answer is passed through untouched and never cached.
      if (githubResponse.status === 206) {
        const partialHeaders = { ...clientHeaders, "Accept-Ranges": "bytes" };
        for (const headerName of ["Content-Range", "Content-Length", "ETag"]) {
          const headerValue = githubResponse.headers.get(headerName);
          if (headerValue) partialHeaders[headerName] = headerValue;
        }
        return new Response(githubResponse.body, { status: 206, headers: partialHeaders });
      }

      const bytes = await githubResponse.arrayBuffer();
      const etag = githubResponse.headers.get("ETag") || `"zm-${bytes.byteLength}"`;
      MATERIAL_MEMORY.set(fileKey, { bytes, etag, at: Date.now() });
      while (MATERIAL_MEMORY.size > 3 || [...MATERIAL_MEMORY.values()].reduce((n, v) => n + v.bytes.byteLength, 0) > 48 * 1024 * 1024) {
        MATERIAL_MEMORY.delete(MATERIAL_MEMORY.keys().next().value);
      }

      if (edgeCache && cacheKey) {
        const stored = new Response(bytes, {
          headers: { "Content-Type": servedType, ETag: etag, "Cache-Control": "max-age=21600" },
        });
        const putting = edgeCache.put(cacheKey, stored);
        if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(putting);
        else await putting;
      }

      return new Response(bytes, {
        status: 200,
        headers: { ...clientHeaders, ETag: etag, "Content-Length": String(bytes.byteLength) },
      });
    }

    // بيانات الطالب ومواده
    if (method === "GET" && path === "/api/student/me") {
      await ensureArchivedSubjectsTable(env);

      const student = await env.DB.prepare(
        `SELECT id, name, phone, parent_phone,
                grade, school, governorate, created_at
         FROM students
         WHERE id = ?`
      )
        .bind(session.student_id)
        .first();

      // What the student sees follows the grade they are in now. Older enrolments are kept,
      // so a past purchase and a past attempt still resolve; they just stop being this year's list.
      const subjects = await env.DB.prepare(
        `SELECT sub.id, sub.name, sub.grade
         FROM student_subjects ss
         JOIN subjects sub ON sub.id = ss.subject_id
         WHERE ss.student_id = ?
           AND sub.id NOT IN (
             SELECT subject_id FROM archived_subjects
           )
           AND ${arabicNormSql('sub.grade')} = ${arabicNormSql('(SELECT grade FROM students WHERE id = ?)')}
         ORDER BY sub.name`
      )
        .bind(session.student_id, session.student_id)
        .all();

      return reply(request, env, {
        success: true,
        student,
        subjects: subjects.results || [],
      });
    }

    // طلبات الطالب ومشترياته مع تحديد العناصر المخفية
    if (method === "GET" && path === "/api/student/purchases") {
      const rows = await env.DB.prepare(
        `SELECT o.id AS order_id, o.status, o.created_at,
                m.id AS material_id, m.title, m.type,
                m.price,
                sub.name AS subject_name,
                CASE WHEN h.order_id IS NULL THEN 0 ELSE 1 END AS is_hidden
         FROM orders o
         JOIN materials m ON m.id = o.material_id
         JOIN subjects sub ON sub.id = m.subject_id
         LEFT JOIN student_hidden_purchases h
           ON h.order_id = o.id
          AND h.student_id = o.student_id
         WHERE o.student_id = ?
           AND (m.teacher_admin_id IS NULL OR EXISTS (
             SELECT 1 FROM academy_teacher_profiles tp JOIN student_teacher_requests tr ON tr.teacher_profile_id=tp.id
             WHERE tp.teacher_admin_id=m.teacher_admin_id AND tp.is_active=1 AND tr.student_id=o.student_id AND tr.status='approved'
           ))
         ORDER BY o.id DESC`
      )
        .bind(session.student_id)
        .all();

      return reply(request, env, {
        success: true,
        purchases: rows.results || [],
      });
    }

    // حذف الطلب المرفوض أو إخفاء عملية الشراء
    const studentPurchaseDelete = path.match(
      /^\/api\/student\/purchases\/(\d+)$/
    );

    if (method === "DELETE" && studentPurchaseDelete) {
      await ensureStudentHiddenPurchasesTable(env);
      const orderId = Number(studentPurchaseDelete[1]);

      const order = await env.DB.prepare(
        `SELECT id, status
         FROM orders
         WHERE id = ? AND student_id = ?`
      )
        .bind(orderId, session.student_id)
        .first();

      if (!order) {
        return reply(request, env, {
          success: false,
          error: "الطلب غير موجود.",
        }, 404);
      }

      if (order.status === "rejected") {
        await env.DB.prepare(
          `DELETE FROM orders
           WHERE id = ? AND student_id = ? AND status = 'rejected'`
        )
          .bind(orderId, session.student_id)
          .run();

        return reply(request, env, {
          success: true,
          action: "deleted",
          message: "تم حذف الطلب المرفوض.",
        });
      }

      if (order.status === "approved" || order.status === "completed") {
        await env.DB.prepare(
          `INSERT OR IGNORE INTO student_hidden_purchases
           (student_id, order_id)
           VALUES (?, ?)`
        )
          .bind(session.student_id, orderId)
          .run();

        return reply(request, env, {
          success: true,
          action: "hidden",
          message: "تمت إزالة المشتراة من القائمة.",
        });
      }

      return reply(request, env, {
        success: false,
        error: "لا يمكن حذف طلب قيد المراجعة.",
      }, 409);
    }

    // تسجيل خروج الطالب
    if (method === "POST" && path === "/api/student/logout") {
      await env.DB.prepare(
        "DELETE FROM student_sessions WHERE token_hash = ?"
      )
        .bind(session.tokenHash)
        .run();

      return reply(request, env, {
        success: true,
      });
    }

    return reply(
      request,
      env,
      {
        success: false,
        error: "Student endpoint not found.",
      },
      404
    );
  }

  // إنشاء طلب شراء - للطالب المسجل فقط
  if (method === "POST" && path === "/api/orders") {
    const session = await studentSession(request, env);

    if (!session) {
      return reply(
        request,
        env,
        {
          success: false,
          error: "يجب تسجيل الدخول لإنشاء طلب شراء.",
        },
        401
      );
    }

    const body = await readBody(request);
    const materialId = Number(body?.material_id);
    const paymentMethod = clean(body?.payment_method, 30);
    const paymentReference = clean(body?.payment_reference, 100);
    // The proof used to be a typed reference only. A screenshot is optional, capped so a
    // phone photo cannot fill a row, and stored inline with the order.
    const paymentProof = String(body?.payment_proof || "").trim();
    if (paymentProof) {
      if (!/^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(paymentProof)) {
        return reply(request, env, { success: false, error: "صورة إثبات الدفع غير صالحة. اختار صورة JPG أو PNG." }, 400);
      }
      if (paymentProof.length > 2000000) {
        return reply(request, env, { success: false, error: "صورة إثبات الدفع كبيرة. اختار صورة أصغر." }, 400);
      }
    }
    if (!["cash", "wallet"].includes(paymentMethod)) {
      return reply(request, env, { success: false, error: "طريقة الدفع غير صالحة." }, 400);
    }
    await ensureColumn(env, "orders", "payment_method", "TEXT NOT NULL DEFAULT 'cash'");
    await ensureColumn(env, "orders", "payment_reference", "TEXT");
    await ensureColumn(env, "orders", "payment_proof", "TEXT");

    if (!Number.isInteger(materialId) || materialId < 1) {
      return reply(
        request,
        env,
        {
          success: false,
          error: "رقم المحتوى غير صحيح.",
        },
        400
      );
    }

    await ensureArchivedSubjectsTable(env);
    await ensureArchivedMaterialsTable(env);
    await ensureColumn(env, "materials", "teacher_admin_id", "INTEGER");
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS academy_teacher_profiles (id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',photo_url TEXT,contact_url TEXT,is_active INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
    await ensureColumn(env, 'academy_teacher_profiles', 'teacher_admin_id', 'INTEGER');
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS student_teacher_requests (id INTEGER PRIMARY KEY AUTOINCREMENT,student_id INTEGER NOT NULL,teacher_profile_id INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',requested_at TEXT NOT NULL DEFAULT (datetime('now')),reviewed_by INTEGER,reviewed_at TEXT,review_note TEXT,UNIQUE(student_id,teacher_profile_id))").run();

    const material = await env.DB.prepare(
      "SELECT m.id, m.is_free, m.teacher_admin_id FROM materials m JOIN student_subjects ss ON ss.subject_id = m.subject_id WHERE m.id = ? AND ss.student_id = ? AND m.subject_id NOT IN (SELECT subject_id FROM archived_subjects) AND m.id NOT IN (SELECT material_id FROM archived_materials) AND (m.teacher_admin_id IS NULL OR EXISTS (SELECT 1 FROM academy_teacher_profiles tp JOIN student_teacher_requests tr ON tr.teacher_profile_id=tp.id WHERE tp.teacher_admin_id=m.teacher_admin_id AND tp.is_active=1 AND tr.student_id=? AND tr.status='approved'))"
    )
      .bind(materialId, session.student_id, session.student_id)
      .first();

    if (!material) {
      return reply(
        request,
        env,
        {
          success: false,
          error: "المحتوى غير موجود.",
        },
        404
      );
    }

    if (Number(material.is_free) === 1) {
      return reply(
        request,
        env,
        {
          success: false,
          error: "هذا المحتوى مجاني ولا يحتاج إلى طلب شراء.",
        },
        400
      );
    }

    const duplicate = await env.DB.prepare(
      `SELECT id, status
       FROM orders
       WHERE student_id = ?
         AND material_id = ?
         AND status IN ('pending', 'approved', 'completed')
       LIMIT 1`
    )
      .bind(session.student_id, materialId)
      .first();

    if (duplicate) {
      return reply(
        request,
        env,
        {
          success: false,
          code: "ORDER_ALREADY_EXISTS",
          status: duplicate.status,
          error:
            duplicate.status === "pending"
              ? "لديك طلب شراء قيد المراجعة بالفعل."
              : "هذا المحتوى موجود بالفعل ضمن مشترياتك.",
        },
        409
      );
    }

    const result = await env.DB.prepare(
      `INSERT INTO orders (student_id, material_id, status, payment_method, payment_reference, payment_proof)
       SELECT ?, ?, 'pending', ?, ?, ?
       WHERE NOT EXISTS (
         SELECT 1 FROM orders
         WHERE student_id = ?
           AND material_id = ?
           AND status IN ('pending', 'approved', 'completed')
       )`
    )
      .bind(session.student_id, materialId, paymentMethod, paymentReference || null, paymentProof || null, session.student_id, materialId)
      .run();

    if (Number(result.meta?.changes||0)>0) {
      await notifyAdmins(env, {
        title: 'طلب شراء جديد بانتظار الاعتماد',
        body: 'قدّم أحد الطلاب طلب شراء جديدًا. راجع الدفع واعتمده من قسم الطلبات.',
        type: 'payment',
        link: 'orders',
        dedupe: `order:${result.meta?.last_row_id}:pending`
      }, 'orders', ctx);
    }

    if (!(result.meta?.changes || 0)) {
      return reply(
        request,
        env,
        {
          success: false,
          code: "ORDER_ALREADY_EXISTS",
          error: "لديك طلب شراء قيد المراجعة بالفعل.",
        },
        409
      );
    }

    return reply(
      request,
      env,
      {
        success: true,
        order_id: result.meta.last_row_id,
        status: "pending",
      },
      201
    );
  }


  // ==================== PLATFORM EXTENSIONS ====================

  // --- helpers ---
  const nowIso = () => new Date().toISOString();
  const safeJsonParse = (v, fallback) => { try { return JSON.parse(v); } catch { return fallback; } };
  const asInt = (v, d=0) => { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : d; };
  const validateExamInput = (b) => {
    const duration = b?.duration_minutes === '' || b?.duration_minutes == null ? null : Number(b.duration_minutes);
    const attempts = b?.attempts_allowed === '' || b?.attempts_allowed == null ? 1 : Number(b.attempts_allowed);
    const status = clean(b?.status || 'draft', 20);
    if (duration !== null && (!Number.isInteger(duration) || duration < 1 || duration > 600)) return 'مدة الاختبار يجب أن تكون من 1 إلى 600 دقيقة';
    if (!Number.isInteger(attempts) || attempts < 1 || attempts > 20) return 'عدد المحاولات يجب أن يكون من 1 إلى 20';
    if (!['draft','pending_review','rejected','published','closed','archived'].includes(status)) return 'حالة الاختبار غير صالحة';
    const starts = b?.starts_at ? Date.parse(b.starts_at) : null;
    const ends = b?.ends_at ? Date.parse(b.ends_at) : null;
    if (b?.starts_at && !Number.isFinite(starts)) return 'تاريخ بداية الاختبار غير صالح';
    if (b?.ends_at && !Number.isFinite(ends)) return 'تاريخ نهاية الاختبار غير صالح';
    if (starts !== null && ends !== null && ends <= starts) return 'يجب أن يكون موعد النهاية بعد موعد البداية';
    return null;
  };
  const normalizeStudentPreferences = (value) => {
    const raw=value&&typeof value==='object'&&!Array.isArray(value)?value:{};
    const prefs={};
    if(['dark','light'].includes(raw.mode)) prefs.mode=raw.mode;
    for (const key of ['primary','secondary','background','surface','text','muted']) {
      if(typeof raw[key]==='string' && /^#[0-9a-fA-F]{6}$/.test(raw[key])) prefs[key]=raw[key];
    }
    if(['normal','large','xlarge'].includes(raw.fontSize)) prefs.fontSize=raw.fontSize;
    return prefs;
  };
  const validateExamQuestion = (b) => {
    const type = clean(b?.type, 20);
    const question = clean(b?.question_text, 4000);
    const points = b?.points == null || b?.points === '' ? 1 : Number(b.points);
    // Ziad's rule: no true/false questions anywhere. The editor no longer offers them and the server
    // refuses them by hand too, so the rule cannot be broken through the API.
    if (type === 'true_false') return 'أسئلة صح/خطأ ممنوعة. النوعان المسموحان: اختيار من متعدد ومقالي.';
    if (!['mcq','essay'].includes(type)) return 'نوع السؤال غير صالح';
    if (!question) return 'نص السؤال مطلوب';
    if (!Number.isFinite(points) || points <= 0 || points > 1000) return 'درجة السؤال يجب أن تكون أكبر من صفر وحتى 1000';
    if (type === 'mcq' && (!Array.isArray(b?.options) || b.options.length < 2)) return 'سؤال الاختيار من متعدد يحتاج إلى اختيارين على الأقل';
    return null;
  };
  async function ensureColumn(env, table, column, ddl) {
    // Verify live D1 schema before altering it. Swallowing every ALTER error
    // allowed later SELECT statements to fail with an opaque internal 500.
    const allowedTables = new Set(['admin_users','students','parents','orders','materials','subjects','ads','exam_attempts','student_material_progress','teacher_applications','academy_teacher_profiles','exams']);
    if (!allowedTables.has(table) || !/^[a-z_]+$/.test(column)) throw new Error('Unsupported schema migration target.');
    const inspect = async () => (await tableColumns(env, table)).map((name) => ({ name }));
    let columns = await inspect();
    if (!columns.length) {
      // Core tables must exist before extending them. Optional tables such as
      // exam_attempts may be created later in this same schema bootstrap.
      if (['admin_users','students','orders','materials','subjects'].includes(table)) {
        throw new Error(`Required database table is missing: ${table}. Check the base D1 schema before serving requests.`);
      }
      return false;
    }
    if (columns.some(item => item.name === column)) return true;
    try {
      await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`).run();
      knownSchemaSet(env.DB).add(`${table}.${column}`);
      const cachedTables = tableColumnsPromises.get(env.DB);
      if (cachedTables && cachedTables.has(table)) {
        const names = await cachedTables.get(table).catch(() => null);
        if (names && !names.includes(column)) names.push(column);
      }
    } catch (error) {
      const message = String(error?.message || error);
      // Another isolate created this exact column first: that is success, not a failure.
      if (/duplicate column|already exists/i.test(message)) {
        forgetTableColumns(env, table);
        knownSchemaSet(env.DB).add(`${table}.${column}`);
        return true;
      }
      forgetTableColumns(env, table);
      columns = await inspect();
      if (!columns.some(item => item.name === column)) {
        console.error('SCHEMA_COLUMN_MIGRATION_ERROR:', {table,column,message});
        throw new Error(`Database schema is missing ${table}.${column}; migration failed.`);
      }
    }
    columns = await inspect();
    if (!columns.some(item => item.name === column)) throw new Error(`Database schema verification failed for ${table}.${column}.`);
    return true;
  }
  async function runSchemaStatements(env, statements, logLabel, what) {
    if (!statements.length) return;
    try {
      await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)));
      return;
    } catch (error) {
      // Fall back to one statement at a time so the failing statement is reported the same way as before.
      for (let i = 0; i < statements.length; i++) {
        try {
          await env.DB.prepare(statements[i]).run();
        } catch (inner) {
          // A concurrent cold isolate can create the same table or column a moment before
          // this statement runs. That is success for an idempotent bootstrap, not a failure.
          if (/already exists|duplicate column/i.test(String(inner?.message || inner))) continue;
          console.error(logLabel + ':', { statement: i + 1, message: inner?.message || String(inner) });
          throw new Error(`Platform database setup failed while creating schema ${what} ${i + 1}.`);
        }
      }
    }
  }
  async function ensurePlatformSchemaUncached(env) {
    // Core extensions on existing tables. They run together, and only after the
    // table group below has been created, so a cold isolate pays a couple of
    // database round trips instead of one per statement.
    const columnJobs = [
      ['admin_users', 'display_name', 'TEXT'],
      ['admin_users', 'email', 'TEXT'],
      ['admin_users', 'role', "TEXT DEFAULT 'super_admin'"],
      ['admin_users', 'is_active', 'INTEGER NOT NULL DEFAULT 1'],
      ['admin_users', 'last_login_at', 'TEXT'],
      ['admin_users', 'created_at', 'TEXT'],
      ['students', 'is_active', 'INTEGER NOT NULL DEFAULT 1'],
      ['students', 'approval_status', "TEXT NOT NULL DEFAULT 'approved'"],
      ['students', 'created_at', 'TEXT'],
      ['students', 'updated_at', 'TEXT'],
      ['orders', 'review_note', 'TEXT'],
      ['orders', 'reviewed_at', 'TEXT'],
      ['orders', 'reviewed_by', 'TEXT'],
      ['materials', 'is_archived', 'INTEGER NOT NULL DEFAULT 0'],
      ['subjects', 'is_archived', 'INTEGER NOT NULL DEFAULT 0'],
      ['exam_attempts', 'question_order_json', 'TEXT'],
      ['students', 'archived_at', 'TEXT'],
      ['parents', 'archived_at', 'TEXT'],
      ['admin_users', 'archived_at', 'TEXT']
    ];

    const stmts = [
      `CREATE TABLE IF NOT EXISTS platform_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL DEFAULT (datetime('now')), updated_by TEXT)`,
      `CREATE TABLE IF NOT EXISTS roles (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, label TEXT NOT NULL, description TEXT DEFAULT '', is_system INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
      `CREATE TABLE IF NOT EXISTS role_permissions (id INTEGER PRIMARY KEY AUTOINCREMENT, role_id INTEGER NOT NULL, permission TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(role_id, permission))`,
      `CREATE TABLE IF NOT EXISTS admin_user_roles (id INTEGER PRIMARY KEY AUTOINCREMENT, admin_user_id INTEGER NOT NULL, role_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(admin_user_id, role_id))`,
      `CREATE TABLE IF NOT EXISTS audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, actor_type TEXT NOT NULL, actor_id INTEGER, actor_label TEXT, action TEXT NOT NULL, entity_type TEXT, entity_id TEXT, details_json TEXT, ip TEXT, user_agent TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
      `CREATE TABLE IF NOT EXISTS page_drafts (id INTEGER PRIMARY KEY AUTOINCREMENT, page_key TEXT NOT NULL UNIQUE, title TEXT NOT NULL, content_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL DEFAULT (datetime('now')), updated_by TEXT)`,
      `CREATE TABLE IF NOT EXISTS page_published (id INTEGER PRIMARY KEY AUTOINCREMENT, page_key TEXT NOT NULL UNIQUE, title TEXT NOT NULL, content_json TEXT NOT NULL DEFAULT '{}', published_at TEXT NOT NULL DEFAULT (datetime('now')), published_by TEXT)`,
      `CREATE TABLE IF NOT EXISTS page_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, page_key TEXT NOT NULL, title TEXT NOT NULL, content_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'published', created_at TEXT NOT NULL DEFAULT (datetime('now')), created_by TEXT)`,
      `CREATE TABLE IF NOT EXISTS student_preferences (student_id INTEGER PRIMARY KEY, preferences_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
      `CREATE TABLE IF NOT EXISTS parents (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT, phone TEXT, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
      `CREATE TABLE IF NOT EXISTS parent_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, parent_id INTEGER NOT NULL, token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
      `CREATE TABLE IF NOT EXISTS parent_student_links (id INTEGER PRIMARY KEY AUTOINCREMENT, parent_id INTEGER NOT NULL, student_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', requested_at TEXT NOT NULL DEFAULT (datetime('now')), reviewed_at TEXT, reviewed_by TEXT, note TEXT, UNIQUE(parent_id, student_id))`,
      `CREATE TABLE IF NOT EXISTS notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'general', audience_type TEXT NOT NULL DEFAULT 'all', audience_value TEXT, scheduled_at TEXT, sent_at TEXT, created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), is_important INTEGER NOT NULL DEFAULT 0)`,
      `CREATE TABLE IF NOT EXISTS notification_reads (id INTEGER PRIMARY KEY AUTOINCREMENT, notification_id INTEGER NOT NULL, user_type TEXT NOT NULL, user_id INTEGER NOT NULL, read_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(notification_id, user_type, user_id))`,
      `CREATE TABLE IF NOT EXISTS ads (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT, image_url TEXT, link_url TEXT, cta_text TEXT, placement TEXT NOT NULL DEFAULT 'home', placements TEXT, size TEXT, audience_type TEXT NOT NULL DEFAULT 'all', audience_value TEXT, priority INTEGER NOT NULL DEFAULT 0, starts_at TEXT, ends_at TEXT, is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
      `CREATE TABLE IF NOT EXISTS ad_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ad_id INTEGER NOT NULL, event_type TEXT NOT NULL, user_type TEXT, user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
      `CREATE TABLE IF NOT EXISTS exams (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT, subject_id INTEGER, grade TEXT, status TEXT NOT NULL DEFAULT 'draft', duration_minutes INTEGER, attempts_allowed INTEGER DEFAULT 1, starts_at TEXT, ends_at TEXT, shuffle_questions INTEGER NOT NULL DEFAULT 0, show_results INTEGER NOT NULL DEFAULT 1, created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
      `CREATE TABLE IF NOT EXISTS exam_questions (id INTEGER PRIMARY KEY AUTOINCREMENT, exam_id INTEGER NOT NULL, type TEXT NOT NULL, question_text TEXT NOT NULL, options_json TEXT, correct_answer_json TEXT, points REAL NOT NULL DEFAULT 1, order_index INTEGER NOT NULL DEFAULT 0, explanation TEXT)`,
      `CREATE TABLE IF NOT EXISTS exam_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, exam_id INTEGER NOT NULL, student_id INTEGER NOT NULL, started_at TEXT NOT NULL DEFAULT (datetime('now')), submitted_at TEXT, score REAL, max_score REAL, status TEXT NOT NULL DEFAULT 'in_progress', answers_json TEXT, question_order_json TEXT, feedback_json TEXT, graded_by TEXT, graded_at TEXT)`,
      `CREATE TABLE IF NOT EXISTS ai_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, actor_type TEXT NOT NULL, actor_id INTEGER, tool TEXT NOT NULL, prompt_preview TEXT, response_status TEXT, tokens_estimate INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
      `CREATE TABLE IF NOT EXISTS attendance_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, grade TEXT NOT NULL, subject_id INTEGER, session_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`,
      `CREATE TABLE IF NOT EXISTS attendance_records (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL, student_id INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('present','absent','late','excused')), note TEXT NOT NULL DEFAULT '', marked_by TEXT, marked_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(session_id,student_id))`,
      `CREATE TABLE IF NOT EXISTS backup_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, status TEXT NOT NULL, details_json TEXT, created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`
    ];
    await runSchemaStatements(env, stmts, 'PLATFORM_SCHEMA_TABLE_ERROR', 'table group item');
    const idx = [
      `CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_page_versions_key ON page_versions(page_key, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_parent_sessions_parent ON parent_sessions(parent_id)`,
      `CREATE INDEX IF NOT EXISTS idx_parent_links_parent ON parent_student_links(parent_id)`,
      `CREATE INDEX IF NOT EXISTS idx_exam_questions_exam ON exam_questions(exam_id)`,
      `CREATE INDEX IF NOT EXISTS idx_exam_attempts_exam_student ON exam_attempts(exam_id, student_id)`,
      `CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_attendance_sessions_date ON attendance_sessions(session_date DESC, grade)`,
      `CREATE INDEX IF NOT EXISTS idx_attendance_records_student ON attendance_records(student_id, session_id)`
    ];
    await Promise.all([
      Promise.all(columnJobs.map(([table, column, ddl]) => ensureColumn(env, table, column, ddl))),
      runSchemaStatements(env, idx, 'PLATFORM_SCHEMA_INDEX_ERROR', 'index'),
      (async () => {
        try {
          await env.DB.prepare(`INSERT OR IGNORE INTO roles (id,name,label,description,is_system) VALUES (1,'super_admin','Super Admin','Full access',1),(2,'admin','Admin','Administrative access',1),(3,'content_manager','Content Manager','Manage content',1),(4,'teacher','Teacher','Manage exams/content',1),(5,'support','Support','Support and requests',1)`).run();
        } catch (error) {
          console.error('PLATFORM_SCHEMA_ROLE_SEED_ERROR:', error?.message || String(error));
          throw new Error('Platform database setup failed while initializing default roles.');
        }
      })()
    ]);
  }
  // كل isolate بارد كان بيشغّل الـ DDL كله أول طلب. لما طلبين يوصلوا في نفس اللحظة على
  // isolateين مختلفين، الـ DDL بيتصادم على D1 وواحد منهم بيرجع 500. بعد أول تشغيل ناجح
  // بنسيب علامة في platform_settings، فأي isolate جديد بيعمل قراءة واحدة صغيرة وبلا DDL.
  // لو ضفت DDL جديد في ensurePlatformSchemaUncached، غيّر اسم العلامة عشان يشتغل تاني.
  const TRANSIENT_SCHEMA_ERROR = /locked|busy|D1_ERROR|transaction|too many|timeout|temporarily|internal error/i;
  // بصمة الـ DDL نفسه: أي تعديل في ensurePlatformSchemaUncached بيغيّر البصمة، فالعلامة
  // القديمة مش بتتقرأ والبوتستراب بيشتغل مرة واحدة تاني. مفيش رقم إصدار يتنسى يتحدّث.
  function platformSchemaMarker() {
    try {
      const source = String(ensurePlatformSchemaUncached);
      if (!source || source.length < 200) return 'schema_ready_v1';
      let hash = 2166136261;
      for (let i = 0; i < source.length; i += 1) {
        hash ^= source.charCodeAt(i);
        hash = Math.imul(hash, 16777619) >>> 0;
      }
      return 'schema_ready_' + hash.toString(16);
    } catch (error) {
      return 'schema_ready_v1';
    }
  }
  async function platformSchemaMarked(env, marker) {
    try {
      const row = await env.DB.prepare('SELECT value_json FROM platform_settings WHERE key=?').bind(marker).first();
      return Boolean(row);
    } catch (error) {
      // platform_settings نفسه لسه مش موجود: لازم البوتستراب الكامل يشتغل.
      return false;
    }
  }
  async function runSchemaWithRetry(run) {
    try {
      return await run();
    } catch (error) {
      if (!TRANSIENT_SCHEMA_ERROR.test(String(error?.message || error))) throw error;
      await new Promise((resolve) => setTimeout(resolve, 150));
      return await run();
    }
  }
  async function ensurePlatformSchema(env) {
    let ready = platformSchemaPromises.get(env.DB);
    if (ready) return ready;
    ready = (async () => {
      const marker = platformSchemaMarker();
      if (await platformSchemaMarked(env, marker)) return;
      await runSchemaWithRetry(() => ensurePlatformSchemaUncached(env));
      try {
        await env.DB.prepare("INSERT OR IGNORE INTO platform_settings(key,value_json,updated_at) VALUES(?,?,datetime('now'))")
          .bind(marker, JSON.stringify({ ready: true, at: new Date().toISOString() }))
          .run();
      } catch (error) {
        console.error('PLATFORM_SCHEMA_MARKER_ERROR:', error?.message || String(error));
      }
    })().catch((error) => {
      platformSchemaPromises.delete(env.DB);
      throw error;
    });
    platformSchemaPromises.set(env.DB, ready);
    return ready;
  }
  async function logAudit(env, entry) {
    try {
      await ensurePlatformSchema(env);
      await env.DB.prepare(`INSERT INTO audit_logs (actor_type,actor_id,actor_label,action,entity_type,entity_id,details_json,ip,user_agent,created_at) VALUES (?,?,?,?,?,?,?,?,?,datetime('now'))`)
        .bind(entry.actor_type||'system', entry.actor_id||null, entry.actor_label||null, entry.action||'unknown', entry.entity_type||null, entry.entity_id!=null?String(entry.entity_id):null, entry.details_json?JSON.stringify(entry.details_json):null, entry.ip||null, entry.user_agent||null).run();
    } catch(e) { console.error('audit', e.message); }
  }
  // ---- moving between grades is a request the academy answers ----
  // The student asks and waits; the row here is the request. Nothing on the student's record
  // moves until an admin approves, and the approval is the only place students.grade is written
  // by a move, so a pending request can never half-apply.
  async function ensureGradeRequests(env) {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS student_grade_requests (id INTEGER PRIMARY KEY AUTOINCREMENT,student_id INTEGER NOT NULL,from_grade TEXT NOT NULL DEFAULT '',to_grade TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','declined')),requested_at TEXT NOT NULL DEFAULT (datetime('now')),reviewed_by INTEGER,reviewed_at TEXT,review_note TEXT)`).run();
    await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_student_grade_requests_status ON student_grade_requests(status,id DESC)`).run();
  }
  // Which grades the academy actually offers: the ones that have subjects. Everything else is
  // a grade a student cannot ask for, and every option carries its own honest count.
  async function gradeOptionsForStudent(env, studentId) {
    await ensureArchivedSubjectsTable(env);
    await ensureGradeRequests(env);
    const studentRow = await env.DB.prepare('SELECT id,name,grade FROM students WHERE id=?').bind(studentId).first();
    const currentGrade = clean(studentRow?.grade, 80);
    const subjectRows = await env.DB.prepare(`SELECT id,name,grade FROM subjects WHERE TRIM(COALESCE(grade,''))<>'' AND id NOT IN (SELECT subject_id FROM archived_subjects) ORDER BY grade,name`).all();
    const teacherRows = await env.DB.prepare(`SELECT id,display_name,grade FROM academy_teacher_profiles WHERE is_active=1 LIMIT 200`).all();
    const examRows = await env.DB.prepare(`SELECT grade,COUNT(*) AS n FROM exams WHERE status='published' GROUP BY grade`).all();
    const grades = [];
    for (const row of subjectRows.results || []) {
      const grade = clean(row.grade, 80);
      let bucket = grades.find(x => sameGrade(x.grade, grade));
      if (!bucket) { bucket = { grade, subjects: [] }; grades.push(bucket); }
      const subjectName = clean(row.name, 120);
      if (subjectName && !bucket.subjects.includes(subjectName)) bucket.subjects.push(subjectName);
    }
    for (const bucket of grades) {
      const teachers = (teacherRows.results || []).filter(t => !clean(t.grade, 120) || gradeListedIn(t.grade, bucket.grade));
      bucket.subjects_count = bucket.subjects.length;
      bucket.teachers_count = teachers.length;
      bucket.exams_count = (examRows.results || []).filter(e => sameGrade(e.grade, bucket.grade)).reduce((sum, e) => sum + Number(e.n || 0), 0);
      bucket.current = sameGrade(bucket.grade, currentGrade);
      bucket.has_teachers = teachers.length > 0;
      bucket.empty_note = teachers.length ? null : 'الصف ده فيه مواد، بس مفيش مدرس معتمد عليه لسه.';
    }
    const requestRow = await env.DB.prepare(`SELECT id,from_grade,to_grade,status,requested_at,reviewed_at,review_note FROM student_grade_requests WHERE student_id=? ORDER BY id DESC LIMIT 1`).bind(studentId).first();
    const pending = requestRow && requestRow.status === 'pending' ? requestRow : null;
    return {
      current_grade: currentGrade,
      grades,
      request: requestRow ? { id: Number(requestRow.id), from_grade: clean(requestRow.from_grade, 80), to_grade: clean(requestRow.to_grade, 80), status: requestRow.status, requested_at: requestRow.requested_at, reviewed_at: requestRow.reviewed_at, review_note: clean(requestRow.review_note, 240) } : null,
      can_request: !pending,
      pending_request_id: pending ? Number(pending.id) : null
    };
  }
  async function approveGradeRequest(env, request, admin, requestId, ctx) {
    await ensureGradeRequests(env);
    const row = await env.DB.prepare('SELECT id,student_id,from_grade,to_grade,status FROM student_grade_requests WHERE id=?').bind(requestId).first();
    if (!row) return { status: 404, body: { success:false, error:'طلب نقل الصف غير موجود.' } };
    if (row.status !== 'pending') return { status: 409, body: { success:false, error:'الطلب ده تم الرد عليه قبل كده.' } };
    const student = await env.DB.prepare('SELECT id,name,grade FROM students WHERE id=?').bind(row.student_id).first();
    if (!student) return { status: 404, body: { success:false, error:'حساب الطالب غير موجود.' } };
    const target = clean(row.to_grade, 80);
    await ensureArchivedSubjectsTable(env);
    const offered = await env.DB.prepare(`SELECT id FROM subjects WHERE ${arabicNormSql('grade')}=${arabicNormSql('?')} AND id NOT IN (SELECT subject_id FROM archived_subjects) LIMIT 1`).bind(target).first();
    if (!offered) return { status: 409, body: { success:false, error:'الصف المطلوب مش متاح في الأكاديمية دلوقتي.' } };
    const previousGrade = clean(student.grade, 80);
    await env.DB.prepare('UPDATE students SET grade=? WHERE id=?').bind(target, student.id).run();
    // The new grade's subjects are added so its materials and exams show up. The old enrolments
    // stay exactly where they are: every past attempt keeps the exam, grade and teacher it was
    // made under, and a purchase keeps its access.
    await env.DB.prepare(`INSERT INTO student_subjects(student_id,subject_id) SELECT ?, s.id FROM subjects s WHERE ${arabicNormSql('s.grade')}=${arabicNormSql('?')} AND s.id NOT IN (SELECT subject_id FROM archived_subjects) AND NOT EXISTS (SELECT 1 FROM student_subjects ss WHERE ss.student_id=? AND ss.subject_id=s.id)`).bind(student.id, target, student.id).run();
    await env.DB.prepare("UPDATE student_grade_requests SET status='approved',reviewed_by=?,reviewed_at=datetime('now') WHERE id=?").bind(admin.id, row.id).run();
    await logAudit(env, { actor_type:'admin', actor_id:admin.id, actor_label:admin.display_name||admin.username, action:'student.grade.change', entity_type:'student', entity_id:student.id, details_json:{ from: previousGrade, to: target, request_id: Number(row.id), approved_by: admin.username||'' }, ip: request.headers.get('cf-connecting-ip')||null });
    try {
      await notifyUsers(env, [{ type:'student', id:Number(student.id) }], {
        title:'تمت الموافقة على نقل صفك',
        body:`وافقت الإدارة على نقل صفك من ${previousGrade||'صفك الحالي'} إلى ${target}. هتلاقي مواد واختبارات الصف الجديد في لوحتك، ونتائجك القديمة زي ما هي.`,
        type:'account', link:'dashboard', dedupe:`grade-move-approved:${Number(row.id)}`
      }, ctx);
    } catch (error) { console.error('GRADE_MOVE_NOTIFY_FAILED', error?.message || error); }
    return { status: 200, body: { success:true, request_id:Number(row.id), student_id:Number(student.id), grade:target, previous_grade:previousGrade } };
  }
  async function requireAdminRole(request, env, perm=null) {
    const session = await adminSession(request, env);
    if (!session) return { error: reply(request, env, {success:false,error:'Unauthorized'}, 401) };
    await ensurePlatformSchema(env);
    const admin = await env.DB.prepare(`SELECT id, username, display_name, email, role, is_active FROM admin_users WHERE id=?`).bind(session.admin_id).first();
    if (!admin || Number(admin.is_active) === 0) return { error: reply(request, env, {success:false,error:'Account disabled'}, 403) };
    const role = Object.prototype.hasOwnProperty.call(ADMIN_PERMS, admin.role) ? admin.role : 'invalid';
    if (perm && !hasPerm(role, perm)) return { error: reply(request, env, {success:false,error:'Forbidden'}, 403) };
    return { session, admin: {...admin, role} };
  }
  // ---- Per-user data view, archive, and permanent delete ----
  // A person lives in one of three tables: students, parents, or admin_users with
  // role 'teacher'. Archive keeps every record and blocks login; restore returns
  // the account to working order, including the device it was signed in on.
  // Permanent delete is offered only for an archived account, and it removes
  // exactly the rows the data view listed.
  const ACCOUNT_KINDS = {
    student: { table: 'students', label: 'طالب' },
    parent: { table: 'parents', label: 'ولي أمر' },
    teacher: { table: 'admin_users', label: 'مدرس' }
  };
  const ACCOUNT_MANAGER_ROLES = ['super_admin', 'admin'];

  async function ensureAccountArchiveColumns(env) {
    for (const table of ['students', 'parents', 'admin_users']) {
      await ensureColumn(env, table, 'archived_at', 'TEXT');
    }
  }

  async function readAccount(env, type, id) {
    if (!ACCOUNT_KINDS[type]) return null;
    await ensureAccountArchiveColumns(env);
    if (type === 'student') {
      return await env.DB.prepare(`SELECT id,name,phone,parent_phone,grade,school,governorate,created_at,
        COALESCE(is_active,1) AS is_active, COALESCE(approval_status,'approved') AS approval_status, archived_at
        FROM students WHERE id=?`).bind(id).first();
    }
    if (type === 'parent') {
      return await env.DB.prepare(`SELECT id,name,username,phone,email,created_at,COALESCE(is_active,1) AS is_active,
        COALESCE(approval_status,'approved') AS approval_status, archived_at
        FROM parents WHERE id=?`).bind(id).first();
    }
    return await env.DB.prepare(`SELECT id,username,display_name,email,created_at,COALESCE(is_active,1) AS is_active,
      archived_at FROM admin_users WHERE id=? AND role='teacher'`).bind(id).first();
  }

  async function safeRows(env, sql, ...binds) {
    try {
      const result = await env.DB.prepare(sql).bind(...binds).all();
      return result.results || [];
    } catch {
      return [];
    }
  }

  async function existingTables(env) {
    try {
      const result = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
      return new Set((result.results || []).map((row) => String(row.name)));
    } catch {
      return new Set();
    }
  }

  // One ordered list of everything a person's account owns. The data view shows
  // the non-empty entries as "what will be removed", and the delete runs the same
  // list, so nothing is dropped that was not shown first.
  function accountDependents(type, id) {
    const entries = [];
    if (type === 'student') {
      entries.push({ label: 'جلسات الدخول', table: 'student_sessions', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'الأجهزة المعتمدة', table: 'account_devices', where: "account_type='student' AND account_id=?", binds: [id] });
      entries.push({ label: 'أجهزة مسجلة قديمة', table: 'student_devices', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'بيانات الدخول (اسم المستخدم وكلمة المرور)', table: 'student_accounts', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'طلبات استعادة كلمة المرور', table: 'password_reset_requests', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'الصورة الشخصية', table: 'student_photos', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'تقدّم الدراسة', table: 'student_material_progress', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'المفضلة', table: 'student_favorites', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'أيام النشاط', table: 'student_activity_days', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'مشتريات مخفية', table: 'student_hidden_purchases', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'التفضيلات', table: 'student_preferences', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'الملف العام', table: 'student_public_profiles', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'طلبات المواد', table: 'student_subject_orders', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'المواد المسجل بها', table: 'student_subjects', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'طلبات الانضمام للمدرسين', table: 'student_teacher_requests', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'روابط ولي الأمر', table: 'parent_student_links', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'سجلات الحضور', table: 'attendance_records', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'نتائج الاختبارات', table: 'exam_attempts', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'رسائل المدرسين', table: 'academy_teacher_messages', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'الطلبات والمدفوعات', table: 'orders', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'إعجابات المنشورات', table: 'academy_post_likes', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'تعليقات المنشورات', table: 'academy_post_comments', where: 'student_id=?', binds: [id] });
      entries.push({ label: 'قراءة الإشعارات', table: 'notification_reads', where: "user_type='student' AND user_id=?", binds: [id] });
      entries.push({ label: 'سجل مساعد الذكاء الاصطناعي', table: 'ai_logs', where: "actor_type='student' AND actor_id=?", binds: [id] });
      entries.push({ label: 'ملف الطالب نفسه', table: 'students', where: 'id=?', binds: [id] });
    } else if (type === 'parent') {
      entries.push({ label: 'جلسات الدخول', table: 'parent_sessions', where: 'parent_id=?', binds: [id] });
      entries.push({ label: 'الأجهزة المعتمدة', table: 'account_devices', where: "account_type='parent' AND account_id=?", binds: [id] });
      entries.push({ label: 'روابط الأبناء', table: 'parent_student_links', where: 'parent_id=?', binds: [id] });
      entries.push({ label: 'قراءة الإشعارات', table: 'notification_reads', where: "user_type='parent' AND user_id=?", binds: [id] });
      entries.push({ label: 'ملف ولي الأمر نفسه', table: 'parents', where: 'id=?', binds: [id] });
    } else if (type === 'teacher') {
      entries.push({ label: 'جلسات الدخول', table: 'admin_sessions', where: 'admin_id=?', binds: [id] });
      entries.push({ label: 'الأجهزة المعتمدة', table: 'account_devices', where: "account_type='teacher' AND account_id=?", binds: [id] });
      entries.push({ label: 'الإسنادات (الصفوف والمواد)', table: 'teacher_assignments', where: 'teacher_admin_id=?', binds: [id] });
      entries.push({ label: 'طلبات إضافة المحتوى', table: 'teacher_content_submissions', where: 'teacher_admin_id=?', binds: [id] });
      entries.push({ label: 'طلبات حذف المحتوى', table: 'teacher_content_deletion_requests', where: 'teacher_admin_id=?', binds: [id] });
      entries.push({ label: 'طلبات انضمام الطلاب إليه', table: 'student_teacher_requests', where: 'teacher_profile_id IN (SELECT id FROM academy_teacher_profiles WHERE teacher_admin_id=?)', binds: [id] });
      entries.push({ label: 'رسائل الطلاب', table: 'academy_teacher_messages', where: 'teacher_id IN (SELECT id FROM academy_teacher_profiles WHERE teacher_admin_id=?)', binds: [id] });
      entries.push({ label: 'الملف التعريفي في دليل المدرسين', table: 'academy_teacher_profiles', where: 'teacher_admin_id=?', binds: [id] });
      entries.push({ label: 'الأدوار المرتبطة بالحساب', table: 'admin_user_roles', where: 'admin_user_id=?', binds: [id] });
      entries.push({ label: 'حساب المدرس نفسه', table: 'admin_users', where: "id=? AND role='teacher'", binds: [id] });
    }
    return entries;
  }

  async function accountRemovalList(env, type, id, tables) {
    const removal = [];
    for (const entry of accountDependents(type, id)) {
      if (!tables.has(entry.table)) continue;
      const found = await safeRows(env, `SELECT COUNT(*) AS n FROM ${entry.table} WHERE ${entry.where}`, ...entry.binds);
      const count = Number(found[0]?.n || 0);
      if (count > 0) removal.push({ label: entry.label, count });
    }
    return removal;
  }

  async function deleteAccountRows(env, type, id, tables) {
    const statements = [];
    for (const entry of accountDependents(type, id)) {
      if (!tables.has(entry.table)) continue;
      statements.push(env.DB.prepare(`DELETE FROM ${entry.table} WHERE ${entry.where}`).bind(...entry.binds));
    }
    if (statements.length) await env.DB.batch(statements);
  }

  const accountDate = (value) => {
    const text = String(value || '').replace('T', ' ').trim();
    return text ? text.slice(0, 16) : '-';
  };

  async function accountDataView(env, type, id) {
    const kind = ACCOUNT_KINDS[type];
    if (!kind) return null;
    const account = await readAccount(env, type, id);
    if (!account) return null;
    const tables = await existingTables(env);
    const profile = [];
    const groups = [];
    const notes = [];
    const addGroup = (label, items, note) => {
      if (items && items.length) groups.push({ label, items, note: note || '' });
    };
    const archived = Boolean(account.archived_at);
    const statusLabel = archived ? 'مؤرشف' : (Number(account.is_active) === 0 ? 'موقوف' : 'نشط');
    const approvalLabel = account.approval_status === 'pending' ? 'قيد المراجعة' : (account.approval_status === 'rejected' ? 'مرفوض' : 'مقبول');

    if (type === 'student') {
      profile.push({ label: 'الاسم', value: account.name || '-' });
      profile.push({ label: 'الصف', value: account.grade || '-' });
      profile.push({ label: 'هاتف الطالب', value: account.phone || '-' });
      profile.push({ label: 'هاتف ولي الأمر', value: account.parent_phone || '-' });
      profile.push({ label: 'المدرسة', value: account.school || '-' });
      profile.push({ label: 'المحافظة', value: account.governorate || '-' });
      profile.push({ label: 'تاريخ التسجيل', value: accountDate(account.created_at) });
      profile.push({ label: 'الحالة', value: `${statusLabel} · ${approvalLabel}` });

      const logins = await safeRows(env, 'SELECT username, created_at FROM student_accounts WHERE student_id=?', id);
      const sessionCount = (await safeRows(env, 'SELECT COUNT(*) AS n FROM student_sessions WHERE student_id=?', id))[0]?.n || 0;
      addGroup('الدخول والجلسات', [
        ...logins.map((row) => ({ label: 'اسم المستخدم', value: String(row.username || '-') })),
        { label: 'جلسات مفتوحة', value: String(Number(sessionCount)) }
      ]);

      const devices = await safeRows(env, "SELECT device_name,status,created_at FROM account_devices WHERE account_type='student' AND account_id=? ORDER BY id DESC LIMIT 20", id);
      addGroup('الأجهزة', devices.map((row) => ({ label: String(row.device_name || 'جهاز'), value: `${String(row.status || '')} · ${accountDate(row.created_at)}` })));

      const orders = await safeRows(env, 'SELECT o.*, m.title AS material_title, m.price AS material_price FROM orders o LEFT JOIN materials m ON m.id=o.material_id WHERE o.student_id=? ORDER BY o.id DESC LIMIT 50', id);
      addGroup('الطلبات والمدفوعات', orders.map((row) => ({
        label: `#${row.id} · ${String(row.material_title || 'محتوى محذوف')}`,
        value: `${String(row.status || '')}${row.material_price != null ? ` · ${row.material_price} جنيه` : ''}${row.payment_method ? ` · ${row.payment_method}` : ''} · ${accountDate(row.created_at)}`
      })));

      const results = await safeRows(env, 'SELECT a.id,a.score,a.max_score,a.status,a.submitted_at,e.title FROM exam_attempts a LEFT JOIN exams e ON e.id=a.exam_id WHERE a.student_id=? ORDER BY a.id DESC LIMIT 50', id);
      addGroup('نتائج الاختبارات', results.map((row) => ({
        label: String(row.title || `اختبار #${row.exam_id || row.id}`),
        value: `${row.score != null ? row.score : '-'} / ${row.max_score != null ? row.max_score : '-'} · ${String(row.status || '')} · ${accountDate(row.submitted_at)}`
      })));

      const attendance = await safeRows(env, 'SELECT r.status,r.marked_at,s.title,s.session_date FROM attendance_records r LEFT JOIN attendance_sessions s ON s.id=r.session_id WHERE r.student_id=? ORDER BY r.id DESC LIMIT 50', id);
      addGroup('الحضور', attendance.map((row) => ({
        label: String(row.title || 'جلسة'),
        value: `${String(row.status || '')} · ${accountDate(row.session_date || row.marked_at)}`
      })));

      const subjects = await safeRows(env, 'SELECT sub.name, sub.grade FROM student_subjects ss JOIN subjects sub ON sub.id=ss.subject_id WHERE ss.student_id=? ORDER BY sub.name', id);
      addGroup('المواد المسجل بها', subjects.map((row) => ({ label: String(row.name || '-'), value: String(row.grade || '') })));

      const progress = await safeRows(env, 'SELECT p.last_page,p.completed_at,p.updated_at,m.title FROM student_material_progress p LEFT JOIN materials m ON m.id=p.material_id WHERE p.student_id=? ORDER BY p.updated_at DESC LIMIT 30', id);
      addGroup('التقدم الدراسي', progress.map((row) => ({
        label: String(row.title || 'محتوى'),
        value: `${row.completed_at ? 'مكتمل' : `آخر صفحة ${row.last_page || 1}`} · ${accountDate(row.updated_at)}`
      })));

      const links = await safeRows(env, 'SELECT l.status,p.name,p.username FROM parent_student_links l JOIN parents p ON p.id=l.parent_id WHERE l.student_id=? ORDER BY l.id DESC', id);
      addGroup('أولياء الأمور', links.map((row) => ({ label: String(row.name || '-'), value: `${String(row.username || '')} · ${String(row.status || '')}` })));

      const requests = await safeRows(env, 'SELECT r.status,r.requested_at,tp.display_name FROM student_teacher_requests r LEFT JOIN academy_teacher_profiles tp ON tp.id=r.teacher_profile_id WHERE r.student_id=? ORDER BY r.id DESC LIMIT 30', id);
      addGroup('طلبات المدرسين', requests.map((row) => ({ label: String(row.display_name || 'مدرس'), value: `${String(row.status || '')} · ${accountDate(row.requested_at)}` })));

      const messages = await safeRows(env, 'SELECT COUNT(*) AS n FROM academy_teacher_messages WHERE student_id=?', id);
      const likes = await safeRows(env, 'SELECT COUNT(*) AS n FROM academy_post_likes WHERE student_id=?', id);
      const comments = await safeRows(env, 'SELECT COUNT(*) AS n FROM academy_post_comments WHERE student_id=?', id);
      const activity = await safeRows(env, 'SELECT COUNT(*) AS n FROM student_activity_days WHERE student_id=?', id);
      addGroup('النشاط', [
        { label: 'رسائل مع المدرسين', value: String(Number(messages[0]?.n || 0)) },
        { label: 'إعجابات', value: String(Number(likes[0]?.n || 0)) },
        { label: 'تعليقات', value: String(Number(comments[0]?.n || 0)) },
        { label: 'أيام نشاط', value: String(Number(activity[0]?.n || 0)) }
      ]);
    } else if (type === 'parent') {
      profile.push({ label: 'الاسم', value: account.name || '-' });
      profile.push({ label: 'اسم المستخدم', value: account.username || '-' });
      profile.push({ label: 'الهاتف', value: account.phone || '-' });
      profile.push({ label: 'البريد', value: account.email || '-' });
      profile.push({ label: 'تاريخ التسجيل', value: accountDate(account.created_at) });
      profile.push({ label: 'الحالة', value: `${statusLabel} · ${approvalLabel}` });

      const sessionCount = (await safeRows(env, 'SELECT COUNT(*) AS n FROM parent_sessions WHERE parent_id=?', id))[0]?.n || 0;
      addGroup('الدخول والجلسات', [{ label: 'جلسات مفتوحة', value: String(Number(sessionCount)) }]);

      const devices = await safeRows(env, "SELECT device_name,status,created_at FROM account_devices WHERE account_type='parent' AND account_id=? ORDER BY id DESC LIMIT 20", id);
      addGroup('الأجهزة', devices.map((row) => ({ label: String(row.device_name || 'جهاز'), value: `${String(row.status || '')} · ${accountDate(row.created_at)}` })));

      const children = await safeRows(env, 'SELECT l.status,l.requested_at,s.name,s.grade FROM parent_student_links l JOIN students s ON s.id=l.student_id WHERE l.parent_id=? ORDER BY l.id DESC', id);
      addGroup('الأبناء', children.map((row) => ({ label: String(row.name || '-'), value: `${String(row.grade || '')} · ${String(row.status || '')}` })));
    } else {
      profile.push({ label: 'الاسم', value: account.display_name || '-' });
      profile.push({ label: 'اسم المستخدم', value: account.username || '-' });
      profile.push({ label: 'البريد', value: account.email || '-' });
      profile.push({ label: 'تاريخ الإنشاء', value: accountDate(account.created_at) });
      profile.push({ label: 'الحالة', value: statusLabel });

      const sessionCount = (await safeRows(env, 'SELECT COUNT(*) AS n FROM admin_sessions WHERE admin_id=?', id))[0]?.n || 0;
      addGroup('الدخول والجلسات', [{ label: 'جلسات مفتوحة', value: String(Number(sessionCount)) }]);

      const devices = await safeRows(env, "SELECT device_name,status,created_at FROM account_devices WHERE account_type='teacher' AND account_id=? ORDER BY id DESC LIMIT 20", id);
      addGroup('الأجهزة', devices.map((row) => ({ label: String(row.device_name || 'جهاز'), value: `${String(row.status || '')} · ${accountDate(row.created_at)}` })));

      const assignments = await safeRows(env, 'SELECT grade,subject FROM teacher_assignments WHERE teacher_admin_id=? ORDER BY grade,subject', id);
      addGroup('الإسنادات', assignments.map((row) => ({ label: String(row.grade || '-'), value: String(row.subject || '') })));

      const submissions = await safeRows(env, 'SELECT title,status,created_at FROM teacher_content_submissions WHERE teacher_admin_id=? ORDER BY id DESC LIMIT 50', id);
      addGroup('المحتوى المرفوع', submissions.map((row) => ({ label: String(row.title || '-'), value: `${String(row.status || '')} · ${accountDate(row.created_at)}` })));

      const requests = await safeRows(env, 'SELECT r.status,r.requested_at,s.name FROM student_teacher_requests r JOIN academy_teacher_profiles tp ON tp.id=r.teacher_profile_id LEFT JOIN students s ON s.id=r.student_id WHERE tp.teacher_admin_id=? ORDER BY r.id DESC LIMIT 30', id);
      addGroup('طلبات الطلاب', requests.map((row) => ({ label: String(row.name || 'طالب'), value: `${String(row.status || '')} · ${accountDate(row.requested_at)}` })));

      const published = await safeRows(env, 'SELECT COUNT(*) AS n FROM teacher_content_submissions WHERE teacher_admin_id=? AND status=?', id, 'approved');
      if (Number(published[0]?.n || 0) > 0) {
        notes.push('المحتوى المنشور المرتبط بهذا المدرس يبقى في المنصة بعد حذف الحساب، لأنه يخص الطلاب الذين اشتروه.');
      }
    }

    const removal = await accountRemovalList(env, type, id, tables);
    return {
      success: true,
      user: {
        type,
        id: Number(id),
        label: kind.label,
        name: type === 'teacher' ? (account.display_name || account.username || '-') : (account.name || '-'),
        archived,
        status: statusLabel,
        approval: type === 'teacher' ? '' : approvalLabel
      },
      profile,
      groups,
      notes,
      removal
    };
  }

  async function parentSession(request, env) {
    await ensurePlatformSchema(env);
    const token = bearer(request);
    if (!token) return null;
    const hasApprovalColumn = await hasDatabaseColumn(env, "parents", "approval_status");
    const approvalField = hasApprovalColumn ? "p.approval_status" : "'approved' AS approval_status";
    const hasParentArchiveColumn = await hasDatabaseColumn(env, "parents", "archived_at");
    const parentArchiveField = hasParentArchiveColumn ? "p.archived_at" : "NULL AS archived_at";
    const tokenHash = await sha256(token);
    await ensureAccountDevices(env);
    const row = await env.DB.prepare(`SELECT ps.id as session_id, ps.parent_id, ps.expires_at, p.name, p.username, p.is_active, ${approvalField}, ${parentArchiveField} FROM parent_sessions ps JOIN parents p ON p.id=ps.parent_id LEFT JOIN account_devices d ON d.account_type='parent' AND d.account_id=p.id AND d.device_token_hash=ps.device_token_hash AND d.status='approved' WHERE ps.token_hash=? AND d.id IS NOT NULL`).bind(tokenHash).first();
    if (!row) return null;
    if (new Date(row.expires_at).getTime() < Date.now()) {
      await env.DB.prepare(`DELETE FROM parent_sessions WHERE id=?`).bind(row.session_id).run();
      return null;
    }
    if (Number(row.is_active) === 0 || row.approval_status !== "approved" || row.archived_at) return null;
    // Sliding session: extend an active parent session after successful authentication.
    await env.DB.prepare("UPDATE parent_sessions SET expires_at=datetime('now', ?) WHERE id=?")
      .bind(`+${SESSION_DAYS} days`, row.session_id).run();
    return row;
  }
  function settingDefault(key) {
    const defaults = {
      general: { academyName:'ZM Academy', tagline:'التعلم بذكاء، والتفكير بلا حدود', logo:'', favicon:'', description:'', supportEmail:'', supportPhone:'', whatsapp:'', facebook:'', youtube:'', telegram:'', language:'ar', timezone:'Africa/Cairo', maintenance:false, maintenanceMessage:'الموقع في وضع الصيانة', registrationEnabled:true, sponsorPackages:{visibility:0, ad:0, coupon:0} },
      theme: { mode:'dark', primary:'#D4AF62', secondary:'#A9823D', background:'#070707', surface:'#121212', text:'#FFFFFF', muted:'#9AA9C4', radius:'18px', font:'Cairo', template:'future', motion:true },
    };
    return defaults[key] || {};
  }
  async function getSetting(env, key) {
    await ensurePlatformSchema(env);
    const row = await env.DB.prepare(`SELECT value_json FROM platform_settings WHERE key=?`).bind(key).first();
    return row ? { ...settingDefault(key), ...safeJsonParse(row.value_json, {}) } : settingDefault(key);
  }
  async function setSetting(env, key, value, actor) {
    await ensurePlatformSchema(env);
    await env.DB.prepare(`INSERT INTO platform_settings(key,value_json,updated_at,updated_by) VALUES(?,?,datetime('now'),?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=datetime('now'), updated_by=excluded.updated_by`)
      .bind(key, JSON.stringify(value||{}), actor||null).run();
  }

  // Ensure schema for platform endpoints
  if (path.startsWith('/api/admin/platform') || path.startsWith('/api/parent') || path.startsWith('/api/public/') || path.startsWith('/api/ai/')) {
    // The bootstrap must not decide whether a request succeeds. The schema is already in
    // place in production, so a transient D1 hiccup here used to turn a working read into a
    // generic 500. Log it and let the request continue; a table that is really missing still
    // fails on the query that needs it, with its own message.
    await ensurePlatformSchema(env).catch((error) => {
      console.error('PLATFORM_SCHEMA_BOOTSTRAP_SKIPPED:', error?.message || String(error));
    });
  }

  // ---- Public settings/ads/pages ----
  if (method === 'GET' && path === '/api/public/settings') {
    // Same rule as the ad slot: a public page must never fail because the schema bootstrap
    // lost a race on a cold isolate. Fall back to the defaults and keep the page rendering.
    try {
      const general = await getSetting(env,'general');
      const theme = await getSetting(env,'theme');
      return reply(request, env, {success:true, settings:{general, theme}});
    } catch (error) {
      console.error('PUBLIC_SETTINGS_DEGRADED:', error?.message || String(error));
      return reply(request, env, {success:true, settings:{general:settingDefault('general'), theme:settingDefault('theme')}, degraded:true});
    }
  }
  if (method === 'GET' && path === '/api/public/sponsored-posts') {
    await ensurePlatformSchema(env);
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS academy_posts (id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,body TEXT NOT NULL,image_url TEXT,link_url TEXT,audience_type TEXT NOT NULL DEFAULT 'all',audience_value TEXT,status TEXT NOT NULL DEFAULT 'published',created_by TEXT,created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
    await env.DB.prepare("ALTER TABLE academy_posts ADD COLUMN sponsor_name TEXT").run().catch(()=>{});
    await env.DB.prepare("ALTER TABLE academy_posts ADD COLUMN is_sponsored INTEGER NOT NULL DEFAULT 0").run().catch(()=>{});
    await env.DB.prepare("ALTER TABLE academy_posts ADD COLUMN media_type TEXT NOT NULL DEFAULT 'image'").run().catch(()=>{});
    const rows = await env.DB.prepare(`SELECT id,title,body,image_url,link_url,sponsor_name,media_type,created_at FROM academy_posts WHERE status='published' AND is_sponsored=1 AND audience_type='all' ORDER BY id DESC LIMIT 8`).all();
    return reply(request, env, {success:true, posts: rows.results||[]});
  }
  if (method === 'GET' && path === '/api/public/ads') {
    // An advertisement is decoration: if the schema bootstrap or the query fails on a cold
    // isolate, the page must still load. Log it and answer with no ads instead of a 500.
    try {
      await ensurePlatformSchema(env);
      await ensureColumn(env,'ads','advertiser_name','TEXT');
      await ensureColumn(env,'ads','price_egp','REAL NOT NULL DEFAULT 0');
      await ensureColumn(env,'ads','payment_status',"TEXT NOT NULL DEFAULT 'paid'");
      await ensureColumn(env,'ads','size','TEXT');
      await ensureColumn(env,'ads','placements','TEXT');
      await ensureColumn(env,'ads','coupon_code','TEXT');
      const placement = clean(url.searchParams.get('placement')||'home', 40);
      // Every ad carries its own card size. An ad with no explicit size (a row created
      // before sizes existed) falls back to the platform default the admin panel keeps.
      const general = await getSetting(env,'general').catch(() => null);
      const fallbackSize = ['sm','md','lg'].includes(String(general && general.adSize)) ? String(general.adSize) : 'md';
      // An ad can sit in several places: the new placements list holds them all, while the
      // older single placement column still answers on its own so nothing already saved breaks.
      const rows = await env.DB.prepare(`SELECT id,title,body,image_url,link_url,cta_text,advertiser_name,coupon_code,placement,placements,CASE WHEN lower(size) IN ('sm','md','lg') THEN lower(size) ELSE ? END AS size,priority,starts_at,ends_at FROM ads WHERE is_active=1 AND payment_status='paid' AND (placement=? OR placement='all' OR EXISTS (SELECT 1 FROM json_each(COALESCE(NULLIF(placements,''),'[]')) je WHERE je.value=? OR je.value='all')) AND (starts_at IS NULL OR starts_at <= datetime('now')) AND (ends_at IS NULL OR ends_at >= datetime('now')) ORDER BY priority DESC, id DESC LIMIT 20`).bind(fallbackSize, placement, placement).all();
      const sp = (general && general.sponsorPackages) || {};
      const sponsorPackages = {visibility: Math.max(0, Number(sp.visibility)||0), ad: Math.max(0, Number(sp.ad)||0), coupon: Math.max(0, Number(sp.coupon)||0)};
      return reply(request, env, {success:true, ads: rows.results||[], sponsor_packages:sponsorPackages});
    } catch (error) {
      console.error('PUBLIC_ADS_DEGRADED:', error?.message || String(error));
      return reply(request, env, {success:true, ads:[], degraded:true});
    }
  }
  if (method === 'POST' && /^\/api\/public\/ads\/\d+\/(view|click)$/.test(path)) {
    await ensurePlatformSchema(env);
    // Public ad events are unauthenticated; cap each client to limit forged analytics and event spam.
    if (!(await consumeApiRateLimit(env, request, 'public-ad-event', '*', 30, 60))) {
      return reply(request, env, {success:false,error:'طلبات كثيرة جدًا. حاول بعد دقيقة.'}, 429);
    }
    const m = path.match(/\/(\d+)\/(view|click)$/);
    await env.DB.prepare(`INSERT INTO ad_events(ad_id,event_type,user_type,user_id,created_at) VALUES(?,?,?,?,datetime('now'))`).bind(Number(m[1]), m[2], null, null).run();
    return reply(request, env, {success:true});
  }
  if (method === 'GET' && path.startsWith('/api/public/pages/')) {
    await ensurePlatformSchema(env);
    const key = clean(decodeURIComponent(path.split('/').pop()||''), 80);
    const row = await env.DB.prepare(`SELECT page_key,title,content_json,published_at FROM page_published WHERE page_key=?`).bind(key).first();
    return reply(request, env, {success:true, page: row ? {...row, content:safeJsonParse(row.content_json,{})} : null});
  }

  // ---- Parent auth ----
  if (method === 'POST' && path === '/api/parent/register') {
    await ensurePlatformSchema(env);
    const body = await readBody(request);
    const name = clean(body?.name, 100);
    const username = clean(body?.username, 60).toLowerCase();
    const password = String(body?.password||'');
    const phone = clean(body?.phone, 30);
    const email = clean(body?.email, 120).toLowerCase();
    if (name.length < 2 || !/^[a-z0-9_.-]{3,60}$/.test(username) || password.length < 8 || password.length > 200 || !/^[+0-9()-]{8,20}$/.test(phone) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply(request, env, {success:false,error:'أكمل الاسم واسم المستخدم ورقم الهاتف والبريد الإلكتروني وكلمة المرور بشكل صحيح. رقم الهاتف من 8 إلى 20 خانة وكلمة المرور 8 أحرف على الأقل.'}, 400);
    const regAllowed = await consumeApiRateLimit(env, request, "parent-register-ip", "*", 20, 3600);
    if (!regAllowed) return reply(request, env, {success:false,error:'محاولات كثيرة. حاول لاحقًا.'}, 429);
    const exists = await env.DB.prepare(`SELECT id FROM parents WHERE username=?`).bind(username).first();
    if (exists) return reply(request, env, {success:false,error:'اسم المستخدم مستخدم'}, 409);
    await ensureColumn(env, "parents", "approval_status", "TEXT NOT NULL DEFAULT 'approved'");
    const hash = await passwordHash(password);
    await env.DB.prepare(`INSERT INTO parents(name,email,phone,username,password_hash,approval_status) VALUES(?,?,?,?,?,'pending')`).bind(name,email,phone,username,hash).run();
    return reply(request, env, {success:true,status:"pending",message:"تم استلام طلبك. لن تتمكن من الدخول قبل موافقة مستر زياد محسن. تواصل معه عبر واتساب 01115336341."},201);
  }
  if (method === 'POST' && path === '/api/parent/login') {
    await ensurePlatformSchema(env);
    const body = await readBody(request);
    const username = clean(body?.username,60).toLowerCase();
    const password = String(body?.password||'');
    const ipAllowed = await consumeApiRateLimit(env, request, "parent-login-ip", "*", 60, 900);
    const userAllowed = await consumeApiRateLimit(env, request, "parent-login-user", username, 8, 900);
    if (!ipAllowed || !userAllowed) return reply(request, env, {success:false,error:'محاولات كثيرة. انتظر 15 دقيقة ثم حاول مرة أخرى.'}, 429);
    await ensureColumn(env, "parents", "approval_status", "TEXT NOT NULL DEFAULT 'approved'");
    const parent = await env.DB.prepare(`SELECT * FROM parents WHERE username=?`).bind(username).first();
    if (!parent || !(await verifyPassword(password, parent.password_hash))) return reply(request, env, {success:false,error:'بيانات الدخول غير صحيحة'}, 401);
    if (parent.approval_status !== "approved") return reply(request, env, {success:false,code:"ACCOUNT_APPROVAL_REQUIRED",error:parent.approval_status==="rejected"?"لم تتم الموافقة على طلبك. تواصل مع مستر زياد محسن عبر واتساب 01115336341.":"حسابك بانتظار موافقة الإدارة، ومش هتقدر تدخل المحتوى قبل ما يتم اعتماده. للاستفسار: واتساب 01115336341."},403);
    if (parent.archived_at) return reply(request, env, {success:false,code:"ACCOUNT_ARCHIVED",error:'هذا الحساب مؤرشف. اطلب من الإدارة استعادته.'},403);
    if (Number(parent.is_active)===0) return reply(request, env, {success:false,error:'الحساب موقوف'}, 403);
    const deviceToken = typeof body?.deviceToken === "string" ? body.deviceToken.trim() : "";
    const deviceName = clean(body?.deviceName, 100) || "جهاز ولي الأمر";
    if (deviceToken.length < 32 || deviceToken.length > 200) return reply(request, env, {success:false,error:"تعذر التعرف على الجهاز. حدّث الصفحة وحاول مرة أخرى."},400);
    const deviceState = await requestAccountDevice(env, "parent", parent.id, await sha256(deviceToken), deviceName, ctx);
    if (deviceState !== "approved") return reply(request, env, {success:false,code:"DEVICE_APPROVAL_REQUIRED",error:"تم إيقاف الجلسات مؤقتًا لحين مراجعة طلب اعتماد الجهاز الجديد."},403);
    const token = randomToken(); const tokenHash = await sha256(token);
    await env.DB.prepare(`INSERT INTO parent_sessions(parent_id,token_hash,device_token_hash,expires_at) VALUES(?,?,?,datetime('now', ?))`).bind(parent.id, tokenHash, await sha256(deviceToken), `+${SESSION_DAYS} days`).run();
    return reply(request, env, {success:true, token, parent:{id:parent.id,name:parent.name,username:parent.username}});
  }
  if (path.startsWith('/api/parent/')) {
    const ps = await parentSession(request, env);
    if (!ps) return reply(request, env, {success:false,error:'Unauthorized'}, 401);
    if (method==='POST' && path==='/api/parent/ai') return roleAssistantReply(request, env, 'parent_ai', ps.parent_id, 'parent', PARENT_AI_PROMPT);
    if (method==='GET' && path==='/api/parent/me') return reply(request, env, {success:true, parent:{id:ps.parent_id,name:ps.name,username:ps.username}});
    if (method==='POST' && path==='/api/parent/logout') {
      const t=bearer(request); if(t){ const h=await sha256(t); await env.DB.prepare(`DELETE FROM parent_sessions WHERE token_hash=?`).bind(h).run(); }
      return reply(request, env, {success:true});
    }
    if (method==='GET' && path==='/api/parent/children') {
      const rows = await env.DB.prepare(`SELECT l.id as link_id,l.status,l.requested_at,l.reviewed_at,s.id,s.name,s.grade,s.school FROM parent_student_links l JOIN students s ON s.id=l.student_id WHERE l.parent_id=? ORDER BY l.id DESC`).bind(ps.parent_id).all();
      return reply(request, env, {success:true, children: rows.results||[]});
    }
    if (method==='GET' && path==='/api/parent/push/status') {
      const state=await pushStatus(env,'parent',ps.parent_id,request);
      return reply(request, env, {success:true, devices:state.devices, latest:state.latest, app_devices:state.app_devices, app_latest:state.app_latest, same_device:state.same_device});
    }
    if (method==='POST' && path==='/api/parent/push/subscribe') {
      const body=await request.json().catch(()=>({}));
      const saved=await savePushSubscription(env,'parent',ps.parent_id,request,body);
      if(saved.error) return reply(request, env, {success:false,error:saved.error}, saved.status);
      return reply(request, env, {success:true, message:saved.message}, saved.status);
    }
    if (method==='POST' && path==='/api/parent/push/fcm') {
      const body=await request.json().catch(()=>({}));
      const saved=await saveFcmToken(env,'parent',parent.id,request,body);
      if(saved.error) return reply(request, env, {success:false,error:saved.error}, saved.status);
      return reply(request, env, {success:true, message:saved.message}, saved.status);
    }
    if (method==='POST' && path==='/api/parent/push/fcm/remove') {
      const body=await request.json().catch(()=>({}));
      const removed=await removeFcmToken(env,'parent',parent.id,body);
      return reply(request, env, {success:true, message:removed.message});
    }
    if (method==='POST' && path==='/api/parent/push/unsubscribe') {
      const body=await request.json().catch(()=>({}));
      const removed=await removePushSubscription(env,'parent',ps.parent_id,body);
      return reply(request, env, {success:true, message:removed.message});
    }
    if (method==='GET' && path==='/api/parent/notifications/inbox') {
      const data=await notificationInbox(env,'parent',ps.parent_id,50);
      return reply(request, env, {success:true, unread:data.unread, notifications:data.notifications});
    }
    // The 0800 page shipped a plain delete button; a cached copy of it must not hit a 404,
    // so the old path opens a request too.
    if (method==='POST' && (path==='/api/parent/notifications/inbox/delete-request' || path==='/api/parent/notifications/inbox/delete')) {
      const b=await readBody(request); const asked=await requestInboxDelete(env,'parent',ps.parent_id,b,ctx); return reply(request, env, asked, asked.success?200:400);
    }
    if (method==='POST' && path==='/api/parent/notifications/inbox/read-all') {
      await markNotificationsRead(env,'parent',ps.parent_id,null);
      return reply(request, env, {success:true});
    }
    const parentInboxRead=path.match(/^\/api\/parent\/notifications\/inbox\/(\d+)\/read$/);
    if (method==='POST' && parentInboxRead) {
      await markNotificationsRead(env,'parent',ps.parent_id,Number(parentInboxRead[1]));
      return reply(request, env, {success:true});
    }
    if (method==='GET' && path==='/api/parent/notifications') {
      const rows=await env.DB.prepare(`SELECT n.*,CASE WHEN r.id IS NULL THEN 0 ELSE 1 END AS is_read FROM notifications n LEFT JOIN notification_reads r ON r.notification_id=n.id AND r.user_type='parent' AND r.user_id=? WHERE n.audience_type IN ('parents','all') AND (n.scheduled_at IS NULL OR datetime(n.scheduled_at)<=datetime('now')) ORDER BY n.id DESC LIMIT 100`).bind(ps.parent_id).all();
      return reply(request,env,{success:true,notifications:rows.results||[]});
    }
    if (method==='POST' && /^\/api\/parent\/notifications\/\d+\/read$/.test(path)) {
      const nid=Number(path.split('/')[4]);
      const notification=await env.DB.prepare(`SELECT id FROM notifications WHERE id=? AND audience_type IN ('parents','all') AND (scheduled_at IS NULL OR datetime(scheduled_at)<=datetime('now'))`).bind(nid).first();
      if(!notification) return reply(request,env,{success:false,error:'الإشعار غير موجود'},404);
      await env.DB.prepare(`INSERT OR IGNORE INTO notification_reads(notification_id,user_type,user_id) VALUES(?, 'parent', ?)`).bind(nid,ps.parent_id).run();
      return reply(request,env,{success:true});
    }
    if (method==='POST' && path==='/api/parent/link-request') {
      const allowed=await consumeApiRateLimit(env,request,'parent-link-request',ps.parent_id,5,3600);
      if(!allowed) return reply(request,env,{success:false,error:'تجاوزت عدد طلبات ربط الطلاب المسموح بها. حاول بعد ساعة.'},429);
      const body = await readBody(request);
      const studentUsername = clean(body?.student_username,60).toLowerCase();
      const studentPhone = clean(body?.student_phone,30).replace(/[^\d]/g,'');
      const st = await env.DB.prepare(`SELECT sa.student_id, s.name FROM student_accounts sa JOIN students s ON s.id=sa.student_id WHERE sa.username=? AND s.phone=?`).bind(studentUsername, studentPhone).first();
      if (!st) return reply(request, env, {success:false,error:'لم يتم العثور على طالب مطابق'}, 404);
      await env.DB.prepare(`INSERT INTO parent_student_links(parent_id,student_id,status) VALUES(?,?, 'pending') ON CONFLICT(parent_id,student_id) DO UPDATE SET status='pending', requested_at=datetime('now')`).bind(ps.parent_id, st.student_id).run();
      await logAudit(env,{actor_type:'parent',actor_id:ps.parent_id,actor_label:ps.username,action:'parent.link.request',entity_type:'student',entity_id:st.student_id});
      return reply(request, env, {success:true});
    }
    if (method==='GET' && /^\/api\/parent\/children\/\d+\/overview$/.test(path)) {
      const studentId = Number(path.split('/')[4]);
      const link = await env.DB.prepare(`SELECT status FROM parent_student_links WHERE parent_id=? AND student_id=?`).bind(ps.parent_id, studentId).first();
      if (!link || link.status!=='approved') return reply(request, env, {success:false,error:'غير مصرح'}, 403);
      // Parent overview is intentionally read-only and scoped to an approved link.
      // Reuse the student's existing learning, purchase, and exam records; never expose
      // passwords, private messages, answer payloads, or hidden student UI preferences.
      await ensureStudentLearningTables(env);
      await ensureStudentHiddenPurchasesTable(env);
      await ensureArchivedSubjectsTable(env);
      await ensureArchivedMaterialsTable(env);
      await ensurePlatformSchema(env);
      const [student, subjects, purchases, progress, favorites, attempts, activityDays, attendance] = await Promise.all([
        env.DB.prepare(`SELECT s.id,s.name,s.phone,s.parent_phone,s.grade,s.school,s.governorate,s.created_at,sa.username
          FROM students s LEFT JOIN student_accounts sa ON sa.student_id=s.id WHERE s.id=?`).bind(studentId).first(),
        env.DB.prepare(`SELECT sub.id,sub.name,sub.grade FROM student_subjects ss JOIN subjects sub ON sub.id=ss.subject_id
          WHERE ss.student_id=? AND sub.id NOT IN (SELECT subject_id FROM archived_subjects)
            AND ${arabicNormSql('sub.grade')}=${arabicNormSql('(SELECT grade FROM students WHERE id = ?)')} ORDER BY sub.name`).bind(studentId,studentId).all(),
        env.DB.prepare(`SELECT o.id AS order_id,o.status,o.created_at,m.id AS material_id,m.title,m.type,m.price,
          sub.name AS subject_name,CASE WHEN o.status IN ('approved','completed') THEN 1 ELSE 0 END AS has_access
          FROM orders o LEFT JOIN materials m ON m.id=o.material_id LEFT JOIN subjects sub ON sub.id=m.subject_id
          WHERE o.student_id=? ORDER BY o.id DESC LIMIT 200`).bind(studentId).all(),
        env.DB.prepare(`SELECT p.material_id,p.last_page,p.updated_at,p.completed_at,m.title,m.type,sub.name AS subject_name
          FROM student_material_progress p LEFT JOIN materials m ON m.id=p.material_id LEFT JOIN subjects sub ON sub.id=m.subject_id
          WHERE p.student_id=? ORDER BY COALESCE(p.updated_at,p.completed_at) DESC LIMIT 200`).bind(studentId).all(),
        env.DB.prepare(`SELECT f.material_id,f.created_at,m.title,m.type,sub.name AS subject_name
          FROM student_favorites f LEFT JOIN materials m ON m.id=f.material_id LEFT JOIN subjects sub ON sub.id=m.subject_id
          WHERE f.student_id=? ORDER BY f.created_at DESC LIMIT 200`).bind(studentId).all(),
        env.DB.prepare(`SELECT a.id,a.exam_id,CASE WHEN a.status='graded' AND e.show_results<>0 THEN a.score ELSE NULL END AS score,
          CASE WHEN a.status='graded' AND e.show_results<>0 THEN a.max_score ELSE NULL END AS max_score,
          a.status,a.started_at,a.submitted_at,a.graded_at,e.title AS exam_title,e.show_results
          FROM exam_attempts a JOIN exams e ON e.id=a.exam_id WHERE a.student_id=? ORDER BY a.id DESC LIMIT 100`).bind(studentId).all(),
        env.DB.prepare(`SELECT activity_date FROM student_activity_days WHERE student_id=? ORDER BY activity_date DESC LIMIT 60`).bind(studentId).all(),
        env.DB.prepare(`SELECT s.id AS session_id,s.title AS session_title,s.session_date,ar.status,ar.note,
          COALESCE(sub.name,'—') AS subject_name
          FROM attendance_records ar
          JOIN attendance_sessions s ON s.id=ar.session_id
          LEFT JOIN subjects sub ON sub.id=s.subject_id
          WHERE ar.student_id=?
          ORDER BY s.session_date DESC,s.id DESC LIMIT 200`).bind(studentId).all()
      ]);
      const orderRows=purchases.results||[];
      const progressRows=progress.results||[];
      const attemptRows=attempts.results||[];
      const stats={
        subjects:(subjects.results||[]).length,
        total_orders:orderRows.length,
        active_purchases:orderRows.filter(x=>Number(x.has_access)===1).length,
        pending_orders:orderRows.filter(x=>x.status==='pending').length,
        rejected_orders:orderRows.filter(x=>x.status==='rejected').length,
        materials_started:progressRows.length,
        materials_completed:progressRows.filter(x=>!!x.completed_at).length,
        exams:attemptRows.length,
        graded_exams:attemptRows.filter(x=>x.status==='graded' && Number(x.show_results)!==0).length,
        activity_days:(activityDays.results||[]).length
      };
      return reply(request, env, {
        success:true, student, subjects:subjects.results||[], purchases:orderRows,
        orders:orderRows, progress:progressRows, favorites:favorites.results||[],
        attempts:attemptRows, activity_days:activityDays.results||[], stats,
        attendance:attendance.results||[]
      });
    }
    return reply(request, env, {success:false,error:'Not found'}, 404);
  }

  // ---- Admin platform endpoints ----
  if (path.startsWith('/api/admin/platform/')) {
    const auth = await requireAdminRole(request, env, null);
    if (auth.error) return auth.error;
    const { admin } = auth;
    const ip = request.headers.get('CF-Connecting-IP') || '';
    const ua = clean(request.headers.get('User-Agent')||'', 200);

    if (method==='GET' && path==='/api/admin/platform/me') {
      return reply(request, env, {success:true, admin:{id:admin.id, username:admin.username, display_name:admin.display_name, role:admin.role, permissions: ADMIN_PERMS[admin.role]||[]}});
    }

    if (path==='/api/admin/platform/teacher-applications') {
      if (!hasPerm(admin.role,'roles')) return reply(request,env,{success:false,error:'Forbidden'},403);
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS teacher_applications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        display_name TEXT NOT NULL, username TEXT NOT NULL, password_hash TEXT NOT NULL,
        email TEXT, phone TEXT, assignments_json TEXT NOT NULL, photo_url TEXT,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
        review_note TEXT, reviewed_by INTEGER, reviewed_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`).run();
      await ensureColumn(env, "teacher_applications", "photo_url", "TEXT");
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS teacher_assignments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        teacher_admin_id INTEGER NOT NULL, grade TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(teacher_admin_id,grade,subject)
      )`).run();
      if(method==='GET'){
        const status=clean(url.searchParams.get('status')??'pending',20);
        const valid=['pending','approved','rejected'];
        const rows=valid.includes(status)
          ? await env.DB.prepare('SELECT id,display_name,username,email,phone,photo_url,assignments_json,status,review_note,created_at FROM teacher_applications WHERE status=? ORDER BY id DESC LIMIT 200').bind(status).all()
          : await env.DB.prepare('SELECT id,display_name,username,email,phone,photo_url,assignments_json,status,review_note,created_at FROM teacher_applications ORDER BY id DESC LIMIT 200').all();
        return reply(request,env,{success:true,applications:(rows.results||[]).map(x=>({...x,assignments:safeJsonParse(x.assignments_json,[])}))});
      }
    }
    const teacherApplicationReview=path.match(/^\/api\/admin\/platform\/teacher-applications\/(\d+)\/review$/);
    if(teacherApplicationReview && method==='POST'){
      if(!hasPerm(admin.role,'roles'))return reply(request,env,{success:false,error:'Forbidden'},403);
      const id=Number(teacherApplicationReview[1]),body=await readBody(request);
      const decision=clean(body?.decision,20),note=clean(body?.note,1000);
      if(!['approved','rejected'].includes(decision))return reply(request,env,{success:false,error:'قرار المراجعة غير صالح.'},400);
      const app=await env.DB.prepare("SELECT * FROM teacher_applications WHERE id=?").bind(id).first();
      if(!app)return reply(request,env,{success:false,error:'طلب المدرس غير موجود.'},404);
      if(app.status!=='pending')return reply(request,env,{success:false,error:'تمت مراجعة الطلب من قبل.'},409);
      if(decision==='approved'){
        const duplicate=await env.DB.prepare('SELECT id FROM admin_users WHERE LOWER(username)=LOWER(?)').bind(app.username).first();
        if(duplicate)return reply(request,env,{success:false,error:'اسم المستخدم أصبح مستخدمًا بالفعل. ارفض الطلب واطلب اسمًا آخر.'},409);
        let teacherId=0;
        try {
        await env.DB.prepare(`CREATE TABLE IF NOT EXISTS teacher_assignments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          teacher_admin_id INTEGER NOT NULL,
          grade TEXT NOT NULL,
          subject TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(teacher_admin_id,grade,subject)
        )`).run();
        const created=await env.DB.prepare(`INSERT INTO admin_users(username,password_hash,display_name,email,role,is_active,created_at)
          VALUES(?,?,?,?, 'teacher',1,datetime('now'))`).bind(app.username,app.password_hash,app.display_name,app.email).run();
        teacherId=Number(created.meta?.last_row_id||0);
        if(!teacherId)throw new Error('Teacher account insert did not return an id.');
        const assignments=safeJsonParse(app.assignments_json,[]);
        await env.DB.prepare(`CREATE TABLE IF NOT EXISTS academy_teacher_profiles (id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',photo_url TEXT,contact_url TEXT,is_active INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT (datetime('now')))` ).run();
        await ensureColumn(env, 'academy_teacher_profiles', 'teacher_admin_id', 'INTEGER');
        const profileSubjects=[...new Set(assignments.map(x=>clean(x?.subject,120)).filter(Boolean))];
        const profileGrades=[...new Set(assignments.map(x=>clean(x?.grade,80)).filter(Boolean))];
        await env.DB.prepare('INSERT INTO academy_teacher_profiles(teacher_admin_id,display_name,subject,grade,photo_url,is_active) VALUES(?,?,?,?,?,1)').bind(teacherId,app.display_name,profileSubjects.join('، '),profileGrades.join('، '),app.photo_url||null).run();
        for(const item of assignments){
          const grade=clean(item?.grade,80),subjectName=clean(item?.subject,120);
          if(!grade||!subjectName)continue;
          let subject=await env.DB.prepare('SELECT id FROM subjects WHERE TRIM(grade)=TRIM(?) AND LOWER(TRIM(name))=LOWER(TRIM(?)) LIMIT 1').bind(grade,subjectName).first();
          if(!subject){
            const added=await env.DB.prepare('INSERT INTO subjects(name,grade) VALUES(?,?)').bind(subjectName,grade).run();
            subject={id:Number(added.meta?.last_row_id||0)};
          }
          await env.DB.prepare('INSERT OR IGNORE INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES(?,?,?)').bind(teacherId,grade,subjectName).run();
        }
        await env.DB.prepare("UPDATE teacher_applications SET status='approved',password_hash='',review_note=?,reviewed_by=?,reviewed_at=datetime('now') WHERE id=?").bind(note||null,admin.id,id).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'teacher.application.approve',entity_type:'teacher_application',entity_id:id,details_json:{teacher_id:teacherId},ip,user_agent:ua});
        await notifyUsers(env,[{type:'admin',id:teacherId}],{title:'تم اعتماد حسابك كمدرس',body:'تم قبول طلبك وإنشاء حساب المدرس وإسناد الصفوف والمواد. يمكنك الدخول إلى بوابة المدرس ورفع محتواك.',type:'account',link:'dashboard',important:1,dedupe:`teacher:${teacherId}:approved`},ctx);
        return reply(request,env,{success:true,status:'approved',teacher_id:teacherId,message:'تم قبول الطلب وإنشاء حساب المدرس وإسناد الصفوف والمواد.'});
        } catch(error) {
          console.error('Teacher application approval failed:',error?.message||error);
          if(teacherId) {
            try {
              await env.DB.batch([
                env.DB.prepare('DELETE FROM teacher_assignments WHERE teacher_admin_id=?').bind(teacherId),
                env.DB.prepare('DELETE FROM academy_teacher_profiles WHERE teacher_admin_id=?').bind(teacherId),
                env.DB.prepare("DELETE FROM admin_users WHERE id=? AND role='teacher'").bind(teacherId)
              ]);
            } catch(cleanupError) {
              console.error('Teacher application rollback failed:',cleanupError?.message||cleanupError);
            }
          }
          try {
            await env.DB.prepare("UPDATE teacher_applications SET status='pending',password_hash=?,review_note=NULL,reviewed_by=NULL,reviewed_at=NULL WHERE id=?").bind(app.password_hash,id).run();
          } catch(resetError) {
            console.error('Teacher application reset failed:',resetError?.message||resetError);
          }
          return reply(request,env,{success:false,error:'تعذر إكمال اعتماد المدرس. تم إيقاف العملية لإعادة المحاولة بأمان.'},500);
        }
      }
      await env.DB.prepare("UPDATE teacher_applications SET status='rejected',password_hash='',review_note=?,reviewed_by=?,reviewed_at=datetime('now') WHERE id=?").bind(note||'لم يتم توضيح سبب الرفض.',admin.id,id).run();
      await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'teacher.application.reject',entity_type:'teacher_application',entity_id:id,ip,user_agent:ua});
      return reply(request,env,{success:true,status:'rejected',message:'تم رفض طلب المدرس.'});
    }

    // Teacher accounts and grade-scoped assignments (Phase 2 foundation).
    if (path.startsWith('/api/admin/platform/teacher-accounts') || path.startsWith('/api/admin/platform/teacher-portal/')) {
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS teacher_assignments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        teacher_admin_id INTEGER NOT NULL,
        grade TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(teacher_admin_id, grade, subject)
      )`).run();

      if (path==='/api/admin/platform/teacher-accounts') {
        if (!hasPerm(admin.role,'roles')) return reply(request,env,{success:false,error:'Forbidden'},403);
        if (method==='GET') {
          await ensureAccountArchiveColumns(env);
          const rows=await env.DB.prepare(`SELECT a.id,a.username,a.display_name,a.email,a.is_active,a.archived_at,a.created_at,
            (SELECT COUNT(*) FROM teacher_assignments ta WHERE ta.teacher_admin_id=a.id) AS assignment_count
            FROM admin_users a WHERE a.role='teacher' ORDER BY a.id DESC LIMIT 200`).all();
          return reply(request,env,{success:true,teachers:rows.results||[]});
        }
        if (method==='POST') {
          const b=await readBody(request),username=clean(b?.username,60),password=String(b?.password||''),
            displayName=clean(b?.display_name,120),email=clean(b?.email,120).toLowerCase();
          const assignments=Array.isArray(b?.assignments)?b.assignments.slice(0,50):[];
          if(!/^[A-Za-z0-9_.-]{3,60}$/.test(username)||password.length<12||!displayName||!assignments.length)
            return reply(request,env,{success:false,error:'اسم المستخدم والاسم وكلمة مرور 12 حرفًا على الأقل وإسناد واحد مطلوبة.'},400);
          const existing=await env.DB.prepare('SELECT id FROM admin_users WHERE username=?').bind(username).first();
          if(existing)return reply(request,env,{success:false,error:'اسم المستخدم موجود بالفعل.'},409);
          const cleanAssignments=[];
          for(const item of assignments){
            const grade=clean(item?.grade,80),subject=clean(item?.subject,120);
            if(!grade||!subject)return reply(request,env,{success:false,error:'كل إسناد يجب أن يحتوي على صف ومادة.'},400);
            if(!cleanAssignments.some(x=>x.grade===grade&&x.subject===subject))cleanAssignments.push({grade,subject});
          }
          const hash=await passwordHash(password);
          const result=await env.DB.prepare(`INSERT INTO admin_users(username,password_hash,display_name,email,role,is_active,created_at)
            VALUES(?,?,?,?, 'teacher',1,datetime('now'))`).bind(username,hash,displayName,email).run();
          const teacherId=Number(result.meta?.last_row_id||0);
          for(const item of cleanAssignments) await env.DB.prepare('INSERT OR IGNORE INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES(?,?,?)').bind(teacherId,item.grade,item.subject).run();
          // Every active teacher account must have a public directory profile linked to its
          // immutable admin user ID; student approvals and teacher-owned materials depend on it.
          await env.DB.prepare(`CREATE TABLE IF NOT EXISTS academy_teacher_profiles (
            id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',
            grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',photo_url TEXT,contact_url TEXT,
            is_active INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
          )`).run();
          await ensureColumn(env,'academy_teacher_profiles','teacher_admin_id','INTEGER');
          await env.DB.prepare(`CREATE TABLE IF NOT EXISTS student_teacher_requests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,student_id INTEGER NOT NULL,teacher_profile_id INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
            requested_at TEXT NOT NULL DEFAULT (datetime('now')),reviewed_by INTEGER,reviewed_at TEXT,
            review_note TEXT,UNIQUE(student_id,teacher_profile_id)
          )`).run();
          const profileSubjects=[...new Set(cleanAssignments.map(x=>x.subject))];
          const profileGrades=[...new Set(cleanAssignments.map(x=>x.grade))];
          await env.DB.prepare(`INSERT INTO academy_teacher_profiles
            (teacher_admin_id,display_name,subject,grade,is_active)
            VALUES(?,?,?,?,1)`).bind(teacherId,displayName,profileSubjects.join('، '),profileGrades.join('، ')).run();
          await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'teacher.account.create',entity_type:'admin_user',entity_id:teacherId,details_json:{assignments:cleanAssignments},ip,user_agent:ua});
          return reply(request,env,{success:true,id:teacherId});
        }
      }
      if (/^\/api\/admin\/platform\/teacher-accounts\/\d+\/assignments$/.test(path)) {
        if (!hasPerm(admin.role,'roles')) return reply(request,env,{success:false,error:'Forbidden'},403);
        const teacherId=Number(path.split('/')[5]);
        const target=await env.DB.prepare("SELECT id FROM admin_users WHERE id=? AND role='teacher'").bind(teacherId).first();
        if(!target)return reply(request,env,{success:false,error:'حساب المدرس غير موجود.'},404);
        if(method==='GET'){
          const rows=await env.DB.prepare('SELECT id,grade,subject,created_at FROM teacher_assignments WHERE teacher_admin_id=? ORDER BY grade,subject').bind(teacherId).all();
          return reply(request,env,{success:true,assignments:rows.results||[]});
        }
        if(method==='POST'){
          const b=await readBody(request),grade=clean(b?.grade,80),subject=clean(b?.subject,120);
          if(!grade||!subject)return reply(request,env,{success:false,error:'الصف والمادة مطلوبان.'},400);
          await env.DB.prepare('INSERT OR IGNORE INTO teacher_assignments(teacher_admin_id,grade,subject) VALUES(?,?,?)').bind(teacherId,grade,subject).run();
          await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'teacher.assignment.add',entity_type:'teacher_assignment',entity_id:teacherId,details_json:{grade,subject},ip,user_agent:ua});
          return reply(request,env,{success:true});
        }
      }
      if (path==='/api/admin/platform/teacher-portal/me' || path==='/api/admin/platform/teacher-portal/assignments' || path==='/api/admin/platform/teacher-portal/subjects' || path==='/api/admin/platform/teacher-portal/roster' || path==='/api/admin/platform/teacher-portal/profile' || path==='/api/admin/platform/teacher-portal/profile/photo' || path==='/api/admin/platform/teacher-portal/card-request') {
        if(admin.role!=='teacher')return reply(request,env,{success:false,error:'هذه البوابة مخصصة لحسابات المدرسين.'},403);
        if(path.endsWith('/profile/photo') && method==='POST'){
          if(!await consumeApiRateLimit(env,request,'teacher-profile-photo',admin.id,8,3600))return reply(request,env,{success:false,error:'محاولات رفع كثيرة. حاول لاحقًا.'},429);
          const declaredLength=Number(request.headers.get('Content-Length')||0);
          if(declaredLength>6*1024*1024)return reply(request,env,{success:false,error:'حجم الصورة يجب ألا يتجاوز 5 ميجابايت.'},413);
          try{
            const form=await request.formData(),file=form.get('photo');
            if(!file||typeof file.arrayBuffer!=='function'||file.size<1||file.size>5*1024*1024)return reply(request,env,{success:false,error:'اختر صورة شخصية لا يتجاوز حجمها 5 ميجابايت.'},400);
            const bytes=new Uint8Array(await file.arrayBuffer());
            const jpeg=bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff;
            const png=bytes.length>=8&&bytes[0]===0x89&&new TextDecoder().decode(bytes.slice(1,4))==='PNG';
            const webp=bytes.length>=12&&new TextDecoder().decode(bytes.slice(0,4))==='RIFF'&&new TextDecoder().decode(bytes.slice(8,12))==='WEBP';
            const type=jpeg?'image/jpeg':png?'image/png':webp?'image/webp':'';
            if(!type)return reply(request,env,{success:false,error:'الصورة يجب أن تكون JPG أو PNG أو WEBP صحيحة.'},415);
            const key=await uploadToGitHub(env,bytes,file.name||'teacher-profile-photo',type);
            const photoUrl=new URL(request.url).origin+'/api/media/'+encodeURIComponent(key);
            await ensureOrDegrade(env,'academy_teacher_profiles',()=>ensureTeacherDirectoryProfiles(env));
            const saved=await env.DB.prepare('UPDATE academy_teacher_profiles SET photo_url=? WHERE teacher_admin_id=?').bind(photoUrl,admin.id).run();
            if(!(saved.meta?.changes||0))return reply(request,env,{success:false,error:'ملف المدرس غير موجود. راجع إسنادات حسابك.'},404);
            await env.DB.prepare("UPDATE academy_teacher_profiles SET card_request_status='done',card_request_answered_at=datetime('now') WHERE teacher_admin_id=?").bind(admin.id).run();
            await logAudit(env,{actor_type:'teacher',actor_id:admin.id,actor_label:admin.username,action:'teacher.profile.photo.update',entity_type:'teacher_profile',ip,user_agent:ua});
            return reply(request,env,{success:true,photo_url:photoUrl});
          }catch(error){
            console.error('TEACHER_PROFILE_PHOTO_ERROR:',error?.message||error);
            return reply(request,env,{success:false,error:'تعذر رفع الصورة الشخصية. تحقق من إعدادات التخزين وحاول مرة أخرى.'},500);
          }
        }
        if(path==='/api/admin/platform/teacher-portal/card-request' && method==='POST'){
          const b=await readBody(request).catch(()=>null);
          const decision=clean(b?.decision,20);
          if(decision!=='no_photo')return reply(request,env,{success:false,error:'اختر «مش عايز صورة» أو أضف صورتك من ملفك الشخصي.'},400);
          await ensureOrDegrade(env,'academy_teacher_profiles',()=>ensureTeacherDirectoryProfiles(env));
          const profile=await env.DB.prepare('SELECT id,display_name FROM academy_teacher_profiles WHERE teacher_admin_id=? ORDER BY id LIMIT 1').bind(admin.id).first();
          if(!profile)return reply(request,env,{success:false,error:'مفيش كارت ليك في دليل المدرسين لسه. راجع الإدارة.'},404);
          await env.DB.prepare("UPDATE academy_teacher_profiles SET card_request_status='declined_photo',card_request_answered_at=datetime('now') WHERE id=?").bind(profile.id).run();
          await notifyAdmins(env,{
            title:'رد المدرس على تكملة الكارت',
            body:`${profile.display_name} مش عايز صورة. كارتة هيفضل ظاهر في الدليل باسمه ومواده.`,
            type:'card_request_answer', link:'teacher-gallery', important:1,
            dedupe:`card-request-answer:${profile.id}:no_photo`
          },'roles',ctx,admin.id);
          await logAudit(env,{actor_type:'teacher',actor_id:admin.id,actor_label:admin.username,action:'teacher.card.request.answer',entity_type:'teacher_profile',entity_id:profile.id,details_json:JSON.stringify({decision}),ip,user_agent:ua});
          return reply(request,env,{success:true,message:'تمام، مش هنطلب صورة تاني. كارتك ظاهر باسمك وموادك.'});
        }
        if(path.endsWith('/profile') && method==='PUT'){
          const b=await readBody(request),name=clean(b?.display_name,120),bio=clean(b?.bio,1000),contact=clean(b?.contact_url,1000);
          if(name.length<2)return reply(request,env,{success:false,error:'اكتب اسمًا ظاهرًا صحيحًا.'},400);
          if(contact&&!/^https:\/\//i.test(contact))return reply(request,env,{success:false,error:'رابط التواصل يجب أن يبدأ بـ https://'},400);
          await ensureOrDegrade(env,'academy_teacher_profiles',()=>ensureTeacherDirectoryProfiles(env));
          await env.DB.batch([
            env.DB.prepare("UPDATE admin_users SET display_name=? WHERE id=? AND role='teacher'").bind(name,admin.id),
            env.DB.prepare("UPDATE academy_teacher_profiles SET display_name=?,bio=?,contact_url=?,card_request_status=CASE WHEN card_request_status='done' OR TRIM(?)<>'' THEN 'done' ELSE card_request_status END WHERE teacher_admin_id=?").bind(name,bio,contact||null,bio,admin.id)
          ]);
          await logAudit(env,{actor_type:'teacher',actor_id:admin.id,actor_label:admin.username,action:'teacher.profile.update',entity_type:'teacher_profile',ip,user_agent:ua});
          return reply(request,env,{success:true,message:'تم تحديث ملفك الشخصي.'});
        }
        if(path.endsWith('/me')){
          const rows=await env.DB.prepare('SELECT id,grade,subject FROM teacher_assignments WHERE teacher_admin_id=? ORDER BY grade,subject').bind(admin.id).all();
          await ensureOrDegrade(env,'academy_teacher_profiles',()=>ensureTeacherDirectoryProfiles(env));
          const profile=await env.DB.prepare('SELECT display_name,bio,photo_url,contact_url,card_request_status,card_request_sent_at,card_request_answered_at FROM academy_teacher_profiles WHERE teacher_admin_id=? ORDER BY id LIMIT 1').bind(admin.id).first();
          return reply(request,env,{success:true,teacher:{id:admin.id,name:admin.display_name||admin.username},profile:profile||null,assignments:rows.results||[]});
        }
        if(path.endsWith('/assignments')){
          const rows=await env.DB.prepare('SELECT id,grade,subject FROM teacher_assignments WHERE teacher_admin_id=? ORDER BY grade,subject').bind(admin.id).all();
          return reply(request,env,{success:true,assignments:rows.results||[]});
        }
        if(path.endsWith('/subjects')){
          await ensureArchivedSubjectsTable(env);
          const rows=await env.DB.prepare(`SELECT s.id,s.name,s.grade
            FROM subjects s JOIN teacher_assignments ta
              ON ta.teacher_admin_id=? AND ${arabicNormSql('ta.grade')}=${arabicNormSql('s.grade')} AND ${arabicNormSql('ta.subject')}=${arabicNormSql('s.name')}
            WHERE s.id NOT IN (SELECT subject_id FROM archived_subjects)
            ORDER BY s.grade,s.name`).bind(admin.id).all();
          return reply(request,env,{success:true,subjects:rows.results||[]});
        }
        if(method==='GET'&&path.endsWith('/roster')){
          const grade=clean(url.searchParams.get('grade')||'',80),subject=clean(url.searchParams.get('subject')||'',120);
          if(!grade||!subject)return reply(request,env,{success:false,error:'اختر الصف والمادة المسندين.'},400);
          const assignment=await env.DB.prepare(`SELECT id FROM teacher_assignments WHERE ${arabicNormSql('grade')}=${arabicNormSql('?')} AND ${arabicNormSql('subject')}=${arabicNormSql('?')} AND teacher_admin_id=?`).bind(grade,subject,admin.id).first();
          if(!assignment)return reply(request,env,{success:false,error:'غير مصرح بعرض هذا الصف أو المادة.'},403);
          await ensureColumn(env, "students", "approval_status", "TEXT NOT NULL DEFAULT 'approved'");
          const rows=await env.DB.prepare(`SELECT DISTINCT s.id,s.name,s.grade,s.school FROM students s JOIN student_subjects ss ON ss.student_id=s.id JOIN subjects sub ON sub.id=ss.subject_id WHERE ${arabicNormSql('s.grade')}=${arabicNormSql('?')} AND ${arabicNormSql('sub.grade')}=${arabicNormSql('?')} AND ${arabicNormSql('sub.name')}=${arabicNormSql('?')} AND COALESCE(s.is_active,1)=1 AND COALESCE(s.approval_status,'approved')='approved' AND EXISTS (SELECT 1 FROM academy_teacher_profiles tp JOIN student_teacher_requests tr ON tr.teacher_profile_id=tp.id WHERE tp.teacher_admin_id=? AND tr.student_id=s.id AND tr.status='approved') ORDER BY s.name COLLATE NOCASE LIMIT 500`).bind(grade,grade,subject,admin.id).all();
          return reply(request,env,{success:true,students:rows.results||[]});
        }
      }
    }


    // Teacher quizzes: created by a teacher for an assigned subject, held as 'pending_review'
    // until an admin approves (publishes) them. Students only ever see 'published' exams.
    if (path === '/api/admin/platform/teacher-portal/exams') {
      if (admin.role !== 'teacher') return reply(request,env,{success:false,error:'هذه الخدمة مخصصة لحسابات المدرسين.'},403);
      if (method === 'GET') {
        const rows = await env.DB.prepare(`SELECT e.id,e.title,e.description,e.grade,e.status,e.duration_minutes,e.attempts_allowed,e.show_results,e.created_at,
          sub.name AS subject_name,(SELECT COUNT(*) FROM exam_questions q WHERE q.exam_id=e.id) AS questions_count,
          (SELECT COUNT(*) FROM exam_attempts a WHERE a.exam_id=e.id) AS attempts_count
          FROM exams e LEFT JOIN subjects sub ON sub.id=e.subject_id
          WHERE e.created_by=? ORDER BY e.id DESC LIMIT 100`).bind(admin.username).all();
        return reply(request,env,{success:true,exams:rows.results||[]});
      }
      if (method === 'POST') {
        if (!(await consumeApiRateLimit(env,request,'teacher-exam-create',admin.id,10,3600)))
          return reply(request,env,{success:false,error:'وصلت للحد المسموح لإرسال الاختبارات. حاول لاحقًا.'},429);
        const b = await readBody(request);
        const title = clean(b?.title,160);
        const subjectId = Number(b?.subject_id||0);
        const questions = Array.isArray(b?.questions) ? b.questions : [];
        if (!title) return reply(request,env,{success:false,error:'عنوان الاختبار مطلوب.'},400);
        if (!Number.isInteger(subjectId) || subjectId < 1) return reply(request,env,{success:false,error:'اختر المادة المسندة إليك.'},400);
        if (questions.length < 1 || questions.length > 50) return reply(request,env,{success:false,error:'أضف من سؤال واحد إلى 50 سؤالًا.'},400);
        const subject = await env.DB.prepare('SELECT id,name,grade FROM subjects WHERE id=?').bind(subjectId).first();
        if (!subject) return reply(request,env,{success:false,error:'المادة غير موجودة.'},400);
        const assignment = await env.DB.prepare(`SELECT id FROM teacher_assignments WHERE teacher_admin_id=? AND ${arabicNormSql('grade')}=${arabicNormSql('?')} AND ${arabicNormSql('subject')}=${arabicNormSql('?')}`)
          .bind(admin.id,subject.grade,subject.name).first();
        if (!assignment) return reply(request,env,{success:false,error:'هذه المادة ليست ضمن إسنادات حسابك.'},403);
        const examInput = { duration_minutes:b?.duration_minutes, attempts_allowed:b?.attempts_allowed, status:'draft' };
        const examError = validateExamInput(examInput);
        if (examError) return reply(request,env,{success:false,error:examError},400);
        const cleanQuestions = [];
        for (let i=0;i<questions.length;i++) {
          const q = questions[i] || {};
          const qError = validateExamQuestion(q);
          if (qError) return reply(request,env,{success:false,error:'السؤال '+(i+1)+': '+qError},400);
          const type = clean(q.type,20);
          let correct = q.correct_answer ?? null;
          let options = [];
          if (type === 'mcq') {
            options = q.options.map(o=>clean(String(o),500)).filter(Boolean);
            if (options.length < 2) return reply(request,env,{success:false,error:'السؤال '+(i+1)+': أضف اختيارين على الأقل.'},400);
            correct = clean(String(correct ?? ''),500);
            if (!options.includes(correct)) return reply(request,env,{success:false,error:'السؤال '+(i+1)+': الإجابة الصحيحة يجب أن تكون ضمن الاختيارات.'},400);
          } else if (type === 'true_false') {
            if (correct !== true && correct !== false) return reply(request,env,{success:false,error:'السؤال '+(i+1)+': حدد صح أو خطأ كإجابة صحيحة.'},400);
          } else { correct = null; }
          cleanQuestions.push({type,text:clean(q.question_text,4000),options,correct,points:Number(q.points||1),explanation:clean(q.explanation,2000)});
        }
        const created = await env.DB.prepare(`INSERT INTO exams(title,description,subject_id,grade,status,duration_minutes,attempts_allowed,shuffle_questions,show_results,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)`)
          .bind(title,clean(b?.description,2000),subject.id,subject.grade,'pending_review',b?.duration_minutes?Number(b.duration_minutes):null,b?.attempts_allowed?Number(b.attempts_allowed):1,0,b?.show_results===false?0:1,admin.username).run();
        const examId = created.meta?.last_row_id;
        await env.DB.batch(cleanQuestions.map((q,idx)=>env.DB.prepare(`INSERT INTO exam_questions(exam_id,type,question_text,options_json,correct_answer_json,points,order_index,explanation) VALUES(?,?,?,?,?,?,?,?)`)
          .bind(examId,q.type,q.text,JSON.stringify(q.options),JSON.stringify(q.correct),q.points,idx,q.explanation)));
        await logAudit(env,{actor_type:'teacher',actor_id:admin.id,actor_label:admin.username,action:'teacher.exam.submit',entity_type:'exam',entity_id:examId,ip,user_agent:ua});
        // A submitted exam has to reach the dashboard: the bell for the admins who review exams,
        // and the review queue behind the "بانتظار قرارك" card. Before this the submit only
        // changed the status, so nothing on the dashboard ever moved.
        await notifyAdmins(env,{
          title:'اختبار جديد بانتظار المراجعة',
          body:'المدرس '+admin.username+' أرسل اختبار «'+title+'» لـ'+subject.grade+' · '+subject.name+'، وفيه '+cleanQuestions.length+' سؤالًا.',
          type:'exam',link:'exams',important:1,dedupe:'exam:'+examId+':pending'
        },'exams',ctx,admin.id);
        return reply(request,env,{success:true,id:examId,status:'pending_review',message:'تم إرسال الاختبار إلى الإدارة للمراجعة.'},201);
      }
    }

    // A teacher may correct the questions of their own draft before it goes for review and
    // before any student attempts it. Nothing here widens the teacher's permissions: the exam
    // must be theirs, still a draft, and untouched by students.
    {
      const teacherQuestion = path.match(/^\/api\/admin\/platform\/teacher-portal\/exams\/(\d+)\/questions(?:\/(\d+))?$/);
      if (teacherQuestion) {
        if (admin.role !== 'teacher') return reply(request,env,{success:false,error:'هذه الخدمة مخصصة لحسابات المدرسين.'},403);
        const examId = Number(teacherQuestion[1]);
        const questionId = teacherQuestion[2] ? Number(teacherQuestion[2]) : 0;
        const ownExam = await env.DB.prepare('SELECT id,status FROM exams WHERE id=? AND created_by=?').bind(examId, admin.username).first();
        if (!ownExam) return reply(request,env,{success:false,error:'الاختبار غير موجود.'},404);
        if (String(ownExam.status) !== 'draft') return reply(request,env,{success:false,error:'تعديل الأسئلة متاح للمسودة قبل إرسالها للمراجعة فقط.'},409);
        const attemptCount = await env.DB.prepare('SELECT COUNT(*) AS c FROM exam_attempts WHERE exam_id=?').bind(examId).first();
        if (Number(attemptCount?.c||0) > 0) return reply(request,env,{success:false,error:'لا يمكن تعديل أسئلة اختبار بدأه الطلاب. أنشئ مسودة جديدة.'},409);
        const shapeQuestion = (q) => {
          const type = clean(q?.type,20);
          let options = [], correct = null;
          if (type === 'mcq') {
            options = (Array.isArray(q?.options)?q.options:[]).map(o=>clean(String(o),500)).filter(Boolean);
            correct = clean(String(q?.correct_answer ?? ''),500);
          } else if (type === 'true_false') {
            correct = q?.correct_answer === true || q?.correct_answer === 'true';
          }
          return {type,text:clean(q?.question_text,4000),options,correct,points:Number(q?.points||1),explanation:clean(q?.explanation,2000)};
        };
        if (method === 'POST' && !questionId) {
          const b = await readBody(request);
          const invalid = validateExamQuestion(b);
          if (invalid) return reply(request,env,{success:false,error:invalid},400);
          const q = shapeQuestion(b);
          if (q.type === 'mcq' && (q.options.length < 2 || !q.options.includes(q.correct))) return reply(request,env,{success:false,error:'الإجابة الصحيحة يجب أن تكون ضمن الاختيارات.'},400);
          const nextOrder = await env.DB.prepare('SELECT COALESCE(MAX(order_index),-1)+1 AS n FROM exam_questions WHERE exam_id=?').bind(examId).first();
          await env.DB.prepare(`INSERT INTO exam_questions(exam_id,type,question_text,options_json,correct_answer_json,points,order_index,explanation) VALUES(?,?,?,?,?,?,?,?)`)
            .bind(examId,q.type,q.text,JSON.stringify(q.options),JSON.stringify(q.correct),q.points,Number(nextOrder?.n||0),q.explanation).run();
          return reply(request,env,{success:true});
        }
        if (questionId && (method === 'PUT' || method === 'DELETE')) {
          const question = await env.DB.prepare('SELECT id FROM exam_questions WHERE id=? AND exam_id=?').bind(questionId,examId).first();
          if (!question) return reply(request,env,{success:false,error:'السؤال غير موجود في هذا الاختبار.'},404);
          if (method === 'DELETE') {
            await env.DB.prepare('DELETE FROM exam_questions WHERE id=? AND exam_id=?').bind(questionId,examId).run();
            return reply(request,env,{success:true});
          }
          const b = await readBody(request);
          const invalid = validateExamQuestion(b);
          if (invalid) return reply(request,env,{success:false,error:invalid},400);
          const q = shapeQuestion(b);
          if (q.type === 'mcq' && (q.options.length < 2 || !q.options.includes(q.correct))) return reply(request,env,{success:false,error:'الإجابة الصحيحة يجب أن تكون ضمن الاختيارات.'},400);
          await env.DB.prepare(`UPDATE exam_questions SET type=?,question_text=?,options_json=?,correct_answer_json=?,points=?,explanation=? WHERE id=? AND exam_id=?`)
            .bind(q.type,q.text,JSON.stringify(q.options),JSON.stringify(q.correct),q.points,q.explanation,questionId,examId).run();
          return reply(request,env,{success:true});
        }
        return reply(request,env,{success:false,error:'Not found'},404);
      }
    }

    // AI exam drafts: the assistant writes into the same exams tables as status 'draft'.
    // Students only ever see 'published', so a draft stays private until the teacher sends it
    // for review and an admin approves it, exactly like a hand-written teacher exam.
    if (path === '/api/admin/platform/teacher-portal/exams/ai-draft/limit' && method === 'GET') {
      if (admin.role !== 'teacher') return reply(request,env,{success:false,error:'هذه الخدمة مخصصة لحسابات المدرسين.'},403);
      const windowState = await apiRateLimitWindow(env,request,'teacher-exam-ai-draft',admin.id,5,3600);
      const minutesLeft = Math.max(1, Math.ceil(windowState.retryAfterSeconds / 60));
      return reply(request,env,{success:true,limit:5,used:windowState.attempts,remaining:windowState.remaining,retry_after_seconds:windowState.retryAfterSeconds,message:windowState.remaining>0?('مسودات المساعد: '+windowState.remaining+' من 5'):('وصلت لحد ٥ مسودات في الساعة، جرّب تاني بعد '+arabicMinutesPhrase(minutesLeft)+'.')});
    }
    if (path === '/api/admin/platform/teacher-portal/exams/ai-draft' && method === 'POST') {
      // A crash here used to answer with a bare English server error and nothing else: the teacher
      // could not tell whether a draft was saved, and the reason was invisible. Stage is logged.
      let aiStage='start';
      try{
      if (admin.role !== 'teacher') return reply(request,env,{success:false,error:'هذه الخدمة مخصصة لحسابات المدرسين.'},403);
      if (!(await consumeApiRateLimit(env,request,'teacher-exam-ai-draft',admin.id,5,3600))){
        const windowState = await apiRateLimitWindow(env,request,'teacher-exam-ai-draft',admin.id,5,3600);
        const minutesLeft = Math.max(1, Math.ceil(windowState.retryAfterSeconds / 60));
        return reply(request,env,{success:false,error:'وصلت لحد ٥ مسودات في الساعة، جرّب تاني بعد '+arabicMinutesPhrase(minutesLeft)+'.',limit:5,remaining:0,retry_after_seconds:windowState.retryAfterSeconds},429);
      }
      const b = await readBody(request);
      const subjectId = Number(b?.subject_id||0);
      const topic = clean(b?.topic,500);
      const askedFromText = examCountFromText(b?.topic);
      const askedFromBox = Number(b?.count);
      // A number in the topic line is shorthand for the field and wins only while the field is untouched.
      const boxExplicit = b?.count_explicit === true && Number.isFinite(askedFromBox) && askedFromBox > 0;
      const rawCount = boxExplicit ? Math.floor(askedFromBox) : (askedFromText || (Number.isFinite(askedFromBox) && askedFromBox > 0 ? Math.floor(askedFromBox) : 5));
      const count = Math.max(1, Math.min(EXAM_COUNT_CAP, rawCount));
      const countCapped = rawCount > EXAM_COUNT_CAP;
      if (!topic) return reply(request,env,{success:false,error:'اكتب موضوع الاختبار أو الدرس.'},400);
      const subject = Number.isInteger(subjectId)&&subjectId>0 ? await env.DB.prepare('SELECT id,name,grade FROM subjects WHERE id=?').bind(subjectId).first() : null;
      if (!subject) return reply(request,env,{success:false,error:'اختر المادة المسندة إليك.'},400);
      const assignment = await env.DB.prepare(`SELECT id FROM teacher_assignments WHERE teacher_admin_id=? AND ${arabicNormSql('grade')}=${arabicNormSql('?')} AND ${arabicNormSql('subject')}=${arabicNormSql('?')}`)
        .bind(admin.id,subject.grade,subject.name).first();
      if (!assignment) return reply(request,env,{success:false,error:'هذه المادة ليست ضمن إسنادات حسابك.'},403);
      // Selection is checked against the teacher's registered assignment for this grade AND the
      // subject the curriculum actually covers. A math teacher in a grade whose only reference is
      // philosophy and logic gets a clear refusal, never a philosophy exam.
      // The curriculum scope is advisory until it is proven against the real subject names: a
      // teacher can always generate a draft, and the response says what it could not check.
      let curriculumWarning = '';
      let curriculumUnits = [];
      let referenceTitles = [];
      let referenceEditions = [];
      try {
        const assignments = await env.DB.prepare(`SELECT subject FROM teacher_assignments WHERE teacher_admin_id=? AND ${arabicNormSql('grade')}=${arabicNormSql('?')}`).bind(admin.id, subject.grade).all();
        const assignedSubjects = (assignments.results||[]).map(row=>String(row.subject||'')).filter(Boolean);
        const curriculum = await examCurriculumFor(env, subject.grade, assignedSubjects.length?assignedSubjects:[subject.name]);
        referenceTitles = curriculum.resolved.map(item=>item.reference.title);
        referenceEditions = curriculum.resolved.map(item=>({title:item.reference.title,edition:referenceEdition(item.reference),current:referenceIsCurrent(item.reference)}));
        const selectedWords = examDistinctiveWords(subject.name).sort().join('|');
        const selected = curriculum.resolved.find(item=>examKey(item.subject)===examKey(subject.name))
          || curriculum.resolved.find(item=>examDistinctiveWords(item.subject).sort().join('|')===selectedWords);
        if (selected) curriculumUnits = curriculum.units;
        else curriculumWarning = 'المسودة اتعملت من غير ربط بمرجع الوزارة لمادة «'+subject.name+'» في '+subject.grade+'، فراجع تغطيتها بنفسك.';
      } catch (error) {
        console.error('EXAM_CURRICULUM_LOOKUP_FAILED', error?.message || error);
        curriculumWarning = 'مقدرتش أقرأ مرجع الوزارة دلوقتي، فالمسودة من غير ربط بالمرجع. راجع تغطيتها بنفسك.';
      }
      aiStage='blueprint';
      const blueprintBase = await examBlueprintFor(env, subject.name, subject.grade);
      const audiencePick = examBlueprintForTopic(blueprintBase, topic);
      if(audiencePick.refused) return reply(request,env,{success:false,error:'مواصفة فئة «'+audiencePick.refused+'» فيها أسئلة صواب وخطأ بنص الوزارة، وإنت طالب مفيش صواب وغلط. اختار «تعليم عام» بدل الفئة دي، أو اطلب امتحان للفئة دي من غير القيد ده.'},400);
      const blueprint = audiencePick.blueprint;
      // A pair the subject is not taught in has no paper to build from, so it does not generate at
      // all rather than producing a draft nobody can defend.
      if(blueprint&&!blueprint.ok&&blueprint.status==='not_taught') return reply(request,env,{success:false,error:'المادة «'+subject.name+'» مش مقررة على '+subject.grade+' في '+CURRENT_CURRICULUM_YEAR+'، فمفيش ورقة تتولد منها.'},400);
      aiStage='generate';
      const gen = await generateExamQuestions(env, subject.name, subject.grade, topic, count, curriculumUnits, blueprint, examTypePlanFromText(topic));
      if (!gen.ok) return reply(request,env,{success:false,error:gen.error,stage:gen.stage||null},gen.status||502);
      const questions = gen.questions;
      // The model writes usable questions but its own arithmetic is not the paper's: a 21-item draft
      // came back worth 36 marks, with no duration and no unit on any item (so the coverage check
      // warned about a draft that did cover both units). A conformant draft now carries the paper's
      // own marks per slot and the paper's duration, and each item takes its unit from its slot.
      const paperSpec = (blueprint && blueprint.ok && blueprint.spec && blueprint.spec.paper) || {};
      // The seeded copy of the paper carries its sections, not a per-item slot table, so the slots are
      // expanded from the sections: each section fixes its item count, marks per item and unit.
      // A section fixes its item count and the marks for the whole section, not always a per-item
      // value: 7 marks over 3 items is 3+2+2, and the remainder goes to the first items so the paper
      // adds up to exactly its total.
      const sectionSlots = [];
      for(const section of (paperSpec.sections || [])){
        const items = Number(section.items) || 0;
        const sectionMarks = Number(section.marks) || 0;
        const per = Number(section.marks_per_item) || (items ? Math.floor(sectionMarks / items) : 0) || 1;
        let remainder = items ? Math.max(0, sectionMarks - per * items) : 0;
        for(let k = 0; k < items; k += 1){
          const marks = per + (remainder > 0 ? 1 : 0);
          if(remainder > 0) remainder -= 1;
          sectionSlots.push({ marks, unit: section.unit || '' });
        }
      }
      const itemSlots = (blueprint && blueprint.ok && blueprint.spec && Array.isArray(blueprint.spec.item_blueprint) && blueprint.spec.item_blueprint.length)
        ? blueprint.spec.item_blueprint
        : sectionSlots;
      if(itemSlots.length){
        questions.forEach((question, idx) => {
          const slot = itemSlots[Math.min(idx, itemSlots.length - 1)] || null;
          if(!slot) return;
          if(questions.length === itemSlots.length && Number(slot.marks) > 0) question.points = Number(slot.marks);
          // The slot fixes the unit for that item; a model label that disagrees with the paper's own
          // structure is what made a draft covering both units look like it covered neither.
          if(slot.unit && (questions.length === itemSlots.length || !question.unit)) question.unit = slot.unit;
        });
      }
      const blueprintDuration = Number(paperSpec.duration_minutes) > 0 ? Number(paperSpec.duration_minutes) : null;
      const coverage = examStructuredCoverage(questions, curriculumUnits);
      // A draft asked for one unit is not expected to cover the others, so the warning is scoped
      // to the unit the topic names. Otherwise a correct draft warns about units nobody asked for.
      const allUncovered = curriculumUnits.length?coverage.covered.filter(unit=>!unit.covered).map(unit=>unit.label):[];
      const uncovered = gen.topicUnit ? allUncovered.filter(label=>examNorm(label)===examNorm(gen.topicUnit)) : allUncovered;
      if (!curriculumWarning && uncovered.length) curriculumWarning = 'المسودة مش مغطية الأجزاء دي بوضوح: '+uncovered.join('، ')+'. راجعها قبل الإرسال.';
      aiStage='save';
      const created = await env.DB.prepare(`INSERT INTO exams(title,description,subject_id,grade,status,duration_minutes,attempts_allowed,shuffle_questions,show_results,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)`)
        .bind(examDraftTitle(topic,gen.title,subject.name,subject.grade),'مسودة أنشأها مساعد ZM Academy، راجعها قبل الإرسال.',subject.id,subject.grade,'draft',blueprintDuration,1,0,1,admin.username).run();
      const examId = created.meta?.last_row_id;
      await env.DB.batch(questions.map((q,idx)=>env.DB.prepare(`INSERT INTO exam_questions(exam_id,type,question_text,options_json,correct_answer_json,points,order_index,explanation) VALUES(?,?,?,?,?,?,?,?)`)
        .bind(examId,q.type,q.text,JSON.stringify(q.options),JSON.stringify(q.correct),q.points,idx,q.explanation)));
      await logAudit(env,{actor_type:'teacher',actor_id:admin.id,actor_label:admin.username,action:'teacher.exam.ai_draft',entity_type:'exam',entity_id:examId,ip,user_agent:ua});
      const shortMessage = gen.delivered < gen.requested
        ? 'طلبت '+gen.requested+' سؤال والمساعد رجّع '+gen.delivered+'، ومش هضيف أسئلة من عندي. جرّب تاني أو قسّم الطلب على موضوعين أصغر.'
        : '';
      const capMessage = countCapped
        ? 'الحد الأقصى للمسودة الواحدة '+EXAM_COUNT_CAP+' سؤال، فاتعمل '+count+' من '+rawCount+'. قسّم الباقي على مسودة تانية.'
        : '';
      const staleReferences = referenceEditions.filter(item=>!item.current);
      const editionWarning = staleReferences.length
        ? 'المرجع الرسمي للمادة مش طبعة '+CURRENT_CURRICULUM_YEAR+' ('+staleReferences.map(item=>item.title+(item.edition?' — '+item.edition:' — من غير سنة في الرابط')).join('، ')+')، فالمسودة ممكن تكون على منهج قديم. راجع المرجع قبل ما تبعتها.'
        : '';
      aiStage='note';
      const note = [blueprintNote(subject.name,subject.grade,blueprint,count,topic), examAudienceNote(blueprint), capMessage, shortMessage, curriculumWarning, editionWarning].filter(Boolean).join(' ');
      return reply(request,env,{success:true,id:examId,status:'draft',questions_count:questions.length,requested:gen.requested,delivered:gen.delivered,short:gen.delivered<gen.requested,asked:rawCount,cap:EXAM_COUNT_CAP,capped:countCapped,references:referenceTitles,coverage:coverage.covered,coverage_warning:curriculumWarning||null,reference_editions:referenceEditions,edition_warning:editionWarning||null,blueprint:{has:!!blueprint.ok,label:blueprint.ok?(blueprint.source_label||''):'',academic_year:blueprint.ok?blueprint.academic_year:CURRENT_CURRICULUM_YEAR},message:note?('جهزت مسودة، بس '+note):'جهزت مسودة على منهج المادة. راجع الأسئلة قبل ما تبعتها للإدارة.'},201);
      }catch(error){
        console.error('AI_DRAFT_CRASH', aiStage, error?.message||error, error?.stack||'');
        const saved = aiStage==='note' ? 'المسودة اتحفظت والمشكلة في نص الرسالة بس.' : 'ومفيش مسودة اتحفظت.';
        return reply(request,env,{success:false,error:'حصل خطأ وأنا بجهز المسودة ('+aiStage+')، '+saved+' جرّب تاني بعد دقيقة.',stage:aiStage},500);
      }
    }
    {
      const m = path.match(/^\/api\/admin\/platform\/teacher-portal\/exams\/(\d+)(?:\/(submit))?$/);
      if (m) {
        if (admin.role !== 'teacher') return reply(request,env,{success:false,error:'هذه الخدمة مخصصة لحسابات المدرسين.'},403);
        const id = Number(m[1]);
        const own = await env.DB.prepare('SELECT id,title,description,subject_id,grade,status,duration_minutes,attempts_allowed FROM exams WHERE id=? AND created_by=?').bind(id,admin.username).first();
        if (!own) return reply(request,env,{success:false,error:'الاختبار غير موجود.'},404);
        if (method==='GET' && !m[2]) {
          const qs = await env.DB.prepare('SELECT id,type,question_text,options_json,correct_answer_json,points,explanation FROM exam_questions WHERE exam_id=? ORDER BY order_index ASC,id ASC').bind(id).all();
          return reply(request,env,{success:true,exam:own,questions:(qs.results||[]).map(q=>({id:q.id,type:q.type,question_text:q.question_text,options:safeJsonParse(q.options_json,[]),correct_answer:safeJsonParse(q.correct_answer_json,null),points:q.points,explanation:q.explanation}))});
        }
        // The header of a draft is the teacher's to edit, like its questions: the name, the subject
        // (which carries the grade) and the duration save without regenerating anything, and the same
        // row is what students and the printed paper read.
        if (method==='PUT' && !m[2]) {
          if (own.status!=='draft') return reply(request,env,{success:false,error:'تعديل بيانات الاختبار متاح للمسودات بس. بعد ما يتبعت للمراجعة مينفعش يتعدل.'},409);
          const hb = await readBody(request);
          const title = clean(hb?.title,160);
          if (!title) return reply(request,env,{success:false,error:'اسم الاختبار مينفعش يبقى فاضي.'},400);
          let subjectId = Number(hb?.subject_id||0);
          let grade = String(own.grade||'');
          if (Number.isInteger(subjectId)&&subjectId>0) {
            const subject = await env.DB.prepare('SELECT id,name,grade FROM subjects WHERE id=?').bind(subjectId).first();
            if (!subject) return reply(request,env,{success:false,error:'المادة غير موجودة.'},400);
            const assigned = await env.DB.prepare(`SELECT id FROM teacher_assignments WHERE teacher_admin_id=? AND ${arabicNormSql('grade')}=${arabicNormSql('?')} AND ${arabicNormSql('subject')}=${arabicNormSql('?')}`).bind(admin.id,subject.grade,subject.name).first();
            if (!assigned) return reply(request,env,{success:false,error:'المادة دي مش ضمن إسناداتك.'},403);
            grade = String(subject.grade||grade);
          } else {
            subjectId = Number(own.subject_id||0);
          }
          let duration = null;
          const rawDuration = hb?.duration_minutes;
          if (rawDuration!==undefined && rawDuration!==null && String(rawDuration).trim()!=='') {
            const minutes = Number(rawDuration);
            if (!Number.isFinite(minutes)||minutes<1||minutes>600) return reply(request,env,{success:false,error:'المدة لازم تكون من ١ لـ٦٠٠ دقيقة.'},400);
            duration = Math.floor(minutes);
          }
          await env.DB.prepare(`UPDATE exams SET title=?,subject_id=?,grade=?,duration_minutes=?,updated_at=datetime('now') WHERE id=? AND created_by=? AND status='draft'`)
            .bind(title, subjectId||null, grade, duration, id, admin.username).run();
          await logAudit(env,{actor_type:'teacher',actor_id:admin.id,actor_label:admin.username,action:'teacher.exam.header_update',entity_type:'exam',entity_id:id,details_json:{title,duration},ip,user_agent:ua});
          return reply(request,env,{success:true,message:'تم حفظ بيانات الاختبار.',exam:{id,title,subject_id:subjectId||null,grade,duration_minutes:duration}});
        }
        if (method==='POST' && m[2]==='submit') {
          const res = await env.DB.prepare(`UPDATE exams SET status='pending_review',updated_at=datetime('now') WHERE id=? AND created_by=? AND status='draft'`).bind(id,admin.username).run();
          if (!(res.meta?.changes>0)) return reply(request,env,{success:false,error:'هذا الاختبار ليس مسودة.'},409);
          await logAudit(env,{actor_type:'teacher',actor_id:admin.id,actor_label:admin.username,action:'teacher.exam.submit',entity_type:'exam',entity_id:id,ip,user_agent:ua});
          const submittedCount = await env.DB.prepare('SELECT COUNT(*) AS c FROM exam_questions WHERE exam_id=?').bind(id).first();
          await notifyAdmins(env,{
            title:'اختبار جديد بانتظار المراجعة',
            body:'المدرس '+admin.username+' أرسل اختبار «'+clean(own.title,160)+'» لـ'+clean(own.grade,40)+'، وفيه '+Number(submittedCount?.c||0)+' سؤالًا.',
            type:'exam',link:'exams',important:1,dedupe:'exam:'+id+':pending'
          },'exams',ctx,admin.id);
          return reply(request,env,{success:true,status:'pending_review',message:'تم إرسال الاختبار إلى الإدارة للمراجعة.'});
        }
        if (method==='DELETE' && !m[2]) {
          // It is the teacher's own exam (the row above is looked up by created_by), so they may
          // delete it even after students sat it. The panel names the attempts and their results
          // before the second confirmation; another teacher's exam never reaches this line.
          const deletedAttempts = await deleteExamCascade(env, id);
          await logAudit(env,{actor_type:'teacher',actor_id:admin.id,actor_label:admin.username,action:'teacher.exam.delete',entity_type:'exam',entity_id:id,details_json:{title:own.title,status:own.status,attempts:deletedAttempts},ip,user_agent:ua});
          return reply(request,env,{success:true,deleted_attempts:deletedAttempts});
        }
      }
    }

    // Teacher-submitted learning content: teacher uploads are private until admin approval.
    if (path.startsWith('/api/admin/platform/teacher-content') || path.startsWith('/api/admin/platform/teacher-portal/content')) {
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS teacher_content_submissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        teacher_admin_id INTEGER NOT NULL,
        subject_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        content_type TEXT NOT NULL CHECK(content_type IN ('pdf','image','video','link')),
        file_key TEXT,
        external_url TEXT,
        price REAL NOT NULL DEFAULT 0,
        is_free INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
        review_note TEXT,
        reviewed_by INTEGER,
        reviewed_at TEXT,
        material_id INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`).run();
      await ensureColumn(env,'materials','external_url','TEXT');
      await ensureColumn(env,'materials','file_key','TEXT');
      await ensureMaterialPrintColumns(env);
      await ensureColumn(env,'teacher_content_submissions','print_file_key','TEXT');
      await ensureColumn(env,'teacher_content_submissions','print_file_size','INTEGER');
      const teacherSubmissionColumns=await env.DB.prepare('PRAGMA table_info(teacher_content_submissions)').all();
      if(!(teacherSubmissionColumns.results||[]).some(c=>c.name==='price')) await env.DB.prepare('ALTER TABLE teacher_content_submissions ADD COLUMN price REAL NOT NULL DEFAULT 0').run();
      if(!(teacherSubmissionColumns.results||[]).some(c=>c.name==='is_free')) await env.DB.prepare('ALTER TABLE teacher_content_submissions ADD COLUMN is_free INTEGER NOT NULL DEFAULT 0').run();
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS teacher_content_deletion_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        submission_id INTEGER NOT NULL,
        material_id INTEGER NOT NULL,
        teacher_admin_id INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
        request_note TEXT,
        review_note TEXT,
        reviewed_by INTEGER,
        reviewed_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`).run();

      const teacherDeleteRequestMatch=path.match(/^\/api\/admin\/platform\/teacher-portal\/content\/(\d+)\/delete-request$/);
      if(teacherDeleteRequestMatch&&method==='POST'){
        if(admin.role!=='teacher')return reply(request,env,{success:false,error:'هذه الخدمة مخصصة لحسابات المدرسين.'},403);
        const submissionId=Number(teacherDeleteRequestMatch[1]);
        const submission=await env.DB.prepare(`SELECT id,material_id,status FROM teacher_content_submissions WHERE id=? AND teacher_admin_id=?`).bind(submissionId,admin.id).first();
        if(!submission)return reply(request,env,{success:false,error:'المحتوى غير موجود ضمن محتويات حسابك.'},404);
        if(submission.status!=='approved'||!submission.material_id)return reply(request,env,{success:false,error:'يمكن طلب حذف المحتوى المنشور بعد موافقة الإدارة فقط.'},409);
        const pending=await env.DB.prepare("SELECT id FROM teacher_content_deletion_requests WHERE submission_id=? AND status='pending'").bind(submissionId).first();
        if(pending)return reply(request,env,{success:false,error:'يوجد بالفعل طلب حذف قيد المراجعة لهذا المحتوى.'},409);
        const body=await readBody(request),note=clean(body?.note,500);
        const saved=await env.DB.prepare(`INSERT INTO teacher_content_deletion_requests(submission_id,material_id,teacher_admin_id,request_note,status) VALUES(?,?,?,?,'pending')`).bind(submissionId,submission.material_id,admin.id,note||null).run();
        await logAudit(env,{actor_type:'teacher',actor_id:admin.id,actor_label:admin.username,action:'teacher.content.delete.request',entity_type:'teacher_content_submission',entity_id:submissionId,details_json:{request_id:saved.meta?.last_row_id,material_id:submission.material_id},ip,user_agent:ua});
        return reply(request,env,{success:true,id:saved.meta?.last_row_id,status:'pending',message:'تم إرسال طلب حذف المحتوى إلى الإدارة.'},201);
      }

      if (path === '/api/admin/platform/teacher-portal/content') {
        if (admin.role !== 'teacher') return reply(request,env,{success:false,error:'هذه الخدمة مخصصة لحسابات المدرسين.'},403);
        if (method === 'GET') {
          const rows = await env.DB.prepare(`SELECT s.id,s.title,s.content_type,s.status,s.review_note,s.created_at,s.reviewed_at,
            sub.name AS subject_name,sub.grade,s.external_url,s.material_id,s.price,s.is_free,
            (SELECT r.status FROM teacher_content_deletion_requests r WHERE r.submission_id=s.id ORDER BY r.id DESC LIMIT 1) AS deletion_request_status,
            (SELECT r.review_note FROM teacher_content_deletion_requests r WHERE r.submission_id=s.id ORDER BY r.id DESC LIMIT 1) AS deletion_review_note
            FROM teacher_content_submissions s JOIN subjects sub ON sub.id=s.subject_id
            WHERE s.teacher_admin_id=? ORDER BY s.id DESC LIMIT 200`).bind(admin.id).all();
          return reply(request,env,{success:true,submissions:rows.results||[]});
        }
        if (method === 'POST') {
          const teacherUploadAllowed = await consumeApiRateLimit(env,request,'teacher-content-upload',admin.id,10,3600);
          if (!teacherUploadAllowed) return reply(request,env,{success:false,error:'وصلت للحد المسموح لإرسال المحتوى. حاول لاحقًا.'},429);
          const declaredLength = Number(request.headers.get('Content-Length') || 0);
          if (declaredLength > MAX_FILE_SIZE + 1024 * 1024) return reply(request,env,{success:false,error:'حجم الطلب أكبر من الحد المسموح.'},413);
          try {
            const form=await request.formData();
            const subjectId=Number(form.get('subject_id')||0);
            const title=clean(String(form.get('title')||''),180);
            const contentType=clean(String(form.get('content_type')||''),20);
            const proposedIsFree=Number(form.get('is_free')||0)===1?1:0;
            const proposedPrice=proposedIsFree?0:Number(form.get('price')||0);
            if(!Number.isFinite(proposedPrice)||proposedPrice<0||proposedPrice>MAX_PRICE||(!proposedIsFree&&proposedPrice<1))
              return reply(request,env,{success:false,error:'حدد سعرًا صحيحًا للمحتوى أو اختر أنه مجاني.'},400);
            const subject=await env.DB.prepare('SELECT id,name,grade FROM subjects WHERE id=?').bind(subjectId).first();
            if(!subject||!title||!['pdf','image','video','link'].includes(contentType))
              return reply(request,env,{success:false,error:'حدد المادة والعنوان ونوع المحتوى بشكل صحيح.'},400);
            const requestedGrade=clean(String(form.get('grade')||''),80);
            if(!requestedGrade || normalizeArabicText(requestedGrade)!==normalizeArabicText(subject.grade))
              return reply(request,env,{success:false,error:'الصف المختار لا يطابق صف المادة. اختر الصف والمادة من الإسنادات.'},400);
            const assignment=await env.DB.prepare(`SELECT id FROM teacher_assignments WHERE teacher_admin_id=? AND ${arabicNormSql('grade')}=${arabicNormSql('?')} AND ${arabicNormSql('subject')}=${arabicNormSql('?')}`)
              .bind(admin.id,subject.grade,subject.name).first();
            if(!assignment)return reply(request,env,{success:false,error:'هذه المادة ليست ضمن إسنادات حسابك.'},403);
            let fileKey=null,externalUrl=null,printFileKey=null,printFileSize=null;
            if(contentType==='pdf'||contentType==='image'){
              const file=form.get('file');
              if(!file||typeof file.arrayBuffer!=='function'||file.size<1||file.size>MAX_FILE_SIZE)
                return reply(request,env,{success:false,error:'اختر ملفًا صالحًا لا يتجاوز 50 ميجابايت.'},400);
              const bytes=new Uint8Array(await file.arrayBuffer());
              const sig=bytes.slice(0,12),head=new TextDecoder().decode(sig);
              const isPDF=contentType==='pdf'&&head.startsWith('%PDF-');
              const isJpeg=contentType==='image'&&bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff;
              const isPng=contentType==='image'&&bytes.length>=8&&bytes[0]===0x89&&head.slice(1,4)==='PNG';
              const isWebp=contentType==='image'&&bytes.length>=12&&head.slice(0,4)==='RIFF'&&head.slice(8,12)==='WEBP';
              if(!(isPDF||isJpeg||isPng||isWebp))return reply(request,env,{success:false,error:'صيغة الملف لا تطابق النوع المحدد. استخدم PDF أو JPG أو PNG أو WEBP.'},400);
              fileKey=await uploadToGitHub(env,bytes,file.name||('teacher-'+contentType),isPDF?'application/pdf':isJpeg?'image/jpeg':isPng?'image/png':'image/webp');
              // Optional auto-compressed print copy prepared on the
              // teacher's device at upload; never blocks the submission.
              const printPart=form.get('print_file');
              if(printPart&&typeof printPart.arrayBuffer==='function'&&printPart.size>0&&printPart.size<bytes.length){
                try{
                  const printBytes=new Uint8Array(await printPart.arrayBuffer());
                  const printHead=new TextDecoder().decode(printBytes.slice(0,12));
                  const printIsPdf=printHead.startsWith('%PDF-');
                  const printIsJpeg=printBytes.length>=3&&printBytes[0]===0xff&&printBytes[1]===0xd8&&printBytes[2]===0xff;
                  if(printIsPdf||printIsJpeg){
                    printFileKey=await uploadToGitHub(env,printBytes,'print-copy.'+(printIsPdf?'pdf':'jpg'),printIsPdf?'application/pdf':'image/jpeg');
                    printFileSize=printBytes.length;
                  }
                }catch(e){ printFileKey=null; printFileSize=null; }
              }
            } else {
              externalUrl=clean(String(form.get('external_url')||''),1000);
              if(!/^https:\/\//i.test(externalUrl))return reply(request,env,{success:false,error:'أدخل رابطًا آمنًا يبدأ بـ https://'},400);
            }
            const result=await env.DB.prepare(`INSERT INTO teacher_content_submissions
              (teacher_admin_id,subject_id,title,content_type,file_key,external_url,price,is_free,status,print_file_key,print_file_size)
              VALUES(?,?,?,?,?,?,?,?,'pending',?,?)`).bind(admin.id,subjectId,title,contentType,fileKey,externalUrl,proposedPrice,proposedIsFree,printFileKey,printFileSize).run();
            await logAudit(env,{actor_type:'teacher',actor_id:admin.id,actor_label:admin.username,action:'teacher.content.submit',entity_type:'teacher_content_submission',entity_id:result.meta?.last_row_id,details_json:{subject_id:subjectId,content_type:contentType},ip,user_agent:ua});
            await notifyAdmins(env,{title:'محتوى جديد بانتظار المراجعة',body:`أرسل المدرس «${clean(admin.username,60)}» محتوى بعنوان «${clean(title,120)}» للمراجعة.`,type:'content',link:'teacher-content',dedupe:`submission:${result.meta?.last_row_id}:pending`},'content',ctx);
            return reply(request,env,{success:true,id:result.meta?.last_row_id,status:'pending',message:'تم إرسال المحتوى للمراجعة، ولن يظهر للطلاب قبل موافقة الإدارة.'},201);
          } catch(error) {
            console.error('Teacher content submission error:',error?.message||error);
            return reply(request,env,{success:false,error:'تعذر إرسال المحتوى. تحقق من إعدادات التخزين وحاول مرة أخرى.'},500);
          }
        }
      }

      if(path==='/api/admin/platform/teacher-content/deletion-requests'&&method==='GET'){
        if(!hasPerm(admin.role,'content'))return reply(request,env,{success:false,error:'Forbidden'},403);
        const status=clean(url.searchParams.get('status')||'',20),valid=['pending','approved','rejected'];
        const filter=valid.includes(status)?' WHERE r.status=?':'';
        const query=`SELECT r.id,r.submission_id,r.material_id,r.teacher_admin_id,r.status,r.request_note,r.review_note,r.created_at,r.reviewed_at,
          s.title,s.content_type,s.status AS content_status,a.display_name AS teacher_name,a.username,sub.name AS subject_name,sub.grade
          FROM teacher_content_deletion_requests r
          JOIN teacher_content_submissions s ON s.id=r.submission_id
          JOIN admin_users a ON a.id=r.teacher_admin_id
          JOIN subjects sub ON sub.id=s.subject_id${filter}
          ORDER BY CASE WHEN r.status='pending' THEN 0 ELSE 1 END,r.id DESC LIMIT 300`;
        const rows=valid.includes(status)?await env.DB.prepare(query).bind(status).all():await env.DB.prepare(query).all();
        return reply(request,env,{success:true,requests:rows.results||[]});
      }
      const deletionReviewMatch=path.match(/^\/api\/admin\/platform\/teacher-content\/deletion-requests\/(\d+)\/review$/);
      if(deletionReviewMatch&&method==='POST'){
        if(!hasPerm(admin.role,'content'))return reply(request,env,{success:false,error:'Forbidden'},403);
        const id=Number(deletionReviewMatch[1]),body=await readBody(request),decision=clean(body?.decision,20),note=clean(body?.note,1000);
        if(!['approved','rejected'].includes(decision))return reply(request,env,{success:false,error:'قرار مراجعة طلب الحذف غير صالح.'},400);
        const requestRow=await env.DB.prepare('SELECT * FROM teacher_content_deletion_requests WHERE id=?').bind(id).first();
        if(!requestRow)return reply(request,env,{success:false,error:'طلب الحذف غير موجود.'},404);
        if(requestRow.status!=='pending')return reply(request,env,{success:false,error:'تمت مراجعة طلب الحذف من قبل.'},409);
        let closingNote = note || null;
        let materialHidden = false;
        if(decision==='approved'){
          // الملكية بتتأكد من الطلب نفسه مش من عمود المالك بس: المواد القديمة ممكن يكون
          // teacher_admin_id بتاعها NULL، والمادة ممكن تكون اتحذفت خلاص من شاشة المحتوى.
          // في الحالتين الطلب لازم يتقفل بدل ما يفضل معلق للأبد ويرجّع خطأ كل مرة.
          const material=await env.DB.prepare(`SELECT m.id FROM materials m
            LEFT JOIN teacher_content_submissions s ON s.id=?
            WHERE m.id=? AND (m.teacher_admin_id=? OR (m.teacher_admin_id IS NULL AND s.material_id=m.id))`)
            .bind(requestRow.submission_id,requestRow.material_id,requestRow.teacher_admin_id).first();
          if(material){
            await ensureArchivedMaterialsTable(env);
            const archived=await env.DB.prepare('INSERT OR IGNORE INTO archived_materials(material_id) VALUES(?)').bind(requestRow.material_id).run();
            if(!archived.success&&archived.error)return reply(request,env,{success:false,error:'تعذر إخفاء المحتوى. لم يتم اعتماد طلب الحذف.'},500);
            materialHidden = true;
          } else {
            // المادة ممكن تكون اتحذفت خلاص، أو تكون موجودة بس ملكيتها مش مؤكدة للطلب ده.
            // الرسالة اللي بتوصل للإدارة لازم تقول اللي حصل فعلًا.
            const stillThere = await env.DB.prepare('SELECT id FROM materials WHERE id=?').bind(requestRow.material_id).first();
            closingNote = closingNote || (stillThere
              ? 'المحتوى موجود لكن ملكيته مش مؤكدة لهذا الطلب، فاتقفل الطلب من غير حذف.'
              : 'المحتوى كان محذوفًا بالفعل قبل اعتماد الطلب.');
          }
        }
        await env.DB.prepare(`UPDATE teacher_content_deletion_requests SET status=?,review_note=?,reviewed_by=?,reviewed_at=datetime('now') WHERE id=? AND status='pending'`).bind(decision,closingNote,admin.id,id).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'teacher.content.delete.'+decision,entity_type:'teacher_content_deletion_request',entity_id:id,details_json:{submission_id:requestRow.submission_id,material_id:requestRow.material_id},ip,user_agent:ua});
        const message = decision === 'approved'
          ? (materialHidden
              ? 'تمت الموافقة على طلب الحذف وإخفاء المحتوى عن الطلاب.'
              : 'تم إغلاق طلب الحذف. ' + (closingNote || 'المحتوى لم يعد على المنصة.'))
          : 'تم رفض طلب الحذف، وسيظل المحتوى منشورًا.';
        return reply(request,env,{success:true,status:decision,hidden:materialHidden,note:closingNote,message});
      }

      if (path === '/api/admin/platform/teacher-content/submissions') {
        if (!hasPerm(admin.role,'content')) return reply(request,env,{success:false,error:'Forbidden'},403);
        if (method === 'GET') {
          const status=clean(url.searchParams.get('status')||'',20);
          const valid=['pending','approved','rejected'];
          const filter=valid.includes(status)?' WHERE s.status=?':'';
          const query=`SELECT s.id,s.teacher_admin_id,s.subject_id,s.title,s.content_type,s.file_key,s.external_url,
            s.status,s.review_note,s.created_at,s.reviewed_at,s.material_id,s.price,s.is_free,a.display_name AS teacher_name,a.username,
            sub.name AS subject_name,sub.grade
            FROM teacher_content_submissions s
            JOIN admin_users a ON a.id=s.teacher_admin_id JOIN subjects sub ON sub.id=s.subject_id${filter}
            ORDER BY CASE WHEN s.status='pending' THEN 0 ELSE 1 END,s.id DESC LIMIT 300`;
          const rows=valid.includes(status)?await env.DB.prepare(query).bind(status).all():await env.DB.prepare(query).all();
          return reply(request,env,{success:true,submissions:rows.results||[]});
        }
      }
      const fileMatch=path.match(/^\/api\/admin\/platform\/teacher-content\/submissions\/(\d+)\/file$/);
      if(fileMatch&&method==='GET'){
        if(!hasPerm(admin.role,'content'))return reply(request,env,{success:false,error:'Forbidden'},403);
        const item=await env.DB.prepare('SELECT file_key FROM teacher_content_submissions WHERE id=?').bind(Number(fileMatch[1])).first();
        if(!item?.file_key||!/^(materials|media)\//.test(item.file_key)||item.file_key.includes('..'))
          return reply(request,env,{success:false,error:'الملف غير موجود.'},404);
        if(!env.GITHUB_STORAGE_TOKEN)return reply(request,env,{success:false,error:'التخزين غير مهيأ.'},503);
        const ext=item.file_key.toLowerCase().split('.').pop();
        const contentType=ext==='pdf'?'application/pdf':ext==='png'?'image/png':ext==='webp'?'image/webp':'image/jpeg';
        // Use GitHub's raw representation so previews also work for files above 1 MB.
        const stored=await fetch(githubContentsUrl(item.file_key),{headers:githubHeaders(env,'application/vnd.github.raw')});
        if(!stored.ok)return reply(request,env,{success:false,error:'تعذر جلب الملف من التخزين.'},502);
        return new Response(stored.body,{status:200,headers:{...corsHeaders(request,env),'Content-Type':contentType,'Content-Disposition':'inline','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
      }
      const reviewMatch=path.match(/^\/api\/admin\/platform\/teacher-content\/submissions\/(\d+)\/review$/);
      if(reviewMatch&&method==='POST'){
        if(!hasPerm(admin.role,'content'))return reply(request,env,{success:false,error:'Forbidden'},403);
        const id=Number(reviewMatch[1]),body=await readBody(request),decision=clean(body?.decision,20),note=clean(body?.note,1000);
        if(!['approved','rejected'].includes(decision))return reply(request,env,{success:false,error:'قرار المراجعة غير صالح.'},400);
        const submission=await env.DB.prepare(`SELECT s.*,sub.name AS subject_name FROM teacher_content_submissions s
          JOIN subjects sub ON sub.id=s.subject_id WHERE s.id=?`).bind(id).first();
        if(!submission)return reply(request,env,{success:false,error:'طلب المحتوى غير موجود.'},404);
        if(submission.status!=='pending')return reply(request,env,{success:false,error:'تمت مراجعة هذا الطلب من قبل.'},409);
        if(decision==='approved'){
          await ensureColumn(env, 'materials', 'teacher_admin_id', 'INTEGER');
          const price=body?.price==null?Number(submission.price||0):Number(body.price),isFree=body?.is_free==null?Number(submission.is_free||0):(body.is_free===false||Number(body.is_free)===0?0:1);
          if(!Number.isFinite(price)||price<0||price>MAX_PRICE)return reply(request,env,{success:false,error:'السعر غير صالح.'},400);
          const materialType=submission.content_type==='pdf'?'pdf':submission.content_type==='image'?'lesson':submission.content_type==='video'?'video':'link';
          await ensureMaterialPrintColumns(env);
          const created=await env.DB.prepare(`INSERT INTO materials(subject_id,title,type,price,is_free,file_key,external_url,teacher_admin_id,print_file_key,print_file_size)
            VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(submission.subject_id,submission.title,materialType,price,isFree,submission.file_key,submission.external_url,submission.teacher_admin_id,cleanPrintKey(submission.print_file_key),submission.print_file_size||null).run();
          await env.DB.prepare(`UPDATE teacher_content_submissions SET status='approved',review_note=?,reviewed_by=?,reviewed_at=datetime('now'),material_id=? WHERE id=?`)
            .bind(note||null,admin.id,Number(created.meta?.last_row_id||0),id).run();
          const materialId=Number(created.meta?.last_row_id||0);
          try{
            const subjectRow=await env.DB.prepare(`SELECT grade FROM subjects WHERE id=?`).bind(submission.subject_id).first();
            const subjectGrade=clean(subjectRow?.grade,40);
            if(subjectGrade){
              const audience=await env.DB.prepare(`SELECT st.id FROM students st
                WHERE TRIM(st.grade)=TRIM(?) AND COALESCE(st.is_active,1)=1 AND COALESCE(st.approval_status,'approved')='approved'
                  AND EXISTS (SELECT 1 FROM student_subjects ss WHERE ss.student_id=st.id AND ss.subject_id=?)`).bind(subjectGrade,submission.subject_id).all();
              for(const student of audience.results||[]){
                await notifyStudentAndParents(env, student.id, {
                  title:'محتوى جديد في مادتك',
                  body:`تم نشر «${clean(submission.title,120)}» في مادة ${clean(submission.subject_name,80)}. افتح قسم المواد لتحمله.`,
                  type:'content',
                  link:'materials',
                  important:1,
                  dedupe:`material:${materialId}:published`
                }, ctx);
              }
            }
          }catch(error){ console.error('NOTIFY_MATERIAL_FAILED',error?.message||error); }
        } else {
          await env.DB.prepare(`UPDATE teacher_content_submissions SET status='rejected',review_note=?,reviewed_by=?,reviewed_at=datetime('now') WHERE id=?`)
            .bind(note||'لم يتم توضيح سبب الرفض.',admin.id,id).run();
        }
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'teacher.content.'+decision,entity_type:'teacher_content_submission',entity_id:id,details_json:{note},ip,user_agent:ua});
        if(Number(submission.teacher_admin_id)>0){
          await notifyUsers(env,[{type:'admin',id:Number(submission.teacher_admin_id)}],{
            title: decision==='approved' ? 'تمت الموافقة على محتواك' : 'محتواك محتاج تعديل',
            body: decision==='approved'
              ? `تمت الموافقة على «${clean(submission.title,120)}» ونشره في مادة ${clean(submission.subject_name,80)}.`
              : `تم رفض «${clean(submission.title,120)}».${note?` ملاحظة الإدارة: ${clean(note,300)}`:' راجع الإدارة لمعرفة السبب.'}`,
            type:'content',
            link:'content',
            important: decision==='rejected'?1:0,
            dedupe:`content:${id}:${decision}`
          },ctx);
        }
        return reply(request,env,{success:true,status:decision,message:decision==='approved'?'تمت الموافقة ونشر المحتوى في المادة المحددة.':'تم رفض طلب المحتوى.'});
      }
    }

    // Social publishing: posts are authored by staff and delivered only to their intended audience.
    if (path==='/api/admin/platform/posts') {
      if (!hasPerm(admin.role,'content')) return reply(request,env,{success:false,error:'Forbidden'},403);
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS academy_posts (id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,body TEXT NOT NULL,image_url TEXT,link_url TEXT,audience_type TEXT NOT NULL DEFAULT 'all',audience_value TEXT,status TEXT NOT NULL DEFAULT 'published',created_by TEXT,created_at TEXT NOT NULL DEFAULT (datetime('now')))` ).run();
      await env.DB.prepare("ALTER TABLE academy_posts ADD COLUMN sponsor_name TEXT").run().catch(()=>{});
      await env.DB.prepare("ALTER TABLE academy_posts ADD COLUMN is_sponsored INTEGER NOT NULL DEFAULT 0").run().catch(()=>{});
      await env.DB.prepare("ALTER TABLE academy_posts ADD COLUMN media_type TEXT NOT NULL DEFAULT 'image'").run().catch(()=>{});
      if (method==='GET') {
        const rows=await env.DB.prepare('SELECT * FROM academy_posts ORDER BY id DESC LIMIT 200').all();
        return reply(request,env,{success:true,posts:rows.results||[]});
      }
      if (method==='POST') {
        await env.DB.prepare(`CREATE TABLE IF NOT EXISTS academy_posts (id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,body TEXT NOT NULL,image_url TEXT,link_url TEXT,audience_type TEXT NOT NULL DEFAULT 'all',audience_value TEXT,status TEXT NOT NULL DEFAULT 'published',created_by TEXT,created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
        const b=await readBody(request),title=clean(b?.title,160),body=clean(b?.body,5000);
        if(!title||!body)return reply(request,env,{success:false,error:'العنوان ونص المنشور مطلوبان.'},400);
        const audience=clean(b?.audience_type||'all',20),value=clean(b?.audience_value,120);
        if(!['all','grade','student'].includes(audience))return reply(request,env,{success:false,error:'الجمهور المستهدف غير صالح.'},400);
        if(audience==='grade'&&!value)return reply(request,env,{success:false,error:'حدد الصف المستهدف.'},400);
        if(audience==='student'&&!/^\d+$/.test(value))return reply(request,env,{success:false,error:'حدد رقم الطالب الصحيح.'},400);
        const image=clean(b?.image_url,1000),link=clean(b?.link_url,1000),sponsor=clean(b?.sponsor_name,120),isSponsored=b?.is_sponsored===true||b?.is_sponsored===1||b?.is_sponsored==='1',mediaType=b?.media_type==='video'?'video':'image';
        const validUrl=v=>!v||/^https:\/\//i.test(v);
        if(!validUrl(image)||!validUrl(link))return reply(request,env,{success:false,error:'يجب أن تبدأ الروابط بـ https://'},400);
        if(isSponsored&&!sponsor)return reply(request,env,{success:false,error:'اسم الراعي مطلوب للإعلان المدفوع.'},400);
        const result=await env.DB.prepare(`INSERT INTO academy_posts(title,body,image_url,link_url,audience_type,audience_value,status,created_by,sponsor_name,is_sponsored,media_type) VALUES(?,?,?,?,?,?, 'published', ?,?,?,?)`).bind(title,body,image||null,link||null,audience,value||null,admin.display_name||admin.username,isSponsored?sponsor:null,isSponsored?1:0,mediaType).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'social.post.create',entity_type:'academy_post',entity_id:result.meta?.last_row_id,ip,user_agent:ua});
        return reply(request,env,{success:true,id:result.meta?.last_row_id});
      }
    }
    if (path.startsWith('/api/admin/platform/posts/') && method==='DELETE') {
      if (!hasPerm(admin.role,'content')) return reply(request,env,{success:false,error:'Forbidden'},403);
      const id=Number(path.split('/').pop());
      if(!Number.isInteger(id)||id<1)return reply(request,env,{success:false,error:'رقم المنشور غير صالح.'},400);
      await env.DB.prepare('DELETE FROM academy_posts WHERE id=?').bind(id).run();
      await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'social.post.delete',entity_type:'academy_post',entity_id:id,ip,user_agent:ua});
      return reply(request,env,{success:true});
    }
    if (path==='/api/admin/platform/messages') {
      if (!hasPerm(admin.role,'students') && !hasPerm(admin.role,'students.view')) return reply(request,env,{success:false,error:'Forbidden'},403);
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS academy_teacher_profiles (id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',photo_url TEXT,contact_url TEXT,is_active INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT (datetime('now')))` ).run();
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS academy_teacher_messages (id INTEGER PRIMARY KEY AUTOINCREMENT,teacher_id INTEGER NOT NULL,student_id INTEGER NOT NULL,sender_type TEXT NOT NULL CHECK(sender_type IN ('student','teacher')),body TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT (datetime('now')),read_at TEXT)`).run();
      if(method==='GET'){
        const teacherId=Number(url.searchParams.get('teacher_id')||0),studentId=Number(url.searchParams.get('student_id')||0);
        if(teacherId&&studentId){const rows=await env.DB.prepare(`SELECT m.*,s.name AS student_name,t.display_name AS teacher_name FROM academy_teacher_messages m JOIN students s ON s.id=m.student_id JOIN academy_teacher_profiles t ON t.id=m.teacher_id WHERE m.teacher_id=? AND m.student_id=? ORDER BY m.id ASC LIMIT 300`).bind(teacherId,studentId).all();await env.DB.prepare("UPDATE academy_teacher_messages SET read_at=datetime('now') WHERE teacher_id=? AND student_id=? AND sender_type='student' AND read_at IS NULL").bind(teacherId,studentId).run();return reply(request,env,{success:true,messages:rows.results||[]});}
        const rows=await env.DB.prepare(`SELECT t.id AS teacher_id,t.display_name,s.id AS student_id,s.name AS student_name,MAX(m.created_at) AS last_message_at,(SELECT body FROM academy_teacher_messages x WHERE x.teacher_id=t.id AND x.student_id=s.id ORDER BY x.id DESC LIMIT 1) AS last_message,SUM(CASE WHEN m.sender_type='student' AND m.read_at IS NULL THEN 1 ELSE 0 END) AS unread FROM academy_teacher_messages m JOIN students s ON s.id=m.student_id JOIN academy_teacher_profiles t ON t.id=m.teacher_id GROUP BY t.id,s.id ORDER BY last_message_at DESC LIMIT 200`).all();
        return reply(request,env,{success:true,conversations:rows.results||[]});
      }
      if(method==='POST'){
        const b=await readBody(request),teacherId=Number(b?.teacher_id),studentId=Number(b?.student_id),body=clean(b?.body,2000);
        if(!teacherId||!studentId||!body)return reply(request,env,{success:false,error:'بيانات الرد غير مكتملة.'},400);
        const [teacherExists,studentExists]=await Promise.all([env.DB.prepare('SELECT id FROM academy_teacher_profiles WHERE id=? AND is_active=1').bind(teacherId).first(),env.DB.prepare('SELECT id FROM students WHERE id=?').bind(studentId).first()]);
        if(!teacherExists||!studentExists)return reply(request,env,{success:false,error:'المدرس أو الطالب غير موجود.'},404);
        await env.DB.prepare("INSERT INTO academy_teacher_messages(teacher_id,student_id,sender_type,body) VALUES(?,?,'teacher',?)").bind(teacherId,studentId,body).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'social.message.reply',entity_type:'teacher_message',ip,user_agent:ua});
        return reply(request,env,{success:true});
      }
    }
    if (path==='/api/admin/platform/teacher-join-requests') {
      if(!hasPerm(admin.role,'roles'))return reply(request,env,{success:false,error:'Forbidden'},403);
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS academy_teacher_profiles (id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',photo_url TEXT,contact_url TEXT,is_active INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS student_teacher_requests (id INTEGER PRIMARY KEY AUTOINCREMENT,student_id INTEGER NOT NULL,teacher_profile_id INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),requested_at TEXT NOT NULL DEFAULT (datetime('now')),reviewed_by INTEGER,reviewed_at TEXT,review_note TEXT,UNIQUE(student_id,teacher_profile_id))`).run();
      if(method==='GET'){
        const status=clean(url.searchParams.get('status')??'pending',20),valid=['pending','approved','rejected'];
        const sql=`SELECT r.id,r.student_id,r.teacher_profile_id,r.status,r.requested_at,r.reviewed_at,r.review_note,s.name AS student_name,s.grade AS student_grade,t.display_name AS teacher_name,t.photo_url AS teacher_photo,t.subject,t.grade AS teacher_grade FROM student_teacher_requests r JOIN students s ON s.id=r.student_id JOIN academy_teacher_profiles t ON t.id=r.teacher_profile_id `+(valid.includes(status)?'WHERE r.status=? ':'')+'ORDER BY r.id DESC LIMIT 300';
        const rows=valid.includes(status)?await env.DB.prepare(sql).bind(status).all():await env.DB.prepare(sql).all();
        return reply(request,env,{success:true,requests:rows.results||[]});
      }
    }
    const joinReview=path.match(/^\/api\/admin\/platform\/teacher-join-requests\/(\d+)\/review$/);
    if(joinReview&&method==='POST'){
      if(!hasPerm(admin.role,'roles'))return reply(request,env,{success:false,error:'Forbidden'},403);
      const id=Number(joinReview[1]),b=await readBody(request),decision=clean(b?.decision,20),note=clean(b?.note,1000);
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS student_teacher_requests (id INTEGER PRIMARY KEY AUTOINCREMENT,student_id INTEGER NOT NULL,teacher_profile_id INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),requested_at TEXT NOT NULL DEFAULT (datetime('now')),reviewed_by INTEGER,reviewed_at TEXT,review_note TEXT,UNIQUE(student_id,teacher_profile_id))`).run();
      if(!['approved','rejected'].includes(decision))return reply(request,env,{success:false,error:'قرار المراجعة غير صالح.'},400);
      const requestRow=await env.DB.prepare('SELECT * FROM student_teacher_requests WHERE id=?').bind(id).first();
      if(!requestRow)return reply(request,env,{success:false,error:'طلب الانضمام غير موجود.'},404);
      if(requestRow.status!=='pending')return reply(request,env,{success:false,error:'تمت مراجعة الطلب من قبل.'},409);
      const reviewed=await env.DB.prepare("UPDATE student_teacher_requests SET status=?,reviewed_by=?,reviewed_at=datetime('now'),review_note=? WHERE id=? AND status='pending'").bind(decision,admin.id,note||null,id).run();
      if(!(reviewed.meta?.changes||0))return reply(request,env,{success:false,error:'تمت مراجعة الطلب بالفعل.'},409);
      await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'teacher.join_request.'+decision,entity_type:'student_teacher_request',entity_id:id,ip,user_agent:ua});
      try{
        const studentRow=await env.DB.prepare('SELECT name FROM students WHERE id=?').bind(requestRow.student_id).first();
        const teacherRow=await env.DB.prepare('SELECT display_name FROM academy_teacher_profiles WHERE id=?').bind(requestRow.teacher_profile_id).first();
        const teacherName=clean(teacherRow?.display_name,80)||'المدرس';
        const studentName=clean(studentRow?.name,80)||'طالب';
        if(decision==='approved'){
          await notifyStudentAndParents(env, requestRow.student_id, {
            title:'تمت الموافقة على انضمامك',
            body:`وافق «${teacherName}» على طلب انضمامك. تقدر تدخل صفحة المدرسين وتتابع محتواه من دلوقتي.`,
            type:'account',
            link:'teachers',
            important:1,
            dedupe:`joinreq:${id}:approved`
          },ctx);
        }else{
          await notifyStudentAndParents(env, requestRow.student_id, {
            title:'تم رفض طلب انضمامك',
            body:`طلب انضمامك إلى «${teacherName}» لم يُعتمد.${note?` ملاحظة الإدارة: ${note}`:''}`,
            type:'account',
            link:'teachers',
            dedupe:`joinreq:${id}:rejected`
          },ctx);
        }
        await notifyAdmins(env,{
          title: decision==='approved' ? 'تم اعتماد طلب انضمام' : 'تم رفض طلب انضمام',
          body: `${decision==='approved'?'اعتمدت':'رفضت'} انضمام «${studentName}» إلى «${teacherName}».`,
          type:'account',
          link:'teacher-join-requests',
          dedupe:`joinreq:${id}:${decision}:admin`
        },'roles',ctx,session.admin_id);
      }catch(error){ console.error('NOTIFY_JOIN_DECISION_FAILED',error?.message||error); }
      return reply(request,env,{success:true,status:decision});
    }

    if (path==='/api/admin/platform/teachers') {
      if (!hasPerm(admin.role,'content')) return reply(request,env,{success:false,error:'Forbidden'},403);
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS academy_teacher_profiles (id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',photo_url TEXT,contact_url TEXT,is_active INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
      if(method==='GET'){
        const rows=await env.DB.prepare('SELECT * FROM academy_teacher_profiles ORDER BY sort_order,id').all();
        return reply(request,env,{success:true,teachers:rows.results||[]});
      }
      if(method==='POST'){
        const b=await readBody(request),name=clean(b?.display_name,100),subject=clean(b?.subject,120),grade=clean(b?.grade,80),bio=clean(b?.bio,1000),photo=clean(b?.photo_url,1000),contact=clean(b?.contact_url,1000);
        if(!name||!subject)return reply(request,env,{success:false,error:'اسم المدرس والمادة مطلوبان.'},400);
        if((photo&&!/^https:\/\//i.test(photo))||(contact&&!/^https:\/\//i.test(contact)))return reply(request,env,{success:false,error:'الروابط يجب أن تبدأ بـ https://'},400);
        const result=await env.DB.prepare('INSERT INTO academy_teacher_profiles(display_name,subject,grade,bio,photo_url,contact_url,sort_order) VALUES(?,?,?,?,?,?,?)').bind(name,subject,grade,bio,photo||null,contact||null,Number.isFinite(Number(b?.sort_order))?Math.max(0,Math.min(999,Number(b.sort_order))):0).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'social.teacher.create',entity_type:'teacher_profile',entity_id:result.meta?.last_row_id,ip,user_agent:ua});
        return reply(request,env,{success:true,id:result.meta?.last_row_id});
      }
    }
    if(path.startsWith('/api/admin/platform/teachers/')&&method==='DELETE'){
      if(!hasPerm(admin.role,'content'))return reply(request,env,{success:false,error:'Forbidden'},403);
      const id=Number(path.split('/').pop());
      await env.DB.prepare('UPDATE academy_teacher_profiles SET is_active=0 WHERE id=?').bind(id).run();
      return reply(request,env,{success:true});
    }

    // Homepage teacher gallery. The admin screen ("إدارة معرض المدرسين في الصفحة الرئيسية")
    // lists, adds, edits, hides and uploads a photo here. These routes write the same
    // academy_teacher_profiles rows the public teacher directory reads, so a change shows on
    // the site immediately. Hiding keeps the row (is_active=0) instead of deleting it.
    if (path.startsWith('/api/admin/platform/teacher-directory')) {
      // The exam editor's owner picker reads this directory, so a role allowed to manage exams
      // may read it too; adding and editing teacher profiles stays with roles/content.
      const directoryRead = method === 'GET';
      if (!hasPerm(admin.role,'roles') && !hasPerm(admin.role,'content') && !(directoryRead && hasPerm(admin.role,'exams'))) return reply(request,env,{success:false,error:'Forbidden'},403);
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS academy_teacher_profiles (id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',photo_url TEXT,contact_url TEXT,is_active INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
      await ensureColumn(env, 'academy_teacher_profiles', 'teacher_admin_id', 'INTEGER');
      await ensureColumn(env, 'academy_teacher_profiles', 'card_request_status', "TEXT NOT NULL DEFAULT ''");
      await ensureColumn(env, 'academy_teacher_profiles', 'card_request_sent_at', 'TEXT');
      await ensureColumn(env, 'academy_teacher_profiles', 'card_request_answered_at', 'TEXT');

      if (path === '/api/admin/platform/teacher-directory/photo' && method === 'POST') {
        if (!await consumeApiRateLimit(env, request, 'admin-teacher-gallery-photo', admin.id, 20, 3600)) return reply(request,env,{success:false,error:'محاولات رفع كثيرة. حاول لاحقًا.'},429);
        const declaredLength = Number(request.headers.get('Content-Length') || 0);
        if (declaredLength > 6*1024*1024) return reply(request,env,{success:false,error:'حجم الصورة يجب ألا يتجاوز 5 ميجابايت.'},413);
        try {
          const form = await request.formData(), file = form.get('photo');
          if (!file || typeof file.arrayBuffer !== 'function' || file.size < 1 || file.size > 5*1024*1024) return reply(request,env,{success:false,error:'اختر صورة لا يتجاوز حجمها 5 ميجابايت.'},400);
          const bytes = new Uint8Array(await file.arrayBuffer());
          const jpeg = bytes.length>=3 && bytes[0]===0xff && bytes[1]===0xd8 && bytes[2]===0xff;
          const png = bytes.length>=8 && bytes[0]===0x89 && new TextDecoder().decode(bytes.slice(1,4))==='PNG';
          const webp = bytes.length>=12 && new TextDecoder().decode(bytes.slice(0,4))==='RIFF' && new TextDecoder().decode(bytes.slice(8,12))==='WEBP';
          const type = jpeg ? 'image/jpeg' : png ? 'image/png' : webp ? 'image/webp' : '';
          if (!type) return reply(request,env,{success:false,error:'الصورة يجب أن تكون JPG أو PNG أو WEBP صحيحة.'},415);
          const key = await uploadToGitHub(env, bytes, file.name || 'teacher-gallery-photo', type);
          const photoUrl = new URL(request.url).origin + '/api/media/' + encodeURIComponent(key);
          await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'teacher.gallery.photo',entity_type:'teacher_profile',entity_id:null,ip,user_agent:ua});
          return reply(request,env,{success:true,photo_url:photoUrl});
        } catch (error) {
          console.error('ADMIN_TEACHER_GALLERY_PHOTO_ERROR:', error?.message || error);
          return reply(request,env,{success:false,error:'تعذر رفع الصورة. تحقق من إعدادات التخزين وحاول مرة أخرى.'},500);
        }
      }

      if (path === '/api/admin/platform/teacher-directory') {
        if (method === 'GET') {
          await syncTeacherDirectoryProfiles(env).catch(error=>console.error('TEACHER_DIRECTORY_AUTO_SYNC_FAILED',error?.message||error));
          const rows = await env.DB.prepare('SELECT id,display_name,subject,grade,bio,photo_url,contact_url,is_active,sort_order,created_at,teacher_admin_id,card_request_status,card_request_sent_at,card_request_answered_at FROM academy_teacher_profiles ORDER BY sort_order,id').all();
          return reply(request,env,{success:true,teachers:rows.results||[]});
        }
        if (method === 'POST') {
          const b = await readBody(request);
          const name = clean(b?.display_name,120), subject = clean(b?.subject,160), grade = clean(b?.grade,160), bio = clean(b?.bio,1000);
          const photo = clean(b?.photo_url,1000), contact = clean(b?.contact_url,1000);
          if (!name) return reply(request,env,{success:false,error:'اكتب اسم المدرس.'},400);
          if ((photo && !/^https:\/\//i.test(photo)) || (contact && !/^https:\/\//i.test(contact))) return reply(request,env,{success:false,error:'الروابط يجب أن تبدأ بـ https://'},400);
          const result = await env.DB.prepare('INSERT INTO academy_teacher_profiles(display_name,subject,grade,bio,photo_url,contact_url,is_active,sort_order) VALUES(?,?,?,?,?,?,?,?)')
            .bind(name, subject, grade, bio, photo||null, contact||null, b?.is_active===false?0:1, Number.isFinite(Number(b?.sort_order))?Math.max(0,Math.min(9999,Number(b.sort_order))):0).run();
          await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'teacher.gallery.create',entity_type:'teacher_profile',entity_id:result.meta?.last_row_id,ip,user_agent:ua});
          return reply(request,env,{success:true,id:result.meta?.last_row_id});
        }
      }

      // A teacher account without a profile row is invisible to the exam owner picker, and an
      // exam can only be owned by a profile. This links the two instead of leaving the picker
      // empty with no explanation: one profile per teacher account, no duplicates.
      if (path === '/api/admin/platform/teacher-directory/sync' && method === 'POST') {
        const { linked, created } = await syncTeacherDirectoryProfiles(env);
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'teacher.directory.sync',entity_type:'teacher_profile',entity_id:null,details_json:{linked,created},ip,user_agent:ua});
        const rows = await env.DB.prepare('SELECT id,display_name,subject,grade,is_active,teacher_admin_id FROM academy_teacher_profiles ORDER BY sort_order,id').all();
        return reply(request,env,{success:true,linked,created,teachers:rows.results||[]});
      }
      // Ask the teacher to complete the card (photo and description). The card stays in the
      // directory either way; a "no photo" answer is remembered so nobody asks twice.
      const cardRequestMatch = path.match(/^\/api\/admin\/platform\/teacher-directory\/(\d+)\/card-request$/);
      if (cardRequestMatch && method === 'POST') {
        const id = Number(cardRequestMatch[1]);
        const b = await readBody(request).catch(()=>null);
        const profile = await env.DB.prepare('SELECT id,display_name,teacher_admin_id,photo_url,bio,card_request_status FROM academy_teacher_profiles WHERE id=?').bind(id).first();
        if (!profile) return reply(request,env,{success:false,error:'المدرس مش موجود في الدليل.'},404);
        const teacherId = Number(profile.teacher_admin_id||0);
        if (!teacherId) return reply(request,env,{success:false,error:'المدرس ده مش مربوط بحساب، فمش هينفع يوصله إشعار. اربط حسابه من قسم المدرسين الأول.'},409);
        const askStatus = String(profile.card_request_status||'');
        const force = !!(b && b.force);
        if (askStatus === 'done' && !force) return reply(request,env,{success:false,error:'المدرس كمّل كارتة بالفعل.'},409);
        if (askStatus === 'pending' && !force) return reply(request,env,{success:true,already:true,message:'الطلب مستني رد المدرس.'});
        await env.DB.prepare("UPDATE academy_teacher_profiles SET card_request_status='pending',card_request_sent_at=datetime('now') WHERE id=?").bind(id).run();
        const notified = await notifyUsers(env,[{type:'admin',id:teacherId}],{
          title:'كمّل كارتك في دليل المدرسين',
          body:'كارتك ظاهر للطلاب باسمك وموادك. تحب تضيف صورة ونبذة قصيرة عشان يبقى أوضح؟ لو مش عايز صورة، قولنا وهنسيب الكارت باسمك وموادك زي ما هو.',
          type:'card_request', important:1, dedupe:`card-request:${id}:${Date.now()}`
        },ctx);
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'teacher.card.request',entity_type:'teacher_profile',entity_id:id,ip,user_agent:ua});
        return reply(request,env,{success:true,notified,message:'وصل طلب تكملة الكارت للمدرس.'});
      }
      const galleryMatch = path.match(/^\/api\/admin\/platform\/teacher-directory\/(\d+)$/);
      if (galleryMatch) {
        const id = Number(galleryMatch[1]);
        const existing = await env.DB.prepare('SELECT id FROM academy_teacher_profiles WHERE id=?').bind(id).first();
        if (!existing) return reply(request,env,{success:false,error:'المدرس غير موجود في المعرض.'},404);
        if (method === 'PATCH' || method === 'PUT') {
          const b = await readBody(request), sets = [], vals = [];
          const set = (column, value) => { sets.push(column + '=?'); vals.push(value); };
          if (b && typeof b.display_name === 'string') { const v = clean(b.display_name,120); if (!v) return reply(request,env,{success:false,error:'اكتب اسم المدرس.'},400); set('display_name', v); }
          if (b && typeof b.subject === 'string') set('subject', clean(b.subject,160));
          if (b && typeof b.grade === 'string') set('grade', clean(b.grade,160));
          if (b && typeof b.bio === 'string') set('bio', clean(b.bio,1000));
          if (b && typeof b.photo_url === 'string') { const v = clean(b.photo_url,1000); if (v && !/^https:\/\//i.test(v)) return reply(request,env,{success:false,error:'الروابط يجب أن تبدأ بـ https://'},400); set('photo_url', v || null); }
          if (b && typeof b.contact_url === 'string') { const v = clean(b.contact_url,1000); if (v && !/^https:\/\//i.test(v)) return reply(request,env,{success:false,error:'الروابط يجب أن تبدأ بـ https://'},400); set('contact_url', v || null); }
          if (b && b.is_active !== undefined) set('is_active', b.is_active ? 1 : 0);
          if (b && b.sort_order !== undefined && Number.isFinite(Number(b.sort_order))) set('sort_order', Math.max(0,Math.min(9999,Number(b.sort_order))));
          if (!sets.length) return reply(request,env,{success:false,error:'لا يوجد تغيير لحفظه.'},400);
          await env.DB.prepare('UPDATE academy_teacher_profiles SET ' + sets.join(',') + ' WHERE id=?').bind(...vals, id).run();
          await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'teacher.gallery.update',entity_type:'teacher_profile',entity_id:id,ip,user_agent:ua});
          return reply(request,env,{success:true,id});
        }
        if (method === 'DELETE') {
          await env.DB.prepare('UPDATE academy_teacher_profiles SET is_active=0 WHERE id=?').bind(id).run();
          await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'teacher.gallery.hide',entity_type:'teacher_profile',entity_id:id,ip,user_agent:ua});
          return reply(request,env,{success:true,id});
        }
      }

      return reply(request,env,{success:false,error:'Not found'},404);
    }

    // Student directory (platform API alias for the legacy admin route).
    if (method==='GET' && path==='/api/admin/platform/students') {
      if (!hasPerm(admin.role,'students') && !hasPerm(admin.role,'students.view')) {
        return reply(request, env, {success:false,error:'Forbidden'},403);
      }
      const rows = await env.DB.prepare(`
        SELECT id, name, phone, parent_phone, grade, school, governorate, created_at
        FROM students
        ORDER BY id DESC
        LIMIT 500
      `).all();
      return reply(request, env, {success:true, students:rows.results||[]});
    }

    // Attendance management: admin and assigned teacher role permission.
    if (path.startsWith('/api/admin/platform/attendance')) {
      const teacherAttendance=admin.role==='teacher';
      if (!teacherAttendance&&!hasPerm(admin.role,'attendance')) return reply(request,env,{success:false,error:'Forbidden'},403);
      const teacherSessionScope=`EXISTS (SELECT 1 FROM teacher_assignments ta JOIN subjects sub ON sub.id=s.subject_id WHERE ta.teacher_admin_id=? AND ${arabicNormSql('ta.grade')}=${arabicNormSql('s.grade')} AND ${arabicNormSql('ta.subject')}=${arabicNormSql('sub.name')} AND ${arabicNormSql('sub.grade')}=${arabicNormSql('s.grade')})`;
      if (method==='GET' && path==='/api/admin/platform/attendance/roster') {
        const grade=clean(url.searchParams.get('grade')||'',80);
        const subjectId=Number(url.searchParams.get('subject_id')||0);
        if(!grade)return reply(request,env,{success:false,error:'اختر الصف الدراسي أولًا.'},400);
        if(teacherAttendance){
          if(!Number.isInteger(subjectId)||subjectId<1)return reply(request,env,{success:false,error:'اختر المادة المسندة إليك.'},400);
          const assigned=await env.DB.prepare(`SELECT 1 FROM teacher_assignments ta JOIN subjects sub ON sub.id=? AND ${arabicNormSql('ta.grade')}=${arabicNormSql('sub.grade')} AND ${arabicNormSql('ta.subject')}=${arabicNormSql('sub.name')} WHERE ta.teacher_admin_id=? AND ${arabicNormSql('ta.grade')}=${arabicNormSql('?')} LIMIT 1`).bind(subjectId,admin.id,grade).first();
          if(!assigned)return reply(request,env,{success:false,error:'هذه المادة أو الصف غير مسند إليك.'},403);
          const rows=await env.DB.prepare(`SELECT DISTINCT s.id,s.name,s.phone,s.grade,s.school FROM students s JOIN student_subjects ss ON ss.student_id=s.id AND ss.subject_id=? WHERE ${arabicNormSql('s.grade')}=${arabicNormSql('?')} AND COALESCE(s.is_active,1)=1 AND COALESCE(s.approval_status,'approved')='approved' AND EXISTS (SELECT 1 FROM academy_teacher_profiles tp JOIN student_teacher_requests tr ON tr.teacher_profile_id=tp.id WHERE tp.teacher_admin_id=? AND tr.student_id=s.id AND tr.status='approved') ORDER BY s.name COLLATE NOCASE LIMIT 500`).bind(subjectId,grade,admin.id).all();
          return reply(request,env,{success:true,students:rows.results||[]});
        }
        const rows=await env.DB.prepare(`SELECT id,name,phone,grade,school FROM students WHERE ${arabicNormSql('grade')}=${arabicNormSql('?')} AND COALESCE(is_active,1)=1 ORDER BY name COLLATE NOCASE LIMIT 500`).bind(grade).all();
        return reply(request,env,{success:true,students:rows.results||[]});
      }
      if (method==='GET' && path==='/api/admin/platform/attendance/sessions') {
        const grade=clean(url.searchParams.get('grade')||'',80);
        const date=clean(url.searchParams.get('date')||'',10);
        const where=[],args=[];
        if(grade){where.push(`${arabicNormSql('s.grade')}=${arabicNormSql('?')}`);args.push(grade);}
        if(date){where.push('s.session_date=?');args.push(date);}
        if(teacherAttendance){where.push(teacherSessionScope);args.push(admin.id);}
        const rows=await env.DB.prepare(`SELECT s.*,
          (SELECT COUNT(*) FROM attendance_records r WHERE r.session_id=s.id) AS marked_count,
          (SELECT COUNT(*) FROM students st
            WHERE ${arabicNormSql('st.grade')}=${arabicNormSql('s.grade')}
              AND COALESCE(st.is_active,1)=1
              AND COALESCE(st.approval_status,'approved')='approved'
              AND (s.subject_id IS NULL OR EXISTS (
                SELECT 1 FROM student_subjects ss
                WHERE ss.student_id=st.id AND ss.subject_id=s.subject_id
              ))) AS roster_count
          FROM attendance_sessions s ${where.length?'WHERE '+where.join(' AND '):''}
          ORDER BY s.session_date DESC,s.id DESC LIMIT 200`).bind(...args).all();
        return reply(request,env,{success:true,sessions:rows.results||[]});
      }
      if (method==='POST' && path==='/api/admin/platform/attendance/sessions') {
        const b=await readBody(request),title=clean(b?.title,120),grade=clean(b?.grade,80),date=clean(b?.session_date,10),subjectId=Number(b?.subject_id||0);
        if(!title||!grade||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date+'T00:00:00Z')))return reply(request,env,{success:false,error:'العنوان والصف والتاريخ مطلوبة بصورة صحيحة.'},400);
        if(subjectId<0||!Number.isInteger(subjectId))return reply(request,env,{success:false,error:'المادة غير صحيحة.'},400);
        if(teacherAttendance){
          if(!subjectId)return reply(request,env,{success:false,error:'اختر المادة المسندة إليك.'},400);
          const assigned=await env.DB.prepare(`SELECT sub.grade AS canonical_grade FROM teacher_assignments ta JOIN subjects sub ON sub.id=? AND ${arabicNormSql('ta.grade')}=${arabicNormSql('sub.grade')} AND ${arabicNormSql('ta.subject')}=${arabicNormSql('sub.name')} WHERE ta.teacher_admin_id=? AND ${arabicNormSql('ta.grade')}=${arabicNormSql('?')}`).bind(subjectId,admin.id,grade).first();
          if(!assigned)return reply(request,env,{success:false,error:'لا يمكنك إنشاء جلسة لهذه المادة أو الصف.'},403);
          var attendanceGrade=assigned.canonical_grade;
        } else if(subjectId){
          const subject=await env.DB.prepare('SELECT id FROM subjects WHERE id=? AND grade=?').bind(subjectId,grade).first();
          if(!subject)return reply(request,env,{success:false,error:'المادة لا تتبع الصف المحدد.'},400);
        }
        const sessionGrade=teacherAttendance?(attendanceGrade||grade):grade;
        const result=await env.DB.prepare(`INSERT INTO attendance_sessions(title,grade,subject_id,session_date,created_by) VALUES(?,?,?,?,?)`).bind(title,sessionGrade,subjectId||null,date,admin.display_name||admin.username).run();
        const id=Number(result.meta?.last_row_id||0);
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'attendance.session.create',entity_type:'attendance_session',entity_id:id,details_json:{grade:sessionGrade,date,subject_id:subjectId||null},ip,user_agent:ua});
        return reply(request,env,{success:true,id});
      }
      const sessionMatch=path.match(/^\/api\/admin\/platform\/attendance\/sessions\/(\d+)$/);
      if(method==='GET'&&sessionMatch){
        const id=Number(sessionMatch[1]);
        const session=await env.DB.prepare('SELECT * FROM attendance_sessions s WHERE s.id=?'+(teacherAttendance?' AND '+teacherSessionScope:'')).bind(...(teacherAttendance?[id,admin.id]:[id])).first();
        if(!session)return reply(request,env,{success:false,error:'جلسة الحضور غير موجودة أو غير مسندة إليك.'},404);
        const rows=await env.DB.prepare(`SELECT st.id AS student_id,st.name,st.phone,st.grade,r.status,r.note,r.marked_by,r.marked_at
          FROM students st LEFT JOIN attendance_records r ON r.student_id=st.id AND r.session_id=?
          WHERE ${arabicNormSql('st.grade')}=${arabicNormSql('?')}
            AND COALESCE(st.is_active,1)=1
            AND COALESCE(st.approval_status,'approved')='approved'
            AND (? IS NULL OR EXISTS (
              SELECT 1 FROM student_subjects ss
              WHERE ss.student_id=st.id AND ss.subject_id=?
            ))
          ORDER BY st.name COLLATE NOCASE`).bind(id,session.grade,session.subject_id,session.subject_id).all();
        return reply(request,env,{success:true,session,records:rows.results||[]});
      }
      const recordsMatch=path.match(/^\/api\/admin\/platform\/attendance\/sessions\/(\d+)\/records$/);
      if(method==='PUT'&&recordsMatch){
        const id=Number(recordsMatch[1]),session=await env.DB.prepare('SELECT s.id,s.grade,s.subject_id,s.status FROM attendance_sessions s WHERE s.id=?'+(teacherAttendance?' AND '+teacherSessionScope:'')).bind(...(teacherAttendance?[id,admin.id]:[id])).first();
        if(!session)return reply(request,env,{success:false,error:'جلسة الحضور غير موجودة.'},404);
        if(session.status!=='open')return reply(request,env,{success:false,error:'الجلسة مغلقة ولا يمكن تعديلها.'},409);
        const b=await readBody(request),records=Array.isArray(b?.records)?b.records:[];
        if(!records.length||records.length>500)return reply(request,env,{success:false,error:'قائمة الحضور فارغة أو تتجاوز الحد المسموح.'},400);
        const allowed=new Set(['present','absent','late','excused']),seen=new Set(),batch=[];
        for(const item of records){
          const studentId=Number(item?.student_id),status=clean(item?.status,20),note=clean(item?.note,300);
          if(!Number.isInteger(studentId)||studentId<1||!allowed.has(status)||seen.has(studentId))return reply(request,env,{success:false,error:'يوجد سجل حضور غير صالح أو مكرر.'},400);
          seen.add(studentId);
          const student=await env.DB.prepare(`SELECT id FROM students
            WHERE id=? AND ${arabicNormSql('grade')}=${arabicNormSql('?')}
              AND COALESCE(is_active,1)=1
              AND COALESCE(approval_status,'approved')='approved'
              AND (? IS NULL OR EXISTS (
                SELECT 1 FROM student_subjects ss
                WHERE ss.student_id=students.id AND ss.subject_id=?
              ))`).bind(studentId,session.grade,session.subject_id,session.subject_id).first();
          if(!student)return reply(request,env,{success:false,error:'أحد الطلاب لا ينتمي إلى الصف المحدد.'},400);
          batch.push(env.DB.prepare(`INSERT INTO attendance_records(session_id,student_id,status,note,marked_by,marked_at) VALUES(?,?,?,?,?,datetime('now')) ON CONFLICT(session_id,student_id) DO UPDATE SET status=excluded.status,note=excluded.note,marked_by=excluded.marked_by,marked_at=datetime('now')`).bind(id,studentId,status,note,admin.display_name||admin.username));
        }
        await env.DB.batch(batch);
        await env.DB.prepare("UPDATE attendance_sessions SET updated_at=datetime('now') WHERE id=?").bind(id).run();
        try{
          for(const item of records){
            if(item.status!=='absent'&&item.status!=='late') continue;
            const child=await env.DB.prepare(`SELECT name FROM students WHERE id=?`).bind(Number(item.student_id)).first();
            await notifyParentsOfStudent(env, Number(item.student_id), {
              title: item.status==='absent' ? 'غياب في حصة اليوم' : 'تأخير في حصة اليوم',
              body: `تم تسجيل ${item.status==='absent'?'غياب':'تأخير'} لـ«${clean(child?.name,80)}» في حصة ${clean(session.grade,40)}. افتح بوابة ولي الأمر لمتابعة الحضور.`,
              type:'attendance',
              link:'attendance',
              important: item.status==='absent'?1:0,
              dedupe:`attendance:${id}:${Number(item.student_id)}:${item.status}`
            }, ctx);
          }
        }catch(error){ console.error('NOTIFY_ATTENDANCE_FAILED',error?.message||error); }
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'attendance.records.save',entity_type:'attendance_session',entity_id:id,details_json:{records:records.length},ip,user_agent:ua});
        return reply(request,env,{success:true,saved:records.length});
      }
      if(method==='POST'&&/^\/api\/admin\/platform\/attendance\/sessions\/\d+\/lock$/.test(path)){
        const id=Number(path.split('/')[6]);
        const owned=teacherAttendance?await env.DB.prepare('SELECT s.id FROM attendance_sessions s WHERE s.id=? AND '+teacherSessionScope).bind(id,admin.id).first():{id};
        if(!owned)return reply(request,env,{success:false,error:'جلسة الحضور غير موجودة أو غير مسندة إليك.'},404);
        const result=await env.DB.prepare("UPDATE attendance_sessions SET status='locked',updated_at=datetime('now') WHERE id=? AND status='open'").bind(id).run();
        if(!result.meta?.changes)return reply(request,env,{success:false,error:'الجلسة غير موجودة أو مغلقة بالفعل.'},409);
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'attendance.session.lock',entity_type:'attendance_session',entity_id:id,ip,user_agent:ua});
        return reply(request,env,{success:true});
      }
      if(method==='GET'&&path==='/api/admin/platform/attendance/report'){
        const grade=clean(url.searchParams.get('grade')||'',80),from=clean(url.searchParams.get('from')||'',10),to=clean(url.searchParams.get('to')||'',10);
        const conditions=[],args=[];
        if(grade){conditions.push(`${arabicNormSql('s.grade')}=${arabicNormSql('?')}`);args.push(grade);}
        if(teacherAttendance){conditions.push(teacherSessionScope);args.push(admin.id);}
        if(from&&/^\d{4}-\d{2}-\d{2}$/.test(from)){conditions.push('s.session_date>=?');args.push(from);}
        if(to&&/^\d{4}-\d{2}-\d{2}$/.test(to)){conditions.push('s.session_date<=?');args.push(to);}
        const rows=await env.DB.prepare(`SELECT st.id AS student_id,st.name,st.grade,COUNT(r.id) AS marked_sessions,SUM(CASE WHEN r.status='present' THEN 1 ELSE 0 END) AS present,SUM(CASE WHEN r.status='absent' THEN 1 ELSE 0 END) AS absent,SUM(CASE WHEN r.status='late' THEN 1 ELSE 0 END) AS late,SUM(CASE WHEN r.status='excused' THEN 1 ELSE 0 END) AS excused FROM attendance_records r JOIN attendance_sessions s ON s.id=r.session_id JOIN students st ON st.id=r.student_id ${conditions.length?'WHERE '+conditions.join(' AND '):''} GROUP BY st.id ORDER BY st.name COLLATE NOCASE LIMIT 1000`).bind(...args).all();
        return reply(request,env,{success:true,rows:rows.results||[]});
      }
    }

    // Settings
    if (path==='/api/admin/platform/print-requests' || /^\/api\/admin\/platform\/print-requests\/\d+$/.test(path) || /^\/api\/admin\/platform\/print-requests\/\d+\/(complete|payment|send-link|prepare-print)$/.test(path)) {
      if (!hasPerm(admin.role,'settings')) return reply(request, env, {success:false,error:'Forbidden'},403);
      await ensurePrintRequests(env);
      if (method==='GET' && path==='/api/admin/platform/print-requests') {
        const rows = await env.DB.prepare(
          `SELECT r.id,r.student_id,r.material_id,r.student_name,r.student_phone,r.material_title,r.subject_name,r.grade,r.library_name,r.library_whatsapp,r.status,r.created_at,r.completed_at,r.completed_by,r.sent_to_name,r.sent_to_whatsapp,r.price,r.payment_method,r.payment_reference,r.payment_proof,r.payment_status,
                  m.file_key AS material_file_key, m.print_file_key AS print_file_key, m.print_file_size AS print_file_size
           FROM print_requests r LEFT JOIN materials m ON m.id=r.material_id
           ORDER BY CASE WHEN r.status='pending' THEN 0 ELSE 1 END, r.id DESC LIMIT 100`
        ).all();
        const general = await getSetting(env,'general');
        return reply(request, env, {success:true, requests: rows.results || [],
          settings:{printEnabled:general?.printEnabled===true||general?.printEnabled===1||general?.printEnabled==='1',
            printWhatsapp:String(general?.printWhatsapp||''), printLibraryName:String(general?.printLibraryName||''),
            printMessage:String(general?.printMessage||''), printPrice:Math.max(0,Number(general?.printPrice)||0),
            extraViewsPrice:Math.max(0,Number(general?.extraViewsPrice)||0),
            extraViewsCount:Math.max(1,Math.min(50,Number(general?.extraViewsCount)||3))}});
      }
      const deleteMatch = path.match(/^\/api\/admin\/platform\/print-requests\/(\d+)$/);
      if (method==='DELETE' && deleteMatch) {
        const row = await env.DB.prepare(`SELECT id,student_name,material_title,status FROM print_requests WHERE id=?`)
          .bind(Number(deleteMatch[1])).first();
        if (!row) return reply(request, env, {success:false,error:'طلب الطباعة مش موجود.'},404);
        await env.DB.prepare(`DELETE FROM print_requests WHERE id=?`).bind(row.id).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'print_request.delete',entity_type:'print_request',entity_id:row.id,details_json:{material_title:clean(row.material_title,120),status:row.status},ip,user_agent:ua});
        return reply(request, env, {success:true,deleted:true});
      }
      const paymentMatch = path.match(/^\/api\/admin\/platform\/print-requests\/(\d+)\/payment$/);
      if (method==='POST' && paymentMatch) {
        const body = await readBody(request);
        const decision = clean(body?.decision, 20);
        if (!['approve','reject'].includes(decision)) return reply(request, env, {success:false,error:'قرار غير صالح.'},400);
        const row = await env.DB.prepare(`SELECT id,student_id,material_title,price,payment_status FROM print_requests WHERE id=?`)
          .bind(Number(paymentMatch[1])).first();
        if (!row) return reply(request, env, {success:false,error:'طلب الطباعة مش موجود.'},404);
        const next = decision==='approve' ? 'approved' : 'rejected';
        await env.DB.prepare(`UPDATE print_requests SET payment_status=? WHERE id=?`).bind(next, row.id).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'print_request.payment_'+next,entity_type:'print_request',entity_id:row.id,details_json:{price:Number(row.price||0)},ip,user_agent:ua});
        await notifyUsers(env,[{type:'student',id:Number(row.student_id)}],{
          title: decision==='approve' ? 'اتأكد دفع الطباعة' : 'دفع الطباعة محتاج مراجعة',
          body: decision==='approve' ? `اتأكد دفع طباعة «${clean(row.material_title,120)}» والملف هيتبعت للمكتبة.` : `دفع طباعة «${clean(row.material_title,120)}» ما اتأكدش، تواصل مع الإدارة.`,
          type:'print', link:'materials', dedupe:`print-request:${row.id}:payment:${next}:${Date.now()}`
        },ctx);
        return reply(request, env, {success:true,payment_status:next});
      }
      const preparePrintMatch = path.match(/^\/api\/admin\/platform\/print-requests\/(\d+)\/prepare-print$/);
      if (method==='POST' && preparePrintMatch) {
        // The admin panel auto-prepares the small print copy in the
        // background when a request arrives (nothing is saved on the
        // admin's device); here it only registers the uploaded copy.
        const body = await readBody(request);
        const printKey = clean(body?.print_file_key, 500);
        const printSize = Math.max(0, Math.floor(Number(body?.print_file_size) || 0));
        if (!/^(materials|media)\/[A-Za-z0-9._\/-]+\.(pdf|jpg|jpeg)$/i.test(printKey) || printKey.includes('..')) {
          return reply(request, env, {success:false,error:'نسخة الطباعة المضغوطة غير صالحة.'},400);
        }
        const row = await env.DB.prepare(
          `SELECT r.id,r.material_id,m.file_key FROM print_requests r JOIN materials m ON m.id=r.material_id WHERE r.id=?`
        ).bind(Number(preparePrintMatch[1])).first();
        if (!row) return reply(request, env, {success:false,error:'طلب الطباعة مش موجود.'},404);
        await env.DB.prepare(`UPDATE materials SET print_file_key=?,print_file_size=? WHERE id=?`)
          .bind(printKey, printSize || null, row.material_id).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'print_request.prepare_print_copy',entity_type:'material',entity_id:row.material_id,details_json:{print_file_size:printSize},ip,user_agent:ua});
        return reply(request, env, {success:true,print_file_key:printKey,print_file_size:printSize});
      }
      const sendLinkMatch = path.match(/^\/api\/admin\/platform\/print-requests\/(\d+)\/send-link$/);
      if (method==='POST' && sendLinkMatch) {
        const body = await readBody(request);
        const sentName = clean(body?.sent_to_name, 120);
        const sentWhatsapp = clean(body?.sent_to_whatsapp, 30).replace(/\D/g,'');
        if (!/^\d{10,15}$/.test(sentWhatsapp)) {
          return reply(request, env, {success:false,error:'رقم واتساب المكتبة مش مظبوط.'},400);
        }
        const row = await env.DB.prepare(
          `SELECT r.id,r.student_id,r.material_id,r.student_name,r.student_phone,r.material_title,r.subject_name,r.grade,r.price,r.payment_status,m.title AS material_db_title,m.file_key,m.print_file_key,m.print_file_size,m.teacher_admin_id
           FROM print_requests r JOIN materials m ON m.id=r.material_id WHERE r.id=?`
        ).bind(Number(sendLinkMatch[1])).first();
        if (!row) return reply(request, env, {success:false,error:'طلب الطباعة مش موجود.'},404);
        if (Number(row.price||0) > 0 && row.payment_status !== 'approved') {
          return reply(request, env, {success:false,error:'راجع دفع الطباعة واعتمده الأول قبل ما تبعت الملف للمكتبة.'},409);
        }
        if (!clean(row.file_key, 500)) {
          return reply(request, env, {success:false,error:'المذكرة دي من غير ملف مرفوع على السيرفر.'},409);
        }
        // A fresh link replaces any still-unused one for this request, so an
        // old forwarded message cannot keep a second live door open.
        await env.DB.prepare(`DELETE FROM print_file_links WHERE print_request_id=? AND used_at IS NULL`).bind(row.id).run();
        const token = randomToken(32);
        const expiresAt = Math.floor(Date.now() / 1000) + PRINT_LINK_TTL_SECONDS;
        await env.DB.prepare(
          `INSERT INTO print_file_links(print_request_id,material_id,token_hash,created_by,sent_to_name,sent_to_whatsapp,expires_at) VALUES(?,?,?,?,?,?,?)`
        ).bind(row.id, row.material_id, await sha256(token), admin.username, sentName, sentWhatsapp, expiresAt).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'print_request.send_link',entity_type:'print_request',entity_id:row.id,details_json:{sent_to_name:sentName,teacher_uploaded:row.teacher_admin_id!=null},ip,user_agent:ua});
        return reply(request, env, {success:true,url:`${new URL(request.url).origin}/api/print-file/${token}`,expires_at:expiresAt,expires_in_seconds:PRINT_LINK_TTL_SECONDS,print_optimized:!!clean(row.print_file_key,500),print_file_size:Number(row.print_file_size||0)});
      }
      const completeMatch = path.match(/^\/api\/admin\/platform\/print-requests\/(\d+)\/complete$/);
      if (method==='POST' && completeMatch) {
        const body = await readBody(request);
        const sentName = clean(body?.sent_to_name, 120);
        const sentWhatsapp = clean(body?.sent_to_whatsapp, 30).replace(/\D/g,'');
        if (!/^\d{10,15}$/.test(sentWhatsapp)) {
          return reply(request, env, {success:false,error:'رقم واتساب المكتبة مش مظبوط.'},400);
        }
        const row = await env.DB.prepare(`SELECT id,student_id,material_title,price,payment_status FROM print_requests WHERE id=?`)
          .bind(Number(completeMatch[1])).first();
        if (!row) return reply(request, env, {success:false,error:'طلب الطباعة مش موجود.'},404);
        if (Number(row.price||0) > 0 && row.payment_status !== 'approved') {
          return reply(request, env, {success:false,error:'راجع دفع الطباعة واعتمده الأول قبل ما تبعت الملف للمكتبة.'},409);
        }
        await env.DB.prepare(
          `UPDATE print_requests SET status='completed',completed_at=datetime('now'),completed_by=?,sent_to_name=?,sent_to_whatsapp=? WHERE id=?`
        ).bind(admin.username, sentName, sentWhatsapp, row.id).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'print_request.complete',entity_type:'print_request',entity_id:row.id,details_json:{sent_to_name:sentName},ip,user_agent:ua});
        await notifyUsers(env,[{type:'student',id:Number(row.student_id)}],{
          title:'طلب الطباعة اتبعت للمكتبة',
          body:`ملف «${clean(row.material_title,120)}» اتبعت${sentName ? ` لـ${sentName}` : ' للمكتبة'} للطباعة باسمك.`,
          type:'print', link:'materials', dedupe:`print-request:${row.id}:completed:${Date.now()}`
        },ctx);
        return reply(request, env, {success:true,status:'completed'});
      }
      return reply(request, env, {success:false,error:'Not found'},404);
    }

    if (path==='/api/admin/platform/settings') {
      if (!hasPerm(admin.role,'settings')) return reply(request, env, {success:false,error:'Forbidden'},403);
      if (method==='GET') {
        const general = await getSetting(env,'general');
        const theme = await getSetting(env,'theme');
        return reply(request, env, {success:true, settings:{general,theme}});
      }
      if (method==='PUT') {
        const body = await readBody(request);
        if (body.general) { const currentGeneral = await getSetting(env,'general'); const nextGeneral = {...(currentGeneral||{}), ...body.general}; if (body.general.sponsorPackages) { const sp = body.general.sponsorPackages || {}; const price = (v) => Math.min(1000000, Math.max(0, Number(v)||0)); nextGeneral.sponsorPackages = {visibility:price(sp.visibility), ad:price(sp.ad), coupon:price(sp.coupon)}; } await setSetting(env,'general', nextGeneral, admin.username); }
        if (body.theme) { const currentTheme = await getSetting(env,'theme'); await setSetting(env,'theme', {...(currentTheme||{}), ...body.theme}, admin.username); }
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'settings.update',entity_type:'settings',entity_id:'platform',details_json:{keys:Object.keys(body||{})},ip,user_agent:ua});
        return reply(request, env, {success:true});
      }
    }

    // Security Center: expose aggregate operational signals only to admins with audit access.
    if (method==='GET' && path==='/api/admin/platform/security/overview') {
      if (!hasPerm(admin.role,'audit') && !hasPerm(admin.role,'audit.view')) {
        return reply(request, env, {success:false,error:'Forbidden'},403);
      }
      const count = async (sql) => {
        try {
          const row = await env.DB.prepare(sql).first();
          return Math.max(0, Number(row?.c || 0));
        } catch { return 0; }
      };
      const [adminSessions, studentSessions, parentSessions, limitedBuckets, recent] = await Promise.all([
        count(`SELECT COUNT(*) AS c FROM admin_sessions WHERE expires_at > datetime('now')`),
        count(`SELECT COUNT(*) AS c FROM student_sessions WHERE expires_at > datetime('now')`),
        count(`SELECT COUNT(*) AS c FROM parent_sessions WHERE expires_at > datetime('now')`),
        count(`SELECT COUNT(*) AS c FROM api_rate_limits WHERE attempts > 3 AND window_start >= unixepoch()-3600`),
        env.DB.prepare(`SELECT actor_type,actor_label,action,entity_type,entity_id,created_at FROM audit_logs ORDER BY id DESC LIMIT 20`).all()
      ]);
      return reply(request, env, {success:true, generated_at:nowIso(), stats:{
        admin_sessions:adminSessions, student_sessions:studentSessions,
        parent_sessions:parentSessions, rate_limited_buckets:limitedBuckets
      }, recent_activity:recent.results||[]});
    }

    // Dashboard stats
    if (method==='GET' && path==='/api/admin/platform/dashboard') {
      if (!hasPerm(admin.role,'dashboard')) return reply(request, env, {success:false,error:'Forbidden'},403);
      const q = async (sql, ...args) => { try { const r=await env.DB.prepare(sql).bind(...args).first(); return r; } catch { return {}; } };
      const [students, orders, pendingOrders, subjects, materials, parents, exams, ads, pendingDevices] = await Promise.all([
        q(`SELECT COUNT(*) as c FROM students`),
        q(`SELECT COUNT(*) as c FROM orders`),
        q(`SELECT COUNT(*) as c FROM orders WHERE status='pending'`),
        q(`SELECT COUNT(*) as c FROM subjects`),
        q(`SELECT COUNT(*) as c FROM materials`),
        q(`SELECT COUNT(*) as c FROM parents`),
        q(`SELECT COUNT(*) as c FROM exams`),
        q(`SELECT COUNT(*) as c FROM ads WHERE is_active=1`),
        q(`SELECT COUNT(*) as c FROM student_devices WHERE status='pending'`)
      ]);
      return reply(request, env, {success:true, stats:{
        students: students.c||0, orders: orders.c||0, pendingOrders: pendingOrders.c||0,
        subjects: subjects.c||0, materials: materials.c||0, parents: parents.c||0,
        exams: exams.c||0, activeAds: ads.c||0, pendingDevices: pendingDevices.c||0
      }});
    }

    // What is waiting on him right now: one call the dashboard uses for the decision queue.
    if (method==='GET' && path==='/api/admin/platform/pending-accounts') {
      if (!hasPerm(admin.role,'students') && !hasPerm(admin.role,'parents')) return reply(request, env, {success:false,error:'Forbidden'},403);
      await ensureColumn(env,'students','approval_status',"TEXT NOT NULL DEFAULT 'approved'");
      await ensureColumn(env,'parents','approval_status',"TEXT NOT NULL DEFAULT 'approved'");
      const hasStudentArchive = await hasDatabaseColumn(env,'students','archived_at');
      const students = await env.DB.prepare(`SELECT s.id,s.name,s.phone,s.parent_phone,s.grade,s.created_at,COALESCE(s.approval_status,'approved') AS approval_status,(SELECT a.username FROM student_accounts a WHERE a.student_id=s.id ORDER BY a.id DESC LIMIT 1) AS username FROM students s WHERE COALESCE(s.approval_status,'approved')='pending'${hasStudentArchive?" AND s.archived_at IS NULL":""} ORDER BY s.id DESC LIMIT 300`).all().catch(()=>({results:[]}));
      const parents = await env.DB.prepare(`SELECT id,name,phone,email,username,created_at FROM parents WHERE approval_status='pending' ORDER BY id DESC LIMIT 300`).all().catch(()=>({results:[]}));
      const accounts = [
        ...(students.results||[]).map(r=>({type:'student',id:r.id,name:r.name,role:'طالب',phone:r.phone||'',parent_phone:r.parent_phone||'',grade:r.grade||'',username:r.username||'',created_at:r.created_at})),
        ...(parents.results||[]).map(r=>({type:'parent',id:r.id,name:r.name,role:'ولي أمر',phone:r.phone||'',email:r.email||'',grade:'',username:r.username||'',created_at:r.created_at}))
      ].sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||'')));
      return reply(request, env, {success:true, accounts, counts:{students:(students.results||[]).length, parents:(parents.results||[]).length, total:accounts.length}});
    }

    if (method==='GET' && path==='/api/admin/platform/pending-summary') {
      if (!hasPerm(admin.role,'dashboard')) return reply(request, env, {success:false,error:'Forbidden'},403);
      const count = async (sql) => { try { const row=await env.DB.prepare(sql).first(); return Number(row?.c||0); } catch { return 0; } };
      const newAccounts=await count(`SELECT (SELECT COUNT(*) FROM students WHERE COALESCE(approval_status,'approved')='pending') + (SELECT COUNT(*) FROM parents WHERE approval_status='pending') AS c`);
      const [orders,teacherApplications,joinRequests,contentSubmissions,deletionRequests,devices,parentLinks,examReviews,printRequests,extraViews,gradeRequests,passwordResets,retakes,notifDeletes]=await Promise.all([
        count(`SELECT COUNT(*) AS c FROM orders WHERE status='pending'`),
        count(`SELECT COUNT(*) AS c FROM teacher_applications WHERE status='pending'`),
        count(`SELECT COUNT(*) AS c FROM student_teacher_requests WHERE status='pending'`),
        count(`SELECT COUNT(*) AS c FROM teacher_content_submissions WHERE status='pending'`),
        count(`SELECT COUNT(*) AS c FROM teacher_content_deletion_requests WHERE status='pending'`),
        count(`SELECT COUNT(*) AS c FROM account_devices WHERE status='pending'`),
        count(`SELECT COUNT(*) AS c FROM parent_student_links WHERE status='pending'`),
        count(`SELECT COUNT(*) AS c FROM exams WHERE status='pending_review'`),
        count(`SELECT COUNT(*) AS c FROM print_requests WHERE status='pending'`),
        count(`SELECT COUNT(*) AS c FROM video_unlock_requests WHERE status='pending'`),
        count(`SELECT COUNT(*) AS c FROM student_grade_requests WHERE status='pending'`),
        count(`SELECT COUNT(*) AS c FROM password_reset_requests WHERE status='pending'`),
        count(`SELECT COUNT(*) AS c FROM exam_retake_requests WHERE status='pending'`),
        count(`SELECT COUNT(*) AS c FROM notification_delete_requests WHERE status='pending'`)
      ]);
      const items=[
        {key:'new-accounts',label:'حسابات جديدة بانتظار الموافقة',count:newAccounts,section:'pending-accounts'},
        {key:'orders',label:'طلبات شراء بانتظار الاعتماد',count:orders,section:'orders'},
        {key:'teacher-applications',label:'طلبات مدرسين جدد',count:teacherApplications,section:'teachers'},
        {key:'join-requests',label:'طلبات انضمام طلاب لمدرسين',count:joinRequests,section:'students'},
        {key:'content',label:'محتوى بانتظار المراجعة',count:contentSubmissions,section:'teacher-content'},
        {key:'exam-reviews',label:'اختبارات بانتظار المراجعة',count:examReviews,section:'exams'},
        {key:'deletions',label:'طلبات حذف محتوى',count:deletionRequests,section:'teacher-content'},
        {key:'devices',label:'أجهزة بانتظار الاعتماد',count:devices,section:'devices'},
        {key:'parents',label:'طلبات ربط أولياء أمور',count:parentLinks,section:'parents'},
        {key:'print-requests',label:'طلبات الطباعة',count:printRequests,section:'printing'},
        {key:'extra-views',label:'طلبات مشاهدات زيادة',count:extraViews,section:'orders'},
        {key:'grade-requests',label:'طلبات نقل الصف',count:gradeRequests,section:'grade-requests'},
        {key:'password-resets',label:'طلبات استعادة كلمات المرور',count:passwordResets,section:'password-resets'},
        {key:'retakes',label:'طلبات إعادة الامتحان',count:retakes,section:'exams'},
        {key:'notif-deletes',label:'طلبات حذف الإشعارات',count:notifDeletes,section:'notifications'}
      ];
      return reply(request, env, {success:true, items, total: items.reduce((sum,item)=>sum+item.count,0)});
    }

    // Audit logs
    if (method==='GET' && path==='/api/admin/platform/audit') {
      if (!hasPerm(admin.role,'audit') && !hasPerm(admin.role,'audit.view')) return reply(request, env, {success:false,error:'Forbidden'},403);
      const limit = Math.min(200, Math.max(1, asInt(url.searchParams.get('limit'), 50)));
      const rows = await env.DB.prepare(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?`).bind(limit).all();
      return reply(request, env, {success:true, logs: rows.results||[]});
    }

    // Grade move requests: what the student asked for, next to the grade they are on now.
    if (method==='GET' && path==='/api/admin/platform/grade-requests') {
      if (!hasPerm(admin.role,'students')) return reply(request, env, {success:false,error:'Forbidden'},403);
      await ensureGradeRequests(env);
      const status = clean(url.searchParams.get('status')||'pending', 20);
      const limit = Math.min(200, Math.max(1, asInt(url.searchParams.get('limit'), 50)));
      const filtered = ['pending','approved','declined'].includes(status);
      // The recorded from-grade and the admin who answered travel with the row, so the panel can show
      // where the student came from and who decided, even after the move took effect.
      const sql = `SELECT r.id,r.student_id,r.from_grade,r.to_grade,r.status,r.requested_at,r.reviewed_at,r.review_note,s.name AS student_name,s.grade AS current_grade,a.display_name AS reviewed_by_name,a.username AS reviewed_by_username FROM student_grade_requests r LEFT JOIN students s ON s.id=r.student_id LEFT JOIN admin_users a ON a.id=r.reviewed_by ${filtered?'WHERE r.status=?':''} ORDER BY r.id DESC LIMIT ?`;
      const rows = filtered
        ? await env.DB.prepare(sql).bind(status, limit).all()
        : await env.DB.prepare(sql).bind(limit).all();
      const requests = (rows.results||[]).map(r=>({...r,id:Number(r.id),student_id:Number(r.student_id),from_grade:clean(r.from_grade,80),to_grade:clean(r.to_grade,80),student_name:clean(r.student_name,120),current_grade:clean(r.current_grade,80),review_note:clean(r.review_note,240),reviewed_by_name:clean(r.reviewed_by_name||r.reviewed_by_username||'',120)}));
      const pendingCount = requests.filter(r=>r.status==='pending').length;
      return reply(request, env, {success:true, requests, pending_count: pendingCount});
    }
    const gradeRequestReview = path.match(/^\/api\/admin\/platform\/grade-requests\/(\d+)\/(approve|decline)$/);
    if (method==='POST' && gradeRequestReview) {
      if (!hasPerm(admin.role,'students')) return reply(request, env, {success:false,error:'Forbidden'},403);
      const requestId = Number(gradeRequestReview[1]);
      const decision = gradeRequestReview[2];
      const body = await readBody(request);
      if (decision==='approve') {
        const done = await approveGradeRequest(env, request, admin, requestId, ctx);
        return reply(request, env, done.body, done.status);
      }
      await ensureGradeRequests(env);
      const row = await env.DB.prepare('SELECT id,student_id,from_grade,to_grade,status FROM student_grade_requests WHERE id=?').bind(requestId).first();
      if (!row) return reply(request, env, {success:false,error:'طلب نقل الصف غير موجود.'},404);
      if (row.status!=='pending') return reply(request, env, {success:false,error:'الطلب ده تم الرد عليه قبل كده.'},409);
      const note = clean(body?.note, 240);
      await env.DB.prepare("UPDATE student_grade_requests SET status='declined',reviewed_by=?,reviewed_at=datetime('now'),review_note=? WHERE id=?").bind(admin.id, note||null, row.id).run();
      await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.display_name||admin.username,action:'student.grade.declined',entity_type:'student',entity_id:row.student_id,details_json:{from:clean(row.from_grade,80),to:clean(row.to_grade,80),request_id:Number(row.id),note}});
      try {
        await notifyUsers(env,[{type:'student',id:Number(row.student_id)}],{
          title:'طلب نقل الصف لم تتم الموافقة عليه',
          body:`الإدارة رفضت طلب نقل صفك إلى ${clean(row.to_grade,80)}${note?` — السبب: ${note}`:''}. حسابك فضل على ${clean(row.from_grade,80)||'صفك الحالي'}، ولو محتاج تنقل تاني ابعت طلب جديد.`,
          type:'account', link:'dashboard', dedupe:`grade-move-declined:${Number(row.id)}`
        },ctx);
      } catch(error){ console.error('GRADE_MOVE_NOTIFY_FAILED',error?.message||error); }
      return reply(request,env,{success:true,request_id:Number(row.id),status:'declined'});
    }

    // Page builder
    if (path==='/api/admin/platform/pages') {
      if (!hasPerm(admin.role,'page_builder')) return reply(request, env, {success:false,error:'Forbidden'},403);
      if (method==='GET') {
        const rows = await env.DB.prepare(`SELECT p.page_key,p.title,p.updated_at,pub.published_at FROM page_drafts p LEFT JOIN page_published pub ON pub.page_key=p.page_key ORDER BY p.updated_at DESC`).all();
        return reply(request, env, {success:true, pages: rows.results||[]});
      }
    }
    if (path.startsWith('/api/admin/platform/pages/')) {
      if (!hasPerm(admin.role,'page_builder')) return reply(request, env, {success:false,error:'Forbidden'},403);
      const parts = path.split('/').filter(Boolean); // api admin platform pages <key> [action]
      const key = clean(decodeURIComponent(parts[4]||''), 80);
      const action = parts[5] || '';
      if (!/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(key)) return reply(request, env, {success:false,error:'مفتاح الصفحة يجب أن يبدأ بحرف أو رقم ويحتوي على حروف أو أرقام أو شرطة فقط.'},400);
      if (method==='GET' && !action) {
        const draft = await env.DB.prepare(`SELECT * FROM page_drafts WHERE page_key=?`).bind(key).first();
        const pub = await env.DB.prepare(`SELECT * FROM page_published WHERE page_key=?`).bind(key).first();
        const versions = await env.DB.prepare(`SELECT id,page_key,title,status,created_at,created_by FROM page_versions WHERE page_key=? ORDER BY id DESC LIMIT 20`).bind(key).all();
        return reply(request, env, {success:true, draft: draft?{...draft,content:safeJsonParse(draft.content_json,{})}:null, published: pub?{...pub,content:safeJsonParse(pub.content_json,{})}:null, versions: versions.results||[]});
      }
      if (method==='PUT' && !action) {
        const body = await readBody(request);
        const title = clean(body?.title || key, 120);
        const content = body?.content && typeof body.content==='object' ? body.content : {};
        await env.DB.prepare(`INSERT INTO page_drafts(page_key,title,content_json,updated_at,updated_by) VALUES(?,?,?,?,?) ON CONFLICT(page_key) DO UPDATE SET title=excluded.title,content_json=excluded.content_json,updated_at=datetime('now'),updated_by=excluded.updated_by`).bind(key,title,JSON.stringify(content),nowIso(),admin.username).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'page.draft.save',entity_type:'page',entity_id:key,ip,user_agent:ua});
        return reply(request, env, {success:true});
      }
      if (method==='POST' && action==='publish') {
        const draft = await env.DB.prepare(`SELECT * FROM page_drafts WHERE page_key=?`).bind(key).first();
        if (!draft) return reply(request, env, {success:false,error:'No draft'},404);
        await env.DB.prepare(`INSERT INTO page_published(page_key,title,content_json,published_at,published_by) VALUES(?,?,?,?,?) ON CONFLICT(page_key) DO UPDATE SET title=excluded.title,content_json=excluded.content_json,published_at=datetime('now'),published_by=excluded.published_by`).bind(key,draft.title,draft.content_json,nowIso(),admin.username).run();
        await env.DB.prepare(`INSERT INTO page_versions(page_key,title,content_json,status,created_by) VALUES(?,?,?,'published',?)`).bind(key,draft.title,draft.content_json,admin.username).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'page.publish',entity_type:'page',entity_id:key,ip,user_agent:ua});
        return reply(request, env, {success:true});
      }
      if (method==='POST' && action==='rollback') {
        const body = await readBody(request);
        const versionId = asInt(body?.version_id);
        const v = await env.DB.prepare(`SELECT * FROM page_versions WHERE id=? AND page_key=?`).bind(versionId,key).first();
        if (!v) return reply(request, env, {success:false,error:'Version not found'},404);
        await env.DB.prepare(`INSERT INTO page_drafts(page_key,title,content_json,updated_at,updated_by) VALUES(?,?,?,?,?) ON CONFLICT(page_key) DO UPDATE SET title=excluded.title,content_json=excluded.content_json,updated_at=datetime('now'),updated_by=excluded.updated_by`).bind(key,v.title,v.content_json,nowIso(),admin.username).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'page.rollback',entity_type:'page',entity_id:key,details_json:{version_id:versionId},ip,user_agent:ua});
        return reply(request, env, {success:true});
      }
    }

    // Ads
    // One ad can appear in several places. The older single `placement` column is kept in
    // step so anything still reading it (and every ad saved before this existed) works.
    const AD_PLACE_VALUES = ['home','login','register','student','parent','teacher','all'];
    const adPlacementsFrom = (b) => {
      let list = Array.isArray(b && b.placements) ? b.placements : null;
      if (!list && typeof (b && b.placements) === 'string' && b.placements.trim()) list = b.placements.split(',');
      if (!list) list = [clean((b && b.placement) || 'home', 40)];
      list = list.map((v) => clean(v, 40)).filter((v) => AD_PLACE_VALUES.includes(v));
      if (!list.length) list = ['home'];
      return [...new Set(list)];
    };
    const adSizeFrom = (b) => {
      const value = String((b && b.size) || '').toLowerCase();
      return ['sm','md','lg'].includes(value) ? value : 'md';
    };
    if (path==='/api/admin/platform/ads') {
      await ensureColumn(env,'ads','advertiser_name','TEXT');
      await ensureColumn(env,'ads','price_egp','REAL NOT NULL DEFAULT 0');
      await ensureColumn(env,'ads','payment_status',"TEXT NOT NULL DEFAULT 'paid'");
      await ensureColumn(env,'ads','size','TEXT');
      await ensureColumn(env,'ads','placements','TEXT');
      await ensureColumn(env,'ads','coupon_code','TEXT');
      if (!hasPerm(admin.role,'ads')) return reply(request, env, {success:false,error:'Forbidden'},403);
      if (method==='GET') {
        const rows = await env.DB.prepare(`SELECT a.*, (SELECT COUNT(*) FROM ad_events e WHERE e.ad_id=a.id AND e.event_type='view') as views, (SELECT COUNT(*) FROM ad_events e WHERE e.ad_id=a.id AND e.event_type='click') as clicks FROM ads a ORDER BY id DESC LIMIT 200`).all();
        // Report the size the ad really renders at: an ad saved before sizes existed carries no
        // value of its own and follows the platform default, so the panel must show that one.
        const general = await getSetting(env,'general').catch(() => null);
        const fallbackSize = ['sm','md','lg'].includes(String(general && general.adSize)) ? String(general.adSize) : 'md';
        const ads = (rows.results||[]).map((a) => {
          const own = String(a && a.size ? a.size : '').toLowerCase();
          return { ...a, size: ['sm','md','lg'].includes(own) ? own : fallbackSize };
        });
        return reply(request, env, {success:true, ads});
      }
      if (method==='POST') {
        const b = await readBody(request);
        const title = clean(b?.title,120); if(!title) return reply(request, env,{success:false,error:'title required'},400);
        const paymentStatus=['pending','paid','rejected'].includes(b?.payment_status)?b.payment_status:'pending';
        const price=Math.max(0,Number(b?.price_egp)||0);
        const placements = adPlacementsFrom(b);
        const legacyPlacement = placements.includes('all') ? 'all' : placements[0];
        await env.DB.prepare(`INSERT INTO ads(title,body,image_url,link_url,cta_text,placement,placements,size,audience_type,audience_value,priority,starts_at,ends_at,is_active,advertiser_name,coupon_code,price_egp,payment_status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .bind(title,clean(b?.body,2000),clean(b?.image_url,500),clean(b?.link_url,500),clean(b?.cta_text,60),legacyPlacement,JSON.stringify(placements),adSizeFrom(b),clean(b?.audience_type||'all',40),clean(b?.audience_value,120),asInt(b?.priority,0),b?.starts_at||null,b?.ends_at||null,b?.is_active&&paymentStatus==='paid'?1:0,clean(b?.advertiser_name,120),clean(b?.coupon_code,40),price,paymentStatus).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'ad.create',entity_type:'ad',ip,user_agent:ua});
        return reply(request, env, {success:true});
      }
    }
    if (/^\/api\/admin\/platform\/ads\/\d+$/.test(path)) {
      if (!hasPerm(admin.role,'ads')) return reply(request, env, {success:false,error:'Forbidden'},403);
      const id = Number(path.split('/').pop());
      if (method==='PUT') {
        await ensureColumn(env,'ads','coupon_code','TEXT');
        const b=await readBody(request);
        const paymentStatus=['pending','paid','rejected'].includes(b?.payment_status)?b.payment_status:'pending';
        const price=Math.max(0,Number(b?.price_egp)||0);
        const placements = adPlacementsFrom(b);
        const legacyPlacement = placements.includes('all') ? 'all' : placements[0];
        await env.DB.prepare(`UPDATE ads SET title=?,body=?,image_url=?,link_url=?,cta_text=?,placement=?,placements=?,size=?,audience_type=?,audience_value=?,priority=?,starts_at=?,ends_at=?,is_active=?,advertiser_name=?,coupon_code=?,price_egp=?,payment_status=?,updated_at=datetime('now') WHERE id=?`)
          .bind(clean(b?.title,120),clean(b?.body,2000),clean(b?.image_url,500),clean(b?.link_url,500),clean(b?.cta_text,60),legacyPlacement,JSON.stringify(placements),adSizeFrom(b),clean(b?.audience_type||'all',40),clean(b?.audience_value,120),asInt(b?.priority,0),b?.starts_at||null,b?.ends_at||null,b?.is_active&&paymentStatus==='paid'?1:0,clean(b?.advertiser_name,120),clean(b?.coupon_code,40),price,paymentStatus,id).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'ad.update',entity_type:'ad',entity_id:id,ip,user_agent:ua});
        return reply(request, env, {success:true});
      }
      if (method==='DELETE') { await env.DB.prepare(`DELETE FROM ads WHERE id=?`).bind(id).run(); return reply(request, env, {success:true}); }
    }

    // In-app notification inbox for every admin-panel role (teachers included)
    if (method==='GET' && path==='/api/admin/platform/push/status') {
      const state=await pushStatus(env,'admin',admin.id,request);
      return reply(request, env, {success:true, devices:state.devices, latest:state.latest, app_devices:state.app_devices, app_latest:state.app_latest, same_device:state.same_device});
    }
    if (method==='POST' && path==='/api/admin/platform/push/subscribe') {
      const body=await request.json().catch(()=>({}));
      const saved=await savePushSubscription(env,'admin',admin.id,request,body);
      if(saved.error) return reply(request, env, {success:false,error:saved.error}, saved.status);
      return reply(request, env, {success:true, message:saved.message}, saved.status);
    }
    if (method==='POST' && path==='/api/admin/platform/push/fcm') {
      const body=await request.json().catch(()=>({}));
      const saved=await saveFcmToken(env,'admin',admin.id,request,body);
      if(saved.error) return reply(request, env, {success:false,error:saved.error}, saved.status);
      return reply(request, env, {success:true, message:saved.message}, saved.status);
    }
    if (method==='POST' && path==='/api/admin/platform/push/fcm/remove') {
      const body=await request.json().catch(()=>({}));
      const removed=await removeFcmToken(env,'admin',admin.id,body);
      return reply(request, env, {success:true, message:removed.message});
    }
    if (method==='POST' && path==='/api/admin/platform/push/unsubscribe') {
      const body=await request.json().catch(()=>({}));
      const removed=await removePushSubscription(env,'admin',admin.id,body);
      return reply(request, env, {success:true, message:removed.message});
    }
    if (method==='GET' && path==='/api/admin/platform/notifications/inbox') {
      const data=await notificationInbox(env,'admin',admin.id,50,admin.role);
      return reply(request, env, {success:true, unread:data.unread, notifications:data.notifications});
    }
    if (method==='POST' && path==='/api/admin/platform/notifications/inbox/delete') {
      const b=await readBody(request); const done=await deleteInboxItem(env,'admin',admin.id,b); return reply(request, env, {success:true,...done});
    }
    if (method==='POST' && path==='/api/admin/platform/notifications/inbox/read-all') {
      await markNotificationsRead(env,'admin',admin.id,null);
      return reply(request, env, {success:true});
    }
    const adminInboxRead=path.match(/^\/api\/admin\/platform\/notifications\/inbox\/(\d+)\/read$/);
    if (method==='POST' && adminInboxRead) {
      await markNotificationsRead(env,'admin',admin.id,Number(adminInboxRead[1]));
      return reply(request, env, {success:true});
    }
    // Notifications
    const notificationDeleteMatch = path.match(/^\/api\/admin\/platform\/notifications\/(\d+)$/);
    if (notificationDeleteMatch && method==='DELETE') {
      if (!hasPerm(admin.role,'notifications')) return reply(request, env, {success:false,error:'Forbidden'},403);
      const notificationId = Number(notificationDeleteMatch[1]);
      const existing = await env.DB.prepare('SELECT id FROM notifications WHERE id=?').bind(notificationId).first();
      if (!existing) return reply(request, env, {success:false,error:'Notification not found.'},404);
      await ensureNotificationDismissals(env);
      await env.DB.batch([
        env.DB.prepare('DELETE FROM notification_reads WHERE notification_id=?').bind(notificationId),
        env.DB.prepare('DELETE FROM notification_dismissals WHERE notification_id=?').bind(notificationId),
        env.DB.prepare('DELETE FROM notifications WHERE id=?').bind(notificationId)
      ]);
      await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'notification.delete',entity_type:'notification',entity_id:notificationId,ip,user_agent:ua});
      return reply(request, env, {success:true, deleted_id:notificationId});
    }
    if (path==='/api/admin/platform/notification-delete-requests') {
      if (!hasPerm(admin.role,'notifications')) return reply(request, env, {success:false,error:'Forbidden'},403);
      await ensureNotificationDeleteRequests(env);
      const wanted=clean(new URL(request.url).searchParams.get('status')||'pending',20);
      const rows=await env.DB.prepare(`SELECT id,notification_id,notification_source,user_type,user_id,requester_name,notification_title,status,created_at,reviewed_at,reviewed_by,note FROM notification_delete_requests WHERE (?='all' OR status=?) ORDER BY CASE WHEN status='pending' THEN 0 ELSE 1 END, id DESC LIMIT 200`).bind(wanted,wanted).all();
      return reply(request, env, {success:true, requests: rows.results||[]});
    }
    const notifRequestReview=path.match(/^\/api\/admin\/platform\/notification-delete-requests\/(\d+)\/review$/);
    if (method==='POST' && notifRequestReview) {
      if (!hasPerm(admin.role,'notifications')) return reply(request, env, {success:false,error:'Forbidden'},403);
      await ensureNotificationDeleteRequests(env);
      const requestId=Number(notifRequestReview[1]);
      const b=await readBody(request);
      const decision=clean(b?.decision,20);
      if(!['approve','reject'].includes(decision)) return reply(request, env, {success:false,error:'قرار غير صالح'},400);
      const row=await env.DB.prepare('SELECT * FROM notification_delete_requests WHERE id=?').bind(requestId).first();
      if(!row) return reply(request, env, {success:false,error:'الطلب غير موجود'},404);
      if(row.status!=='pending') return reply(request, env, {success:false,error:'تمت مراجعة الطلب بالفعل'},409);
      if(decision==='approve'){
        if(row.notification_source==='broadcast'){
          await ensureNotificationDismissals(env);
          await env.DB.prepare('INSERT OR IGNORE INTO notification_dismissals(notification_id,user_type,user_id) VALUES(?,?,?)').bind(Number(row.notification_id),row.user_type,Number(row.user_id)).run();
        }else{
          await env.DB.prepare('DELETE FROM user_notifications WHERE id=? AND user_type=? AND user_id=?').bind(Number(row.notification_id),row.user_type,Number(row.user_id)).run();
        }
      }
      await env.DB.prepare("UPDATE notification_delete_requests SET status=?,reviewed_at=datetime('now'),reviewed_by=?,note=? WHERE id=?").bind(decision==='approve'?'approved':'rejected',admin.username,clean(b?.note,300)||null,requestId).run();
      // Both outcomes answer the requester: a bell row and a phone push, whichever way it went.
      const keptTitle=clean(row.notification_title,200)||'الإشعار';
      const answer=decision==='approve'
        ?{title:'تم حذف الإشعار',body:`طلبك لحذف إشعار «${keptTitle}» تمت الموافقة عليه، والإشعار اتشال من قائمتك.`}
        :{title:'الإشعار لم يُحذف',body:`طلبك لحذف إشعار «${keptTitle}» تم رفضه، والإشعار باقٍ في قائمتك.`};
      await notifyUsers(env,[{type:row.user_type,id:Number(row.user_id)}],{...answer,type:'notifications',link:'notifications',important:1},ctx);
      await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'notification.delete_request.'+(decision==='approve'?'approved':'rejected'),entity_type:'notification_delete_request',entity_id:requestId,details_json:{notification_id:Number(row.notification_id),source:row.notification_source,user_type:row.user_type,user_id:Number(row.user_id)},ip,user_agent:ua});
      return reply(request, env, {success:true,status:decision==='approve'?'approved':'rejected'});
    }
    // ---- video sections: create, upload in parts, finish, delete, unlock requests ----
    if (method==='GET' && path==='/api/admin/platform/video/my-materials') {
      if(admin.role!=='teacher') return reply(request, env, {success:false,error:'هذه الخدمة مخصصة لحسابات المدرسين.'},403);
      const rows=await env.DB.prepare('SELECT id,title,type FROM materials WHERE teacher_admin_id=? ORDER BY id DESC LIMIT 200').bind(admin.id).all();
      return reply(request, env, {success:true,materials:rows.results||[]});
    }
    const sectionListMatch=path.match(/^\/api\/admin\/platform\/video\/materials\/(\d+)\/sections$/);
    if (sectionListMatch) {
      await ensureVideoSchema(env);
      const materialId=Number(sectionListMatch[1]);
      const material=await env.DB.prepare('SELECT id,title,type,teacher_admin_id FROM materials WHERE id=?').bind(materialId).first();
      if(!material) return reply(request, env, {success:false,error:'المحتوى غير موجود.'},404);
      if(admin.role==='teacher' && Number(material.teacher_admin_id||0)!==Number(admin.id)) return reply(request, env, {success:false,error:'المحتوى ده مش بتاعك.'},403);
      if(method==='GET'){
        const rows=await env.DB.prepare('SELECT id,position,title,duration_seconds,size_bytes,file_key,created_at FROM video_sections WHERE material_id=? ORDER BY position,id').bind(materialId).all();
        const ghReady=env.VIDEOS?null:await videoGithubConfig(env);
        return reply(request, env, {success:true,part_bytes:VIDEO_UPLOAD_PART_BYTES,max_seconds:VIDEO_SECTION_MAX_SECONDS,max_bytes:VIDEO_SECTION_MAX_BYTES,storage:!!env.VIDEOS||!!ghReady,sections:(rows.results||[]).map((row)=>({id:row.id,position:row.position,title:row.title,duration_seconds:row.duration_seconds,size_bytes:row.size_bytes,created_at:row.created_at,ready:!!row.file_key}))});
      }
      if(method==='POST'){
        const ghReadyCreate=env.VIDEOS?null:await videoGithubConfig(env);
        if(!env.VIDEOS&&!ghReadyCreate) return reply(request, env, {success:false,error:'تخزين الفيديو لسه مش متفعّل. الصق توكن GitHub في لوحة التحكم الأول.'},503);
        const b=await readBody(request);
        const title=clean(b?.title,150);
        const duration=Number(b?.duration_seconds||0);
        const size=Number(b?.size_bytes||0);
        const contentType=clean(b?.content_type,60)||'video/mp4';
        if(!title) return reply(request, env, {success:false,error:'اكتب عنوان الجزء.'},400);
        if(!Number.isFinite(duration)||duration<=0) return reply(request, env, {success:false,error:'مدة الجزء غير معروفة، ارفع ملف فيديو صالح.'},400);
        if(duration>VIDEO_SECTION_MAX_SECONDS) return reply(request, env, {success:false,error:`الجزء أطول من ${VIDEO_SECTION_MAX_SECONDS/60} دقيقة. قسّم الفيديو لأجزاء أقصر.`},400);
        if(!Number.isFinite(size)||size<=0) return reply(request, env, {success:false,error:'حجم الملف غير معروف.'},400);
        if(size>VIDEO_SECTION_MAX_BYTES) return reply(request, env, {success:false,error:'حجم الجزء أكبر من 1 جيجابايت. قسّمه لأجزاء أصغر.'},400);
        if(!/^video\/mp4$/.test(contentType)) return reply(request, env, {success:false,error:'الصيغة المسموحة MP4 فقط (H.264).'},400);
        const positionRow=await env.DB.prepare('SELECT COALESCE(MAX(position),0)+1 AS next FROM video_sections WHERE material_id=?').bind(materialId).first();
        const inserted=await env.DB.prepare('INSERT INTO video_sections(material_id,position,title,duration_seconds,size_bytes,content_type,created_by) VALUES(?,?,?,?,?,?,?)').bind(materialId,Number(positionRow?.next||1),title,duration,size,contentType,admin.username).run();
        const sectionId=Number(inserted.meta?.last_row_id||0);
        // The key is only written when the bytes are actually there, so a section that was
        // created but never finished does not show up to a student as playable.
        return reply(request, env, {success:true,id:sectionId,part_bytes:VIDEO_UPLOAD_PART_BYTES});
      }
    }
    const sectionPartMatch=path.match(/^\/api\/admin\/platform\/video\/materials\/section\/(\d+)\/part$/);
    if (method==='POST' && sectionPartMatch) {
      const gh=env.VIDEOS?null:await videoGithubConfig(env);
      if(!env.VIDEOS&&!gh) return reply(request, env, {success:false,error:'تخزين الفيديو لسه مش متفعّل. الصق توكن GitHub في لوحة التحكم الأول.'},503);
      await ensureVideoSchema(env);
      const sectionId=Number(sectionPartMatch[1]);
      const index=Number(new URL(request.url).searchParams.get('index')||0);
      if(!Number.isInteger(index)||index<1) return reply(request, env, {success:false,error:'رقم الجزء غير صالح.'},400);
      const section=await env.DB.prepare('SELECT s.id,s.material_id,s.file_key,s.upload_id,s.content_type,m.teacher_admin_id FROM video_sections s JOIN materials m ON m.id=s.material_id WHERE s.id=?').bind(sectionId).first();
      if(!section) return reply(request, env, {success:false,error:'الجزء غير موجود.'},404);
      if(admin.role==='teacher' && Number(section.teacher_admin_id||0)!==Number(admin.id)) return reply(request, env, {success:false,error:'المحتوى ده مش بتاعك.'},403);
      const body=await request.arrayBuffer();
      if(!body.byteLength) return reply(request, env, {success:false,error:'الجزء فاضي.'},400);
      if(body.byteLength>VIDEO_UPLOAD_PART_BYTES+1024) return reply(request, env, {success:false,error:'حجم الجزء أكبر من المسموح في الرفعة الواحدة.'},413);
      if(gh){
        const releaseId=await ghReleaseId(env,gh,section.material_id);
        if(!releaseId) return reply(request, env, {success:false,error:'تعذر تجهيز مكان الرفع على GitHub. اتأكد إن التوكن عنده صلاحية الكتابة على المستودع.'},502);
        const name='s'+sectionId+'.p'+index;
        const uploaded=await ghUploadAsset(env,gh,releaseId,name,body,section.content_type||'video/mp4');
        if(uploaded.status!==201||!uploaded.body?.id) return reply(request, env, {success:false,error:'GitHub رفض رفع الجزء: '+(uploaded.body?.message||uploaded.status)},502);
        await env.DB.prepare('INSERT INTO video_section_parts(section_id,part_index,size_bytes,asset_id,asset_name) VALUES(?,?,?,?,?) ON CONFLICT(section_id,part_index) DO UPDATE SET size_bytes=excluded.size_bytes,asset_id=excluded.asset_id,asset_name=excluded.asset_name').bind(sectionId,index,body.byteLength,String(uploaded.body.id),name).run();
        return reply(request, env, {success:true,partNumber:index,etag:name});
      }
      let fileKey=section.file_key;
      if(!fileKey){
        fileKey='videos/m'+Number(section.material_id)+'/s'+sectionId+'.mp4';
        await env.DB.prepare('UPDATE video_sections SET file_key=? WHERE id=?').bind(fileKey,sectionId).run();
      }
      let uploadId=section.upload_id;
      if(!uploadId){
        const upload=await env.VIDEOS.createMultipartUpload(fileKey,{httpMetadata:{contentType:section.content_type||'video/mp4'}});
        uploadId=upload.uploadId;
        await env.DB.prepare('UPDATE video_sections SET upload_id=? WHERE id=?').bind(uploadId,sectionId).run();
      }
      const multipart=env.VIDEOS.resumeMultipartUpload(fileKey,uploadId);
      const part=await multipart.uploadPart(index,body);
      return reply(request, env, {success:true,partNumber:Number(part.partNumber||index),etag:part.etag});
    }
    const sectionCompleteMatch=path.match(/^\/api\/admin\/platform\/video\/materials\/section\/(\d+)\/complete$/);
    if (method==='POST' && sectionCompleteMatch) {
      const gh=env.VIDEOS?null:await videoGithubConfig(env);
      if(!env.VIDEOS&&!gh) return reply(request, env, {success:false,error:'تخزين الفيديو لسه مش متفعّل. الصق توكن GitHub في لوحة التحكم الأول.'},503);
      const sectionId=Number(sectionCompleteMatch[1]);
      const section=await env.DB.prepare('SELECT s.id,s.material_id,s.file_key,s.upload_id,s.content_type,m.teacher_admin_id FROM video_sections s JOIN materials m ON m.id=s.material_id WHERE s.id=?').bind(sectionId).first();
      if(!section) return reply(request, env, {success:false,error:'الجزء غير موجود.'},404);
      if(admin.role==='teacher' && Number(section.teacher_admin_id||0)!==Number(admin.id)) return reply(request, env, {success:false,error:'المحتوى ده مش بتاعك.'},403);
      if(gh){
        const rows=await env.DB.prepare('SELECT part_index,size_bytes FROM video_section_parts WHERE section_id=? ORDER BY part_index').bind(sectionId).all();
        const parts=rows.results||[];
        if(!parts.length) return reply(request, env, {success:false,error:'مفيش أجزاء مكتملة.'},400);
        const total=parts.reduce((sum,row)=>sum+Number(row.size_bytes||0),0);
        await env.DB.prepare('UPDATE video_sections SET upload_id=NULL,size_bytes=?,file_key=? WHERE id=?').bind(total,'gh:m'+Number(section.material_id)+'/s'+sectionId,sectionId).run();
        return reply(request, env, {success:true,id:sectionId,size_bytes:total});
      }
      if(!section.upload_id) return reply(request, env, {success:false,error:'مفيش رفعة شغالة للجزء ده.'},409);
      const b=await readBody(request);
      const parts=Array.isArray(b?.parts)?b.parts.map((part)=>({partNumber:Number(part?.partNumber||0),etag:String(part?.etag||'')})).filter((part)=>part.partNumber>0&&part.etag):[];
      if(!parts.length) return reply(request, env, {success:false,error:'مفيش أجزاء مكتملة.'},400);
      const multipart=env.VIDEOS.resumeMultipartUpload(section.file_key,section.upload_id);
      const object=await multipart.complete(parts);
      await env.DB.prepare('UPDATE video_sections SET upload_id=NULL,size_bytes=? WHERE id=?').bind(Number(object?.size||0),sectionId).run();
      return reply(request, env, {success:true,id:sectionId,size_bytes:Number(object?.size||0)});
    }
    const sectionDeleteMatch=path.match(/^\/api\/admin\/platform\/video\/materials\/section\/(\d+)$/);
    if (method==='DELETE' && sectionDeleteMatch) {
      const sectionId=Number(sectionDeleteMatch[1]);
      const section=await env.DB.prepare('SELECT s.id,s.file_key,m.teacher_admin_id FROM video_sections s JOIN materials m ON m.id=s.material_id WHERE s.id=?').bind(sectionId).first();
      if(!section) return reply(request, env, {success:false,error:'الجزء غير موجود.'},404);
      if(admin.role==='teacher' && Number(section.teacher_admin_id||0)!==Number(admin.id)) return reply(request, env, {success:false,error:'المحتوى ده مش بتاعك.'},403);
      if(section.file_key && env.VIDEOS){ try{ await env.VIDEOS.delete(section.file_key); }catch(error){ console.error('VIDEO_OBJECT_DELETE_FAILED',error?.message||error); } }
      const ghDel=env.VIDEOS?null:await videoGithubConfig(env);
      if(ghDel){
        try{
          const rows=await env.DB.prepare('SELECT asset_id FROM video_section_parts WHERE section_id=?').bind(sectionId).all();
          for(const row of rows.results||[]) await ghDeleteAsset(env,ghDel,row.asset_id);
        }catch(error){ console.error('VIDEO_GH_PARTS_DELETE_FAILED',error?.message||error); }
      }
      await env.DB.batch([
        env.DB.prepare('DELETE FROM video_entitlements WHERE section_id=?').bind(sectionId),
        env.DB.prepare('DELETE FROM video_view_events WHERE section_id=?').bind(sectionId),
        env.DB.prepare('DELETE FROM video_unlock_requests WHERE section_id=?').bind(sectionId),
        env.DB.prepare('DELETE FROM video_section_parts WHERE section_id=?').bind(sectionId),
        env.DB.prepare('DELETE FROM video_sections WHERE id=?').bind(sectionId),
      ]);
      await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'video_section.delete',entity_type:'video_section',entity_id:sectionId,ip:request.headers.get('cf-connecting-ip')||null,user_agent:String(request.headers.get('user-agent')||'').slice(0,200)});
      return reply(request, env, {success:true,deleted_id:sectionId});
    }
    if (path==='/api/admin/platform/video/storage') {
      await ensureVideoSchema(env);
      const panelToken=await readVideoSecret(env,'github_token');
      const repoRow=await env.DB.prepare("SELECT value FROM video_secrets WHERE name='github_repo'").first();
      if (method==='GET') {
        const token=panelToken||env.GITHUB_STORAGE_TOKEN||'';
        return reply(request, env, {success:true,configured:!!token,repo:repoRow?.value||VIDEO_GITHUB_REPO_DEFAULT,token_tail:token?String(token).slice(-4):'',source:panelToken?'panel':(env.GITHUB_STORAGE_TOKEN?'server':''),sealed:panelToken?true:false});
      }
      if (method==='POST') {
        if(admin.role==='teacher') return reply(request, env, {success:false,error:'إعدادات التخزين للإدارة بس.'},403);
        const b=await readBody(request);
        const token=String(b?.token||'').trim();
        const repo=clean(b?.repo,120)||VIDEO_GITHUB_REPO_DEFAULT;
        if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return reply(request, env, {success:false,error:'اسم المستودع لازم يكون بالشكل owner/repo.'},400);
        if(!token) return reply(request, env, {success:false,error:'الصق التوكن الأول.'},400);
        // Reject anything that is not shaped like a GitHub token before it reaches the database.
        if(!/^(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,})$/.test(token)) {
          return reply(request, env, {success:false,error:'ده مش شكل توكن GitHub. التوكن بيبدأ بـ ghp_ أو github_pat_ وطوله أطول من كده.'},400);
        }
        const check=await fetch('https://api.github.com/user',{headers:{Authorization:'Bearer '+token,'User-Agent':'zm-academy','Accept':'application/vnd.github+json'}});
        if(check.status===401) return reply(request, env, {success:false,error:'GitHub رفض التوكن. اتأكد إنه لسه شغال ومتشالش.'},400);
        if(!check.ok) return reply(request, env, {success:false,error:'مش قادر أتحقق من التوكن مع GitHub دلوقتي. جرّب تاني بعد شوية.'},502);
        const who=await check.json().catch(()=>({}));
        const sealed=await writeVideoSecret(env,'github_token',token);
        if(!sealed) return reply(request, env, {success:false,error:'مش قادر أشفر التوكن على السيرفر دلوقتي. راجع إعدادات السيكرت.'},503);
        await env.DB.prepare("INSERT INTO video_secrets(name,value,updated_at) VALUES('github_repo',?,datetime('now')) ON CONFLICT(name) DO UPDATE SET value=excluded.value,updated_at=datetime('now')").bind(repo).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'video_storage.token_saved',entity_type:'video_secrets',entity_id:'github_token',details_json:{repo,login:who?.login||'',tail:token.slice(-4)},ip:request.headers.get('cf-connecting-ip')||null,user_agent:String(request.headers.get('user-agent')||'').slice(0,200)});
        return reply(request, env, {success:true,configured:true,repo,token_tail:token.slice(-4),login:who?.login||''});
      }
    }
    if (path==='/api/admin/platform/video/materials/unlock-requests') {
      await ensureVideoSchema(env);
      const wanted=clean(new URL(request.url).searchParams.get('status')||'pending',20);
      const rows=await env.DB.prepare(`SELECT r.id,r.section_id,r.student_id,r.reason,r.status,r.created_at,r.reviewed_at,r.granted_views,r.requested_views,r.price,r.payment_method,r.payment_reference,r.payment_proof,r.payment_status,s.title AS section_title,m.title AS material_title,(SELECT name FROM students WHERE id=r.student_id) AS student_name,(SELECT views_allowed FROM video_entitlements e WHERE e.student_id=r.student_id AND e.section_id=r.section_id) AS views_allowed,(SELECT views_used FROM video_entitlements e WHERE e.student_id=r.student_id AND e.section_id=r.section_id) AS views_used FROM video_unlock_requests r JOIN video_sections s ON s.id=r.section_id JOIN materials m ON m.id=s.material_id WHERE (?='all' OR r.status=?) AND (?=0 OR m.teacher_admin_id=?) ORDER BY CASE WHEN r.status='pending' THEN 0 ELSE 1 END, r.id DESC LIMIT 200`).bind(wanted,wanted,admin.role==='teacher'?Number(admin.id):0,admin.role==='teacher'?Number(admin.id):0).all();
      return reply(request, env, {success:true,requests:rows.results||[]});
    }
    const unlockReviewMatch=path.match(/^\/api\/admin\/platform\/video\/materials\/unlock-requests\/(\d+)\/review$/);
    if (method==='POST' && unlockReviewMatch) {
      await ensureVideoSchema(env);
      if(admin.role==='teacher') return reply(request, env, {success:false,error:'الموافقة على مشاهدات إضافية من الإدارة بس.'},403);
      const requestId=Number(unlockReviewMatch[1]);
      const b=await readBody(request);
      const decision=clean(b?.decision,20);
      if(!['approve','reject'].includes(decision)) return reply(request, env, {success:false,error:'قرار غير صالح.'},400);
      const row=await env.DB.prepare('SELECT * FROM video_unlock_requests WHERE id=?').bind(requestId).first();
      if(!row) return reply(request, env, {success:false,error:'الطلب غير موجود.'},404);
      if(row.status!=='pending') return reply(request, env, {success:false,error:'تمت مراجعة الطلب بالفعل.'},409);
      const grant=Math.max(1,Math.min(50,Number(b?.grant_views||row.requested_views||VIDEO_DEFAULT_VIEWS)));
      if(decision==='approve'){
        await videoEntitlement(env,row.student_id,row.section_id);
        await env.DB.prepare("UPDATE video_entitlements SET views_allowed=views_allowed+?,updated_at=datetime('now') WHERE student_id=? AND section_id=?").bind(grant,row.student_id,row.section_id).run();
      }
      await env.DB.prepare("UPDATE video_unlock_requests SET status=?,reviewed_at=datetime('now'),reviewed_by=?,granted_views=?,note=?,payment_status=CASE WHEN price>0 THEN ? ELSE payment_status END WHERE id=?").bind(decision==='approve'?'approved':'rejected',admin.username,decision==='approve'?grant:null,clean(b?.note,300)||null,decision==='approve'?'approved':'rejected',requestId).run();
      const section=await env.DB.prepare('SELECT title FROM video_sections WHERE id=?').bind(row.section_id).first();
      await notifyUsers(env,[{type:'student',id:Number(row.student_id)}],{
        title:decision==='approve'?'تم فتح مشاهدات إضافية':'لم تتم الموافقة على مشاهدات إضافية',
        body:decision==='approve'
          ?`تمت الموافقة على ${grant} مشاهدات إضافية للجزء «${clean(section?.title,80)||'الجزء'}».`
          :`طلبك لمشاهدات إضافية للجزء «${clean(section?.title,80)||'الجزء'}» لم تتم الموافقة عليه.`,
        type:'content',link:'materials',important:1
      },ctx);
      await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'video_unlock.'+(decision==='approve'?'approved':'rejected'),entity_type:'video_unlock_request',entity_id:requestId,details_json:{student_id:Number(row.student_id),section_id:Number(row.section_id),grant},ip:request.headers.get('cf-connecting-ip')||null,user_agent:String(request.headers.get('user-agent')||'').slice(0,200)});
      return reply(request, env, {success:true,status:decision==='approve'?'approved':'rejected',granted:decision==='approve'?grant:0});
    }
    const notifSendNow=path.match(/^\/api\/admin\/platform\/notifications\/(\d+)\/send-now$/);
    if (method==='POST' && notifSendNow) {
      if (!hasPerm(admin.role,'notifications')) return reply(request, env, {success:false,error:'Forbidden'},403);
      await ensureNotificationSendColumns(env);
      const sendId=Number(notifSendNow[1]);
      const row=await env.DB.prepare('SELECT id,title,body,type,audience_type,audience_value,is_important,sent_at,cancelled_at,scheduled_at FROM notifications WHERE id=?').bind(sendId).first();
      if(!row) return reply(request, env, {success:false,error:'الإشعار غير موجود'},404);
      if(row.sent_at) return reply(request, env, {success:false,error:'الإشعار اتبعت بالفعل.'},409);
      if(row.cancelled_at) return reply(request, env, {success:false,error:'الإشعار ده ملغي.'},409);
      // Claim first, exactly like the cron: a send-now and a tick in the same minute cannot
      // both deliver this row, because only one of them can change sent_at from NULL.
      const claim=await env.DB.prepare('UPDATE notifications SET sent_at=? WHERE id=? AND sent_at IS NULL AND cancelled_at IS NULL').bind(new Date().toISOString(),sendId).run();
      if(!Number(claim.meta?.changes||0)) return reply(request, env, {success:false,error:'الإشعار اتبعت أو اتلغى من لحظة، افتح السجل تاني.'},409);
      try{
        const sent=await pushBroadcast(env,row,ctx);
        await env.DB.prepare('UPDATE notifications SET scheduled_at=NULL WHERE id=?').bind(sendId).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'notification.send_now',entity_type:'notification',entity_id:sendId,details_json:{recipients:sent.recipients,pushed:sent.pushed},ip,user_agent:ua});
        return reply(request, env, {success:true,id:sendId,recipients:sent.recipients,pushed:sent.pushed});
      }catch(error){
        // Hand the row back exactly as it was so he can try again or cancel it.
        await env.DB.prepare('UPDATE notifications SET sent_at=NULL,scheduled_at=? WHERE id=?').bind(row.scheduled_at||null,sendId).run();
        console.error('SEND_NOW_FAILED',sendId,error?.message||error);
        return reply(request, env, {success:false,error:'تعذر الإرسال: '+(error?.message||String(error))},500);
      }
    }
    const notifCancelMatch=path.match(/^\/api\/admin\/platform\/notifications\/(\d+)\/cancel-schedule$/);
    if (method==='POST' && notifCancelMatch) {
      if (!hasPerm(admin.role,'notifications')) return reply(request, env, {success:false,error:'Forbidden'},403);
      await ensureNotificationSendColumns(env);
      const cancelId=Number(notifCancelMatch[1]);
      const row=await env.DB.prepare('SELECT id,sent_at,scheduled_at,cancelled_at FROM notifications WHERE id=?').bind(cancelId).first();
      if(!row) return reply(request, env, {success:false,error:'الإشعار غير موجود'},404);
      if(row.sent_at) return reply(request, env, {success:false,error:'الإشعار اتبعت بالفعل، مش ممكن تلغي جدولته.'},409);
      if(!row.scheduled_at) return reply(request, env, {success:false,error:'الإشعار ده مش مجدول أصلًا.'},409);
      await env.DB.prepare("UPDATE notifications SET cancelled_at=datetime('now'), scheduled_at=NULL WHERE id=? AND sent_at IS NULL").bind(cancelId).run();
      await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'notification.schedule_cancelled',entity_type:'notification',entity_id:cancelId,ip,user_agent:ua});
      return reply(request, env, {success:true,cancelled_id:cancelId});
    }
    if (path==='/api/admin/platform/notifications') {
      if (!hasPerm(admin.role,'notifications')) return reply(request, env, {success:false,error:'Forbidden'},403);
      await ensureNotificationSendColumns(env);
      if (method==='GET') { const rows = await env.DB.prepare(`SELECT * FROM notifications ORDER BY id DESC LIMIT 200`).all(); return reply(request, env, {success:true, notifications: rows.results||[]}); }
      if (method==='POST') {
        const b=await readBody(request); const title=clean(b?.title,150); const bodyText=clean(b?.body,4000);
        if(!title||!bodyText) return reply(request, env,{success:false,error:'title/body required'},400);
        const audienceType=clean(b?.audience_type||'all',30);
        const audienceValue=clean(b?.audience_value,120);
        if(!['all','students','parents','student','grade'].includes(audienceType)) return reply(request,env,{success:false,error:'نوع الجمهور غير صالح'},400);
        if(audienceType==='student'&&!/^\d+$/.test(audienceValue)) return reply(request,env,{success:false,error:'أدخل رقم الطالب الصحيح'},400);
        if(audienceType==='grade'&&!audienceValue) return reply(request,env,{success:false,error:'أدخل الصف المستهدف'},400);
        const scheduledAt=b?.scheduled_at?clean(b.scheduled_at,40):null;
        if(scheduledAt&&!Number.isFinite(Date.parse(scheduledAt.replace(' ','T')+'Z'))) return reply(request,env,{success:false,error:'موعد الإرسال غير صالح'},400);
        const inserted=await env.DB.prepare(`INSERT INTO notifications(title,body,type,audience_type,audience_value,scheduled_at,sent_at,created_by,is_important) VALUES(?,?,?,?,?,?,?,?,?)`)
          .bind(title,bodyText,clean(b?.type||'general',30),audienceType,audienceValue||null,scheduledAt,scheduledAt?null:nowIso(),admin.username,b?.is_important?1:0).run();
        const notificationId=Number(inserted.meta?.last_row_id||0);
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'notification.create',entity_type:'notification',entity_id:notificationId,details_json:{audience_type:audienceType,audience_value:audienceValue||null},ip,user_agent:ua});
        // The bell reads the broadcast row; the phones need an actual push. Resolve the
        // audience to people and send to their devices now.
        const recipients=await broadcastRecipients(env,audienceType,audienceValue);
        let pushed=0;
        if(recipients.length&&!scheduledAt){
          const pushPayload={title,body:bodyText,type:clean(b?.type||'general',30),link:'',important:!!b?.is_important,tag:'broadcast:'+notificationId};
          try{ await sendWebPushForRecipients(env,recipients,pushPayload,ctx); }catch(error){ console.error('BROADCAST_WEBPUSH_FAILED',error?.message||error); }
          try{ pushed=await sendFcmForRecipients(env,recipients,pushPayload,ctx); }catch(error){ console.error('BROADCAST_FCM_FAILED',error?.message||error); }
        }
        return reply(request, env, {success:true, id:notificationId, recipients:recipients.length, pushed});
      }
    }

    if (path==='/api/admin/platform/parent-applications') {
      if (!hasPerm(admin.role,'parents')) return reply(request,env,{success:false,error:'Forbidden'},403);
      await ensureColumn(env,"parents","approval_status","TEXT NOT NULL DEFAULT 'approved'");
      if(method==='GET') { const status=clean(new URL(request.url).searchParams.get("status")||"pending",20); const rows=await env.DB.prepare("SELECT id,name,username,phone,email,created_at,approval_status FROM parents WHERE (?='' OR approval_status=?) ORDER BY id DESC LIMIT 300").bind(status,status).all(); return reply(request,env,{success:true,applications:rows.results||[]}); }
    }
    const parentReviewMatch=path.match(/^\/api\/admin\/platform\/parent-applications\/(\d+)\/review$/);
    if(method==='POST' && parentReviewMatch) { if(!hasPerm(admin.role,'parents')) return reply(request,env,{success:false,error:'Forbidden'},403); await ensureColumn(env,"parents","approval_status","TEXT NOT NULL DEFAULT 'approved'"); const id=Number(parentReviewMatch[1]); const b=await readBody(request); const decision=clean(b?.decision,20); if(!["approved","rejected"].includes(decision)) return reply(request,env,{success:false,error:"قرار غير صالح"},400); const result=await env.DB.prepare("UPDATE parents SET approval_status=? WHERE id=?").bind(decision,id).run(); if(!result.meta?.changes) return reply(request,env,{success:false,error:"ولي الأمر غير موجود"},404); if(decision==='rejected') await env.DB.prepare("DELETE FROM parent_sessions WHERE parent_id=?").bind(id).run(); await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.display_name||admin.username,action:decision==='approved'?'parent.account.approved':'parent.account.rejected',entity_type:'parent',entity_id:id,details_json:{decision}}); return reply(request,env,{success:true,status:decision}); }

    // Parents management
    if (path==='/api/admin/platform/parents') {
      if (!hasPerm(admin.role,'parents')) return reply(request, env, {success:false,error:'Forbidden'},403);
      if (method==='GET') {
        await ensureColumn(env, "parents", "approval_status", "TEXT NOT NULL DEFAULT 'approved'");
        await ensureAccountArchiveColumns(env);
        const rows = await env.DB.prepare(`SELECT p.id,p.name,p.username,p.phone,p.email,p.is_active,p.approval_status,p.archived_at,p.created_at,(SELECT COUNT(*) FROM parent_student_links l WHERE l.parent_id=p.id AND l.status='approved') as approved_children,(SELECT COUNT(*) FROM parent_student_links l WHERE l.parent_id=p.id AND l.status='pending') as pending_children FROM parents p ORDER BY p.id DESC LIMIT 300`).all();
        return reply(request, env, {success:true, parents: rows.results||[]});
      }
    }
    if (path==='/api/admin/platform/parent-links') {
      if (!hasPerm(admin.role,'parents')) return reply(request, env, {success:false,error:'Forbidden'},403);
      if (method==='GET') {
        const rows = await env.DB.prepare(`SELECT l.*, p.name as parent_name,p.username as parent_username, s.name as student_name, s.grade FROM parent_student_links l JOIN parents p ON p.id=l.parent_id JOIN students s ON s.id=l.student_id ORDER BY l.id DESC LIMIT 300`).all();
        return reply(request, env, {success:true, links: rows.results||[]});
      }
    }
    if (/^\/api\/admin\/platform\/parent-links\/\d+$/.test(path)) {
      if (!hasPerm(admin.role,'parents')) return reply(request, env, {success:false,error:'Forbidden'},403);
      const id = Number(path.split('/').pop());
      if (method==='PUT') {
        const b = await readBody(request); const status = clean(b?.status,20);
        if(!['approved','rejected','pending'].includes(status)) return reply(request, env,{success:false,error:'bad status'},400);
        await env.DB.prepare(`UPDATE parent_student_links SET status=?, reviewed_at=datetime('now'), reviewed_by=?, note=? WHERE id=?`).bind(status, admin.username, clean(b?.note,500), id).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'parent_link.review',entity_type:'parent_student_link',entity_id:id,details_json:{status},ip,user_agent:ua});
        return reply(request, env, {success:true});
      }
    }

    // Per-user data view, archive, restore, and permanent delete. Admin only, and
    // every rule is re-checked here rather than trusted from the browser.
    const userAccountMatch = path.match(/^\/api\/admin\/platform\/users\/(student|parent|teacher)\/(\d+)(?:\/(data|archive|restore))?$/);
    if (userAccountMatch) {
      const accountType = userAccountMatch[1];
      const accountId = Number(userAccountMatch[2]);
      const accountAction = userAccountMatch[3] || '';
      if (!ACCOUNT_MANAGER_ROLES.includes(admin.role)) {
        return reply(request, env, {success:false,error:'إدارة الحسابات متاحة للمدير الأعلى أو المدير فقط.'},403);
      }
      const account = await readAccount(env, accountType, accountId);
      if (!account) return reply(request, env, {success:false,error:'الحساب غير موجود.'},404);
      const tables = await existingTables(env);

      if (method === 'GET' && accountAction === 'data') {
        const view = await accountDataView(env, accountType, accountId);
        return reply(request, env, view);
      }

      if (method === 'POST' && accountAction === 'archive') {
        if (account.archived_at) return reply(request, env, {success:false,error:'الحساب مؤرشف بالفعل.'},409);
        const statements = [];
        if (accountType === 'student') {
          statements.push(env.DB.prepare("UPDATE students SET archived_at=datetime('now'), is_active=0 WHERE id=?").bind(accountId));
          statements.push(env.DB.prepare('DELETE FROM student_sessions WHERE student_id=?').bind(accountId));
        } else if (accountType === 'parent') {
          statements.push(env.DB.prepare("UPDATE parents SET archived_at=datetime('now'), is_active=0 WHERE id=?").bind(accountId));
          statements.push(env.DB.prepare('DELETE FROM parent_sessions WHERE parent_id=?').bind(accountId));
        } else {
          statements.push(env.DB.prepare("UPDATE admin_users SET archived_at=datetime('now'), is_active=0 WHERE id=? AND role='teacher'").bind(accountId));
          statements.push(env.DB.prepare('DELETE FROM admin_sessions WHERE admin_id=?').bind(accountId));
          if (tables.has('academy_teacher_profiles')) {
            statements.push(env.DB.prepare('UPDATE academy_teacher_profiles SET is_active=0 WHERE teacher_admin_id=?').bind(accountId));
          }
        }
        await env.DB.batch(statements);
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'account.archive',entity_type:accountType,entity_id:accountId,details_json:{type:accountType},ip,user_agent:ua});
        return reply(request, env, {success:true,archived:true});
      }

      if (method === 'POST' && accountAction === 'restore') {
        if (!account.archived_at) return reply(request, env, {success:false,error:'هذا الحساب غير مؤرشف أصلًا.'},409);
        const approvalBefore = accountType === 'teacher' ? 'approved' : String(account.approval_status || 'approved');
        const approveNow = approvalBefore !== 'approved';
        const statements = [];
        if (accountType === 'student') {
          statements.push(env.DB.prepare("UPDATE students SET archived_at=NULL, is_active=1, approval_status='approved' WHERE id=?").bind(accountId));
        } else if (accountType === 'parent') {
          statements.push(env.DB.prepare("UPDATE parents SET archived_at=NULL, is_active=1, approval_status='approved' WHERE id=?").bind(accountId));
        } else {
          statements.push(env.DB.prepare("UPDATE admin_users SET archived_at=NULL, is_active=1 WHERE id=? AND role='teacher'").bind(accountId));
          if (tables.has('academy_teacher_profiles')) {
            statements.push(env.DB.prepare('UPDATE academy_teacher_profiles SET is_active=1 WHERE teacher_admin_id=?').bind(accountId));
          }
        }
        await env.DB.batch(statements);
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'account.restore',entity_type:accountType,entity_id:accountId,details_json:{type:accountType,approval_before:approvalBefore},ip,user_agent:ua});
        return reply(request, env, {success:true,restored:true,approvedNow:approveNow});
      }

      if (method === 'DELETE' && !accountAction) {
        if (!account.archived_at) {
          return reply(request, env, {success:false,error:'أرشف الحساب أولًا، ثم احذفه نهائيًا.'},409);
        }
        // مواد المدرس ملك المنصة والطلاب: الحساب يمشي والمواد تفضل مكانها.
        // بنفك ارتباطها بالحساب بدل ما نحذفها، فتفضل ظاهرة في قائمة المحتوى وملفاتها زي ما هي.
        let materialsKept = 0;
        if (accountType === 'teacher' && tables.has('materials')) {
          const owned = await safeRows(env, 'SELECT COUNT(*) AS n FROM materials WHERE teacher_admin_id=?', accountId);
          materialsKept = Number(owned[0]?.n || 0);
        }
        const removal = await accountRemovalList(env, accountType, accountId, tables);
        const photo = accountType === 'student' && tables.has('student_photos')
          ? (await safeRows(env, 'SELECT file_key FROM student_photos WHERE student_id=?', accountId))[0]
          : null;
        await deleteAccountRows(env, accountType, accountId, tables);
        if (materialsKept > 0) {
          await env.DB.prepare('UPDATE materials SET teacher_admin_id=NULL WHERE teacher_admin_id=?').bind(accountId).run();
        }
        if (photo?.file_key) {
          try {
            await deleteStudentPhotoFromGitHub(env, photo.file_key, accountId);
          } catch (error) {
            console.error('Student photo cleanup failed:', error?.message || error);
          }
        }
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'account.delete',entity_type:accountType,entity_id:accountId,details_json:{type:accountType,removed:removal,materials_kept:materialsKept},ip,user_agent:ua});
        return reply(request, env, {success:true,deleted:true,removed:removal,materials_kept:materialsKept});
      }

      return reply(request, env, {success:false,error:'إجراء غير معروف على الحساب.'},400);
    }

    // Exams
    if (path==='/api/admin/platform/exams') {
      if (!hasPerm(admin.role,'exams')) return reply(request, env, {success:false,error:'Forbidden'},403);
      await ensureExamOwnerColumn(env);
      if (method==='GET') { const rows = await env.DB.prepare(`SELECT e.*, (SELECT COUNT(*) FROM exam_questions q WHERE q.exam_id=e.id) as questions_count, (SELECT COUNT(*) FROM exam_attempts a WHERE a.exam_id=e.id) as attempts_count FROM exams e ORDER BY e.id DESC LIMIT 200`).all(); return reply(request, env,{success:true, exams: rows.results||[]}); }
      if (method==='POST') {
        const b=await readBody(request); const title=clean(b?.title,160); if(!title) return reply(request, env,{success:false,error:'title required'},400);
        const validationError = validateExamInput(b); if (validationError) return reply(request, env,{success:false,error:validationError},400);
        const ownerProfile=examOwnerProfileId(b);
        const wantsPublished=clean(b?.status||'draft',20)==='published';
        if (wantsPublished&&!ownerProfile) return reply(request,env,{success:false,error:'اختار المدرس اللي الاختبار بتاعه قبل النشر. مفيش اختبار بيتنشر من غير مدرس.'},400);
        if (ownerProfile&&!await teacherProfileExists(env,ownerProfile)) return reply(request,env,{success:false,error:'المدرس المختار غير موجود أو غير مفعّل.'},400);
        const res = await env.DB.prepare(`INSERT INTO exams(title,description,subject_id,grade,status,duration_minutes,attempts_allowed,starts_at,ends_at,shuffle_questions,show_results,created_by,owner_teacher_profile_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .bind(title,clean(b?.description,2000),b?.subject_id?Number(b.subject_id):null,clean(b?.grade,40),clean(b?.status||'draft',20),b?.duration_minutes?Number(b.duration_minutes):null,b?.attempts_allowed?Number(b.attempts_allowed):1,b?.starts_at||null,b?.ends_at||null,b?.shuffle_questions?1:0,b?.show_results===false?0:1,admin.username,ownerProfile||null).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'exam.create',entity_type:'exam',entity_id:res.meta?.last_row_id,ip,user_agent:ua});
        if (clean(b?.status||'',20)==='published') await notifyExamPublished(env, res.meta?.last_row_id, title, b?.grade, ctx);
        return reply(request, env, {success:true, id: res.meta?.last_row_id});
      }
    }
    // The admin drafts an exam with the same assistant the teacher uses: one prompt, one
    // curriculum scope, the same caps. It is created as a draft owned by one teacher, because an
    // exam with no owner reaches nobody and must never become a grade-wide default.
    // Which (مادة، صف) pairs still have no Ministry paper on file. The panel shows the list so a
    // missing blueprint is a known gap instead of a surprise per exam.
    if (path==='/api/admin/platform/exam-blueprints' && method==='GET') {
      if (!hasPerm(admin.role,'exams')) return reply(request, env, {success:false,error:'Forbidden'},403);
      await ensureExamBlueprints(env);
      await ensureArchivedSubjectsTable(env);
      const rows = await env.DB.prepare(`SELECT s.name AS subject, s.grade AS grade,
          (SELECT blueprint_type FROM exam_blueprints b WHERE ${arabicNormSql('b.subject_name')}=${arabicNormSql('s.name')} AND ${arabicNormSql('b.grade')}=${arabicNormSql('s.grade')} AND b.academic_year=? AND b.system='general' LIMIT 1) AS blueprint_type,
          (SELECT status FROM exam_pair_status st WHERE ${arabicNormSql('st.subject_name')}=${arabicNormSql('s.name')} AND ${arabicNormSql('st.grade')}=${arabicNormSql('s.grade')} AND st.academic_year=? LIMIT 1) AS pair_status,
          (SELECT reason FROM exam_pair_status st WHERE ${arabicNormSql('st.subject_name')}=${arabicNormSql('s.name')} AND ${arabicNormSql('st.grade')}=${arabicNormSql('s.grade')} AND st.academic_year=? LIMIT 1) AS pair_reason
        FROM subjects s
        WHERE s.id NOT IN (SELECT subject_id FROM archived_subjects)
        ORDER BY s.grade, s.name`).bind(CURRENT_CURRICULUM_YEAR,CURRENT_CURRICULUM_YEAR,CURRENT_CURRICULUM_YEAR).all();
      const pairs=(rows.results||[]).map(r=>({subject:String(r.subject||''),grade:String(r.grade||''),
        has_blueprint:!!r.blueprint_type, blueprint_type:r.blueprint_type||null,
        status:r.blueprint_type?'published':(String(r.pair_status||'')||'not_published'),
        reason:String(r.pair_reason||'')}));
      const missing=pairs.filter(p=>!p.has_blueprint);
      return reply(request, env, {success:true, academic_year:CURRENT_CURRICULUM_YEAR, total:pairs.length, covered:pairs.length-missing.length, missing, pairs});
    }
    if (path==='/api/admin/platform/exams/ai-draft' && method==='POST') {
      if (!hasPerm(admin.role,'exams')) return reply(request, env, {success:false,error:'Forbidden'},403);
      if (!await ensureExamOwnerColumn(env)) return reply(request,env,{success:false,error:'مش قادر أجهز قاعدة البيانات لربط الاختبار بمدرس دلوقتي. جرّب تاني بعد شوية.'},503);
      if (!(await consumeApiRateLimit(env,request,'admin-exam-ai-draft',admin.id,5,3600)))
        return reply(request,env,{success:false,error:'وصلت للحد المسموح لمسودات المساعد في الساعة. حاول لاحقًا.'},429);
      const b = await readBody(request);
      const subjectId = Number(b?.subject_id||0);
      const topic = clean(b?.topic,500);
      const ownerProfile = examOwnerProfileId(b);
      const askedFromText = examCountFromText(b?.topic);
      const askedFromBox = Number(b?.count);
      // A number in the topic line is shorthand for the field and wins only while the field is untouched.
      const boxExplicit = b?.count_explicit === true && Number.isFinite(askedFromBox) && askedFromBox > 0;
      const rawCount = boxExplicit ? Math.floor(askedFromBox) : (askedFromText || (Number.isFinite(askedFromBox) && askedFromBox > 0 ? Math.floor(askedFromBox) : 5));
      const count = Math.max(1, Math.min(EXAM_COUNT_CAP, rawCount));
      const countCapped = rawCount > EXAM_COUNT_CAP;
      if (!topic) return reply(request,env,{success:false,error:'اكتب موضوع الاختبار أو الدرس.'},400);
      if (!ownerProfile) return reply(request,env,{success:false,error:'اختار المدرس اللي الاختبار بتاعه قبل ما المساعد يكتب. مفيش اختبار بيتعمل من غير مدرس.'},400);
      if (!await teacherProfileExists(env,ownerProfile)) return reply(request,env,{success:false,error:'المدرس المختار غير موجود أو غير مفعّل.'},400);
      const subject = Number.isInteger(subjectId)&&subjectId>0 ? await env.DB.prepare('SELECT id,name,grade FROM subjects WHERE id=?').bind(subjectId).first() : null;
      if (!subject) return reply(request,env,{success:false,error:'اختار المادة.'},400);
      let curriculumWarning = '';
      let curriculumUnits = [];
      let referenceTitles = [];
      let referenceEditions = [];
      try {
        const curriculum = await examCurriculumFor(env, subject.grade, [subject.name]);
        referenceTitles = curriculum.resolved.map(item=>item.reference.title);
        referenceEditions = curriculum.resolved.map(item=>({title:item.reference.title,edition:referenceEdition(item.reference),current:referenceIsCurrent(item.reference)}));
        const selectedWords = examDistinctiveWords(subject.name).sort().join('|');
        const selected = curriculum.resolved.find(item=>examKey(item.subject)===examKey(subject.name))
          || curriculum.resolved.find(item=>examDistinctiveWords(item.subject).sort().join('|')===selectedWords);
        if (selected) curriculumUnits = curriculum.units;
        else curriculumWarning = 'المسودة اتعملت من غير ربط بمرجع الوزارة لمادة «'+subject.name+'» في '+subject.grade+'، فراجع تغطيتها بنفسك.';
      } catch (error) {
        console.error('EXAM_CURRICULUM_LOOKUP_FAILED', error?.message || error);
        curriculumWarning = 'مقدرتش أقرأ مرجع الوزارة دلوقتي، فالمسودة من غير ربط بالمرجع. راجع تغطيتها بنفسك.';
      }
      const blueprintBase = await examBlueprintFor(env, subject.name, subject.grade);
      const audiencePick = examBlueprintForTopic(blueprintBase, topic);
      if(audiencePick.refused) return reply(request,env,{success:false,error:'مواصفة فئة «'+audiencePick.refused+'» فيها أسئلة صواب وخطأ بنص الوزارة، وإنت طالب مفيش صواب وغلط. اختار «تعليم عام» بدل الفئة دي، أو اطلب امتحان للفئة دي من غير القيد ده.'},400);
      const blueprint = audiencePick.blueprint;
      // A pair the subject is not taught in has no paper to build from, so it does not generate at
      // all rather than producing a draft nobody can defend.
      if(blueprint&&!blueprint.ok&&blueprint.status==='not_taught') return reply(request,env,{success:false,error:'المادة «'+subject.name+'» مش مقررة على '+subject.grade+' في '+CURRENT_CURRICULUM_YEAR+'، فمفيش ورقة تتولد منها.'},400);
      const gen = await generateExamQuestions(env, subject.name, subject.grade, topic, count, curriculumUnits, blueprint, examTypePlanFromText(topic));
      if (!gen.ok) return reply(request,env,{success:false,error:gen.error,stage:gen.stage||null},gen.status||502);
      const questions = gen.questions;
      const blueprintDuration = applyBlueprintSlots(blueprint, questions);
      const coverage = examStructuredCoverage(questions, curriculumUnits);
      const allUncovered = curriculumUnits.length?coverage.covered.filter(unit=>!unit.covered).map(unit=>unit.label):[];
      const uncovered = gen.topicUnit ? allUncovered.filter(label=>examNorm(label)===examNorm(gen.topicUnit)) : allUncovered;
      if (!curriculumWarning && uncovered.length) curriculumWarning = 'المسودة مش مغطية الأجزاء دي بوضوح: '+uncovered.join('، ')+'. راجعها قبل الإرسال.';
      const created = await env.DB.prepare(`INSERT INTO exams(title,description,subject_id,grade,status,duration_minutes,attempts_allowed,shuffle_questions,show_results,created_by,owner_teacher_profile_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(examDraftTitle(topic,gen.title,subject.name,subject.grade),'مسودة أنشأها مساعد ZM Academy، راجعها قبل الإرسال.',subject.id,subject.grade,'draft',blueprintDuration,1,0,1,admin.username,ownerProfile).run();
      const examId = created.meta?.last_row_id;
      await env.DB.batch(questions.map((q,idx)=>env.DB.prepare(`INSERT INTO exam_questions(exam_id,type,question_text,options_json,correct_answer_json,points,order_index,explanation) VALUES(?,?,?,?,?,?,?,?)`)
        .bind(examId,q.type,q.text,JSON.stringify(q.options),JSON.stringify(q.correct),q.points,idx,q.explanation)));
      await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'admin.exam.ai_draft',entity_type:'exam',entity_id:examId,details_json:{subject_id:subject.id,grade:subject.grade,owner_teacher_profile_id:ownerProfile,asked:rawCount,delivered:questions.length},ip,user_agent:ua});
      const shortMessage = gen.delivered < gen.requested
        ? 'طلبت '+gen.requested+' سؤال والمساعد رجّع '+gen.delivered+'، ومش هضيف أسئلة من عندي. جرّب تاني أو قسّم الطلب على موضوعين أصغر.'
        : '';
      const capMessage = countCapped
        ? 'الحد الأقصى للمسودة الواحدة '+EXAM_COUNT_CAP+' سؤال، فاتعمل '+count+' من '+rawCount+'. قسّم الباقي على مسودة تانية.'
        : '';
      const staleReferences = referenceEditions.filter(item=>!item.current);
      const editionWarning = staleReferences.length
        ? 'المرجع الرسمي للمادة مش طبعة '+CURRENT_CURRICULUM_YEAR+' ('+staleReferences.map(item=>item.title+(item.edition?' — '+item.edition:' — من غير سنة في الرابط')).join('، ')+')، فالمسودة ممكن تكون على منهج قديم. راجع المرجع قبل ما تبعتها.'
        : '';
      const note = [blueprintNote(subject.name,subject.grade,blueprint,count,topic), examAudienceNote(blueprint), capMessage, shortMessage, curriculumWarning, editionWarning].filter(Boolean).join(' ');
      return reply(request,env,{success:true,id:examId,status:'draft',owner_teacher_profile_id:ownerProfile,questions_count:questions.length,requested:gen.requested,delivered:gen.delivered,short:gen.delivered<gen.requested,asked:rawCount,cap:EXAM_COUNT_CAP,capped:countCapped,references:referenceTitles,coverage:coverage.covered,coverage_warning:curriculumWarning||null,reference_editions:referenceEditions,edition_warning:editionWarning||null,blueprint:{has:!!blueprint.ok,label:blueprint.ok?(blueprint.source_label||''):'',academic_year:blueprint.ok?blueprint.academic_year:CURRENT_CURRICULUM_YEAR},message:note?('جهزت مسودة، بس '+note):'جهزت مسودة على منهج المادة، ومربوطة بالمدرس المختار. راجع الأسئلة قبل ما تبعتها.'},201);
    }
    if (/^\/api\/admin\/platform\/exams\/\d+\/review$/.test(path) && method==='POST') {
      if (!hasPerm(admin.role,'exams')) return reply(request, env, {success:false,error:'Forbidden'},403);
      const id = Number(path.split('/')[5]);
      const b = await readBody(request);
      const decision = clean(b?.decision,20);
      if (!['approve','reject'].includes(decision)) return reply(request, env,{success:false,error:'قرار غير صالح.'},400);
      const exam = await env.DB.prepare(`SELECT id,status FROM exams WHERE id=?`).bind(id).first();
      if (!exam) return reply(request, env,{success:false,error:'الاختبار غير موجود.'},404);
      if (exam.status !== 'pending_review') return reply(request, env,{success:false,error:'هذا الاختبار ليس بانتظار المراجعة.'},409);
      const next = decision === 'approve' ? 'published' : 'rejected';
      if (next === 'published') {
        const owner=await env.DB.prepare(`SELECT e.owner_teacher_profile_id,e.created_by,(SELECT 1 FROM admin_users au WHERE au.username=e.created_by AND COALESCE(au.role,'super_admin')='teacher' LIMIT 1) AS authored_by_teacher FROM exams e WHERE e.id=?`).bind(id).first();
        if(!Number(owner?.owner_teacher_profile_id||0)&&!owner?.authored_by_teacher) return reply(request,env,{success:false,error:'الاختبار مش مربوط بمدرس، فمينفعش ينشر. اربطه بمدرس الأول.'},409);
      }
      await env.DB.prepare(`UPDATE exams SET status=?,updated_at=datetime('now') WHERE id=? AND status='pending_review'`).bind(next,id).run();
      await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'exam.review.'+decision,entity_type:'exam',entity_id:id,ip,user_agent:ua});
      if (next === 'published') {
        const publishedExam = await env.DB.prepare(`SELECT id,title,grade FROM exams WHERE id=?`).bind(id).first();
        if (publishedExam) await notifyExamPublished(env, publishedExam.id, publishedExam.title, publishedExam.grade, ctx);
      }
      return reply(request, env, {success:true,status:next});
    }
    if (/^\/api\/admin\/platform\/exams\/\d+$/.test(path)) {
      if (!hasPerm(admin.role,'exams')) return reply(request, env, {success:false,error:'Forbidden'},403);
      const id = Number(path.split('/').pop());
      if (method==='GET') {
        const exam = await env.DB.prepare(`SELECT e.*,(SELECT COUNT(*) FROM exam_attempts a WHERE a.exam_id=e.id) AS attempts_count FROM exams e WHERE e.id=?`).bind(id).first();
        const qs = await env.DB.prepare(`SELECT * FROM exam_questions WHERE exam_id=? ORDER BY order_index ASC, id ASC`).bind(id).all();
        return reply(request, env, {success:true, exam, questions: (qs.results||[]).map(q=>({...q, options:safeJsonParse(q.options_json,[]), correct_answer:safeJsonParse(q.correct_answer_json,null)}))});
      }
      if (method==='PUT') {
        const b=await readBody(request);
        if (!clean(b?.title,160)) return reply(request, env,{success:false,error:'عنوان الاختبار مطلوب'},400);
        const validationError = validateExamInput(b); if (validationError) return reply(request, env,{success:false,error:validationError},400);
        const ownerProfile=examOwnerProfileId(b);
        const wantsPublished=clean(b?.status||'draft',20)==='published';
        if(wantsPublished&&!ownerProfile){
          const current=await env.DB.prepare('SELECT owner_teacher_profile_id,created_by FROM exams WHERE id=?').bind(id).first();
          const existingOwner=Number(current?.owner_teacher_profile_id||0);
          const authoredByTeacher=await env.DB.prepare(`SELECT 1 FROM admin_users WHERE username=? AND COALESCE(role,'super_admin')='teacher' LIMIT 1`).bind(current?.created_by||'').first();
          if(!existingOwner&&!authoredByTeacher) return reply(request,env,{success:false,error:'اختار المدرس اللي الاختبار بتاعه قبل النشر.'},400);
        }
        if(ownerProfile&&!await teacherProfileExists(env,ownerProfile)) return reply(request,env,{success:false,error:'المدرس المختار غير موجود أو غير مفعّل.'},400);
        const existingAttempts=await env.DB.prepare(`SELECT COUNT(*) AS c FROM exam_attempts WHERE exam_id=?`).bind(id).first();
        if(Number(existingAttempts?.c||0)>0) {
          await env.DB.prepare(`UPDATE exams SET title=?,description=?,status=?,owner_teacher_profile_id=COALESCE(?,owner_teacher_profile_id),updated_at=datetime('now') WHERE id=?`).bind(clean(b?.title,160),clean(b?.description,2000),clean(b?.status||'draft',20),ownerProfile||null,id).run();
          return reply(request,env,{success:true,settings_locked:true,message:'تم تحديث بيانات الاختبار. إعدادات التقييم والأسئلة ثابتة بعد بدء الطلاب.'});
        }
        await env.DB.prepare(`UPDATE exams SET title=?,description=?,subject_id=?,grade=?,status=?,duration_minutes=?,attempts_allowed=?,starts_at=?,ends_at=?,shuffle_questions=?,show_results=?,owner_teacher_profile_id=COALESCE(?,owner_teacher_profile_id),updated_at=datetime('now') WHERE id=?`)
          .bind(clean(b?.title,160),clean(b?.description,2000),b?.subject_id?Number(b.subject_id):null,clean(b?.grade,40),clean(b?.status||'draft',20),b?.duration_minutes?Number(b.duration_minutes):null,b?.attempts_allowed?Number(b.attempts_allowed):1,b?.starts_at||null,b?.ends_at||null,b?.shuffle_questions?1:0,b?.show_results===false?0:1,ownerProfile||null,id).run();
        return reply(request, env, {success:true});
      }
      if (method==='DELETE') {
        // The exam's owner asked for it to go, so an admin may remove it even after students sat
        // it: the attempts, their results and the retake requests go with it in the same delete,
        // and the count comes back so the panel can name what went.
        const examRow = await env.DB.prepare('SELECT id,title,created_by FROM exams WHERE id=?').bind(id).first();
        if(!examRow) return reply(request,env,{success:false,error:'الاختبار مش موجود.'},404);
        const deletedAttempts = await deleteExamCascade(env, id);
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'exam.delete',entity_type:'exam',entity_id:id,details_json:{title:examRow.title,attempts:deletedAttempts},ip,user_agent:ua});
        return reply(request, env,{success:true,deleted_attempts:deletedAttempts});
      }
    }
    if (/^\/api\/admin\/platform\/exams\/\d+\/questions$/.test(path)) {
      if (!hasPerm(admin.role,'exams')) return reply(request, env, {success:false,error:'Forbidden'},403);
      const examId = Number(path.split('/')[5]);
      if (method==='POST') {
        const existingAttempts=await env.DB.prepare(`SELECT COUNT(*) AS c FROM exam_attempts WHERE exam_id=?`).bind(examId).first();
        if(Number(existingAttempts?.c||0)>0) return reply(request,env,{success:false,error:'لا يمكن تعديل أسئلة اختبار بدأه الطلاب. أنشئ نسخة جديدة للاختبار.'},409);
        const b=await readBody(request);
        const validationError = validateExamQuestion(b); if (validationError) return reply(request, env,{success:false,error:validationError},400);
        const type = clean(b?.type,20);
        await env.DB.prepare(`INSERT INTO exam_questions(exam_id,type,question_text,options_json,correct_answer_json,points,order_index,explanation) VALUES(?,?,?,?,?,?,?,?)`)
          .bind(examId,type,clean(b?.question_text,4000),JSON.stringify(b?.options||[]),JSON.stringify(b?.correct_answer??null),Number(b?.points||1),asInt(b?.order_index,0),clean(b?.explanation,2000)).run();
        return reply(request, env, {success:true});
      }
    }
    if (/^\/api\/admin\/platform\/exam-questions\/\d+$/.test(path)) {
      if (!hasPerm(admin.role,'exams')) return reply(request, env, {success:false,error:'Forbidden'},403);
      const qid = Number(path.split('/').pop());
      if (method==='PUT' || method==='DELETE') {
        const question=await env.DB.prepare(`SELECT exam_id FROM exam_questions WHERE id=?`).bind(qid).first();
        if(!question) return reply(request,env,{success:false,error:'السؤال غير موجود'},404);
        const existingAttempts=await env.DB.prepare(`SELECT COUNT(*) AS c FROM exam_attempts WHERE exam_id=?`).bind(question.exam_id).first();
        if(Number(existingAttempts?.c||0)>0) return reply(request,env,{success:false,error:'لا يمكن تعديل أو حذف سؤال بعد بدء الطلاب للاختبار. أنشئ نسخة جديدة.'},409);
      }
      if (method==='PUT') {
        const b=await readBody(request);
        const validationError = validateExamQuestion(b); if (validationError) return reply(request, env,{success:false,error:validationError},400);
        await env.DB.prepare(`UPDATE exam_questions SET type=?,question_text=?,options_json=?,correct_answer_json=?,points=?,order_index=?,explanation=? WHERE id=?`)
          .bind(clean(b?.type,20),clean(b?.question_text,4000),JSON.stringify(b?.options||[]),JSON.stringify(b?.correct_answer??null),Number(b?.points||1),asInt(b?.order_index,0),clean(b?.explanation,2000),qid).run();
        return reply(request, env, {success:true});
      }
      if (method==='DELETE') { await env.DB.prepare(`DELETE FROM exam_questions WHERE id=?`).bind(qid).run(); return reply(request, env,{success:true}); }
    }

    // Exam attempt review and manual essay grading
    // Retake requests: the owning teacher or an admin answers, and the answer is audited.
    if (path==='/api/admin/platform/exam-retake-requests') {
      const retakeSchema=await ensureOrDegrade(env,'exam_retake_requests',()=>ensureExamRetakeRequests(env));
      if(!retakeSchema.ok) return reply(request,env,{success:true,requests:[],degraded:true,message:'مقدرتش أجيب طلبات الإعادة دلوقتي. جرّب تحديث الصفحة بعد شوية.'});
      const isTeacher=admin.role==='teacher';
      if(!hasPerm(admin.role,'exams') && !isTeacher) return reply(request,env,{success:false,error:'Forbidden'},403);
      const status=clean(url.searchParams.get('status')||'pending',20);
      const where=[];
      const binds=[];
      if(isTeacher){ where.push('e.created_by=?'); binds.push(admin.username); }
      if(status!=='all'){ where.push('r.status=?'); binds.push(status); }
      const rows=await env.DB.prepare(`SELECT r.id,r.exam_id,r.student_id,r.reason,r.status,r.requested_at,r.reviewed_at,r.review_note,r.reviewed_role,e.title AS exam_title,e.grade,s.name AS student_name FROM exam_retake_requests r JOIN exams e ON e.id=r.exam_id JOIN students s ON s.id=r.student_id `+(where.length?'WHERE '+where.join(' AND ')+' ':'')+`ORDER BY r.id DESC LIMIT 200`).bind(...binds).all();
      return reply(request,env,{success:true,requests:rows.results||[]});
    }
    const retakeReview=path.match(/^\/api\/admin\/platform\/exam-retake-requests\/(\d+)\/review$/);
    if(retakeReview && method==='POST'){
      const reviewSchema=await ensureOrDegrade(env,'exam_retake_requests',()=>ensureExamRetakeRequests(env));
      if(!reviewSchema.ok) return reply(request,env,{success:false,error:'مقدرتش أفتح طلبات الإعادة دلوقتي. جرّب تاني بعد شوية.'},503);
      const id=Number(retakeReview[1]);
      const b=await readBody(request);
      const decision=clean(b?.decision,20);
      const note=clean(b?.note,500);
      if(!['approved','declined'].includes(decision)) return reply(request,env,{success:false,error:'قرار غير صالح.'},400);
      const row=await env.DB.prepare(`SELECT r.*,e.created_by,e.title AS exam_title FROM exam_retake_requests r JOIN exams e ON e.id=r.exam_id WHERE r.id=?`).bind(id).first();
      if(!row) return reply(request,env,{success:false,error:'الطلب غير موجود.'},404);
      const isOwner=admin.role==='teacher' && String(row.created_by||'')===String(admin.username||'');
      if(!hasPerm(admin.role,'exams') && !isOwner) return reply(request,env,{success:false,error:'Forbidden'},403);
      if(row.status!=='pending') return reply(request,env,{success:false,error:'تمت مراجعة الطلب بالفعل.'},409);
      const saved=await env.DB.prepare(`UPDATE exam_retake_requests SET status=?,reviewed_by=?,reviewed_role=?,reviewed_at=datetime('now'),review_note=? WHERE id=? AND status='pending'`).bind(decision,admin.id,admin.role,note||null,id).run();
      if(!(saved.meta?.changes||0)) return reply(request,env,{success:false,error:'تمت مراجعة الطلب بالفعل.'},409);
      try{
        const approved=decision==='approved';
        await notifyUsers(env,[{type:'student',id:Number(row.student_id)}],{
          title:approved?'تمت الموافقة على إعادة الامتحان':'تم رفض طلب إعادة الامتحان',
          body:approved?('اتوافق على إعادة امتحان «'+clean(row.exam_title,120)+'»، وتقدر تبدأ محاولة واحدة جديدة.'):('اترفض طلب إعادة امتحان «'+clean(row.exam_title,120)+'»'+(note?' — '+note:'')+'.'),
          type:'exam',link:'exams',important:1,dedupe:'retake-review:'+id
        },ctx);
      }catch(error){ console.error('RETAKE_DECISION_NOTIFY_FAILED',error?.message||error); }
      await logAudit(env,{actor_type:admin.role==='teacher'?'teacher':'admin',actor_id:admin.id,actor_label:admin.username,action:'exam.retake.'+decision,entity_type:'exam_retake_request',entity_id:id,details_json:{exam_id:Number(row.exam_id),student_id:Number(row.student_id),note:note||null},ip,user_agent:ua});
      return reply(request,env,{success:true,status:decision,message:decision==='approved'?'اتوافق على إعادة الامتحان.':'اترفض طلب الإعادة.'});
    }
        if (method==='GET' && path==='/api/admin/platform/exam-attempts') {
      const examId = asInt(url.searchParams.get('exam_id'),0);
      if (!examId) return reply(request, env,{success:false,error:'exam_id required'},400);
      // A teacher must see the submissions of the exam they wrote; that is their marking work, not
      // the admin queue. Anyone else still needs the exams permission.
      const ownExam = admin.role==='teacher' ? await env.DB.prepare('SELECT 1 FROM exams WHERE id=? AND created_by=?').bind(examId, admin.username).first() : null;
      if (!hasPerm(admin.role,'exams') && !ownExam) return reply(request, env,{success:false,error:'Forbidden'},403);
      const rows = await env.DB.prepare(`SELECT a.id,a.exam_id,a.student_id,a.status,a.score,a.max_score,a.started_at,a.submitted_at,s.name AS student_name FROM exam_attempts a JOIN students s ON s.id=a.student_id WHERE a.exam_id=? ORDER BY a.id DESC LIMIT 300`).bind(examId).all();
      return reply(request, env,{success:true,attempts:rows.results||[]});
    }
    if (/^\/api\/admin\/platform\/exam-attempts\/\d+$/.test(path)) {
      const attemptId = Number(path.split('/').pop());
      const ownAttempt = admin.role==='teacher' ? await env.DB.prepare('SELECT 1 FROM exam_attempts a JOIN exams e ON e.id=a.exam_id WHERE a.id=? AND e.created_by=?').bind(attemptId, admin.username).first() : null;
      if (!hasPerm(admin.role,'exams') && !ownAttempt) return reply(request, env,{success:false,error:'Forbidden'},403);
      if (method==='GET') {
        const attempt = await env.DB.prepare(`SELECT a.*,s.name AS student_name,e.title AS exam_title FROM exam_attempts a JOIN students s ON s.id=a.student_id JOIN exams e ON e.id=a.exam_id WHERE a.id=?`).bind(attemptId).first();
        if (!attempt) return reply(request, env,{success:false,error:'المحاولة غير موجودة'},404);
        const questions = await env.DB.prepare(`SELECT id,question_text,points,order_index FROM exam_questions WHERE exam_id=? AND type='essay' ORDER BY order_index ASC,id ASC`).bind(attempt.exam_id).all();
        return reply(request, env,{success:true,attempt:{...attempt,answers:safeJsonParse(attempt.answers_json,{})},essay_questions:questions.results||[]});
      }
    }
    if (/^\/api\/admin\/platform\/exam-attempts\/\d+\/grade$/.test(path)) {
      const gradeAttemptId = Number(path.split('/')[5]);
      // Marking the essays of the exam a teacher wrote is their work, not the admin queue; another
      // teacher's exam still answers 403, and admins keep the permission they already had.
      const ownGradeExam = admin.role==='teacher' ? await env.DB.prepare('SELECT 1 FROM exam_attempts a JOIN exams e ON e.id=a.exam_id WHERE a.id=? AND e.created_by=?').bind(gradeAttemptId, admin.username).first() : null;
      if (!hasPerm(admin.role,'exams') && !ownGradeExam) return reply(request, env,{success:false,error:'Forbidden'},403);
      const attemptId = gradeAttemptId;
      if (method==='PUT') {
        const attempt = await env.DB.prepare(`SELECT id,exam_id,score,status FROM exam_attempts WHERE id=?`).bind(attemptId).first();
        if (!attempt) return reply(request, env,{success:false,error:'المحاولة غير موجودة'},404);
        if (attempt.status!=='submitted') return reply(request, env,{success:false,error:'هذه المحاولة ليست بانتظار التصحيح'},409);
        const questions = await env.DB.prepare(`SELECT id,points FROM exam_questions WHERE exam_id=? AND type='essay'`).bind(attempt.exam_id).all();
        const essayQuestions = questions.results||[];
        if (!essayQuestions.length) return reply(request, env,{success:false,error:'لا توجد أسئلة مقالية للتصحيح'},400);
        const b=await readBody(request); const scores=b?.essay_scores;
        if (!scores || typeof scores!=='object' || Array.isArray(scores)) return reply(request, env,{success:false,error:'درجات الأسئلة المقالية مطلوبة'},400);
        let essayScore=0; const feedback={};
        for (const q of essayQuestions) {
          const value=Number(scores[q.id]);
          const max=Number(q.points||1);
          if (!Object.prototype.hasOwnProperty.call(scores,String(q.id)) || !Number.isFinite(value) || value<0 || value>max) return reply(request, env,{success:false,error:'تأكد من إدخال درجة صحيحة لكل سؤال مقالي'},400);
          essayScore+=value;
          feedback[q.id]={score:value,comment:clean(b?.feedback?.[q.id]||'',1000)};
        }
        const total=Number(attempt.score||0)+essayScore;
        const gradeUpdate=await env.DB.prepare(`UPDATE exam_attempts SET score=?,status='graded',graded_by=?,graded_at=datetime('now'),feedback_json=? WHERE id=? AND status='submitted'`).bind(total,admin.username,JSON.stringify(feedback),attemptId).run();
        if (!(gradeUpdate.meta?.changes||0)) return reply(request,env,{success:false,error:'تم تصحيح هذه المحاولة بالفعل'},409);
        try{
          const graded=await env.DB.prepare(`SELECT a.student_id,e.title FROM exam_attempts a JOIN exams e ON e.id=a.exam_id WHERE a.id=?`).bind(attemptId).first();
          if(Number(graded?.student_id)>0){
            await notifyStudentAndParents(env, graded.student_id, {
              title:'نتيجة اختبارك جاهزة',
              body:`تم تصحيح «${clean(graded.title,120)}». درجتك ${total}. افتح قسم الاختبارات لمراجعة النتيجة.`,
              type:'exam',
              link:'exams',
              important:1,
              dedupe:`exam-attempt:${attemptId}:graded`
            }, ctx);
          }
        }catch(error){ console.error('NOTIFY_EXAM_GRADE_FAILED',error?.message||error); }
        await logAudit(env,{actor_type:admin.role==='teacher'?'teacher':'admin',actor_id:admin.id,actor_label:admin.username,action:'exam.attempt.grade',entity_type:'exam_attempt',entity_id:attemptId,details_json:{essay_score:essayScore},ip,user_agent:ua});
        return reply(request, env,{success:true,score:total});
      }
    }

    // Analytics
    if (method==='GET' && path==='/api/admin/platform/analytics') {
      if (!hasPerm(admin.role,'analytics')) return reply(request, env, {success:false,error:'Forbidden'},403);
      const days = Math.min(90, Math.max(1, asInt(url.searchParams.get('days'), 30)));
      const since = `-${days} days`;
      const safeCount = async (sql, ...args) => { try { const r = await env.DB.prepare(sql).bind(...args).first(); return r?.c||0; } catch { return 0; } };
      const students = await safeCount(`SELECT COUNT(*) c FROM students`);
      const newStudents = await safeCount(`SELECT COUNT(*) c FROM students WHERE created_at >= datetime('now', ?)`, since);
      const orders = await safeCount(`SELECT COUNT(*) c FROM orders WHERE created_at >= datetime('now', ?)`, since);
      const pendingOrders = await safeCount(`SELECT COUNT(*) c FROM orders WHERE status='pending'`);
      const examAttempts = await safeCount(`SELECT COUNT(*) c FROM exam_attempts WHERE submitted_at >= datetime('now', ?)`, since);
      let topMaterials = [];
      try { const r = await env.DB.prepare(`SELECT m.id,m.title,COUNT(o.id) c FROM orders o JOIN materials m ON m.id=o.material_id GROUP BY m.id ORDER BY c DESC LIMIT 10`).all(); topMaterials=r.results||[]; } catch {}
      return reply(request, env, {success:true, analytics:{days, students, newStudents, orders, pendingOrders, examAttempts, topMaterials}});
    }

    // AI proxy (admin)
    if (method==='POST' && path==='/api/admin/platform/teacher-ai') {
      if(admin.role!=='teacher') return reply(request, env, {success:false,error:'Forbidden'},403);
      return roleAssistantReply(request, env, 'teacher_ai', admin.id, 'teacher', TEACHER_AI_PROMPT+await teacherAssignmentPrompt(env, admin.id));
    }
    if (method==='POST' && path==='/api/admin/platform/ai') {
      if (!hasPerm(admin.role,'ai')) return reply(request, env, {success:false,error:'Forbidden'},403);
      const b = await readBody(request);
      const prompt = clean(b?.prompt, 8000);
      const mode = clean(b?.mode||'admin_assistant', 40);
      if (!prompt) return reply(request, env, {success:false,error:'prompt required'},400);
      if (!(await consumeApiRateLimit(env,request,'admin_ai',admin.id,20,60))) return reply(request, env,{success:false,error:'تم تجاوز الحد المؤقت لطلبات المساعد. حاول بعد دقيقة.',code:'RATE_LIMITED'},429);
      const key = env.AI_API_KEY || env.OPENAI_API_KEY || '';
      if (!key) {
        await env.DB.prepare(`INSERT INTO ai_logs(actor_type,actor_id,tool,prompt_preview,response_status) VALUES(?,?,?,?,?)`).bind('admin',admin.id,mode,prompt.slice(0,200),'not_configured').run();
        return reply(request, env, {success:false,error:'المساعد غير مُهيّأ على الخادم بعد.', code:'AI_NOT_CONFIGURED'}, 503);
      }
      const endpoint = env.AI_API_URL || 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
      const model = env.AI_MODEL || 'gemini-flash-lite-latest';
      let sys = mode==='content_studio' ? 'أنت مساعد محتوى تعليمي. أنشئ مسودات واضحة قابلة للمراجعة قبل النشر.' : mode==='builder' ? 'أنت مصمم واجهات لمنصة ZM Academy. أعد كائن JSON صالحًا فقط، دون Markdown أو HTML أو CSS أو JavaScript. استخدم المفاتيح الاختيارية: brandName, tagline, theme, hero, about, branding, announcement, sections. داخل theme استخدم mode dark/light/system وحقول الألوان بصيغة HEX من 6 خانات وtemplate future/glass/minimal/luxury/editorial وfont cairo/tajawal/system/georgia وbuttons gradient/solid/outline وcards solid/glass/outline وmotion on/off وcorners normal/round/sharp. داخل hero استخدم eyebrow,title,highlight,description,primaryText,primaryUrl,secondaryText,secondaryUrl. داخل about استخدم title,description. داخل branding استخدم logoUrl,heroImageUrl,whatsapp,facebook,youtube,telegram. داخل announcement استخدم enabled,text,buttonText,url. داخل sections استخدم قيمًا منطقية للحقول subjects,curriculum,library,about,join. لا تضف مفاتيح غير لازمة ولا تنشئ روابط وهمية.' : 'أنت مساعد إدارة لمنصة ZM Academy. اقترح خطوات واضحة ولا تنفذ عمليات مدمرة بدون تأكيد.';
      // The admin assistant answers on the blueprint pairs, and names the ones with no paper yet.
      if(mode==='admin_assistant') sys+=await adminBlueprintScopePrompt(env);
      const stream = b?.stream === true;
      try {
        const payload = {model,max_tokens:aiMaxTokens(env,mode==='builder'?1400:800),messages:[{role:'system',content:sys},{role:'user',content:prompt}], temperature:0.4};
        if (stream) payload.stream = true;
        const resp = await fetch(endpoint, {method:'POST', headers:{'Content-Type':'application/json','Authorization':`Bearer ${key}`}, body: JSON.stringify(payload)});
        const logRow = (status) => env.DB.prepare(`INSERT INTO ai_logs(actor_type,actor_id,tool,prompt_preview,response_status) VALUES(?,?,?,?,?)`).bind('admin',admin.id,mode,prompt.slice(0,200),status).run();
        if(!resp.ok) {
          const data = await resp.json().catch(()=>null);
          logAiUpstreamError('admin_assistant', resp, data);
          await logRow('error');
          return reply(request, env, {success:false,error:'تعذر إكمال الطلب من المساعد الآن. حاول مرة أخرى بعد قليل.',code:'AI_UPSTREAM_ERROR',detail:aiErrorDetail(resp,data,key)}, 502);
        }
        if (stream && resp.body) {
          await logRow('ok');
          return streamReply(request, env, resp.body, model);
        }
        const data = await resp.json().catch(()=>null);
        const text = data?.choices?.[0]?.message?.content || data?.output_text || '';
        await logRow(text?'ok':'error');
        if(!text) return reply(request, env, {success:false,error:'تعذر إكمال الطلب من المساعد الآن. حاول مرة أخرى بعد قليل.',code:'AI_UPSTREAM_ERROR',detail:aiErrorDetail(resp,data,key)}, 502);
        return reply(request, env, {success:true,text,model}, 200);
      } catch(e) {
        try { console.error('ai_upstream_exception', 'admin_assistant', String(e?.message||e).slice(0,300)); } catch {}
        return reply(request, env, {success:false,error:'تعذر إكمال الطلب من المساعد الآن. حاول مرة أخرى بعد قليل.',code:'AI_UPSTREAM_ERROR',detail:aiErrorDetail(null,null,key,String(e?.message||e))}, 502);
      }
    }

    // Roles & admin users
    if (path==='/api/admin/platform/roles') {
      if (!hasPerm(admin.role,'roles') && !hasPerm(admin.role,'settings')) return reply(request, env,{success:false,error:'Forbidden'},403);
      if (method==='GET') {
        const roles = await env.DB.prepare(`SELECT r.*, (SELECT COUNT(*) FROM role_permissions rp WHERE rp.role_id=r.id) as perm_count FROM roles r ORDER BY r.id ASC`).all();
        const admins = await env.DB.prepare(`SELECT id,username,display_name,email,role,is_active,created_at,last_login_at FROM admin_users ORDER BY id DESC LIMIT 200`).all();
        const permissionsMap={...ADMIN_PERMS};
        if(admin.role!=='super_admin') delete permissionsMap.super_admin;
        return reply(request, env,{success:true, roles: roles.results||[], admins: admins.results||[], permissions_map: permissionsMap,current_role:admin.role,current_admin_id:admin.id});
      }
    }
    if (path==='/api/admin/platform/admin-users') {
      if (!hasPerm(admin.role,'roles')) return reply(request, env,{success:false,error:'Forbidden'},403);
      if (method==='GET') {
        const admins = await env.DB.prepare(`SELECT id,username,display_name,email,role,is_active,created_at,last_login_at FROM admin_users ORDER BY id DESC LIMIT 200`).all();
        return reply(request, env,{success:true, admins: admins.results||[]});
      }
      if (method==='POST') {
        const b=await readBody(request);
        const username=clean(b?.username,60); const password=String(b?.password||''); const role=clean(b?.role||'admin',40);
        const display_name=clean(b?.display_name,120); const email=clean(b?.email,120).toLowerCase();
        if(!/^[A-Za-z0-9_.-]{3,60}$/.test(username) || password.length<12) return reply(request, env,{success:false,error:'اسم مستخدم/كلمة مرور غير صالحة (كلمة المرور 12+)'},400);
        if(!ADMIN_PERMS[role]) return reply(request, env,{success:false,error:'دور غير صالح'},400);
        if(role==='super_admin' && admin.role!=='super_admin') return reply(request,env,{success:false,error:'لا يمكن منح صلاحية المدير الأعلى إلا للمدير الأعلى'},403);
        const exists = await env.DB.prepare(`SELECT id FROM admin_users WHERE username=?`).bind(username).first();
        if (exists) return reply(request, env,{success:false,error:'اسم المستخدم موجود'},409);
        const hash = await passwordHash(password);
        await env.DB.prepare(`INSERT INTO admin_users (username,password_hash,display_name,email,role,is_active,created_at) VALUES (?,?,?,?,?,?,datetime('now'))`).bind(username,hash,display_name,email,role,1).run();
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'admin.create',entity_type:'admin_user',entity_id:username,details_json:{role},ip,user_agent:ua});
        return reply(request, env,{success:true});
      }
    }
    if (/^\/api\/admin\/platform\/admin-users\/\d+$/.test(path)) {
      if (!hasPerm(admin.role,'roles')) return reply(request, env,{success:false,error:'Forbidden'},403);
      const uid = Number(path.split('/').pop());
      if (method==='PUT') {
        const targetAdmin=await env.DB.prepare(`SELECT role FROM admin_users WHERE id=?`).bind(uid).first();
        if(!targetAdmin) return reply(request,env,{success:false,error:'المستخدم الإداري غير موجود'},404);
        if(targetAdmin.role==='super_admin' && admin.role!=='super_admin') return reply(request,env,{success:false,error:'لا يمكن تعديل حساب مدير أعلى إلا بواسطة مدير أعلى'},403);
        const b=await readBody(request);
        if (b.role!==undefined) { const role=clean(b.role,40); if(!ADMIN_PERMS[role]) return reply(request, env,{success:false,error:'Invalid role'},400); const target=await env.DB.prepare(`SELECT role FROM admin_users WHERE id=?`).bind(uid).first(); if(target?.role==='super_admin' && admin.role!=='super_admin') return reply(request,env,{success:false,error:'لا يمكن تعديل دور مدير أعلى إلا بواسطة مدير أعلى'},403); if(role==='super_admin' && admin.role!=='super_admin') return reply(request,env,{success:false,error:'لا يمكن منح صلاحية المدير الأعلى إلا للمدير الأعلى'},403); if(uid===admin.id && role!==admin.role) return reply(request,env,{success:false,error:'لا يمكنك تغيير دور حسابك الحالي'},403); await env.DB.batch([env.DB.prepare(`UPDATE admin_users SET role=? WHERE id=?`).bind(role,uid),env.DB.prepare(`DELETE FROM admin_sessions WHERE admin_id=?`).bind(uid)]); }
        if (b.is_active!==undefined) {
          if (!b.is_active && uid===admin.id) return reply(request,env,{success:false,error:'لا يمكنك إيقاف حسابك الحالي'},403);
          if (!b.is_active) {
            const target=await env.DB.prepare(`SELECT role FROM admin_users WHERE id=?`).bind(uid).first();
            if (target?.role==='super_admin') {
              if (admin.role!=='super_admin') return reply(request,env,{success:false,error:'لا يمكن إيقاف حساب مدير أعلى إلا بواسطة مدير أعلى'},403);
              const count=await env.DB.prepare(`SELECT COUNT(*) AS c FROM admin_users WHERE role='super_admin' AND is_active=1`).first();
              if (Number(count?.c||0)<=1) return reply(request,env,{success:false,error:'يجب أن يظل هناك مدير أعلى نشط واحد على الأقل'},409);
            }
          }
          if (b.is_active) { await env.DB.prepare(`UPDATE admin_users SET is_active=1 WHERE id=?`).bind(uid).run(); } else { await env.DB.batch([env.DB.prepare(`UPDATE admin_users SET is_active=0 WHERE id=?`).bind(uid),env.DB.prepare(`DELETE FROM admin_sessions WHERE admin_id=?`).bind(uid)]); }
        }
        if (b.display_name!==undefined) { await env.DB.prepare(`UPDATE admin_users SET display_name=? WHERE id=?`).bind(clean(b.display_name,120),uid).run(); }
        if (b.email!==undefined) { await env.DB.prepare(`UPDATE admin_users SET email=? WHERE id=?`).bind(clean(b.email,120).toLowerCase(),uid).run(); }
        if (b.password) {
          const pw=String(b.password);
          if(pw.length<12) return reply(request, env,{success:false,error:'كلمة المرور 12+ حرف'},400);
          const hash=await passwordHash(pw);
          await env.DB.batch([
            env.DB.prepare(`UPDATE admin_users SET password_hash=? WHERE id=?`).bind(hash,uid),
            env.DB.prepare(`DELETE FROM admin_sessions WHERE admin_id=?`).bind(uid)
          ]);
        }
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'admin.update',entity_type:'admin_user',entity_id:uid,details_json:{keys:Object.keys(b||{})},ip,user_agent:ua});
        return reply(request, env,{success:true});
      }
    }
    if (/^\/api\/admin\/platform\/admin-users\/\d+\/role$/.test(path)) {
      if (!hasPerm(admin.role,'roles')) return reply(request, env,{success:false,error:'Forbidden'},403);
      const uid = Number(path.split('/')[5]);
      if (method==='PUT') {
        const b=await readBody(request); const role=clean(b?.role,40);
        if(!ADMIN_PERMS[role]) return reply(request, env,{success:false,error:'Invalid role'},400);
        const target=await env.DB.prepare(`SELECT role FROM admin_users WHERE id=?`).bind(uid).first();
        if(target?.role==='super_admin' && admin.role!=='super_admin') return reply(request,env,{success:false,error:'لا يمكن تعديل دور مدير أعلى إلا بواسطة مدير أعلى'},403);
        if(role==='super_admin' && admin.role!=='super_admin') return reply(request,env,{success:false,error:'لا يمكن منح صلاحية المدير الأعلى إلا للمدير الأعلى'},403);
        if(uid===admin.id && role!==admin.role) return reply(request,env,{success:false,error:'لا يمكنك تغيير دور حسابك الحالي'},403);
        await env.DB.batch([env.DB.prepare(`UPDATE admin_users SET role=? WHERE id=?`).bind(role,uid),env.DB.prepare(`DELETE FROM admin_sessions WHERE admin_id=?`).bind(uid)]);
        await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'admin.role.update',entity_type:'admin_user',entity_id:uid,details_json:{role},ip,user_agent:ua});
        return reply(request, env,{success:true});
      }
    }

    // Backup export (JSON). This is a data export, not yet a full restorable system backup.
    if (method==='GET' && path==='/api/admin/platform/backup/export') {
      if (!hasPerm(admin.role,'backups')) return reply(request, env,{success:false,error:'Forbidden'},403);
      const tables=[
        'students','student_accounts','student_devices','student_subjects','subjects','materials','orders',
        'student_preferences','student_material_progress','student_favorites',
        'student_activity_days','student_hidden_purchases','student_photos','student_subject_orders','student_public_profiles',
        'archived_subjects','archived_materials',
        'platform_settings','roles','role_permissions','admin_user_roles','admin_users','page_drafts',
        'page_published','page_versions','homepage_settings','parents','parent_student_links',
        'notifications','notification_reads','ads','ad_events','attendance_sessions','attendance_records','exams',
        'exam_questions','exam_attempts','teacher_assignments','teacher_content_submissions',
        'academy_posts','academy_post_likes','academy_post_comments','academy_teacher_profiles','academy_teacher_messages',
        'audit_logs','ai_logs'
      ];
      const maxRowsPerTable=5000;
      const out={
        format:'zm-academy-database-export',
        version:3,
        exported_at:nowIso(),
        database_export_status:'partial',
        max_rows_per_table:maxRowsPerTable,
        tables:{},
        row_counts:{},
        truncated_tables:[],
        unavailable_tables:[],
        excluded_tables:['admin_sessions','student_sessions','parent_sessions','api_rate_limits','password_reset_requests','backup_runs'],
        warnings:[
          'This file is a database data export, not a complete restorable backup.',
          'Live sessions, password-reset tokens, rate-limit state, and backup history are intentionally excluded.',
          'External PDFs, videos, uploaded media, and GitHub Storage objects are not included.'
        ]
      };
      const sensitiveColumn=/password|token|secret|credential|api[_-]?key|private[_-]?key/i;
      for (const t of tables) {
        try {
          const r=await env.DB.prepare(`SELECT * FROM ${t} ORDER BY 1 DESC LIMIT ?`).bind(maxRowsPerTable+1).all();
          const rows=r.results||[];
          if(rows.length>maxRowsPerTable) out.truncated_tables.push(t);
          const safeRows=rows.slice(0,maxRowsPerTable).map(row=>Object.fromEntries(
            Object.entries(row).filter(([key])=>!sensitiveColumn.test(key))
          ));
          out.tables[t]=safeRows;
          out.row_counts[t]=safeRows.length;
        } catch {
          out.tables[t]=[];
          out.row_counts[t]=0;
          out.unavailable_tables.push(t);
        }
      }
      // Inventory external storage files without downloading or exposing their contents.
      // The manifest is an index only; the actual files remain in the separate GitHub Storage repository.
      const storageManifest={
        status:env.GITHUB_STORAGE_TOKEN?'complete':'not_configured',
        generated_at:nowIso(),
        directories:{},
        files:[],
        file_count:0,
        warnings:[]
      };
      if(env.GITHUB_STORAGE_TOKEN){
        for(const folder of ['materials','media']){
          try{
            const response=await fetch(githubContentsUrl(folder),{headers:githubHeaders(env)});
            if(response.status===404){
              storageManifest.directories[folder]={status:'not_found_or_empty',file_count:0};
              storageManifest.warnings.push('Storage directory missing or inaccessible: '+folder);
              continue;
            }
            if(!response.ok){
              storageManifest.directories[folder]={status:'unavailable',http_status:response.status};
              storageManifest.warnings.push('Storage directory could not be listed: '+folder);
              continue;
            }
            const entries=await response.json();
            if(!Array.isArray(entries)){
              storageManifest.directories[folder]={status:'unexpected_response',file_count:0};
              storageManifest.warnings.push('Unexpected storage listing response: '+folder);
              continue;
            }
            const files=entries.filter(item=>item&&item.type==='file'&&typeof item.path==='string'&&typeof item.sha==='string')
              .map(item=>({name:String(item.name||''),path:item.path,sha:item.sha,size:Number(item.size)||0}));
            storageManifest.files.push(...files);
            const mayBeTruncated=entries.length>=1000;
            storageManifest.directories[folder]={status:mayBeTruncated?'may_be_truncated':'listed',file_count:files.length,may_be_truncated:mayBeTruncated};
            if(mayBeTruncated) storageManifest.warnings.push('Storage directory may exceed the GitHub Contents API listing limit: '+folder);
          }catch(error){
            storageManifest.directories[folder]={status:'error',file_count:0};
            storageManifest.warnings.push('Storage directory listing failed: '+folder);
          }
        }
        if(storageManifest.warnings.length) storageManifest.status='partial';
      }
      storageManifest.file_count=storageManifest.files.length;
      out.storage_manifest=storageManifest;
      out.warnings.push('Storage manifest lists file metadata only; actual file contents remain in the separate storage repository.');
      if(storageManifest.status!=='complete') out.warnings.push('External storage inventory is incomplete or not configured; inspect storage_manifest.warnings.');
      if(out.truncated_tables.length) out.warnings.push('One or more tables exceeded the per-table row limit; this export is truncated.');
      if(out.unavailable_tables.length) out.warnings.push('Some tables were unavailable in this installation and were exported as empty arrays.');
      const details={version:out.version,tables:Object.keys(out.tables),truncated_tables:out.truncated_tables,unavailable_tables:out.unavailable_tables,media_included:false,restorable:false};
      await env.DB.prepare(`INSERT INTO backup_runs(type,status,details_json,created_by) VALUES('export',?,?,?)`)
        .bind(out.truncated_tables.length||out.unavailable_tables.length?'partial':'success',JSON.stringify(details),admin.username).run();
      return reply(request, env,{success:true,backup:out});
    }

    // Analytics CSV
    if (method==='GET' && path==='/api/admin/platform/analytics/export.csv') {
      if (!hasPerm(admin.role,'analytics')) return reply(request, env,{success:false,error:'Forbidden'},403);
      const rows = await env.DB.prepare(`SELECT date(created_at) as day, COUNT(*) as orders, SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) as completed FROM orders GROUP BY date(created_at) ORDER BY day DESC LIMIT 90`).all().catch(()=>({results:[]}));
      const header='day,orders,completed\n';
      const body=(rows.results||[]).map(r=>`${r.day||''},${r.orders||0},${r.completed||0}`).join('\n');
      return new Response(header+body, {status:200, headers:{...corsHeaders(request,env),'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="analytics.csv"'}});
    }
    // Student progress CSV
    if (method==='GET' && path==='/api/admin/platform/progress/export.csv') {
      if (!hasPerm(admin.role,'analytics') && !hasPerm(admin.role,'students')) return reply(request, env,{success:false,error:'Forbidden'},403);
      await ensureStudentLearningTables(env);
      const rows = await env.DB.prepare(`
        SELECT s.id as student_id, s.name as student_name, s.grade, m.title as material_title, p.last_page, p.completed_at, p.updated_at
        FROM student_material_progress p
        JOIN students s ON s.id=p.student_id
        JOIN materials m ON m.id=p.material_id
        ORDER BY p.updated_at DESC LIMIT 1000
      `).all().catch(()=>({results:[]}));
      const esc=(v)=>{
        let value=String(v??'');
        // Quoted CSV cells can still execute spreadsheet formulas. Prefix risky cells as text.
        if(/^[\u0000-\u0020]*[=+\-@]/.test(value)) value="'"+value;
        return '"'+value.replace(/"/g,'""')+'"';
      };
      const header='student_id,student_name,grade,material_title,last_page,completed_at,updated_at\n';
      const body=(rows.results||[]).map(r=>[r.student_id,r.student_name,r.grade,r.material_title,r.last_page,r.completed_at,r.updated_at].map(esc).join(',')).join('\n');
      return new Response(header+body, {status:200, headers:{...corsHeaders(request,env),'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="student-progress.csv"'}});
    }
    // Student progress (admin view)
    if (method==='GET' && path==='/api/admin/platform/progress') {
      if (!hasPerm(admin.role,'analytics') && !hasPerm(admin.role,'students')) return reply(request, env,{success:false,error:'Forbidden'},403);
      await ensureStudentLearningTables(env);
      const rows = await env.DB.prepare(`
        SELECT s.id as student_id, s.name as student_name, s.grade, m.title as material_title, p.last_page, p.completed_at, p.updated_at
        FROM student_material_progress p
        JOIN students s ON s.id=p.student_id
        JOIN materials m ON m.id=p.material_id
        ORDER BY p.updated_at DESC LIMIT 200
      `).all().catch(()=>({results:[]}));
      return reply(request, env, {success:true, rows: rows.results||[]});
    }

    // Media library (GitHub storage)
    if (path==='/api/admin/platform/media') {
      if (!hasPerm(admin.role,'media')) return reply(request, env,{success:false,error:'Forbidden'},403);
      if (method==='GET') {
        if (!env.GITHUB_STORAGE_TOKEN) return reply(request, env,{success:false,error:'Storage not configured'},503);
        const prefix = clean(url.searchParams.get('prefix')||'media', 120);
        try {
          const r = await fetch(githubContentsUrl(prefix), {headers: githubHeaders(env)});
          if (!r.ok) return reply(request, env,{success:true, items:[]});
          const items = await r.json();
          const list = Array.isArray(items)?items.filter(i=>i.type==='file').map(i=>({name:i.name,path:i.path,size:i.size,download_url:`/api/media/${i.path}`})):[];
          return reply(request, env,{success:true, items:list});
        } catch(e){ return reply(request, env,{success:false,error:'Failed to list media'},500); }
      }
    }
    if (method==='DELETE' && /^\/api\/admin\/platform\/media\/.+/.test(path)) {
      if (!hasPerm(admin.role,'media')) return reply(request, env,{success:false,error:'Forbidden'},403);
      const fileKey = decodeURIComponent(path.replace('/api/admin/platform/media/',''));
      if (!fileKey.startsWith('media/') || fileKey.includes('..')) return reply(request, env,{success:false,error:'Invalid path'},400);
      try { await deleteFromGitHub(env, fileKey); await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'media.delete',entity_type:'media',entity_id:fileKey,ip,user_agent:ua}); return reply(request, env,{success:true}); }
      catch(e){ return reply(request, env,{success:false,error:'Delete failed'},500); }
    }

    return reply(request, env, {success:false,error:'Not found'}, 404);
  }

  // ---- Student social experience: profiles, feed, teacher directory, subject ordering ----
  if (path.startsWith('/api/student/platform/')) {
    const session = await studentSession(request, env);
    if (!session) return reply(request, env, {success:false,error:'يلزم تسجيل الدخول.'}, 401);
    await Promise.all([
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS student_public_profiles (student_id INTEGER PRIMARY KEY, display_name TEXT NOT NULL DEFAULT '', bio TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT (datetime('now')))`).run(),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS student_subject_orders (student_id INTEGER PRIMARY KEY, subject_ids_json TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL DEFAULT (datetime('now')))`).run(),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS academy_posts (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL, image_url TEXT, link_url TEXT, audience_type TEXT NOT NULL DEFAULT 'all', audience_value TEXT, status TEXT NOT NULL DEFAULT 'published', created_by TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run(),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS academy_post_likes (post_id INTEGER NOT NULL, student_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY(post_id,student_id), FOREIGN KEY(post_id) REFERENCES academy_posts(id) ON DELETE CASCADE)`).run(),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS academy_post_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER NOT NULL, student_id INTEGER NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), FOREIGN KEY(post_id) REFERENCES academy_posts(id) ON DELETE CASCADE)`).run(),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS academy_teacher_profiles (id INTEGER PRIMARY KEY AUTOINCREMENT, display_name TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '', grade TEXT NOT NULL DEFAULT '', bio TEXT NOT NULL DEFAULT '', photo_url TEXT, contact_url TEXT, is_active INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run(),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS academy_teacher_messages (id INTEGER PRIMARY KEY AUTOINCREMENT,teacher_id INTEGER NOT NULL,student_id INTEGER NOT NULL,sender_type TEXT NOT NULL CHECK(sender_type IN ('student','teacher')),body TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT (datetime('now')),read_at TEXT)`).run()
    ]);
    if (method==='GET' && path==='/api/student/platform/profile') {
      const row=await env.DB.prepare(`SELECT s.id,s.name,s.grade,p.display_name,p.bio FROM students s LEFT JOIN student_public_profiles p ON p.student_id=s.id WHERE s.id=?`).bind(session.student_id).first();
      return reply(request,env,{success:true,profile:{id:row?.id,name:row?.name,grade:row?.grade,display_name:row?.display_name||row?.name||'',bio:row?.bio||''}});
    }
    if (method==='PUT' && path==='/api/student/platform/profile') {
      const body=await readBody(request), displayName=clean(body?.display_name,40), bio=clean(body?.bio,240);
      if(displayName.length<2) return reply(request,env,{success:false,error:'الاسم الظاهر يجب ألا يقل عن حرفين.'},400);
      await env.DB.prepare(`INSERT INTO student_public_profiles(student_id,display_name,bio,updated_at) VALUES(?,?,?,datetime('now')) ON CONFLICT(student_id) DO UPDATE SET display_name=excluded.display_name,bio=excluded.bio,updated_at=datetime('now')`).bind(session.student_id,displayName,bio).run();
      return reply(request,env,{success:true,profile:{display_name:displayName,bio}});
    }
    // ---- asking to move to another grade ----
    // Ziad's rule: the student asks, the academy answers. The request is visible to the student
    // while it waits, and their record does not move until it is approved.
    if (method==='GET' && path==='/api/student/platform/grade-request') {
      const data = await gradeOptionsForStudent(env, session.student_id);
      return reply(request, env, { success:true, ...data });
    }
    if (method==='POST' && path==='/api/student/platform/grade-request') {
      const body = await readBody(request);
      const requested = clean(body?.grade, 80);
      if (!requested) return reply(request, env, { success:false, error:'اختار الصف اللي عايز تنقل له الأول.' }, 400);
      const data = await gradeOptionsForStudent(env, session.student_id);
      const target = data.grades.find(g => sameGrade(g.grade, requested));
      if (!target) return reply(request, env, { success:false, error:'الصف ده مش متاح في الأكاديمية. اختار صف من القايمة.' }, 400);
      if (sameGrade(target.grade, data.current_grade)) return reply(request, env, { success:false, error:'انت في الصف ده بالفعل.' }, 400);
      if (!data.can_request) return reply(request, env, { success:false, error:'عندك طلب نقل بانتظار موافقة الإدارة. استنى الرد قبل ما تبعت طلب تاني.' }, 409);
      if (!(await consumeApiRateLimit(env, request, 'student-grade-request', session.student_id, 6, 3600))) return reply(request, env, { success:false, error:'بعتّ طلبات نقل كثيرة في وقت قصير. حاول بعد ساعة.' }, 429);
      const student = await env.DB.prepare('SELECT id,name,grade FROM students WHERE id=?').bind(session.student_id).first();
      const currentGrade = clean(student?.grade, 80);
      const inserted = await env.DB.prepare(`INSERT INTO student_grade_requests(student_id,from_grade,to_grade,status) VALUES(?,?,?,'pending')`).bind(session.student_id, currentGrade, target.grade).run();
      const requestId = Number(inserted.meta?.last_row_id || 0);
      await logAudit(env, { actor_type:'student', actor_id:session.student_id, actor_label:clean(student?.name,80), action:'student.grade.request', entity_type:'student', entity_id:session.student_id, details_json:{ from: currentGrade, to: target.grade, request_id: requestId } });
      try {
        await notifyAdmins(env, {
          title:'طلب نقل صف بانتظار موافقتك',
          body:`طلب «${clean(student?.name,80)||'طالب'}» ينقل من ${currentGrade||'صفه الحالي'} إلى ${target.grade}. افتح «طلبات نقل الصف» للموافقة أو الرفض.`,
          type:'account', link:'grade-requests', important:1, dedupe:`grade-move:${requestId}:pending`
        }, 'students', ctx);
      } catch (error) { console.error('GRADE_MOVE_ADMIN_NOTIFY_FAILED', error?.message || error); }
      return reply(request, env, {
        success:true,
        request:{ id:requestId, from_grade:currentGrade, to_grade:target.grade, status:'pending' },
        message:`تم إرسال طلبك للانتقال إلى ${target.grade}. الطلب بانتظار موافقة الأكاديمية، وحسابك هيفضل على ${currentGrade||'صفك الحالي'} لحد ما يتم الرد.`
      }, 201);
    }
    if (method==='GET' && path==='/api/student/platform/subjects/order') {
      const row=await env.DB.prepare('SELECT subject_ids_json FROM student_subject_orders WHERE student_id=?').bind(session.student_id).first();
      let subjectIds=[];try{subjectIds=JSON.parse(row?.subject_ids_json||'[]')}catch{}
      return reply(request,env,{success:true,subject_ids:Array.isArray(subjectIds)?subjectIds.filter(Number.isInteger):[]});
    }
    if (method==='PUT' && path==='/api/student/platform/subjects/order') {
      const body=await readBody(request), ids=Array.isArray(body?.subject_ids)?body.subject_ids.map(Number).filter(n=>Number.isInteger(n)&&n>0).slice(0,100):[];
      const unique=[...new Set(ids)];
      const enrolled=await env.DB.prepare(`SELECT ss.subject_id FROM student_subjects ss JOIN subjects sub ON sub.id=ss.subject_id WHERE ss.student_id=? AND ${arabicNormSql('sub.grade')}=${arabicNormSql('(SELECT grade FROM students WHERE id = ?)')}`).bind(session.student_id,session.student_id).all();
      const allowed=new Set((enrolled.results||[]).map(x=>Number(x.subject_id)));
      if(unique.some(id=>!allowed.has(id)))return reply(request,env,{success:false,error:'لا يمكن ترتيب مادة غير مسجل بها حسابك.'},400);
      await env.DB.prepare(`INSERT INTO student_subject_orders(student_id,subject_ids_json,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(student_id) DO UPDATE SET subject_ids_json=excluded.subject_ids_json,updated_at=datetime('now')`).bind(session.student_id,JSON.stringify(unique)).run();
      return reply(request,env,{success:true,subject_ids:unique});
    }
    if (method==='GET' && path==='/api/student/platform/feed') {
      const rows=await env.DB.prepare(`SELECT p.*,COALESCE(NULLIF(p.created_by,''),'إدارة الأكاديمية') AS author_name,(SELECT COUNT(*) FROM academy_post_likes l WHERE l.post_id=p.id) AS likes_count,(SELECT COUNT(*) FROM academy_post_comments c WHERE c.post_id=p.id) AS comments_count,EXISTS(SELECT 1 FROM academy_post_likes l WHERE l.post_id=p.id AND l.student_id=?) AS liked FROM academy_posts p WHERE p.status='published' AND (p.audience_type='all' OR (p.audience_type='grade' AND p.audience_value=(SELECT grade FROM students WHERE id=?)) OR (p.audience_type='student' AND p.audience_value=CAST(? AS TEXT))) ORDER BY p.id DESC LIMIT 60`).bind(session.student_id,session.student_id,session.student_id).all();
      return reply(request,env,{success:true,posts:rows.results||[]});
    }
    if (method==='POST' && /^\/api\/student\/platform\/feed\/\d+\/like$/.test(path)) {
      const id=Number(path.split('/')[5]);
      const post=await env.DB.prepare(`SELECT id FROM academy_posts WHERE id=? AND status='published' AND (audience_type='all' OR (audience_type='grade' AND audience_value=(SELECT grade FROM students WHERE id=?)) OR (audience_type='student' AND audience_value=CAST(? AS TEXT)))`).bind(id,session.student_id,session.student_id).first();
      if(!post)return reply(request,env,{success:false,error:'المنشور غير متاح.'},404);
      if (!(await consumeApiRateLimit(env, request, 'student-post-like', session.student_id, 30, 60))) return reply(request, env, {success:false,error:'طلبات إعجاب كثيرة جدًا. حاول بعد دقيقة.'},429);
      const existing=await env.DB.prepare('SELECT 1 AS ok FROM academy_post_likes WHERE post_id=? AND student_id=?').bind(id,session.student_id).first();
      if(existing)await env.DB.prepare('DELETE FROM academy_post_likes WHERE post_id=? AND student_id=?').bind(id,session.student_id).run();
      else await env.DB.prepare('INSERT OR IGNORE INTO academy_post_likes(post_id,student_id) VALUES(?,?)').bind(id,session.student_id).run();
      return reply(request,env,{success:true,liked:!existing});
    }
    if (method==='GET' && /^\/api\/student\/platform\/feed\/\d+\/comments$/.test(path)) {
      const visible=await env.DB.prepare(`SELECT id FROM academy_posts WHERE id=? AND status='published' AND (audience_type='all' OR (audience_type='grade' AND audience_value=(SELECT grade FROM students WHERE id=?)) OR (audience_type='student' AND audience_value=CAST(? AS TEXT)))`).bind(Number(path.split('/')[5]),session.student_id,session.student_id).first();
      if(!visible)return reply(request,env,{success:false,error:'المنشور غير متاح.'},404);
      const id=Number(path.split('/')[5]);
      const rows=await env.DB.prepare(`SELECT c.id,c.body,c.created_at,COALESCE(NULLIF(p.display_name,''),s.name,'طالب') AS author_name FROM academy_post_comments c JOIN students s ON s.id=c.student_id LEFT JOIN student_public_profiles p ON p.student_id=s.id WHERE c.post_id=? ORDER BY c.id ASC LIMIT 100`).bind(id).all();
      return reply(request,env,{success:true,comments:rows.results||[]});
    }
    if (method==='POST' && /^\/api\/student\/platform\/feed\/\d+\/comments$/.test(path)) {
      const id=Number(path.split('/')[5]), body=await readBody(request), comment=clean(body?.body,1000);
      if(!comment)return reply(request,env,{success:false,error:'اكتب تعليقًا أولًا.'},400);
      const post=await env.DB.prepare(`SELECT id FROM academy_posts WHERE id=? AND status='published' AND (audience_type='all' OR (audience_type='grade' AND audience_value=(SELECT grade FROM students WHERE id=?)) OR (audience_type='student' AND audience_value=CAST(? AS TEXT)))`).bind(id,session.student_id,session.student_id).first();
      if(!post)return reply(request,env,{success:false,error:'المنشور غير متاح.'},404);
      if (!(await consumeApiRateLimit(env, request, 'student-post-comment', session.student_id, 5, 60))) return reply(request, env, {success:false,error:'وصلت للحد المؤقت للتعليقات. حاول بعد دقيقة.'},429);
      await env.DB.prepare('INSERT INTO academy_post_comments(post_id,student_id,body) VALUES(?,?,?)').bind(id,session.student_id,comment).run();
      return reply(request,env,{success:true});
    }
    if (path==='/api/student/platform/messages' && method==='GET') {
      const teacherId=Number(url.searchParams.get('teacher_id')||0);
      if(!teacherId){const rows=await env.DB.prepare(`SELECT t.id AS teacher_id,t.display_name,t.subject,MAX(m.created_at) AS last_message_at,(SELECT body FROM academy_teacher_messages x WHERE x.teacher_id=t.id AND x.student_id=? ORDER BY x.id DESC LIMIT 1) AS last_message FROM academy_teacher_profiles t JOIN academy_teacher_messages m ON m.teacher_id=t.id AND m.student_id=? WHERE t.is_active=1 GROUP BY t.id ORDER BY last_message_at DESC`).bind(session.student_id,session.student_id).all();return reply(request,env,{success:true,conversations:rows.results||[]});}
      const rows=await env.DB.prepare('SELECT id,teacher_id,student_id,sender_type,body,created_at FROM academy_teacher_messages WHERE teacher_id=? AND student_id=? ORDER BY id ASC LIMIT 300').bind(teacherId,session.student_id).all();
      await env.DB.prepare("UPDATE academy_teacher_messages SET read_at=datetime('now') WHERE teacher_id=? AND student_id=? AND sender_type='teacher' AND read_at IS NULL").bind(teacherId,session.student_id).run();
      return reply(request,env,{success:true,messages:rows.results||[]});
    }
    if (path==='/api/student/platform/messages' && method==='POST') {
      const b=await readBody(request),teacherId=Number(b?.teacher_id),body=clean(b?.body,2000);
      if(!Number.isInteger(teacherId)||teacherId<1||!body)return reply(request,env,{success:false,error:'اختر المدرس واكتب رسالتك.'},400);
      if(!await consumeApiRateLimit(env,request,'student_teacher_message',session.student_id,12,60))return reply(request,env,{success:false,error:'أرسلت رسائل كثيرة بسرعة. حاول بعد دقيقة.'},429);
      const teacher=await env.DB.prepare('SELECT id FROM academy_teacher_profiles WHERE id=? AND is_active=1').bind(teacherId).first();
      if(!teacher)return reply(request,env,{success:false,error:'المدرس غير متاح حاليًا.'},404);
      const sentMessage=await env.DB.prepare("INSERT INTO academy_teacher_messages(teacher_id,student_id,sender_type,body) VALUES(?,?,'student',?)").bind(teacherId,session.student_id,body).run();
      try{
        const teacherRow=await env.DB.prepare('SELECT display_name,teacher_admin_id FROM academy_teacher_profiles WHERE id=?').bind(teacherId).first();
        const teacherAdminId=Number(teacherRow?.teacher_admin_id||0);
        if(teacherAdminId>0){
          const asker=await env.DB.prepare('SELECT name FROM students WHERE id=?').bind(session.student_id).first();
          await notifyUsers(env,[{type:'admin',id:teacherAdminId}],{
            title:'سؤال جديد من طالب',
            body:`كتب «${clean(asker?.name,80)}» رسالة جديدة${teacherRow?.display_name?` إلى ${clean(teacherRow.display_name,80)}`:''}. افتح «رسائل الطلاب» للرد.`,
            type:'question',
            link:'messages',
            dedupe:`teacher-message:${Number(sentMessage.meta?.last_row_id||0)}`
          },ctx);
        }
      }catch(error){ console.error('NOTIFY_TEACHER_MESSAGE_FAILED',error?.message||error); }
      return reply(request,env,{success:true});
    }
    if (method==='GET' && path==='/api/student/platform/teachers') {
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS academy_teacher_profiles (id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',photo_url TEXT,contact_url TEXT,is_active INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
      const studentRow=await env.DB.prepare('SELECT grade FROM students WHERE id=?').bind(session.student_id).first();
      const studentGrade=clean(studentRow?.grade,80);
      const rows=await env.DB.prepare(`SELECT id,display_name,subject,grade,bio,photo_url,contact_url FROM academy_teacher_profiles WHERE is_active=1 ORDER BY sort_order ASC,id ASC LIMIT 100`).all();
      const allTeachers=rows.results||[];
      // The list follows the student's own grade. A teacher card that names no grade is kept:
      // an unset field is unknown, not a mismatch, and hiding it would empty the page for everyone.
      const teachers=studentGrade?allTeachers.filter(t=>!clean(t.grade,120)||gradeListedIn(t.grade,studentGrade)):allTeachers;
      const gradeNote=teachers.length?null:(studentGrade
        ?`مفيش مدرس معتمد على ${studentGrade} لسه. أول ما الإدارة تعتمد مدرسًا للصف ده هيظهر هنا، وطلبك للانضمام بيوصلها برضه.`
        :'صفك الدراسي مش محدد في حسابك لسه، فبنعرض كل المدرسين. حدّد صفك من لوحتك عشان تشوف مدرسين صفك بس.');
      return reply(request,env,{success:true,teachers,grade:studentGrade,grade_note:gradeNote});
    }
    if (path==='/api/student/platform/teacher-requests') {
      await env.DB.prepare("CREATE TABLE IF NOT EXISTS academy_teacher_profiles (id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',photo_url TEXT,contact_url TEXT,is_active INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
      await env.DB.prepare(`CREATE TABLE IF NOT EXISTS student_teacher_requests (id INTEGER PRIMARY KEY AUTOINCREMENT,student_id INTEGER NOT NULL,teacher_profile_id INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),requested_at TEXT NOT NULL DEFAULT (datetime('now')),reviewed_by INTEGER,reviewed_at TEXT,review_note TEXT,UNIQUE(student_id,teacher_profile_id))`).run();
      if(method==='GET'){
        const rows=await env.DB.prepare(`SELECT r.id,r.teacher_profile_id,r.status,r.requested_at,r.reviewed_at,r.review_note,t.display_name,t.photo_url,t.subject,t.grade FROM student_teacher_requests r JOIN academy_teacher_profiles t ON t.id=r.teacher_profile_id WHERE r.student_id=? ORDER BY r.id DESC`).bind(session.student_id).all();
        return reply(request,env,{success:true,requests:rows.results||[]});
      }
      if(method==='POST'){
        const b=await readBody(request),ids=Array.isArray(b?.teacher_ids)?[...new Set(b.teacher_ids.map(Number).filter(x=>Number.isInteger(x)&&x>0))].slice(0,100):[];
        if(!ids.length)return reply(request,env,{success:false,error:'اختر مدرسًا واحدًا على الأقل.'},400);
        if(!await consumeApiRateLimit(env,request,'student-teacher-join',session.student_id,10,3600))return reply(request,env,{success:false,error:'وصلت للحد المسموح من طلبات الانضمام اليوم. حاول لاحقًا.'},429);
        await env.DB.prepare(`CREATE TABLE IF NOT EXISTS student_teacher_requests (id INTEGER PRIMARY KEY AUTOINCREMENT,student_id INTEGER NOT NULL,teacher_profile_id INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),requested_at TEXT NOT NULL DEFAULT (datetime('now')),reviewed_by INTEGER,reviewed_at TEXT,review_note TEXT,UNIQUE(student_id,teacher_profile_id))`).run();
        const valid=await env.DB.prepare('SELECT id FROM academy_teacher_profiles WHERE is_active=1 AND id IN ('+ids.map(()=>'?').join(',')+')').bind(...ids).all();
        const validIds=(valid.results||[]).map(x=>Number(x.id));
        if(validIds.length!==ids.length)return reply(request,env,{success:false,error:'بعض المدرسين لم يعودوا متاحين. حدّث الصفحة.'},400);
        const pendingIds=[];
        for(const id of ids){
          const prior=await env.DB.prepare('SELECT id,status FROM student_teacher_requests WHERE student_id=? AND teacher_profile_id=?').bind(session.student_id,id).first();
          if(prior){
            if(prior.status==='pending'||prior.status==='approved')continue;
            await env.DB.prepare("UPDATE student_teacher_requests SET status='pending',requested_at=datetime('now'),reviewed_by=NULL,reviewed_at=NULL,review_note=NULL WHERE id=?").bind(prior.id).run();
            pendingIds.push(Number(prior.id));
          }else{
            const inserted=await env.DB.prepare("INSERT INTO student_teacher_requests(student_id,teacher_profile_id,status) VALUES(?,?,'pending')").bind(session.student_id,id).run();
            if(Number(inserted.meta?.last_row_id||0)) pendingIds.push(Number(inserted.meta.last_row_id));
          }
        }
        // The admin is the one who reviews join requests, so he hears about each
        // new one the moment the student sends it.
        if(pendingIds.length){
          try{
            const studentRow=await env.DB.prepare('SELECT name FROM students WHERE id=?').bind(session.student_id).first();
            const teacherRows=await env.DB.prepare('SELECT display_name FROM academy_teacher_profiles WHERE id IN ('+validIds.map(()=>'?').join(',')+')').bind(...validIds).all();
            const teacherNames=(teacherRows.results||[]).map(row=>`«${clean(row.display_name,80)}»`).join(' و ');
            await notifyAdmins(env,{
              title:'طلب انضمام جديد لمدرس',
              body:`أرسل «${clean(studentRow?.name,80)||'طالب'}» طلب انضمام إلى ${teacherNames||'مدرس'}. افتح «طلبات الانضمام» لاعتماده أو رفضه.`,
              type:'account',
              link:'teacher-join-requests',
              important:1,
              dedupe:`joinreq:${pendingIds.slice(0,5).join('-')}:pending`
            },'roles',ctx);
            // The teacher is the one who has to accept the student, so the same request reaches
            // that teacher's own bell: one row per request per teacher, never a copy for every
            // admin, and it names the student who asked.
            const teacherAccounts=await env.DB.prepare('SELECT id,teacher_admin_id FROM academy_teacher_profiles WHERE id IN ('+validIds.map(()=>'?').join(',')+') AND COALESCE(teacher_admin_id,0)>0').bind(...validIds).all();
            for(const profile of teacherAccounts.results||[]){
              await notifyUsers(env,[{type:'admin',id:Number(profile.teacher_admin_id)}],{
                title:'طلب انضمام جديد من طالب',
                body:`أرسل «${clean(studentRow?.name,80)||'طالب'}» طلب انضمام إليك. افتح «طلبات الانضمام» لمراجعته.`,
                type:'account',
                link:'teacher-join-requests',
                important:1,
                dedupe:`joinreq-teacher:${pendingIds.slice(0,5).join('-')}:${Number(profile.teacher_admin_id)}`
              },ctx);
            }
          }catch(error){ console.error('NOTIFY_JOIN_REQUEST_FAILED',error?.message||error); }
        }
        return reply(request,env,{success:true,message:'تم إرسال طلبات الانضمام للمدرسين المختارين، وهي الآن بانتظار مراجعة الإدارة.'},201);
      }
    }
  }
  // ---- web push public key (no auth: the browser needs it before subscribing) ----
  if (method==='GET' && path==='/api/push/public-key') {
    const publicKey=await pushPublicKey(env);
    if(!publicKey) return reply(request, env, {success:false,error:'الإشعارات غير مهيأة على السيرفر'}, 503);
    return reply(request, env, {success:true, public_key:publicKey});
  }
  // ---- Student exams/notifications/AI ----
  if (path.startsWith('/api/student/platform/')) {
    const session = await studentSession(request, env);
    if (!session) return reply(request, env, {success:false,error:'Unauthorized'}, 401);
    const studentPathParts=path.split('/');
    const isExamResumeRoute=studentPathParts.length===6&&studentPathParts[4]==='exam-attempts'&&/^\d+$/.test(studentPathParts[5]);
    const isExamStartRoute=studentPathParts.length===7&&studentPathParts[4]==='exams'&&studentPathParts[6]==='start'&&/^\d+$/.test(studentPathParts[5]);
    if (isExamResumeRoute||isExamStartRoute) await ensureColumn(env,'exam_attempts','question_order_json','TEXT');
    if (method==='GET' && path==='/api/student/platform/notifications/inbox') {
      const data=await notificationInbox(env,'student',session.student_id,50);
      return reply(request, env, {success:true, unread:data.unread, notifications:data.notifications});
    }
    // The 0800 page shipped a plain delete button; a cached copy of it must not hit a 404,
    // so the old path opens a request too.
    // ---- video sections for a student ----
    const studentVideoMaterial=path.match(/^\/api\/student\/platform\/video\/materials\/(\d+)$/);
    if (method==='GET' && studentVideoMaterial) {
      await ensureVideoSchema(env);
      const materialId=Number(studentVideoMaterial[1]);
      const access=await videoAccess(env,session.student_id,materialId);
      if(!access.material) return reply(request, env, {success:false,error:'الملف غير موجود.'},404);
      const sections=await videoSectionPayload(env,session.student_id,materialId);
      const general=await generalSettingsRow(env);
      return reply(request, env, {success:true,material:{id:Number(access.material.id),title:access.material.title,is_free:Number(access.material.is_free)||0,price:Number(access.material.price||0)},access:access.allowed,paid:!!access.paid,sections,extra_views_price:Math.max(0,Number(general?.extraViewsPrice)||0),extra_views_count:Math.max(1,Math.min(50,Number(general?.extraViewsCount)||VIDEO_DEFAULT_VIEWS))});
    }
    const studentVideoStart=path.match(/^\/api\/student\/platform\/video\/sections\/(\d+)\/start$/);
    if (method==='POST' && studentVideoStart) {
      await ensureVideoSchema(env);
      const sectionId=Number(studentVideoStart[1]);
      const section=await env.DB.prepare('SELECT id,material_id,title,file_key,duration_seconds FROM video_sections WHERE id=?').bind(sectionId).first();
      if(!section) return reply(request, env, {success:false,error:'الجزء غير موجود.'},404);
      const access=await videoAccess(env,session.student_id,section.material_id);
      if(!access.allowed) return reply(request, env, {success:false,error:'الملف ده محتاج شراء وموافقة من الإدارة الأول.'},403);
      if(!section.file_key) return reply(request, env, {success:false,error:'الجزء ده لسه مش مرفوع.'},409);
      const entitlement=await videoEntitlement(env,session.student_id,sectionId);
      const allowed=Number(entitlement?.views_allowed||VIDEO_DEFAULT_VIEWS);
      let used=Number(entitlement?.views_used||0);
      const grace=await videoGraceActive(env,session.student_id,sectionId);
      if(!grace){
        // The counter is spent before a single byte is handed over, and the update is the
        // gate: two devices asking at once cannot push views_used past views_allowed.
        const claim=await env.DB.prepare("UPDATE video_entitlements SET views_used=views_used+1,updated_at=datetime('now') WHERE student_id=? AND section_id=? AND views_used < views_allowed").bind(session.student_id,sectionId).run();
        if(!Number(claim.meta?.changes||0)){
          return reply(request, env, {success:false,error:'انتهت مرات المشاهدة المسموحة للجزء ده. اطلب فتح إضافي من الإدارة.',views_left:0,views_allowed:allowed,can_request:true},403);
        }
        used+=1;
        const ip=request.headers.get('cf-connecting-ip')||'';
        const ua=String(request.headers.get('user-agent')||'').slice(0,200);
        let ipHash='';
        try{ ipHash=await videoSignature(env,'ip',ip,0); }catch(error){ ipHash=''; }
        await env.DB.prepare('INSERT INTO video_view_events(student_id,section_id,ip_hash,user_agent) VALUES(?,?,?,?)').bind(session.student_id,sectionId,ipHash,ua).run();
      }
      const origin=new URL(request.url).origin;
      const url=await videoPlaybackUrl(env,origin,session.student_id,sectionId);
      return reply(request, env, {success:true,url,views_allowed:allowed,views_left:Math.max(0,allowed-used),grace});
    }
    const studentVideoUnlock=path.match(/^\/api\/student\/platform\/video\/sections\/(\d+)\/unlock-request$/);
    if (method==='POST' && studentVideoUnlock) {
      await ensureVideoSchema(env);
      const sectionId=Number(studentVideoUnlock[1]);
      const section=await env.DB.prepare('SELECT id,material_id,title FROM video_sections WHERE id=?').bind(sectionId).first();
      if(!section) return reply(request, env, {success:false,error:'الجزء غير موجود.'},404);
      const access=await videoAccess(env,session.student_id,section.material_id);
      if(!access.allowed) return reply(request, env, {success:false,error:'الملف ده محتاج شراء وموافقة الأول.'},403);
      const b=await readBody(request);
      const reason=clean(b?.reason,300);
      const general=await generalSettingsRow(env);
      const payment=parseServicePayment(b, general?.extraViewsPrice);
      if(payment.error) return reply(request, env, {success:false,error:payment.error},400);
      const requestedViews=Math.max(1,Math.min(50,Number(general?.extraViewsCount)||VIDEO_DEFAULT_VIEWS));
      const existing=await env.DB.prepare('SELECT id,status FROM video_unlock_requests WHERE student_id=? AND section_id=?').bind(session.student_id,sectionId).first();
      if(existing?.status==='pending'){
        await env.DB.prepare("UPDATE video_unlock_requests SET reason=?,requested_views=?,price=?,payment_method=?,payment_reference=?,payment_proof=COALESCE(?,payment_proof),payment_status=? WHERE id=?")
          .bind(reason,requestedViews,payment.price,payment.method,payment.reference,payment.proof,payment.status,existing.id).run();
        return reply(request, env, {success:true,status:'pending',already:true,price:payment.price,payment_status:payment.status,requested_views:requestedViews});
      }
      if(existing){
        await env.DB.prepare("UPDATE video_unlock_requests SET status='pending',created_at=datetime('now'),reviewed_at=NULL,reviewed_by=NULL,note=NULL,granted_views=NULL,reason=?,requested_views=?,price=?,payment_method=?,payment_reference=?,payment_proof=?,payment_status=? WHERE id=?")
          .bind(reason,requestedViews,payment.price,payment.method,payment.reference,payment.proof,payment.status,existing.id).run();
      }else{
        await env.DB.prepare("INSERT INTO video_unlock_requests(section_id,student_id,reason,requested_views,status,price,payment_method,payment_reference,payment_proof,payment_status) VALUES(?,?,?,?, 'pending',?,?,?,?,?)")
          .bind(sectionId,session.student_id,reason,requestedViews,payment.price,payment.method,payment.reference,payment.proof,payment.status).run();
      }
      try{
        const student=await env.DB.prepare('SELECT name FROM students WHERE id=?').bind(session.student_id).first();
        await notifyAdmins(env,{title:'طلب فتح مشاهدة إضافية',body:`«${clean(student?.name,80)||'طالب'}» طلب ${requestedViews} مشاهدات إضافية للجزء «${clean(section.title,80)}»${payment.price>0?` ودفع ${payment.price} جنيه (${payment.method==='wallet'?'محفظة':'كاش'}) مستني مراجعة الدفع`:''}${reason?` — السبب: ${reason}`:''}.`,type:'content',link:'materials',important:1},'content',null);
      }catch(error){ console.error('VIDEO_UNLOCK_NOTIFY_FAILED',error?.message||error); }
      return reply(request, env, {success:true,status:'pending',price:payment.price,payment_status:payment.status,requested_views:requestedViews});
    }
    if (method==='POST' && (path==='/api/student/platform/notifications/inbox/delete-request' || path==='/api/student/platform/notifications/inbox/delete')) {
      const b=await readBody(request); const asked=await requestInboxDelete(env,'student',session.student_id,b,ctx); return reply(request, env, asked, asked.success?200:400);
    }
    if (method==='POST' && path==='/api/student/platform/notifications/inbox/read-all') {
      await markNotificationsRead(env,'student',session.student_id,null);
      return reply(request, env, {success:true});
    }
    const studentInboxRead=path.match(/^\/api\/student\/platform\/notifications\/inbox\/(\d+)\/read$/);
    if (method==='POST' && studentInboxRead) {
      await markNotificationsRead(env,'student',session.student_id,Number(studentInboxRead[1]));
      return reply(request, env, {success:true});
    }
    if (method==='GET' && path==='/api/student/platform/push/status') {
      const state=await pushStatus(env,'student',session.student_id,request);
      return reply(request, env, {success:true, devices:state.devices, latest:state.latest, app_devices:state.app_devices, app_latest:state.app_latest, same_device:state.same_device});
    }
    if (method==='POST' && path==='/api/student/platform/push/subscribe') {
      const body=await request.json().catch(()=>({}));
      const saved=await savePushSubscription(env,'student',session.student_id,request,body);
      if(saved.error) return reply(request, env, {success:false,error:saved.error}, saved.status);
      return reply(request, env, {success:true, message:saved.message}, saved.status);
    }
    if (method==='POST' && path==='/api/student/platform/push/fcm') {
      const body=await request.json().catch(()=>({}));
      const saved=await saveFcmToken(env,'student',session.student_id,request,body);
      if(saved.error) return reply(request, env, {success:false,error:saved.error}, saved.status);
      return reply(request, env, {success:true, message:saved.message}, saved.status);
    }
    if (method==='POST' && path==='/api/student/platform/push/fcm/remove') {
      const body=await request.json().catch(()=>({}));
      const removed=await removeFcmToken(env,'student',session.student_id,body);
      return reply(request, env, {success:true, message:removed.message});
    }
    if (method==='POST' && path==='/api/student/platform/push/unsubscribe') {
      const body=await request.json().catch(()=>({}));
      const removed=await removePushSubscription(env,'student',session.student_id,body);
      return reply(request, env, {success:true, message:removed.message});
    }
    if (method==='GET' && path==='/api/student/platform/notifications') {
      // Only show broadcasts and notifications explicitly addressed to this student or their grade.
      // Previously, every student could see every notification marked "student".
      const rows = await env.DB.prepare(`
        SELECT n.*,
               CASE WHEN r.id IS NULL THEN 0 ELSE 1 END AS is_read
        FROM notifications n
        LEFT JOIN notification_reads r
          ON r.notification_id=n.id
         AND r.user_type='student'
         AND r.user_id=?
        WHERE (n.audience_type='all'
           OR (n.audience_type='student' AND n.audience_value=CAST(? AS TEXT))
           OR (n.audience_type='grade' AND EXISTS (
                SELECT 1 FROM students s
                WHERE s.id=? AND s.grade=n.audience_value
           )))
          AND (n.scheduled_at IS NULL OR datetime(n.scheduled_at)<=datetime('now'))
        ORDER BY n.id DESC
        LIMIT 100
      `).bind(session.student_id, session.student_id, session.student_id).all();
      return reply(request, env, {success:true, notifications: rows.results||[]});
    }
    if (method==='POST' && /^\/api\/student\/platform\/notifications\/\d+\/read$/.test(path)) {
      const nid = Number(path.split('/')[5]);
      await env.DB.prepare(`INSERT OR IGNORE INTO notification_reads(notification_id,user_type,user_id) VALUES(?, 'student', ?)`).bind(nid, session.student_id).run();
      return reply(request, env, {success:true});
    }
    if (method==='GET' && path==='/api/student/platform/exam-results') {
      // The student's own submitted attempts only. Respects each exam's show_results flag.
      const rows = await env.DB.prepare(`SELECT a.id,a.exam_id,e.title,e.show_results,a.status,a.score,a.max_score,a.started_at,a.submitted_at,a.graded_at FROM exam_attempts a JOIN exams e ON e.id=a.exam_id WHERE a.student_id=? AND a.status IN ('submitted','graded') ORDER BY a.id DESC LIMIT 50`).bind(session.student_id).all();
      const results = (rows.results||[]).map(r=>{
        const show = Number(r.show_results)!==0 && r.status==='graded';
        return {id:r.id,exam_id:r.exam_id,title:r.title,status:r.status,score:show?r.score:null,max_score:show?r.max_score:null,results_hidden:Number(r.show_results)===0,submitted_at:r.submitted_at,graded_at:r.graded_at};
      });
      return reply(request, env, {success:true, results});
    }
    if (method==='GET' && path==='/api/student/platform/exams') {
      await ensureExamOwnerColumn(env);
      const rows = await env.DB.prepare(`SELECT e.id,e.title,e.description,e.subject_id,e.grade,e.duration_minutes,e.attempts_allowed,e.starts_at,e.ends_at,e.show_results,tp.display_name AS teacher_name,(SELECT COUNT(*) FROM exam_attempts a WHERE a.exam_id=e.id AND a.student_id=?) as my_attempts,(SELECT a.id FROM exam_attempts a WHERE a.exam_id=e.id AND a.student_id=? AND a.status='in_progress' ORDER BY a.id DESC LIMIT 1) as active_attempt_id,(SELECT a.id FROM exam_attempts a WHERE a.exam_id=e.id AND a.student_id=? ORDER BY a.id DESC LIMIT 1) as last_attempt_id,(SELECT a.status FROM exam_attempts a WHERE a.exam_id=e.id AND a.student_id=? ORDER BY a.id DESC LIMIT 1) as last_attempt_status FROM exams e LEFT JOIN academy_teacher_profiles tp ON tp.id = COALESCE(e.owner_teacher_profile_id, (SELECT tp2.id FROM academy_teacher_profiles tp2 JOIN admin_users au ON au.id=tp2.teacher_admin_id WHERE au.username=e.created_by AND COALESCE(au.role,'super_admin')='teacher' LIMIT 1)) WHERE e.status='published' AND (COALESCE(TRIM(e.grade),'')='' OR e.grade=(SELECT s.grade FROM students s WHERE s.id=?)) AND (e.starts_at IS NULL OR datetime(e.starts_at)<=datetime('now')) AND (e.ends_at IS NULL OR datetime(e.ends_at)>=datetime('now'))
        AND EXISTS (
          -- Every exam belongs to exactly one teacher profile, whether a teacher wrote it or an
          -- admin picked the profile when publishing. A student sees it only with an approved
          -- link to that profile. There is no academy-wide path.
          SELECT 1 FROM student_teacher_requests tr
          WHERE tr.student_id=? AND tr.status='approved'
            AND tr.teacher_profile_id = COALESCE(
              e.owner_teacher_profile_id,
              (SELECT tp.id FROM academy_teacher_profiles tp
                 JOIN admin_users au ON au.id=tp.teacher_admin_id
                WHERE au.username=e.created_by AND COALESCE(au.role,'super_admin')='teacher' LIMIT 1)
            )
        )
        ORDER BY e.id DESC LIMIT 100`).bind(session.student_id, session.student_id, session.student_id, session.student_id, session.student_id, session.student_id).all();
      // An empty list has two very different causes, and the page must say which one it is.
      let teacherLinked=false;
      try{
        const link=await env.DB.prepare(`SELECT 1 FROM academy_teacher_profiles tp JOIN student_teacher_requests tr ON tr.teacher_profile_id=tp.id WHERE tr.student_id=? AND tr.status='approved' AND COALESCE(tp.is_active,1)=1 LIMIT 1`).bind(session.student_id).first();
        teacherLinked=!!link;
      }catch(error){ console.error('STUDENT_TEACHER_LINK_CHECK_FAILED',error?.message||error); }
      // The assistant writes an internal note into description; a student must never read
      // «مسودة أنشأها مساعد ZM Academy». And the card has to name the teacher it belongs to.
      const INTERNAL_DRAFT_NOTE='مسودة أنشأها مساعد';
      const retakeByExam=new Map();
      let retakeNote=null;
      try{
        await ensureExamRetakeRequests(env);
        const retakes=await env.DB.prepare(`SELECT exam_id,status,review_note,requested_at FROM exam_retake_requests WHERE student_id=? ORDER BY id DESC`).bind(session.student_id).all();
        for(const row of (retakes.results||[])){
          const key=Number(row.exam_id);
          if(retakeByExam.has(key)) continue;
          if(row.status==='used') continue;
          retakeByExam.set(key,{status:row.status,note:row.review_note||'',requested_at:row.requested_at});
        }
      }catch(error){ console.error('RETAKE_LIST_FAILED',error?.message||error); retakeNote='مقدرتش أقرأ طلبات الإعادة دلوقتي. جرّب تحديث الصفحة بعد شوية.'; }
      const exams=(rows.results||[]).map(exam=>{
        const description=String(exam.description||'');
        const handedIn = ['submitted','graded'].includes(String(exam.last_attempt_status||''));
        return {...exam, description: description.startsWith(INTERNAL_DRAFT_NOTE)?null:description, teacher_name: exam.teacher_name||'', locked: handedIn, retake_request: retakeByExam.get(Number(exam.id)) || null, can_request_retake: handedIn && !retakeByExam.get(Number(exam.id))};
      });
      return reply(request, env, {success:true, exams, retake_note:retakeNote, teacher_linked:teacherLinked, empty_note: exams.length?null:(teacherLinked
        ?'مفيش اختبارات منشورة من مدرسيك دلوقتي. أول ما المدرس ينشر اختبارًا هيظهر هنا.'
        :'مفيش اختبارات ظاهرة لأن حسابك مش مرتبط بمدرس معتمد لسه. ابعت طلب انضمام لمدرسك من صفحة المدرسين، وأول ما يوافق هتلاقي اختباراته هنا.')});
    }
            if (method==='PUT' && /^\/api\/student\/platform\/exam-attempts\/\d+\/answers$/.test(path)) {
      const attemptId=Number(path.split('/')[5]);
      const attempt=await env.DB.prepare(`SELECT a.id,a.exam_id,CASE WHEN e.duration_minutes>0 AND datetime(a.started_at,'+' || e.duration_minutes || ' minutes')<=datetime('now') THEN 1 ELSE 0 END AS is_expired FROM exam_attempts a JOIN exams e ON e.id=a.exam_id WHERE a.id=? AND a.student_id=? AND a.status='in_progress'`).bind(attemptId,session.student_id).first();
      if(!attempt) return reply(request,env,{success:false,error:'المحاولة غير متاحة'},404);
      if (!(await consumeApiRateLimit(env,request,'exam-autosave',attemptId,120,60))) return reply(request,env,{success:false,error:'طلبات حفظ كثيرة جدًا. انتظر دقيقة ثم حاول مرة أخرى.'},429);
      if(Number(attempt.is_expired)===1) {
        await env.DB.prepare(`UPDATE exam_attempts SET status='expired',submitted_at=datetime('now') WHERE id=? AND student_id=? AND status='in_progress'`).bind(attemptId,session.student_id).run();
        return reply(request,env,{success:false,error:'انتهى وقت الاختبار'},410);
      }
      const body=await readBody(request); const incoming=body?.answers;
      if(!incoming || typeof incoming!=='object' || Array.isArray(incoming)) return reply(request,env,{success:false,error:'الإجابات غير صالحة'},400);
      const questionRows=await env.DB.prepare(`SELECT id FROM exam_questions WHERE exam_id=?`).bind(attempt.exam_id).all();
      const allowed=new Set((questionRows.results||[]).map(q=>String(q.id)));
      const answers={};
      for(const [key,value] of Object.entries(incoming)) {
        if(!allowed.has(String(key))) continue;
        if(typeof value==='string') answers[key]=value.slice(0,5000);
        else if(typeof value==='boolean' || typeof value==='number') answers[key]=value;
        else if(value && typeof value==='object') answers[key]=value;
      }
      if(JSON.stringify(answers).length>30000) return reply(request,env,{success:false,error:'حجم الإجابات أكبر من المسموح'},413);
      await env.DB.prepare(`UPDATE exam_attempts SET answers_json=? WHERE id=? AND student_id=? AND status='in_progress'`).bind(JSON.stringify(answers),attemptId,session.student_id).run();
      return reply(request,env,{success:true,saved:true});
    }
// A retake is a controlled exception: the student asks, the exam's owning teacher or an admin
    // answers, and only an approved request opens exactly one more attempt.
    if (method==='POST' && /^\/api\/student\/platform\/exams\/\d+\/retake-request$/.test(path)) {
      const examId=Number(path.split('/')[5]);
      const b=await readBody(request);
      const reason=clean(b?.reason,500);
      await ensureExamRetakeRequests(env);
      const exam=await env.DB.prepare(`SELECT e.id,e.title,e.status,e.owner_teacher_profile_id,e.created_by FROM exams e WHERE e.id=?`).bind(examId).first();
      if(!exam||exam.status!=='published') return reply(request,env,{success:false,error:'الامتحان غير متاح.'},404);
      const handedIn=await env.DB.prepare(`SELECT id FROM exam_attempts WHERE exam_id=? AND student_id=? AND status IN ('submitted','graded') ORDER BY id DESC LIMIT 1`).bind(examId,session.student_id).first();
      if(!handedIn) return reply(request,env,{success:false,error:'ما ينفعش تطلب إعادة قبل ما تسلّم الامتحان.'},400);
      const pending=await env.DB.prepare(`SELECT id FROM exam_retake_requests WHERE exam_id=? AND student_id=? AND status='pending' LIMIT 1`).bind(examId,session.student_id).first();
      if(pending) return reply(request,env,{success:true,id:pending.id,status:'pending',message:'طلبك مستني موافقة.'});
      const grant=await env.DB.prepare(`SELECT id FROM exam_retake_requests WHERE exam_id=? AND student_id=? AND status='approved' AND used_attempt_id IS NULL LIMIT 1`).bind(examId,session.student_id).first();
      if(grant) return reply(request,env,{success:true,id:grant.id,status:'approved',message:'عندك موافقة على إعادة الامتحان بالفعل.'});
      if(!(await consumeApiRateLimit(env,request,'exam-retake-request',session.student_id,5,3600))) return reply(request,env,{success:false,error:'طلبات إعادة كثيرة في الساعة. جرّب بعد شوية.'},429);
      const created=await env.DB.prepare(`INSERT INTO exam_retake_requests(exam_id,student_id,reason,status) VALUES(?,?,?,'pending')`).bind(examId,session.student_id,reason||null).run();
      const requestId=Number(created.meta?.last_row_id||0);
      try{
        const studentRow=await env.DB.prepare('SELECT name FROM students WHERE id=?').bind(session.student_id).first();
        const ownerProfile=Number(exam.owner_teacher_profile_id||0);
        const teacherRow=ownerProfile?await env.DB.prepare('SELECT teacher_admin_id FROM academy_teacher_profiles WHERE id=?').bind(ownerProfile).first():null;
        const payload={title:'طلب إعادة امتحان',body:'«'+(clean(studentRow?.name,80)||'طالب')+'» طلب إعادة امتحان «'+clean(exam.title,120)+'»'+(reason?' — السبب: '+reason:'')+'.',type:'exam',link:'exam-retake-requests',important:1,dedupe:'retake:'+requestId};
        const teacherAdminId=Number(teacherRow?.teacher_admin_id||0);
        if(teacherAdminId) await notifyUsers(env,[{type:'admin',id:teacherAdminId}],payload,ctx);
        await notifyAdmins(env,payload,'exams',ctx,session.student_id);
      }catch(error){ console.error('RETAKE_NOTIFY_FAILED',error?.message||error); }
      await logAudit(env,{actor_type:'student',actor_id:session.student_id,actor_label:'student',action:'exam.retake.request',entity_type:'exam',entity_id:examId,details_json:{request_id:requestId,reason:reason||null},ip:request.headers.get('CF-Connecting-IP')||'',user_agent:clean(request.headers.get('User-Agent')||'',200)});
      return reply(request,env,{success:true,id:requestId,status:'pending',message:'طلبك مستني موافقة.'},201);
    }
    if (method==='GET' && /^\/api\/student\/platform\/exam-attempts\/\d+$/.test(path)) {
      const attemptId=Number(path.split('/').pop());
      const attempt=await env.DB.prepare(`SELECT a.id AS attempt_id,a.exam_id,a.started_at,a.status,a.answers_json,a.question_order_json,e.title,e.description,e.duration_minutes,e.attempts_allowed,e.shuffle_questions,e.show_results,CASE WHEN e.duration_minutes>0 AND datetime(a.started_at,'+' || e.duration_minutes || ' minutes')<=datetime('now') THEN 1 ELSE 0 END AS is_expired FROM exam_attempts a JOIN exams e ON e.id=a.exam_id WHERE a.id=? AND a.student_id=? AND a.status='in_progress'`).bind(attemptId,session.student_id).first();
      if(!attempt) return reply(request,env,{success:false,error:'المحاولة المفتوحة غير موجودة'},404);
      if(Number(attempt.is_expired)===1) {
        await env.DB.prepare(`UPDATE exam_attempts SET status='expired',submitted_at=datetime('now') WHERE id=? AND student_id=? AND status='in_progress'`).bind(attemptId,session.student_id).run();
        return reply(request,env,{success:false,error:'انتهى وقت الاختبار. لا يمكن استكمال هذه المحاولة.'},410);
      }
      const qs=await env.DB.prepare(`SELECT id,type,question_text,options_json,points,order_index FROM exam_questions WHERE exam_id=? ORDER BY order_index ASC,id ASC`).bind(attempt.exam_id).all();
      const questionRows=qs.results||[]; const byId=new Map(questionRows.map(q=>[Number(q.id),q]));
      const savedOrder=safeJsonParse(attempt.question_order_json,[]);
      const orderedQuestions=Array.isArray(savedOrder)&&savedOrder.length?[...savedOrder.map(id=>byId.get(Number(id))).filter(Boolean),...questionRows.filter(q=>!savedOrder.includes(q.id))]:questionRows;
      return reply(request,env,{success:true,attempt_id:attempt.attempt_id,exam:attempt,answers:safeJsonParse(attempt.answers_json,{}),questions:orderedQuestions.map(q=>({...q,options:safeJsonParse(q.options_json,[])}))});
    }
if (method==='POST' && /^\/api\/student\/platform\/exams\/\d+\/start$/.test(path)) {
      const examId = Number(path.split('/')[5]);
      // The list and the start route must agree on who may see an exam: a student opens only an exam
      // of a teacher they are approved with, never one they merely know the id of.
      const exam = await env.DB.prepare(`SELECT * FROM exams e WHERE e.id=? AND e.status='published' AND (COALESCE(TRIM(e.grade),'')='' OR e.grade=(SELECT s.grade FROM students s WHERE s.id=?)) AND (e.starts_at IS NULL OR datetime(e.starts_at)<=datetime('now')) AND (e.ends_at IS NULL OR datetime(e.ends_at)>=datetime('now'))
        AND EXISTS (SELECT 1 FROM student_teacher_requests tr WHERE tr.student_id=? AND tr.status='approved' AND tr.teacher_profile_id = COALESCE(e.owner_teacher_profile_id, (SELECT tp.id FROM academy_teacher_profiles tp JOIN admin_users au ON au.id=tp.teacher_admin_id WHERE au.username=e.created_by AND COALESCE(au.role,'super_admin')='teacher' LIMIT 1)))`).bind(examId, session.student_id, session.student_id).first();
      if (!exam) return reply(request, env, {success:false,error:'الاختبار غير متاح لهذا الطالب أو خارج موعده'},404);
      // Close expired attempts before checking whether the student already has an open attempt.
      await env.DB.prepare(`UPDATE exam_attempts SET status='expired', submitted_at=datetime('now') WHERE exam_id=? AND student_id=? AND status='in_progress' AND EXISTS (SELECT 1 FROM exams e WHERE e.id=exam_attempts.exam_id AND e.duration_minutes>0 AND datetime(exam_attempts.started_at, '+' || e.duration_minutes || ' minutes')<=datetime('now'))`).bind(examId, session.student_id).run();
      // Ziad's rule: once a student has handed the paper in, they never sit that exam again, whatever
      // the attempt limit says and whichever route asks. Enforced here, not only in the screen.
      const retakeSchemaReady = (await ensureOrDegrade(env,'exam_retake_requests',()=>ensureExamRetakeRequests(env))).ok;
      const retakeGrant = retakeSchemaReady ? await env.DB.prepare(`SELECT id FROM exam_retake_requests WHERE exam_id=? AND student_id=? AND status='approved' AND used_attempt_id IS NULL ORDER BY id DESC LIMIT 1`).bind(examId, session.student_id).first() : null;
      const handedIn = await env.DB.prepare(`SELECT id FROM exam_attempts WHERE exam_id=? AND student_id=? AND status IN ('submitted','graded') ORDER BY id DESC LIMIT 1`).bind(examId, session.student_id).first();
      if (handedIn && !retakeGrant) return reply(request, env, {success:false,error:'ما ينفعش تعيد الامتحان بعد ما سلّمته. لو محتاج تعيده ابعت طلب إعادة من صفحة الاختبار.'},409);
      const activeAttempt = await env.DB.prepare(`SELECT id FROM exam_attempts WHERE exam_id=? AND student_id=? AND status='in_progress' ORDER BY id DESC LIMIT 1`).bind(examId, session.student_id).first();
      if (activeAttempt) return reply(request, env, {success:false,error:'لديك محاولة مفتوحة بالفعل. أكملها قبل بدء محاولة أخرى.'},409);
      const attempts = await env.DB.prepare(`SELECT COUNT(*) c FROM exam_attempts WHERE exam_id=? AND student_id=?`).bind(examId, session.student_id).first();
      if (!retakeGrant && (attempts?.c||0) >= Number(exam.attempts_allowed||1)) return reply(request, env, {success:false,error:'لا توجد محاولات متبقية'},400);
      const qs = await env.DB.prepare(`SELECT id,type,question_text,options_json,points,order_index FROM exam_questions WHERE exam_id=? ORDER BY order_index ASC, id ASC`).bind(examId).all();
      const questions = [...(qs.results||[])];
      if (!questions.length) return reply(request, env, {success:false,error:'الاختبار لا يحتوي على أسئلة بعد'},400);
      const maxScore = questions.reduce((sum,q)=>sum+Number(q.points||1),0);
      // Shuffle only the presentation order for this attempt; question IDs remain stable for answer grading.
      if (Number(exam.shuffle_questions) === 1) {
        for (let i=questions.length-1;i>0;i--) {
          const j=Math.floor(Math.random()*(i+1));
          [questions[i],questions[j]]=[questions[j],questions[i]];
        }
      }
      const res = await env.DB.prepare(`INSERT INTO exam_attempts(exam_id,student_id,status,answers_json,max_score,question_order_json) VALUES(?, ?, 'in_progress','{}',?,?)`).bind(examId, session.student_id, maxScore, JSON.stringify(questions.map(q=>q.id))).run();
      if (retakeGrant) {
        // One approval buys exactly one attempt: the claim is what makes that true under two tabs.
        const claimed=await env.DB.prepare(`UPDATE exam_retake_requests SET status='used',used_attempt_id=?,used_at=datetime('now') WHERE id=? AND used_attempt_id IS NULL`).bind(res.meta?.last_row_id,retakeGrant.id).run();
        if(!(claimed.meta?.changes||0)){
          await env.DB.prepare('DELETE FROM exam_attempts WHERE id=? AND student_id=?').bind(res.meta?.last_row_id,session.student_id).run();
          return reply(request,env,{success:false,error:'الموافقة على الإعادة استُخدمت بالفعل.'},409);
        }
      }
      const started=await env.DB.prepare(`SELECT started_at FROM exam_attempts WHERE id=? AND student_id=?`).bind(res.meta?.last_row_id,session.student_id).first();
      return reply(request, env, {success:true, attempt_id: res.meta?.last_row_id, started_at:started?.started_at||null, exam, questions:questions.map(q=>({...q, options:safeJsonParse(q.options_json,[])}))});
    }
    if (method==='POST' && /^\/api\/student\/platform\/exam-attempts\/\d+\/submit$/.test(path)) {
      const attemptId = Number(path.split('/')[5]);
      const attempt = await env.DB.prepare(`SELECT a.*, e.show_results, e.duration_minutes, CASE WHEN e.duration_minutes>0 AND datetime(a.started_at, '+' || e.duration_minutes || ' minutes')<=datetime('now') THEN 1 ELSE 0 END AS is_expired FROM exam_attempts a JOIN exams e ON e.id=a.exam_id WHERE a.id=? AND a.student_id=?`).bind(attemptId, session.student_id).first();
      if (!attempt || attempt.status!=='in_progress') return reply(request, env, {success:false,error:'ما ينفعش تسلّم الامتحان تاني، المحاولة دي اتسلّمت بالفعل.'},400);
      // Two tabs, or a refresh after the first submit, must not produce a second submission.
      const alreadyHandedIn = await env.DB.prepare(`SELECT id FROM exam_attempts WHERE exam_id=? AND student_id=? AND status IN ('submitted','graded') AND id<>? LIMIT 1`).bind(attempt.exam_id, session.student_id, attemptId).first();
      if (alreadyHandedIn) return reply(request, env, {success:false,error:'ما ينفعش تسلّم الامتحان تاني بعد ما سلّمته.'},409);
      if (Number(attempt.is_expired)===1) {
        await env.DB.prepare(`UPDATE exam_attempts SET status='expired', submitted_at=datetime('now') WHERE id=? AND student_id=? AND status='in_progress'`).bind(attemptId, session.student_id).run();
        return reply(request, env, {success:false,error:'انتهى الوقت المحدد للاختبار. تم إغلاق المحاولة.'}, 400);
      }
      if (!(await consumeApiRateLimit(env,request,'exam-submit',attemptId,5,60))) {
        return reply(request,env,{success:false,error:'محاولات تسليم كثيرة جدًا. انتظر دقيقة ثم حاول مرة أخرى.'},429);
      }
      const b = await readBody(request);
      const incoming = b?.answers;
      if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
        return reply(request,env,{success:false,error:'الإجابات غير صالحة.'},400);
      }
      const qs = await env.DB.prepare(`SELECT * FROM exam_questions WHERE exam_id=?`).bind(attempt.exam_id).all();
      const allowed = new Set((qs.results||[]).map(q=>String(q.id)));
      const answers = {};
      for (const [key,value] of Object.entries(incoming)) {
        if (!allowed.has(String(key))) continue;
        if (typeof value === 'string') answers[key] = value.slice(0,5000);
        else if (typeof value === 'boolean' || typeof value === 'number') answers[key] = value;
        else if (value && typeof value === 'object') answers[key] = value;
      }
      if (JSON.stringify(answers).length > 30000) {
        return reply(request,env,{success:false,error:'حجم الإجابات أكبر من المسموح.'},413);
      }
      let score=0, max=0, needsManual=false;
      for (const q of (qs.results||[])) {
        max += Number(q.points||1);
        const ans = answers[q.id];
        if (q.type==='essay') { needsManual=true; continue; }
        const correct = safeJsonParse(q.correct_answer_json, null);
        if (JSON.stringify(ans) === JSON.stringify(correct)) score += Number(q.points||1);
      }
      const status = needsManual ? 'submitted' : 'graded';
      const saved = await env.DB.prepare(`UPDATE exam_attempts SET submitted_at=datetime('now'), answers_json=?, score=?, max_score=?, status=?, graded_at=CASE WHEN ?='graded' THEN datetime('now') ELSE NULL END WHERE id=? AND student_id=? AND status='in_progress'`)
        .bind(JSON.stringify(answers), score, max, status, status, attemptId, session.student_id).run();
      if (!(saved.meta?.changes||0)) return reply(request,env,{success:false,error:'تم تسليم المحاولة بالفعل أو لم تعد متاحة.'},409);
      const showResults = Number(attempt.show_results) !== 0;
      return reply(request, env, {success:true, score:showResults&&!needsManual?score:null, max_score:showResults?max:null, status, results_hidden:!showResults, results_pending_manual:needsManual});
    }
    if (method==='GET' && /^\/api\/student\/platform\/exam-attempts\/\d+\/result$/.test(path)) {
      const attemptId=Number(path.split('/')[5]);
      const attempt=await env.DB.prepare(`SELECT a.id,a.exam_id,a.status,a.score,a.max_score,a.feedback_json,e.show_results FROM exam_attempts a JOIN exams e ON e.id=a.exam_id WHERE a.id=? AND a.student_id=?`).bind(attemptId,session.student_id).first();
      if(!attempt) return reply(request, env,{success:false,error:'المحاولة غير موجودة'},404);
      const showResults=Number(attempt.show_results)!==0;
      let feedback=[];
      if(showResults&&attempt.status==='graded') {
        const questions=await env.DB.prepare(`SELECT id,question_text,points FROM exam_questions WHERE exam_id=? AND type='essay' ORDER BY order_index ASC,id ASC`).bind(attempt.exam_id).all();
        const saved=safeJsonParse(attempt.feedback_json,{});
        // Older attempts stored a bare comment per essay; newer ones store the mark with it. Both read.
        feedback=(questions.results||[]).map(q=>{
          const entry=saved[q.id];
          const comment=typeof entry==='string'?entry:clean((entry&&entry.comment)||'',1000);
          const mark=entry&&typeof entry==='object'&&entry.score!=null?Number(entry.score):null;
          return {question_id:q.id,question_text:q.question_text,max_points:Number(q.points||1),score:mark,comment};
        });
      }
      // A submitted attempt already has the objective marks. Hiding them behind "pending manual
      // marking" told the student nothing; the partial score is shown and named as partial.
      const partial=attempt.status==='submitted';
      return reply(request,env,{success:true,status:attempt.status,score:showResults?attempt.score:null,max_score:showResults?attempt.max_score:null,partial:showResults&&partial,feedback,results_hidden:!showResults,results_pending_manual:partial});
    }
    if (method==='POST' && path==='/api/student/platform/ai') {
      const b = await readBody(request); const prompt = clean(b?.prompt,4000);
      if(!prompt) return reply(request, env,{success:false,error:'prompt required'},400);
      if (!(await consumeApiRateLimit(env,request,'student_ai',session.student_id,10,60))) return reply(request, env,{success:false,error:'تم تجاوز الحد المؤقت لطلبات المساعد. حاول بعد دقيقة.',code:'RATE_LIMITED'},429);
      const aiDailyLimit = Math.max(1, Math.min(500, Number(env.STUDENT_AI_DAILY_LIMIT || 60)));
      if (!(await consumeApiRateLimit(env,request,'student_ai_daily',session.student_id,aiDailyLimit,86400))) return reply(request, env,{success:false,error:'وصلت إلى الحد اليومي لرسائل المساعد. جرّب تاني بعد 24 ساعة.',code:'AI_DAILY_LIMIT'},429);
      const requested = aiProvider(env, b?.provider);
      if (!requested.key) return reply(request, env, {success:false,error:'المساعد غير متاح حاليًا. جرّب بعد قليل.', code:'AI_NOT_CONFIGURED'}, 503);
      // المزود البديل بيتحدد هنا: لو المطلوب نفيديا والبديل جيميني مسجّل، والعكس.
      const alternate = aiProvider(env, requested.name === 'nvidia' ? 'gemini' : 'nvidia');
      const chain = alternate.key && alternate.name !== requested.name ? [requested, alternate] : [requested];
      // محادثة محفوظة: نفس المحادثة تكمل، ولو مفيش بتبدأ واحدة جديدة. لو جدول المحادثات
      // لسه مش موجود، المساعد بيشتغل زي الأول من غير حفظ.
      const historyReady = await aiHistoryReady(env);
      let conversationId = Number(b?.conversation_id) || 0;
      let history = [];
      if (historyReady) {
        if (conversationId) {
          const own = await env.DB.prepare('SELECT id FROM ai_conversations WHERE id = ? AND student_id = ?').bind(conversationId, session.student_id).first();
          if (!own) return reply(request, env, {success:false,error:'المحادثة غير موجودة.',code:'AI_CONVERSATION_NOT_FOUND'}, 404);
        } else {
          const created = await env.DB.prepare(`INSERT INTO ai_conversations(student_id, title, message_count, created_at, updated_at, last_message_at) VALUES(?,?,0,datetime('now'),datetime('now'),datetime('now'))`).bind(session.student_id, aiConversationTitle(prompt)).run();
          conversationId = Number(created?.meta?.last_row_id) || 0;
          await aiTrimConversations(env, session.student_id);
        }
        const rows = await env.DB.prepare('SELECT role, content FROM ai_conversation_messages WHERE conversation_id = ? AND student_id = ? ORDER BY id DESC LIMIT 12').bind(conversationId, session.student_id).all();
        history = (rows.results || []).reverse()
          .map(r => ({ role: r.role === 'assistant' ? 'assistant' : 'user', content: String(r.content || '').slice(0, 4000) }))
          .filter(m => m.content);
        await env.DB.prepare(`INSERT INTO ai_conversation_messages(conversation_id, student_id, role, content, created_at) VALUES(?,?, 'user', ?, datetime('now'))`).bind(conversationId, session.student_id, prompt).run();
        await aiTouchConversation(env, conversationId, session.student_id, 1);
      }
      const conversationHeaders = conversationId ? { 'x-ai-conversation': String(conversationId) } : {};
      // b.stream=true: النص يوصل حرف بحرف بدل ما الطالب يستنى الرد كله.
      const stream = b?.stream === true;
      // لو المزود المختار مسجّل بس المزود نفسه رفض الطلب، بنجرب المزود التاني المسجّل قبل ما نرجّع خطأ للطالب.
      // الرد بيقول دايماً مين اللي رد فعلاً، والفشل بيتسجل في detail عشان يبان من عندنا.
      let failed = null;
      for (const provider of chain) {
        const model = provider.model;
        try {
          // نماذج نفيديا بتفكر قبل ما ترد، فالسقف بيتوسع لها عشان يفضل مكان للرد نفسه.
          const maxTokens = provider.name === 'nvidia' ? Math.max(2500, aiMaxTokens(env,500)) : aiMaxTokens(env,500);
          const payload = {model,max_tokens:maxTokens,messages:[{role:'system',content:'أنت مساعد تعليمي لطلاب ZM Academy. اشرح بوضوح وبساطة، ولا تكشف بيانات طلاب آخرين أو أدوات الإدارة.'+await studentScopePrompt(env, session.student_id)},...history,{role:'user',content:prompt}],temperature:0.5};
          if (stream) payload.stream = true;
          // مهلة على استلام الهيدرز بس: مزود بيعلّق من غير ما يرد بيحوّل الطالب للمزود التاني بدل ما يستنى دقيقة كاملة.
          const upstreamCtl = typeof AbortController === 'function' ? new AbortController() : null;
          const upstreamTimer = upstreamCtl ? setTimeout(()=>{ try { upstreamCtl.abort(); } catch {} }, 25000) : null;
          let resp;
          try {
            resp = await fetch(provider.endpoint,{method:'POST',headers:{'Content-Type':'application/json','Authorization':`Bearer ${provider.key}`},body:JSON.stringify(payload),...(upstreamCtl?{signal:upstreamCtl.signal}:{})});
          } finally { if (upstreamTimer) clearTimeout(upstreamTimer); }
          const logRow = (status) => env.DB.prepare(`INSERT INTO ai_logs(actor_type,actor_id,tool,prompt_preview,response_status) VALUES('student',?, 'student_assistant', ?, ?)`).bind(session.student_id,prompt.slice(0,200),status).run();
          if (!resp.ok) {
            const data = await resp.json().catch(()=>null);
            logAiUpstreamError('student_assistant', resp, data);
            await logRow('error');
            failed = failed || { provider: provider.name, ...aiErrorDetail(resp,data,provider.key) };
            continue;
          }
          if (stream && resp.body) {
            await logRow('ok');
            const body = historyReady && conversationId
              ? aiPersistStream(env, ctx, resp.body, conversationId, session.student_id, provider.name, model)
              : resp.body;
            const headers = { ...conversationHeaders, 'x-ai-provider': provider.name };
            if (failed) headers['x-ai-fallback-from'] = failed.provider;
            if (failed) headers['x-ai-fallback-detail'] = encodeURIComponent(JSON.stringify(failed));
            return streamReply(request, env, body, model, headers);
          }
          const data = await resp.json().catch(()=>null);
          const text = data?.choices?.[0]?.message?.content || '';
          await logRow(text?'ok':'error');
          if (!text) {
            failed = failed || { provider: provider.name, ...aiErrorDetail(resp,data,provider.key) };
            continue;
          }
          if (historyReady && conversationId) await aiAppendAssistant(env, conversationId, session.student_id, String(text).slice(0, 8000), provider.name, model);
          const out = {success:true, text, model, provider:provider.name, conversation_id: conversationId || null};
          if (failed) out.fallback_from = failed;
          return reply(request, env, out, 200);
        } catch(e) {
          try { console.error('ai_upstream_exception', 'student_assistant', String(e?.message||e).slice(0,300)); } catch {}
          failed = failed || { provider: provider.name, ...aiErrorDetail(null,null,provider.key,String(e?.message||e)) };
        }
      }
      return reply(request, env, {success:false,error:'تعذر إكمال الطلب من المساعد الآن. جرّب تاني بعد شوية.',code:'AI_UPSTREAM_ERROR',detail:failed}, 502);
    }
    // قائمة محادثات الطالب المحفوظة.
    if (method === 'GET' && path === '/api/student/platform/ai/conversations') {
      if (!(await aiHistoryReady(env))) return reply(request, env, {success:true, ready:false, conversations:[]}, 200);
      const rows = await env.DB.prepare('SELECT id, title, message_count, updated_at, created_at FROM ai_conversations WHERE student_id = ? ORDER BY updated_at DESC, id DESC LIMIT 50').bind(session.student_id).all();
      return reply(request, env, {success:true, ready:true, conversations: rows.results || []}, 200);
    }
    // فتح محادثة قديمة: الرسايل بترجع بالترتيب، وملكية الطالب بتتشيك قبل أي حاجة.
    const aiConversationMatch = path.match(/^\/api\/student\/platform\/ai\/conversations\/(\d+)$/);
    if (method === 'GET' && aiConversationMatch) {
      if (!(await aiHistoryReady(env))) return reply(request, env, {success:false, error:'المحادثات المحفوظة غير مفعّلة بعد.', code:'AI_HISTORY_NOT_READY'}, 503);
      const id = Number(aiConversationMatch[1]);
      const conversation = await env.DB.prepare('SELECT id, title, message_count, created_at, updated_at FROM ai_conversations WHERE id = ? AND student_id = ?').bind(id, session.student_id).first();
      if (!conversation) return reply(request, env, {success:false, error:'المحادثة غير موجودة.', code:'AI_CONVERSATION_NOT_FOUND'}, 404);
      const rows = await env.DB.prepare('SELECT id, role, content, provider, model, created_at FROM ai_conversation_messages WHERE conversation_id = ? AND student_id = ? ORDER BY id ASC LIMIT 500').bind(id, session.student_id).all();
      return reply(request, env, {success:true, conversation, messages: rows.results || []}, 200);
    }
    // حذف محادثة: الرسايل والمحادثة، ومحصورة على الطالب صاحبها.
    const aiConversationDeleteMatch = path.match(/^\/api\/student\/platform\/ai\/conversations\/(\d+)\/delete$/);
    if (method === 'POST' && aiConversationDeleteMatch) {
      if (!(await aiHistoryReady(env))) return reply(request, env, {success:false, error:'المحادثات المحفوظة غير مفعّلة بعد.', code:'AI_HISTORY_NOT_READY'}, 503);
      const id = Number(aiConversationDeleteMatch[1]);
      const own = await env.DB.prepare('SELECT id FROM ai_conversations WHERE id = ? AND student_id = ?').bind(id, session.student_id).first();
      if (!own) return reply(request, env, {success:false, error:'المحادثة غير موجودة.', code:'AI_CONVERSATION_NOT_FOUND'}, 404);
      await env.DB.prepare('DELETE FROM ai_conversation_messages WHERE conversation_id = ? AND student_id = ?').bind(id, session.student_id).run();
      await env.DB.prepare('DELETE FROM ai_conversations WHERE id = ? AND student_id = ?').bind(id, session.student_id).run();
      return reply(request, env, {success:true, deleted:id}, 200);
    }
    return reply(request, env, {success:false,error:'Not found'},404);
  }

  return reply(
    request,
    env,
    {
      success: false,
      error: "Not found.",
    },
    404
  );
}



// مزودين المساعد: جيميني الافتراضي، ونفيديا بديل بنفس شكل OpenAI عشان نقارن على نفس السؤال.
// لو المزود المطلوب مفيهوش مفتاح بنرجع للتاني المسجّل، والرد بيقول أي مزود اتستخدم.

// A plain, stateless assistant for parents and teachers. The student assistant keeps saved
// conversations; these two keep the thread in the browser and send the last few turns.
async function roleAssistantReply(request, env, scope, identity, who, systemPrompt){
  const b=await readBody(request);
  const prompt=clean(b?.prompt,4000);
  if(!prompt) return reply(request, env, {success:false,error:'اكتب سؤالك الأول.'},400);
  if(!(await consumeApiRateLimit(env,request,scope,identity,10,60))) return reply(request, env, {success:false,error:'تم تجاوز الحد المؤقت لطلبات المساعد. حاول بعد دقيقة.'},429);
  if(!(await consumeApiRateLimit(env,request,scope+'_daily',identity,60,86400))) return reply(request, env, {success:false,error:'وصلت إلى الحد اليومي لرسائل المساعد. جرّب بكرة.'},429);
  const requested=aiProvider(env,b?.provider);
  if(!requested.key) return reply(request, env, {success:false,error:'المساعد غير متاح حاليًا. جرّب بعد قليل.'},503);
  const alternate=aiProvider(env,requested.name==='nvidia'?'gemini':'nvidia');
  const chain=alternate.key&&alternate.name!==requested.name?[requested,alternate]:[requested];
  const history=(Array.isArray(b?.history)?b.history:[]).slice(-10)
    .map((m)=>({role:m?.role==='assistant'?'assistant':'user',content:clean(m?.content,3000)})).filter((m)=>m.content);
  for(const provider of chain){
    try{
      // A 500-token cap cut a teacher's long answer mid-sentence with no notice: the assistant now
      // has room for a real answer, and the reply says when it still ran out.
      const maxTokens=provider.name==='nvidia'?Math.max(2500,aiMaxTokens(env,1500)):aiMaxTokens(env,1500);
      const ctl=typeof AbortController==='function'?new AbortController():null;
      const timer=ctl?setTimeout(()=>{ try{ ctl.abort(); }catch(e){} },30000):null;
      let resp;
      try{
        resp=await fetch(provider.endpoint,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${provider.key}`},body:JSON.stringify({model:provider.model,max_tokens:maxTokens,messages:[{role:'system',content:systemPrompt},...history,{role:'user',content:prompt}]}),...(ctl?{signal:ctl.signal}:{})});
      }finally{ if(timer) clearTimeout(timer); }
      const data=resp.ok?await resp.json().catch(()=>null):null;
      const text=data?.choices?.[0]?.message?.content||'';
      try{ await env.DB.prepare(`INSERT INTO ai_logs(actor_type,actor_id,tool,prompt_preview,response_status) VALUES(?,?,?,?,?)`).bind(who,identity,who+'_assistant',prompt.slice(0,200),text?'ok':'error').run(); }catch(e){}
      if(text) return reply(request, env, {success:true,text:String(text).slice(0,8000),truncated:String(data?.choices?.[0]?.finish_reason||'')==='length'});
    }catch(error){ console.error('ROLE_AI_FAILED',who,String(error?.message||error).slice(0,200)); }
  }
  return reply(request, env, {success:false,error:'تعذر إكمال الطلب من المساعد الآن. جرّب تاني بعد شوية.'},502);
}
const PARENT_AI_PROMPT='أنت مساعد لأولياء أمور ZM Academy. ساعد ولي الأمر في فهم متابعة ابنه، وطريقة المذاكرة، وإزاي يستفيد من المنصة. اشرح بوضوح وبساطة بالعربي. لا تكشف بيانات أي طالب آخر، ولا تعطي إجابات اختبارات، وللأمور الخاصة بالحساب أو الدفع وجّهه للإدارة.';
// The teacher's assistant answers inside the teacher's own assignments: the grades and
// subjects on that account, read from the teacher's own record on every request, so it can
// never speak for another teacher's subjects and never reaches anything admin-only.
async function teacherAssignmentPrompt(env, teacherId){
  let rows=[];
  try{
    const result=await env.DB.prepare('SELECT grade, subject FROM teacher_assignments WHERE teacher_admin_id=? ORDER BY grade, subject').bind(teacherId).all();
    rows=(result.results||[]).filter(x=>String(x?.grade||'').trim()||String(x?.subject||'').trim());
  }catch(error){ rows=[]; }
  const list=rows.map(x=>[String(x.grade||'').trim(),String(x.subject||'').trim()].filter(Boolean).join(' — ')).filter(Boolean);
  if(!list.length) return '\n\nمفيش صفوف أو مواد مسندة لحسابك دلوقتي. لو سُئلت عن مادة أو صف معين، قول إن مفيش إسنادات على حسابك وأن الإدارة هي اللي بتربط المواد بالمدرسين.';
  return '\n\nالصفوف والمواد المسندة لحسابك فقط: '+list.join(' · ')+'. جاوب في نطاق دول بس. لو سُئلت عن صف أو مادة مش من دول، قول بوضوح إنها مش ضمن إسناداتك، واذكر إسناداتك، وما تحضّرش لها وما تكتبش أسئلة فيها. ما تكشفش بيانات أي طالب أو مدرس تاني، وما تتكلمش في أي أداة إدارة.';
}
// The student's assistant answers inside the grade on the student's own record and the subjects of
// the teachers that student is actually linked to. Read from the database on every request, so the
// page cannot widen it, and the refusal names the student's own grade and subjects.
async function studentScopePrompt(env, studentId){
  let grade='', subjects=[];
  try{
    const row=await env.DB.prepare('SELECT grade FROM students WHERE id=?').bind(studentId).first();
    grade=String(row?.grade||'').trim();
  }catch(error){ grade=''; }
  try{
    // Only the student's OWN grade counts: a teacher who also teaches
    // another grade (philosophy in 1st secondary, psychology/sociology
    // in 2nd) must never pull that other grade's subject into this
    // student's scope. Filter by the profile grade matching the
    // student's grade, normalised so spelling variants still match.
    const rows=await env.DB.prepare(`SELECT DISTINCT tp.subject AS subject, tp.grade AS grade FROM student_teacher_requests r JOIN academy_teacher_profiles tp ON tp.id=r.teacher_profile_id WHERE r.student_id=? AND r.status='approved'`).bind(studentId).all();
    // Two teacher profiles can spell the same subject differently; the student sees one entry.
    const seenSubjects=new Map();
    for(const row of (rows.results||[])){
      const name=String(row?.subject||'').trim();
      if(!name) continue;
      const profileGrade=String(row?.grade||'').trim();
      if(grade&&profileGrade&&examNorm(profileGrade)!==examNorm(grade)) continue;
      // Fold the article and the conjunction so «فلسفه و منطق» and «الفلسفة والمنطق» share one key.
      const key=examNorm(name).split(' ').map(part=>part.replace(/^و/,'').replace(/^ال/,'')).filter(Boolean).join('');
      if(!seenSubjects.has(key)) seenSubjects.set(key,name);
    }
    subjects=[...seenSubjects.values()];
  }catch(error){ subjects=[]; }
  if(!grade&&!subjects.length) return '\n\nمفيش صف ولا مواد مسجلة على حسابك دلوقتي. لو اتسألت عن صف أو مادة معينة، قول إن الإدارة لسه ما ربطتش حسابك بصف ومواد.';
  const scope=[grade?('صفك: '+grade):'', subjects.length?('موادك: '+subjects.join(' · ')):''].filter(Boolean).join(' · ');
  return '\n\nنطاقك من سجلك إنت بس — '+scope+'. التزم بخطط ومناهج وزارة التربية والتعليم والتعليم الفني المصرية لصف الطالب وترمه ومواده المسجلة فقط، في النظام المصري ونظام البكالوريا. جاوب في النطاق ده فقط، وما تخلطش مواد صف تاني بصف الطالب أبدًا، وما تنسبش للطالب مادة مش في صفه. مثال ثابت: الصف الأول الثانوي عنده الفلسفة والمنطق فقط، وعلم النفس وعلم الاجتماع للصف الثاني الثانوي، فما تقولش لطالب أولى ثانوي إن عنده علم نفس أو علم اجتماع ولا تشرح له منهجهما. لو السؤال عن صف تاني أو مادة مش من موادك، وضّح بوضوح إن المادة دي مش من منهج صفه وخارج نطاقك، واذكر نطاقك: '+scope+'. وما تشرحش المادة اللي بره النطاق.';
}
// The admin's assistant works on the curriculum pairs the Ministry blueprints cover, read from the
// blueprint table on every request. A pair with no paper is named as uncovered instead of answered.
async function adminBlueprintScopePrompt(env){
  let coveredRows=[], allRows=[];
  try{
    const rows=await env.DB.prepare(`SELECT subject_name AS subject, grade AS grade FROM exam_blueprints WHERE academic_year=? AND system='general' ORDER BY grade, subject_name`).bind(CURRENT_CURRICULUM_YEAR).all();
    coveredRows=rows.results||[];
  }catch(error){ coveredRows=[]; }
  try{
    const rows=await env.DB.prepare(`SELECT name AS subject, grade AS grade FROM subjects WHERE id NOT IN (SELECT subject_id FROM archived_subjects) ORDER BY grade, name`).all();
    allRows=rows.results||[];
  }catch(error){ allRows=[]; }
  const label=(r)=>[String(r?.subject||'').trim(),String(r?.grade||'').trim()].filter(Boolean).join(' — ');
  const covered=coveredRows.map(label).filter(Boolean);
  const coveredKeys=new Set(coveredRows.map(r=>examNorm(String(r?.subject||'').trim())+'|'+examNorm(String(r?.grade||'').trim())));
  const missing=allRows.map(r=>({label:label(r),key:examNorm(String(r?.subject||'').trim())+'|'+examNorm(String(r?.grade||'').trim())}))
    .filter(x=>x.label&&!coveredKeys.has(x.key)).map(x=>x.label);
  if(!covered.length&&!missing.length) return '\n\nمفيش أزواج مادة وصف محمّلة على المنصة لحد الآن، فلو اتسألت عن زوج معين قول إن مفيش بيانات مواصفات ليه لسه.';
  const parts=['\n\nإنت مساعد إدارة ZM Academy، وشغلك في نطاق أزواج المادة والصف اللي عندها ورقة وزارية معتمدة في المنهج الحالي.'];
  if(covered.length) parts.push('الأزواج المغطاة: '+covered.join(' · ')+'.');
  if(missing.length) parts.push('أزواج من غير ورقة وزارية لحد الآن: '+missing.join(' · ')+'. لو اتسألت عن واحد منهم قول بوضوح إن مفيش مواصفة وزارية ليه لسه، وما تخترعش أرقام أو تفاصيل ورقة.');
  else parts.push('كل الأزواج المحمّلة مغطاة بورقة وزارية.');
  return parts.join(' ');
}
const TEACHER_AI_PROMPT='أنت مساعد للمدرسين في ZM Academy. ساعد المدرس في تحضير الشرح، وكتابة أسئلة واختبارات، وتبسيط الدروس، وأفكار للمتابعة مع الطلاب. اشرح بوضوح بالعربي. لا تكشف بيانات طلاب أو مدرسين آخرين، وللأمور الإدارية والمالية وجّهه للإدارة.';

// Ask the model for exam questions as JSON and validate every one before anything is stored.

// Arabic-insensitive comparison for curriculum coverage. Diacritics, tatweel, the definite
// article and the alef/ya/ta-marbuta variants all fold, so a unit title and a question that
// talks about the same thing compare equal.
function examNorm(value){
  return String(value??'')
    .replace(/[\u064B-\u0652\u0670\u0640]/g,'')
    .replace(/[أإآٱ]/g,'ا').replace(/ى/g,'ي').replace(/ة/g,'ه')
    .replace(/^\u0627\u0644/,'').replace(/\s+/g,' ').trim().toLowerCase();
}
// One word of a subject name can carry the definite article, the conjunction, or both:
// الفلسفة، والمنطق، منطق all name the same thing once both prefixes are folded away. The same
// fold is used for the identity key and for the words, so two spellings of one subject match.
function examFoldWord(word){
  let out=String(word||'');
  for(let i=0;i<2;i+=1){
    if(out.length>3&&out.startsWith('ال')) out=out.slice(2);
    else if(out.length>3&&out.startsWith('و')) out=out.slice(1);
    else break;
  }
  return out;
}
function examWords(value){
  return examNorm(value).replace(/[^\p{L}\p{N} ]/gu,' ').split(' ').filter(Boolean).map(examFoldWord);
}
function examKey(value){ return examWords(value).join(''); }
function examDistinctiveWords(value){
  return examWords(value).filter(w=>w.length>2&&!EXAM_UNIT_FILLER.has(w));
}
const EXAM_UNIT_FILLER=new Set(['وحده','اولي','ثانيه','ثالثه','رابعه','خامسه','سادسه','سابعه','ثامنه','تاسعه','عاشره','اول','ثاني','ثالث','رابع']);
// The published homepage settings carry the official reference per grade with its units.
// A reference is only usable for a teacher whose registered assignment names its subject, so
// selection is checked against grade AND specialty, never against the grade alone.
const EXAM_SYLLABUS_MARKERS=['المنهج كله','كل المنهج','المنهج بالكامل','كامل المنهج','كل الوحدات','امتحان شامل','شامل المنهج','المنهج كامل','كل منهج'];
function examAsksWholeSyllabus(topic){
  const t=examNorm(topic);
  return EXAM_SYLLABUS_MARKERS.some(marker=>t.includes(examNorm(marker)));
}
function examWordHit(hay,word){ return hay.includes(word.length>=4?word.slice(0,4):word); }
// The Ministry path carries the curriculum year: .../elearnningcontent/2026_2027/...
// Reading it from the URL is proof of the edition, unlike a label someone typed.
const CURRENT_CURRICULUM_YEAR='2026-2027';
function referenceEdition(reference){
  const url=String(reference?.pdfUrl||reference?.pdf_url||'');
  const m=url.match(/(20\d{2})[_-](20\d{2})/);
  return m?(m[1]+'-'+m[2]):'';
}
function referenceIsCurrent(reference){
  return referenceEdition(reference)===CURRENT_CURRICULUM_YEAR;
}
// ===== نظام امتحان الوزارة لكل (مادة، صف) =====
// The shape of an official paper is a fact about a subject and grade, not something the model
// invents. It lives in one row per pair and the generator reads it; nothing here carries numbers
// of its own, so a missing row means "we do not know the official paper for this pair yet" and the
// draft is labelled as such instead of pretending to be a Ministry paper.
const SEED_EXAM_BLUEPRINTS = [{"subject_name":"الفلسفة والمنطق","grade":"الصف الأول الثانوي","academic_year":"2026-2027","system":"general","source_label":"مواصفة امتحان مادة الفلسفة والمنطق للصف الأول الثانوي - الفصل الدراسي الأول 2026/2027م (وزارة التربية والتعليم، كود 401110010110000402627)","source_url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/philosophy_sec_1.pdf","spec":{"schema":"zm-academy/exam-spec@2","id":"philosophy-logic_sec1_2026-2027_t1","version":"2.0.0","supersedes":"blueprints/philosophy-logic_sec1_2026-2027_t1.json (v1، 2026-12-16)","generated_at":"2026-12-17T16:20:00+02:00","verified_at":"2026-12-17","generated_by":"Instinct task agent، لمساعد الامتحانات في ZM Academy","language":"ar-EG","change_log":["أُضيفت نسخ الفئات الأخرى اللي الوزارة نشرتها لنفس المادة والصف: دمج (3 مجموعات)، أبناؤنا في الخارج، مكفوفين. النسخة القديمة كانت فيها التعليم العام والمنازل/المستشفيات بس.","اتصلّح item_blueprint: أرقام الـslot كانت مكرّرة (9،10،11 و19،20،21)؛ بقت 1..21 كل واحدة مرة واحدة.","اتصلّح مصدر الفهرس: مواصفة الفلسفة موجودة فعلًا في فهرس المكتبة الإلكترونية، بس في أقسام دمج / أبناؤنا في الخارج / مكفوفين، والإدخال العام متسجّل تحت الصف الثاني الثانوي وهو ملف أولى ثانوي (خطأ فهرسة من الوزارة).","أُضيف الرابط الرسمي للوثيقة على سيرفر الوزارة (elearnningcontent.blob.core.windows.net) بدل الاعتماد على مرايا.","أُضيفت الأهداف العامة العشرين للوثيقة (نواتج التعلم) لأن توزيع الأسئلة عليها مطلوب في الضوابط العامة.","أُضيفت تعارضات صريحة بين نظام الوزارة وقيود زياد (صواب/خطأ في نسخة الدمج، وعدد الأسئلة الثابت 21)."],"subject":{"ar":"الفلسفة والمنطق","parts":["الفلسفة","المنطق"],"subject_code_on_spec_cover":"9"},"grade":{"ar":"الصف الأول الثانوي","stage":"الثانوي العام","track":"التعليم العام"},"academic_year":"2026-2027","term":{"key":"term1","ar":"الفصل الدراسي الأول","status":"منشورة"},"audiences":[{"key":"general","ar":"تعليم عام - مصر ومن على شاكلتهم","table":"أ","is_default":true,"source_id":"moe_spec_general","document_pages":6,"paper":{"questions":4,"items":21,"total_marks":30,"duration_minutes":90,"reading_review_minutes":15,"allowed_item_types":["اختيار من متعدد (موضوعي)","مقال قصير"],"split_by_marks":{"اختيار من متعدد":{"marks":15,"percent":50},"مقال قصير":{"marks":15,"percent":50}},"cognitive_split_by_marks":{"فهم":{"marks":15,"percent":50},"تطبيق":{"marks":12,"percent":40},"مستويات عليا":{"marks":3,"percent":10}},"unit_split":{"الفلسفة":{"marks":15,"items":11},"المنطق":{"marks":15,"items":10}}}},{"key":"home_hospital_prison","ar":"المنازل والمستشفيات والسجون ومن على شاكلتهم","table":"ب","is_default":false,"source_id":"moe_spec_general","document_pages":6,"note":"نفس هيكل جدول (أ) بالحرف (8+7 و7+8، 21 جزئية، 30 درجة)، والفروق في الدرجة الصغرى (50) وفي معادلة التحويل 30 × 100 ÷ 30 = 100.","paper":{"questions":4,"items":21,"total_marks":30,"duration_minutes":90,"reading_review_minutes":15,"allowed_item_types":["اختيار من متعدد (موضوعي)","مقال قصير"],"split_by_marks":{"اختيار من متعدد":{"marks":15,"percent":50},"مقال قصير":{"marks":15,"percent":50}},"cognitive_split_by_marks":{"فهم":{"marks":15,"percent":50},"تطبيق":{"marks":12,"percent":40},"مستويات عليا":{"marks":3,"percent":10}},"unit_split":{"الفلسفة":{"marks":15,"items":11},"المنطق":{"marks":15,"items":10}}}},{"key":"inclusive_group1","ar":"الطلاب المدمجون - المجموعة الأولى (الإعاقة الذهنية البسيطة، متلازمة داون، بطيئو التعلم، اضطراب طيف توحد طفيف، الشلل الدماغي)","is_default":false,"source_id":"moe_spec_inclusive","paper":{"questions":4,"items":15,"total_marks":15,"duration_minutes":90,"reading_review_minutes":10,"allowed_item_types":["اختيار من متعدد (موضوعي)","صواب وخطأ (موضوعي)"],"split_by_marks":{"موضوعي":{"marks":15,"percent":100},"مقال قصير":{"marks":0,"percent":0}},"cognitive_split_by_marks":{"تذكر":{"marks":11,"percent":73},"فهم":{"marks":4,"percent":27}},"unit_split":{"الفلسفة":{"marks":8,"items":8},"المنطق":{"marks":7,"items":7}},"sections":[{"question":1,"unit":"الفلسفة","type":"اختيار من متعدد","items":4,"marks_per_item":1,"marks":4,"chapters":{"الفصل الأول":3,"الفصل الثاني":1},"levels":{"تذكر":3,"فهم":1}},{"question":2,"unit":"الفلسفة","type":"صواب وخطأ","items":4,"marks_per_item":1,"marks":4,"chapters":{"الفصل الثاني":3,"الفصل الأول":1},"levels":{"تذكر":3,"فهم":1}},{"question":3,"unit":"المنطق","type":"اختيار من متعدد","items":4,"marks_per_item":1,"marks":4,"chapters":{"الفصل الأول":4},"levels":{"تذكر":3,"فهم":1}},{"question":4,"unit":"المنطق","type":"صواب وخطأ","items":3,"marks_per_item":1,"marks":3,"chapters":{"الفصل الأول":3},"levels":{"تذكر":2,"فهم":1}}]},"extra_rules":["بنط الكتابة 18","درجة الامتحان تُضرب في 2"]},{"key":"inclusive_group2","ar":"الطلاب المدمجون - المجموعة الثانية (ضعاف البصر)","is_default":false,"source_id":"moe_spec_inclusive","paper":{"questions":4,"items":15,"total_marks":15,"duration_minutes":90,"reading_review_minutes":10,"allowed_item_types":["اختيار من متعدد (موضوعي)","مقال قصير"],"split_by_marks":{"موضوعي":{"marks":13,"percent":87},"مقال قصير":{"marks":2,"percent":13}},"cognitive_split_by_marks":{"تذكر":{"percent":33.5},"فهم":{"percent":33.5},"تطبيق":{"percent":20},"مستويات عليا":{"percent":13}},"unit_split":{"الفلسفة":{"marks":8,"items":8},"المنطق":{"marks":7,"items":7}},"sections":[{"question":1,"unit":"الفلسفة","type":"اختيار من متعدد","items":7,"marks_per_item":1,"marks":7},{"question":2,"unit":"الفلسفة","type":"مقال قصير","items":1,"marks":1},{"question":3,"unit":"المنطق","type":"اختيار من متعدد","items":6,"marks_per_item":1,"marks":6},{"question":4,"unit":"المنطق","type":"مقال قصير","items":1,"marks":1}]},"extra_rules":["بنط الكتابة 18","درجة الامتحان تُضرب في 2"]},{"key":"inclusive_group3","ar":"الطلاب المدمجون - المجموعة الثالثة (ضعاف السمع)","is_default":false,"source_id":"moe_spec_inclusive","paper":{"questions":4,"items":15,"total_marks":15,"duration_minutes":90,"reading_review_minutes":10,"allowed_item_types":["اختيار من متعدد (موضوعي)","مقال قصير"],"split_by_marks":{"موضوعي":{"marks":13,"percent":87},"مقال قصير":{"marks":2,"percent":13}},"cognitive_split_by_marks":{"تذكر":{"percent":33.5},"فهم":{"percent":33.5},"تطبيق":{"percent":20},"مستويات عليا":{"percent":13}},"unit_split":{"الفلسفة":{"marks":8,"items":8},"المنطق":{"marks":7,"items":7}},"sections":[{"question":1,"unit":"الفلسفة","type":"اختيار من متعدد","items":7,"marks_per_item":1,"marks":7},{"question":2,"unit":"الفلسفة","type":"مقال قصير","items":1,"marks":1},{"question":3,"unit":"المنطق","type":"اختيار من متعدد","items":6,"marks_per_item":1,"marks":6},{"question":4,"unit":"المنطق","type":"مقال قصير","items":1,"marks":1}]},"extra_rules":["بنط الكتابة 18","درجة الامتحان تُضرب في 2"]},{"key":"students_abroad","ar":"أبناؤنا في الخارج","is_default":false,"source_id":"moe_spec_abroad","paper":{"questions":2,"items":10,"total_marks":20,"duration_minutes":90,"reading_review_minutes":10,"allowed_item_types":["اختيار من متعدد (موضوعي)"],"split_by_marks":{"اختيار من متعدد":{"marks":20,"percent":100}},"cognitive_split_by_marks":{"فهم":{"marks":10,"percent":50},"تطبيق":{"marks":6,"percent":40},"مستويات عليا":{"marks":2,"percent":10}},"unit_split":{"الفلسفة":{"marks":10,"items":5},"المنطق":{"marks":10,"items":5}},"sections":[{"question":1,"unit":"الفلسفة","type":"اختيار من متعدد","items":5,"marks_per_item":2,"marks":10,"items_detail":[{"chapter":"الفصل الأول","level":"فهم"},{"chapter":"الفصل الثاني","level":"فهم"},{"chapter":"الفصل الثاني","level":"فهم"},{"chapter":"الفصل الأول","level":"تطبيق"},{"chapter":"الفصل الثاني","level":"مستويات عليا"}]},{"question":2,"unit":"المنطق","type":"اختيار من متعدد","items":5,"marks_per_item":2,"marks":10,"items_detail":[{"chapter":"الفصل الأول","level":"فهم"},{"chapter":"الفصل الثاني","level":"فهم"},{"chapter":"الفصل الأول","level":"تطبيق"},{"chapter":"الفصل الثاني","level":"تطبيق"},{"chapter":"الفصل الثاني","level":"تطبيق"}]}]},"scaling":"درجة الورقة (20) تُضرب في 5 لتصبح الدرجة الكبرى 100، والدرجة الصغرى 50، وفق القرار الوزاري 234 لسنة 2025"},{"key":"blind","ar":"المكفوفون","is_default":false,"source_id":"moe_spec_blind","note":"نفس هيكل التعليم العام (21 جزئية / 30 درجة / 50-50 / 50-40-10) والفرق الوحيد المنشور هو الزمن: ساعتان للإجابة مع 15 دقيقة قراءة ومراجعة.","paper":{"questions":4,"items":21,"total_marks":30,"duration_minutes":120,"reading_review_minutes":15,"allowed_item_types":["اختيار من متعدد (موضوعي)","مقال قصير"],"split_by_marks":{"اختيار من متعدد":{"marks":15,"percent":50},"مقال قصير":{"marks":15,"percent":50}},"cognitive_split_by_marks":{"فهم":{"marks":15,"percent":50},"تطبيق":{"marks":12,"percent":40},"مستويات عليا":{"marks":3,"percent":10}},"unit_split":{"الفلسفة":{"marks":15,"items":11},"المنطق":{"marks":15,"items":10}}}}],"sources":[{"id":"moe_spec_general","kind":"exam_paper_specification","publisher":"وزارة التربية والتعليم والتعليم الفني - المركز القومي للامتحانات والتقويم التربوي، قسم تطوير الامتحانات","doc_title_ar":"مواصفة امتحان مادة: الفلسفة والمنطق للصف الأول الثانوي، التعليم العام (مصر تعليم عام ومن على شاكلتهم) و(المنازل والمستشفيات والسجون ومن على شاكلتهم) - الفصل الدراسي الأول للعام الدراسي 2026/2027م","document_code":"401110010110000402627","pages":6,"sha256":"95140ecfad381a4508dba6417a55c4a37ab7b1edaad9209f45e6e85a43bfba05","byte_size":715296,"official_url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/philosophy_sec_1.pdf","official_url_note":"ملف على سيرفر الوزارة نفسه، وهو بايت-بايت نفس الملف اللي اتقرأ واتحسب له sha256 (تحقق 2026-12-17). في الفهرس ده متسجّل تحت «الصف الثاني الثانوي» بالغلط.","index_entries":[{"where":"الفهرس ← الثانوي العام ← الصف الأول الثانوي ← دمج","url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/Inclusive_Education_TR1/philosophy_sec_1.pdf","resolves_to":"moe_spec_inclusive"},{"where":"الفهرس ← الثانوي العام ← الصف الأول الثانوي ← أبناؤنا في الخارج","url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/Our_stud_abroad/philosophy_sec_1.pdf","resolves_to":"moe_spec_abroad"},{"where":"الفهرس ← الثانوي العام ← الصف الأول الثانوي ← مكفوفين","url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/Special_needs/philosophy_sec_1_blind.pdf","resolves_to":"moe_spec_blind"},{"where":"الفهرس ← الثانوي العام ← الصف الثاني الثانوي ← تعليم عام","url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/philosophy_sec_1.pdf","resolves_to":"moe_spec_general","warning":"الإدخال متسجّل على صف تانية ثانوي لكن الملف جوّاه مواصفة أولى ثانوي - خطأ فهرسة من الوزارة، مش مستند لتانية ثانوي"}],"verified_visually":"الصفحات الست اتقرأت كنص منسّق، والنص المنقول هنا مطابق للمطبوع بعد تصحيح ترتيب حروف اللام-ألف اللي بيطلع من استخراج PDF"},{"id":"moe_spec_inclusive","kind":"exam_paper_specification","publisher":"وزارة التربية والتعليم والتعليم الفني","doc_title_ar":"مواصفة امتحان مادة الفلسفة والمنطق للصف الأول الثانوي العام - الطلاب المدمجون - الفصل الدراسي الأول 2026/2027م (ثلاث مجموعات)","sha256":"5497b2a088d93f41c786b910beba58dac0fe69ba2697d4a3214045b066a47f22","byte_size":2435018,"pages_in_file":12,"pages_declared_in_document":13,"official_url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/Inclusive_Education_TR1/philosophy_sec_1.pdf","discrepancy":"الوثيقة بتكتب في ترويسة كل صفحة «إجمالي عدد صفحات المواصفة (13) صفحات» والملف 12 صفحة - تعارض داخلي في الوثيقة نفسها، مسجّل هنا ومش مُصلَّح من عندنا"},{"id":"moe_spec_abroad","kind":"exam_paper_specification","publisher":"وزارة التربية والتعليم والتعليم الفني","doc_title_ar":"مواصفة امتحان مادة الفلسفة والمنطق للصف الأول الثانوي العام (أبناؤنا في الخارج) - الفصل الدراسي الأول 2026/2027م","sha256":"de935a0585897dbe0d42fe82175d23bf91124ab17ff8d79b2f07611435da7639","byte_size":754708,"pages":4,"official_url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/Our_stud_abroad/philosophy_sec_1.pdf"},{"id":"moe_spec_blind","kind":"exam_paper_specification","publisher":"وزارة التربية والتعليم والتعليم الفني","doc_title_ar":"مواصفة امتحان مادة الفلسفة والمنطق للصف الأول الثانوي - التعليم العام (مكفوفين) - الفصل الدراسي الأول 2026/2027م","sha256":"5daea7218d2d0a471f0b8a6e6c541d346a783ddca75412a01a9ebdf8f99981de","byte_size":658129,"pages":4,"official_url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/Special_needs/philosophy_sec_1_blind.pdf"},{"id":"moe_textbook","kind":"student_textbook","publisher":"وزارة التربية والتعليم والتعليم الفني - الإدارة المركزية لتطوير المناهج","doc_title_ar":"الفلسفة والمنطق - الصف الأول الثانوي - الفصل الدراسي الأول (طبعة 2026/2027)","url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry1/Term1/StudentBook/Philosophy_and_Logic_Tr1_1sec.pdf","pages":111,"sha256":"7da1c195142c24b87cc551c45282491e87ba871815410e222906e28e7b6eef83","byte_size":4699033,"authors":"أ.د. مصطفى النشار، أ.د. كامل نجيب الجندي، أ.د. محمد سعيد أحمد زيدان، أ.د. محمد أحمد السيد، د. وليد طاهر محمد، د. حسني هاشم محمد الهاشمي، أ. مسعد أحمد عبد المقصود - إشراف عام د. أكرم حسن محمد","verified":"اتنزّل واتطابق الـsha256 وقرأت صفحة المحتويات وصفحات «القضايا المتضمنة بالفصل» لكل فصل (2026-12-17)"},{"id":"ellibrary_index","kind":"ministry_index","url":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/","data_file":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/books.json","observed_at":"2026-12-17","entries_total":597,"finding":"الفهرس فيه 64 إدخالًا للثانوي العام / الصف الأول الثانوي، كلها «الفصل الدراسى الأول» (مفيش ترم تاني). التعليم العام فيه 15 مادة ومفيش فيهم الفلسفة والمنطق. الفلسفة موجودة في 3 أقسام للفئات الخاصة بس: دمج، أبناؤنا في الخارج، مكفوفين. أما الإدخال العام للمادة فهو مسجّل تحت الصف الثاني الثانوي ونفس ملف أولى ثانوي.","access_note":"الموقع بيرفض الطلبات المباشرة (403) وبيعتمد على المتصفح؛ القراءة اتعملت من جوه صفحة المكتبة نفسها (2026-12-17)"}],"paper":{"audience":"general","duration_minutes":90,"reading_review_minutes":15,"note_time":"ساعة ونصف للإجابة، مع مراعاة 15 دقيقة لقراءة الورقة ومراجعتها (داخل الزمن)","questions":4,"items":21,"total_marks":30,"sections":[{"question":1,"unit":"الفلسفة","type":"اختيار من متعدد","items":8,"marks_per_item":1,"marks":8,"cognitive_level":"فهم","chapters":{"الفصل الأول":5,"الفصل الثاني":3}},{"question":2,"unit":"الفلسفة","type":"مقال قصير","items":3,"marks":7,"items_detail":[{"chapter":"الفصل الثاني","level":"تطبيق","marks":2},{"chapter":"الفصل الثاني","level":"تطبيق","marks":2},{"chapter":"الفصل الأول","level":"مستويات عليا","marks":3}]},{"question":3,"unit":"المنطق","type":"اختيار من متعدد","items":7,"marks_per_item":1,"marks":7,"cognitive_level":"فهم","chapters":{"الفصل الأول":3,"الفصل الثاني":4}},{"question":4,"unit":"المنطق","type":"مقال قصير","items":3,"marks":8,"items_detail":[{"chapter":"الفصل الأول","level":"تطبيق","marks":2},{"chapter":"الفصل الأول","level":"تطبيق","marks":3},{"chapter":"الفصل الثاني","level":"تطبيق","marks":3}]}],"unit_split":{"الفلسفة":{"marks":15,"items":11},"المنطق":{"marks":15,"items":10}},"split_by_marks":{"اختيار من متعدد":{"marks":15,"percent":50},"مقال قصير":{"marks":15,"percent":50}},"cognitive_split_by_marks":{"فهم":{"marks":15,"percent":50},"تطبيق":{"marks":12,"percent":40},"مستويات عليا":{"marks":3,"percent":10}},"computed_check":{"items":21,"marks":30,"objective_marks":15,"essay_marks":15,"level_marks":{"فهم":15,"تطبيق":12,"مستويات عليا":3},"unit_marks":{"الفلسفة":15,"المنطق":15},"unit_items":{"الفلسفة":11,"المنطق":10},"chapter_marks":{"الفلسفة - الفصل الأول":8,"الفلسفة - الفصل الثاني":7,"المنطق - الفصل الأول":8,"المنطق - الفصل الثاني":7},"chapter_items":{"الفلسفة - الفصل الأول":6,"الفلسفة - الفصل الثاني":5,"المنطق - الفصل الأول":5,"المنطق - الفصل الثاني":5}},"item_blueprint":[{"slot":1,"question":1,"unit":"الفلسفة","chapter":"الفصل الأول","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":2,"question":1,"unit":"الفلسفة","chapter":"الفصل الأول","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":3,"question":1,"unit":"الفلسفة","chapter":"الفصل الأول","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":4,"question":1,"unit":"الفلسفة","chapter":"الفصل الأول","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":5,"question":1,"unit":"الفلسفة","chapter":"الفصل الأول","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":6,"question":1,"unit":"الفلسفة","chapter":"الفصل الثاني","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":7,"question":1,"unit":"الفلسفة","chapter":"الفصل الثاني","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":8,"question":1,"unit":"الفلسفة","chapter":"الفصل الثاني","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":9,"question":2,"unit":"الفلسفة","chapter":"الفصل الثاني","cognitive_level":"تطبيق","type":"مقال قصير","marks":2},{"slot":10,"question":2,"unit":"الفلسفة","chapter":"الفصل الثاني","cognitive_level":"تطبيق","type":"مقال قصير","marks":2},{"slot":11,"question":2,"unit":"الفلسفة","chapter":"الفصل الأول","cognitive_level":"مستويات عليا","type":"مقال قصير","marks":3},{"slot":12,"question":3,"unit":"المنطق","chapter":"الفصل الأول","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":13,"question":3,"unit":"المنطق","chapter":"الفصل الأول","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":14,"question":3,"unit":"المنطق","chapter":"الفصل الأول","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":15,"question":3,"unit":"المنطق","chapter":"الفصل الثاني","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":16,"question":3,"unit":"المنطق","chapter":"الفصل الثاني","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":17,"question":3,"unit":"المنطق","chapter":"الفصل الثاني","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":18,"question":3,"unit":"المنطق","chapter":"الفصل الثاني","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":19,"question":4,"unit":"المنطق","chapter":"الفصل الأول","cognitive_level":"تطبيق","type":"مقال قصير","marks":2},{"slot":20,"question":4,"unit":"المنطق","chapter":"الفصل الأول","cognitive_level":"تطبيق","type":"مقال قصير","marks":3},{"slot":21,"question":4,"unit":"المنطق","chapter":"الفصل الثاني","cognitive_level":"تطبيق","type":"مقال قصير","marks":3}],"allowed_item_types":["اختيار من متعدد (موضوعي)","مقال قصير"],"types_not_in_spec":["إكمال","مزاوجة","مقال طويل","أسئلة عملية/رسم"],"types_in_other_audiences_only":["صواب وخطأ (في مواصفة الدمج - المجموعة الأولى بس)"]},"scope":{"default":"كل وحدات المادة في الفصل الدراسي الأول (الوحدتان: الفلسفة + المنطق)","units":[{"unit":"الوحدة الأولى: الفلسفة","marks":15,"chapters":[{"chapter":"الفصل الأول: التفكير الإنساني","printed_pages":"1-20","marks":8,"items":6,"topics":["التفكير ودوره في مواجهة الخرافة","التفكير العلمي وتقدم المجتمع","علاقة الفلسفة بالدين والعلم","الفلسفة والإبداع الإنساني"],"skills":["التفكير الناقد","التفكير الإبداعي"]},{"chapter":"الفصل الثاني: الفلسفة وطبيعة الموقف الفلسفي","printed_pages":"21-46","marks":7,"items":5,"topics":["نشأة الفلسفة","القيم الفلسفية","الفلسفة والتحصين الفكري للإنسان"],"skills":["التفكير التأملي","حل المشكلات","مهارات التفكير الفلسفي"]}]},{"unit":"الوحدة الثانية: المنطق","marks":15,"chapters":[{"chapter":"الفصل الأول: مبادئ المنطق (الحدود - القضايا)","printed_pages":"47-80","marks":8,"items":5,"topics":["أهمية المنطق في حياتنا اليومية","علاقة المنطق باللغة","أخطاء التفكير","القضايا المنطقية"],"skills":["التفكير المنطقي","التحليل النقدي","حل المشكلات"]},{"chapter":"الفصل الثاني: الاستدلال (تعريفه - أنواعه)","printed_pages":"81-102","marks":7,"items":5,"topics":["الاستدلال المباشر","الاستدلال غير المباشر"],"skills":["التفكير الاستدلالي","التفكير المستقبلي","التفكير الاستقصائي"]}]}],"book_structure":{"total_pages":111,"contents_page":"صفحة المحتويات: الوحدة الأولى ص1، الفصل الأول ص1، الفصل الثاني ص21، الوحدة الثانية ص47، الفصل الأول ص47، الفصل الثاني ص81، قائمة المراجع ص103"},"scope_source":"صفحة المحتويات + «موضوعات الوحدة» + «القضايا المتضمنة بالفصل» + «المهارات المتضمنة بالفصل» من الكتاب المدرسي 2026-2027 ترم أول (اتحققت 2026-12-17)","unit_weights_source":"جدول المواصفات (أ) - 15/15 بين الوحدتين","lesson_weights":"غير منشور - الوزارة توزّع الدرجات على مستوى السؤال والفصل، مش الدرس"},"assessment":{"term_max":100,"term_breakdown":{"أعمال سنة":40,"اختبار الشهرين":30,"اختبار الفصل الدراسي الأول":30},"paper_marks":30,"paper_is":"الـ30 درجة الخاصة باختبار الفصل الدراسي الأول","home_hospital_prison":{"term_max":100,"term_min":50,"formula":"30 × 100 ÷ 30 = 100"},"students_abroad":{"paper_marks":20,"multiplier":5,"term_max":100,"term_min":50},"inclusive":{"paper_marks":15,"multiplier":2,"term_max":100,"term_breakdown":"40 + 30 + 30"},"general_track_min":"غير منشور في جدول (أ)","decrees":"القرار الوزاري 138 لسنة 2024 و234 لسنة 2025 (الوثيقة العامة تطبعها «رقم (138) لسنة (234) لسنة 2025م» بلا 2024 - خطأ مطبعي في الأصل؛ وثيقة الدمج تطبع الرقمين صح)"},"official_wording":{"paper_header_required":"المرحلة – الصف – المادة – الزمن – الدرجة – الفصل الدراسي – تاريخ الامتحان","general_objectives":["يتعرف المصطلحات الفلسفية الواردة في الكتاب المدرسي، ودقة استخدامها.","يستنتج أهمية التفكير، ويطبقه في مواقف حياتية.","يتعرف طبيعة الموقف الفلسفي، ويطبقه على بعض المشكلات والمواقف الحياتية.","يستنتج العلاقة التوافقية بين كل من الفلسفة والدين والعلم.","يتعرف نشأة الفكر البيئي في الشرق القديم، وعند المفكرين العرب.","يدلل على أهمية الفلسفة لكل من الفرد والمجتمع.","يناقش موقف الفلاسفة المعاصرين من قضايا البيئة والحفاظ على بقاء الأنواع.","يقترح حلولًا لمواجهة الأخطار التي تهدد البيئة.","يحلل القضايا الفلسفية والأخلاقية الناجمة عن تقدم العلوم البيولوجية في ميادين الطب.","يحلل دور الفلسفة في المواثيق الأخلاقية والمهنية.","يميز بين القيم التي تكسبها الفلسفة الواردة بالكتاب المدرسي، ويطبقها في مواقف حياتية.","يتعرف المصطلحات المنطقية الواردة في الكتاب المدرسي، ودقة استخدامها.","يتعرف أهمية المنطق في حياتنا اليومية.","يتعرف الحدود المنطقية والقضايا المنطقية، ويطبقها على أمثلة من عنده.","يطبق خطوات المنهج الاستقرائي التجريبي على ظاهرة أو قضية حياتية.","يميز بين الاستدلال في العلوم الرياضية والطبيعية.","يحلل الاستقراء والمنهج العلمي في العصر الحديث، ويعقب عليه برأيه.","يتعرف معنى الاستنباط، وتطبيقه في العلوم الصورية.","يوضح الأساس المنطقي للحاسوب، ويحلل العلاقة بين المنطق والذكاء الاصطناعي.","يبرهن على دور المنطق في بناء تكنولوجيا الاتصالات."],"general_controls":["أن تكون أسئلة الورقة الامتحانية في حدود المقرر الدراسي المستهدف.","أن تتوزع الأسئلة على نواتج التعلم للمادة وفق الوزن النسبي لها.","أن تغطي الأسئلة مستويات الصعوبة المختلفة لتكون قادرة على التمييز بين مستويات التحصيل الدراسي للطالب.","أن تتدرج الأسئلة في الورقة الامتحانية من الأسهل إلى الأصعب.","أن توازن الورقة الامتحانية بين المستويات المعرفية المختلفة.","أن تكون الأسئلة محددة وواضحة في صياغتها اللغوية.","أن تستوفي الورقة الامتحانية البيانات الأساسية (المرحلة – الصف – المادة – الزمن – الدرجة – الفصل الدراسي – تاريخ الامتحان).","جودة تنسيق الورقة الامتحانية بما يضمن مقروئيتها (حجم الخط – نوع الخط – المسافات بين السطور – الهوامش – العناوين – تعليمات الأسئلة – جودة الطباعة – الخلو من الأخطاء اللغوية والطباعة)"],"special_criteria_general":["أن تكون الأسئلة بنسبة (50%) مقال قصير، ونسبة (50%) أسئلة موضوعية (اختيار من متعدد). ملحوظة: يتم حساب النسبة المئوية للأسئلة المقالية إلى الأسئلة الموضوعية وفقًا لمجموع الدرجات. وتقيس المستويات المعرفية على النحو التالي: (الفهم 50%، التطبيق 40%، المستويات العليا 10%).","أن تتناسب الأسئلة مع الزمن المحدد للإجابة عنها (ساعة ونصف) حيث يراعي زمن (15 دقيقة لقراءة الورقة الامتحانية ومراجعتها).","الدرجة الكبرى للفصل الدراسي الأول من (100 درجة) وتقسم كالتالي: { 40 درجة أعمال سنة + 30 درجة اختبار شهرين + 30 درجة اختبار الفصل الدراسي الأول }.","على واضع الامتحان الالتزام بالقرار الوزاري رقم (138) لسنة (234) لسنة 2025م المنظم للدراسة والامتحانات. [كما هي مطبوعة في الوثيقة]"],"special_criteria_home_hospital_prison":["أن تكون الأسئلة بنسبة (50%) مقال قصير، ونسبة (50%) أسئلة موضوعية (اختيار من متعدد) - النسبة وفق مجموع الدرجات، والمستويات: الفهم 50%، التطبيق 40%، المستويات العليا 10%.","أن تتناسب الأسئلة مع الزمن المحدد للإجابة عنها (ساعة ونصف) حيث يراعي زمن (15 دقيقة لقراءة الورقة الامتحانية ومراجعتها).","الالتزام بالقرار الوزاري رقم (138) لسنة (234) لسنة 2025م. الدرجة الكبرى للفصل الدراسي الأول (100)، والصغرى (50 درجة) على أن يسترشد بالمعادلة التالية للحصول على الدرجة الكاملة للمادة: 30 × 100 ÷ 30 = 100 درجة."],"special_criteria_students_abroad":["أن تكون الأسئلة بنسبة (100%) أسئلة موضوعية (اختيار من متعدد).","أن تكون المستويات المعرفية بنسبة (الفهم 50%، التطبيق 40%، المستويات العليا 10%).","أن تتناسب الأسئلة مع الزمن المحدد للإجابة عنها (ساعة ونصف) حيث يراعي زمن (10) عشر دقائق لقراءة الورقة الامتحانية ومراجعتها.","درجة الورقة الامتحانية من (20) تضرب في (5) لتصبح الدرجة الكبرى للمادة من (100) والدرجة الصغرى من (50) وفقا للقرار الوزاري رقم 234 لسنة 2025م."],"special_criteria_inclusive":["المجموعة الأولى: أن تكون الأسئلة بنسبة (100%) أسئلة موضوعية (اختيار من متعدد، صواب وخطأ)، ونسبة المستويات المعرفية: (التذكر 73%، الفهم 27%). ساعة ونصف مع 10 دقائق للقراءة والمراجعة. بنط الكتابة (18). الدرجة الكبرى 100 = {40 + 30 + 30} مع مراعاة ضرب درجة الامتحان في (2).","المجموعتان الثانية والثالثة: أن تكون الأسئلة بنسبة (87%) أسئلة موضوعية (اختيار من متعدد)، وأسئلة مقال قصير بنسبة (13%)، ونسبة المستويات المعرفية: (التذكر 33.5%، الفهم 33.5%، التطبيق 20%، المستويات العليا 13%). ساعة ونصف مع 10 دقائق للقراءة والمراجعة. بنط الكتابة (18). الدرجة الكبرى 100 = {40 + 30 + 30} مع مراعاة ضرب درجة الامتحان في (2)."],"special_criteria_blind":["أن تكون الأسئلة بنسبة (50%) مقال قصير، ونسبة (50%) أسئلة موضوعية (اختيار من متعدد)، والمستويات: الفهم 50%، التطبيق 40%، المستويات العليا 10%.","أن تتناسب الأسئلة مع الزمن المحدد للإجابة عنها (ساعتان) حيث يراعي زمن (15 دقيقة لقراءة الورقة الامتحانية ومراجعتها).","الدرجة الكبرى للفصل الدراسي الأول من (100 درجة) وتقسم: {40 درجة أعمال سنة + 30 درجة اختبار شهرين + 30 درجة اختبار الفصل الدراسي الأول}."],"verbatim_source":"نصوص منقولة حرفيًا من وثائق الوزارة (صفحات 1 و4 و6 من وثيقة التعليم العام، وصفحات المعايير في وثائق الدمج والخارج والمكفوفين)، بعد تصحيح ترتيب حروف اللام-ألف الناتج عن استخراج النص من PDF"},"generator_rules":{"no_true_false":{"rule":"ممنوع صواب/خطأ في أي امتحان بيتولّد للتعليم العام","ministry_alignment":"متفق تمامًا مع مواصفة التعليم العام والمنازل والمستشفيات والمكفوفين وأبناؤنا في الخارج (كلهم اختيار من متعدد + مقال قصير)","conflict":"مواصفة الدمج - المجموعة الأولى فيها «صواب وخطأ» بنص الوزارة (سؤال 2 و4)","enforcement":"hard"},"quote_stems_from_ministry":{"rule":"نص السؤال يُقتبس من مادة الوزارة لما يكون فيه اقتباس (تعريف، حكمة، نص من الكتاب المدرسي)","source_precedence":["الكتاب المدرسي 2026-2027 ترم أول","وثيقة المواصفة"],"enforcement":"hard_when_quote_applies"},"exact_question_count":{"rule":"عدد الأسئلة كما يطلبه المدرس بالحرف","ministry_default_items":21,"ministry_questions":4,"conflict":"المواصفة ثابتة على 21 جزئية / 30 درجة / 4 أسئلة؛ أي عدد تاني بيخرج الورقة عن نظام الوزارة","enforcement":"user_request_wins_with_label"},"scope_default_whole_subject":{"rule":"النطاق = كل وحدات المادة إلا لو المدرس سمّى وحدة","ministry_scope":"الوحدتان معًا 15 + 15","enforcement":"hard_default"},"marks_follow_blueprint":{"rule":"لو الطلب مطابق للمواصفة، الدرجات تُوزع كما في item_blueprint بالحرف (8+7 و7+8)","enforcement":"hard_when_conformant"},"levels_follow_blueprint":{"rule":"توزيع المستويات 50/40/10 بالدرجات لا بعدد الأسئلة","enforcement":"hard_when_conformant"},"audience_default":{"rule":"لو المدرس ما حددش فئة، الافتراضي تعليم عام (جدول أ)","enforcement":"hard_default"}},"deviations_from_ministry":[{"case":"المدرس طلب عدد أسئلة مختلف عن 21 جزئية","what_changes":"الورقة مش مطابقة لمواصفة الوزارة","app_behavior":"ينفّذ الطلب ويعلّم المسودة «عدد الأسئلة مخالف لمواصفة الوزارة (21 جزئية / 30 درجة)»"},{"case":"المدرس حدد وحدة واحدة","what_changes":"المواصفة تقسم الدرجات 15/15 على الوحدتين","app_behavior":"ينفّذ الوحدة المطلوبة ويحافظ على 50/50 مقال-موضوعي و50/40/10 مستويات داخل الوحدة، ويعلّم المسودة «نطاق مخالف للمواصفة»"},{"case":"المدرس طلب صواب وخطأ","what_changes":"النوع ده مش موجود في مواصفة التعليم العام أصلًا","app_behavior":"يرفض ويقترح اختيار من متعدد بدلًا منه"},{"case":"المدرس طلب امتحان لفئة الدمج - المجموعة الأولى مع قيد «مفيش صواب وغلط»","what_changes":"مواصفة الوزارة للفئة دي كلها صواب/خطأ واختيار من متعدد، ومفيش مقال","app_behavior":"يوقف ويقول للمدرس إن قيده يتعارض مع مواصفة الفئة، ويخيّره: يمشي على مواصفة الدمج زي ما هي، أو يتولّد للتعليم العام بدلًا منها. مينفعش يخلط الاتنين ويسكت"},{"case":"المدرس طلب 30 جزئية أو أكتر","what_changes":"الزمن (90 دقيقة) مش هيسمح","app_behavior":"تحذير زمني مبني على 90 دقيقة ÷ عدد الجزئيات"}],"open_fields":[{"field":"مواصفات الفصل الدراسي الثاني 2026-2027","status":"غير منشور","evidence":"فهرس المكتبة الإلكترونية للصف الأول الثانوي فيه «الفصل الدراسى الأول» بس (تحقق 2026-12-17)"},{"field":"إدراج مواصفة التعليم العام للفلسفة تحت الصف الأول الثانوي في الفهرس","status":"غير مدرجة","evidence":"قسم التعليم العام لأولى ثانوي فيه 15 مادة بدون الفلسفة؛ الإدخال العام موجود تحت تانية ثانوي بنفس ملف أولى ثانوي"},{"field":"عدد بدائل سؤال الاختيار من متعدد","status":"غير منشور","evidence":"كل الوثائق بتقول «اختيار من متعدد» بلا عدد بدائل"},{"field":"درجات كل درس على حدة","status":"غير منشور","evidence":"التوزيع على مستوى السؤال والفصل"},{"field":"نموذج إجابة أو روبرك لتصحيح المقال القصير","status":"غير منشور","evidence":"مفيش في أي من الوثائق الأربع"},{"field":"الدرجة الصغرى للتعليم العام","status":"غير منشور","evidence":"الـ50 درجة مذكورة في جدول (ب) للمنازل/المستشفيات/السجون وفي أبناؤنا في الخارج، مش في جدول (أ)"},{"field":"توزيع درجات اختبار الشهرين (30 درجة)","status":"غير منشور","evidence":"الوثائق تذكر الإجمالي فقط"},{"field":"توزيع الفصول داخل أسئلة الدمج مجموعتَي ضعاف البصر/السمع","status":"غير منشور بالتفصيل","evidence":"الوثيقة بتذكر عدد الجزئيات والمستويات الإجمالية لكنها مش بتوزّعهم على الفصل الأول/الثاني بنفس تفصيل مجموعتي التعليم العام والدمج الأولى"},{"field":"النماذج الاسترشادية 2026-2027 للفلسفة","status":"لم يُتحقق","evidence":"خارج نطاق المهمة دي"},{"field":"عدد صفحات وثيقة الدمج","status":"متعارض داخل الوثيقة","evidence":"الترويسة بتقول 13 صفحة والملف 12 صفحة"}],"checks":[{"id":"sum_marks","assert":"sum(item.marks) == 30"},{"id":"count_items","assert":"len(item_blueprint) == 21"},{"id":"slots_unique","assert":"slots == 1..21 بلا تكرار"},{"id":"essay_objective_50_50","assert":"essay_marks == objective_marks == 15"},{"id":"levels_50_40_10","assert":"level_marks == {فهم:15, تطبيق:12, عليا:3}"},{"id":"unit_split_15_15","assert":"unit_marks == {الفلسفة:15, المنطق:15}"},{"id":"chapter_totals","assert":"chapter_items == {6,5,5,5} و chapter_marks == {8,7,8,7}"},{"id":"no_true_false","assert":"لا يوجد item.type == 'صواب وخطأ' في التعليم العام"},{"id":"source_hash","assert":"sha256 لكل وثيقة مطابق للمسجّل"}],"verification_log":[{"at":"2026-12-17","what":"تنزيل وثيقة التعليم العام من سيرفر الوزارة ومطابقة sha256 = 95140ecf...ba05 وحجم 715296 بايت و6 صفحات","result":"مطابق"},{"at":"2026-12-17","what":"تنزيل وثيقة الدمج (12 صفحة) والخارج (4) والمكفوفين (4) ومطابقة الـsha256 المسجّلة","result":"مطابق"},{"at":"2026-12-17","what":"قراءة books.json من داخل صفحة المكتبة الإلكترونية (597 إدخالًا) وتصفية الثانوي العام / أولى ثانوي","result":"64 إدخالًا، ترم أول بس، الفلسفة في 3 أقسام فئات خاصة"},{"at":"2026-12-17","what":"تنزيل الكتاب المدرسي ومطابقة sha256 = 7da1c195...ef83 وقراءة المحتويات والقضايا المتضمنة لكل فصل","result":"مطابق لنطاق المواصفة"},{"at":"2026-12-17","what":"مقارنة النسخة v1 (blueprints/) بالوثيقة سطر بسطر","result":"الأرقام صحيحة، لكن v1 فيها slot مكرّر وناقص ذكر نسخ الفئات التانية ووصف خاطئ لحالة الفهرس"}]}},{"subject_name":"التربية الدينية الإسلامية","grade":"الصف الأول الإعدادي","academic_year":"2026-2027","system":"الإعدادية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"islamic-education_prep1_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الأول الإعدادي","stage":"الإعدادية"},"subject":{"ar":"التربية الدينية الإسلامية"},"audiences":["التعليم العام"],"blueprint_type":"per_item","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Islamic__prep_all.pdf","document_pages":14,"read_from":"قراءة بصرية لصفحة جدول المواصفات (صفحة الصورة)؛ الأرقام كلها مطبوعة في الجدول (ص 11-12، جدولا الصف الأول والثاني متطابقان في الأرقام)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":30,"duration_minutes":90,"items":15,"questions":5,"blueprint_type":"per_item","structure":{"questions":5,"items_per_question":3,"marks_per_question":6,"item_types":["اختيار من متعدد","مقال"]},"allowed_item_types":["اختيار من متعدد","مقال"],"types_not_in_spec":["صح وخطأ"],"cognitive_split_by_marks":{"تذكر":6,"فهم":9,"تطبيق":9,"مستويات عليا":6},"cognitive_percent":{"تذكر":20,"فهم":30,"تطبيق":30,"مستويات عليا":20},"coursework":"القرار الوزاري 137 بتاريخ 2024/8/12: تصحح الورقة من 30 ثم تضاف 70 درجة أعمال سنة لتصبح درجة الطالب 100"},"open_fields":["عناوين الدروس داخل كل مجال (الجدول يذكر المجالات فقط لا الدروس)"],"scope":{"default":"المقرر كاملًا كما في جدول المواصفات","units":[{"unit":"عقائد","marks":6,"items":3},{"unit":"القرآن الكريم","marks":6,"items":3},{"unit":"عبادات","marks":6,"items":3},{"unit":"السير والشخصيات","marks":6,"items":3},{"unit":"قيم وأخلاق","marks":6,"items":3}]},"official_wording":["بناء على القرار الوزارى (137) بتاريخ 2024/8/12م، تصحح الورقة الامتحانية من (30) ثم تضاف (70 درجة) أعمال السنة لتصبح درجة الطالب (100).","أن تقيس أسئلة الامتحان محتوى المقرر الدراسي في مادة التربية الإسلامية للفصل الدراسي الأول بمجالاته كافة وفق أوزانها."],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Prepratory/Prepratory1/Term1/StudentBook/Islamic_Education_Prep1_T1.pdf","read_from":"صفحة المحتويات في الكتاب، قرئت كصورة (ص 4)","total_pages":96,"units":[{"unit":"الوحدة الأولى: الإسلام دين الرحمة والسلام","starts_page":6,"sections":[{"section":"العقيدة: من أسماء الله الحسنى (المُغيث)","page":6},{"section":"القرآن والتفسير: سورة التحريم (الآيات 1-5) تلاوة وحفظًا وتفسيرًا","page":9},{"section":"من أحكام التجويد: علم التجويد وأهميته","page":12},{"section":"العبادات: صلاة الجنازة","page":16},{"section":"السير والشخصيات: قصة الرسول مع الوحي، قصة نبي الله يوسف في قصر العزيز","page":20},{"section":"القيم والأخلاق: الإسلام دين الرحمة والسلام","page":23}],"unit_review_page":27},{"unit":"الوحدة الثانية: الحفاظ على البيئة والنظافة","starts_page":34,"sections":[{"section":"العقيدة: من أسماء الله الحسنى (الكريم)","page":34},{"section":"القرآن والتفسير: سورة التحريم (الآيات 6-12)","page":39},{"section":"من أحكام التجويد: الحروف الحلقية","page":43},{"section":"العبادات: رُخَص الإسلام في الطهارة","page":45},{"section":"السير والشخصيات: بيعتا العقبة الأولى والثانية، نبي الله أيوب","page":50},{"section":"القيم والأخلاق: منهج الإسلام في الحفاظ على البيئة","page":57}],"unit_review_page":62},{"unit":"الوحدة الثالثة: من الآداب الإسلامية","starts_page":64,"sections":[{"section":"العقيدة: من أسماء الله الحسنى (الحكيم)","page":64},{"section":"القرآن والتفسير: سورة الطلاق (الآيات 1-7)","page":68},{"section":"من أحكام التجويد: مخارج الحروف من اللسان","page":73},{"section":"العبادات: من أحكام الصلاة","page":75},{"section":"السير والشخصيات: منهج الرسول في بناء الدولة الإسلامية، قصة أصحاب الكهف","page":78},{"section":"القيم والأخلاق: من الآداب الإسلامية","page":87}],"unit_review_page":93}],"final_review_page":94,"in_scope_term1":"الوحدات الثلاث","note":"كل وحدة خمسة فروع ثابتة: عقيدة، قرآن وتفسير، تجويد، عبادات، سير وشخصيات، قيم وأخلاق"}}},{"subject_name":"التربية الدينية المسيحية","grade":"الصف الأول الإعدادي","academic_year":"2026-2027","system":"الإعدادية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"christian-education_prep1_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الأول الإعدادي","stage":"الإعدادية"},"subject":{"ar":"التربية الدينية المسيحية"},"audiences":["التعليم العام"],"blueprint_type":"per_item","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Christian_prep_all.pdf","document_pages":13,"read_from":"قراءة بصرية لصفحة جدول المواصفات (صفحة الصورة)؛ الأرقام كلها مطبوعة في الجدول (ص 10-11)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":30,"duration_minutes":90,"items":15,"questions":5,"blueprint_type":"per_item","structure":{"questions":5,"items_per_question":3,"marks_per_question":6,"item_types":["اختيار من متعدد","مقال"]},"allowed_item_types":["اختيار من متعدد","مقال"],"types_not_in_spec":["صح وخطأ"],"cognitive_split_by_marks":{"تذكر":6,"فهم":9,"تطبيق":9,"مستويات عليا":6},"cognitive_percent":{"تذكر":20,"فهم":30,"تطبيق":30,"مستويات عليا":20},"coursework":"القرار 137 بتاريخ 2024/8/12: تصحح من 30 ثم تضاف 70 أعمال سنة = 100، ثم درجة الطالب × 40 على 100"},"open_fields":["عناوين الدروس داخل كل محور"],"scope":{"default":"المقرر كاملًا كما في جدول المواصفات","units":[{"unit":"عقائد","marks":6,"items":3},{"unit":"محفوظات","marks":6,"items":3},{"unit":"عبادات","marks":6,"items":3},{"unit":"شخصيات كتابية وتاريخية","marks":6,"items":3},{"unit":"قيم وأخلاق","marks":6,"items":3}]},"official_wording":["بناء على القرار الوزارى (137) بتاريخ 2024/8/12 م، تصحح الورقة الامتحانية من (30) ثم تضاف (70 درجة) أعمال السنة لتصبح درجة الطالب (100)، ثم تطبق المعادلة التالية: درجة الطالب × 40 على 100 = الدرجة الفعلية الحاصل عليها الطالب."],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Prepratory/Prepratory1/Term1/StudentBook/Christian_Education_Prep1_T1.pdf","read_from":"صفحة المحتويات في الكتاب، قرئت كصورة (ص 6)","total_pages":98,"units":[{"unit":"الوحدة الأولى: الكتاب المقدس ورحلة الخلاص","starts_page":7,"sections":[{"section":"العقيدة","page":7},{"section":"المحفوظات","page":12},{"section":"العبادة","page":16},{"section":"شخصيات كتابية","page":20},{"section":"شخصيات تاريخية","page":25},{"section":"القيم والأخلاق","page":31}],"unit_review_page":35},{"unit":"الوحدة الثانية: بعض ملامح الإيمان المسيحي","starts_page":37,"sections":[{"section":"العقيدة","page":37},{"section":"المحفوظات","page":42},{"section":"العبادة","page":46},{"section":"شخصيات كتابية","page":51},{"section":"شخصيات تاريخية","page":55},{"section":"القيم والأخلاق","page":59}],"unit_review_page":64},{"unit":"الوحدة الثالثة: التواضع والفداء","starts_page":66,"sections":[{"section":"العقيدة","page":66},{"section":"المحفوظات","page":70},{"section":"العبادة","page":74},{"section":"شخصيات كتابية","page":78},{"section":"شخصيات تاريخية","page":82},{"section":"القيم والأخلاق","page":87}],"unit_review_page":91}],"final_review_page":92,"in_scope_term1":"الوحدات الثلاث","note":"كل وحدة ستة دروس بالترتيب نفسه: عقيدة، محفوظات، عبادة، شخصيات كتابية، شخصيات تاريخية، قيم وأخلاق"}}},{"subject_name":"الدراسات الاجتماعية","grade":"الصف الأول الإعدادي","academic_year":"2026-2027","system":"الإعدادية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"social-studies_prep1_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الأول الإعدادي","stage":"الإعدادية"},"subject":{"ar":"الدراسات الاجتماعية"},"audiences":["التعليم العام"],"blueprint_type":"per_item","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Social_studies_prep_all.pdf","document_pages":10,"read_from":"طبقة نص مقروءة، جدول مواصفات الصف الأول (ص 3-4)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":30,"duration_minutes":120,"items":"غير محدد بعدد؛ الوزارة تحدد 4 أسئلة متنوعة","blueprint_type":"per_item","structure":{"questions":4,"objective_percent":30,"essay_percent":70,"objective_type":"اختيار من متعدد","essay_type":"مقالي قصير","format":"بوكليت: ورقة الأسئلة هي ورقة الإجابة مع مسافات كافية"},"allowed_item_types":["اختيار من متعدد","مقالي قصير"],"types_not_in_spec":["صح وخطأ"],"cognitive_split_by_marks":{"فهم":11,"تطبيق ومهارة":11,"مستويات عليا":8},"note":"الدرجة 30 على 4 أسئلة: 30% موضوعي و70% مقالي؛ التوزيع المعرفي مطبوع لكل وحدة"},"scope":{"default":"الوحدات الأربع كاملة","units":[{"unit":"الوحدة الأولى: الملامح الطبيعية لقارة إفريقيا وحضاراتها القديمة","weight_percent":24,"marks":8,"levels":{"فهم":3,"تطبيق ومهارة":3,"مستويات عليا":2},"lessons":["الدرس الأول: قارة إفريقيا (الموقع والكشوف الجغرافية)","الدرس الثاني: مظاهر سطح قارة إفريقيا","الدرس الثالث: نهر النيل والحضارات القديمة في إفريقيا"]},{"unit":"الوحدة الثانية: الحضارة المصرية القديمة وعلاقتها بحضارات إفريقيا","weight_percent":24,"marks":7,"levels":{"فهم":3,"تطبيق ومهارة":2,"مستويات عليا":2},"lessons":["الدرس الأول: عصر الدولة القديمة (عصر بناة الأهرام)","الدرس الثاني: عصر الدولة الوسطى (عصر الرخاء الاقتصادي)","الدرس الثالث: عصر الدولة الحديثة (عصر المجد الحربي)"]},{"unit":"الوحدة الثالثة: النظم البيئية في قارة إفريقيا","weight_percent":32,"marks":10,"levels":{"فهم":3,"تطبيق ومهارة":4,"مستويات عليا":3},"lessons":["الدرس الأول: نظم الغابات في إفريقيا (الغابات المدارية المطيرة وغابات البحر المتوسط)","الدرس الثاني: نظم الحشائش (الحارة والمعتدلة) والصحاري الحارة في إفريقيا","الدرس الثالث: النظم البيئية المائية في إفريقيا"]},{"unit":"الوحدة الرابعة: علاقة مصر بإفريقيا خلال العصور الوسطى","weight_percent":20,"marks":5,"levels":{"فهم":2,"تطبيق ومهارة":2,"مستويات عليا":1},"lessons":["الدرس الأول: انتشار الإسلام في إفريقيا","الدرس الثاني: دور مصر الحضاري في قارة إفريقيا"]}],"totals":{"marks":30,"weight_percent":100,"levels":{"فهم":11,"تطبيق ومهارة":11,"مستويات عليا":8}}},"official_wording":["الزمن المخصص لالمتحان لصفوف المرحلة الإعدادية (الأول – الثاني - الثالث) ساعتان.","تتنوع الاسئلة ما بين اسئلة موضوعية (اختيار من متعدد) بنسبة 30% والاسئلة المقالية القصيرة بنسبة 70%.","تكون الورقه الامتحانية للصفوف الثالث (أول - ثاني - ثالث) اعدادى على صورة بوكليت (ورقة الاسئلة هى ورقة الإجابة ويراع ترك مسافات مناسبة للإجابة).","المعلومة الإثرائية لا تدخل في أسئلة الامتحان كما أن (الأرقام – الإحصائيات – التواريخ) ليست أهدافا إختبارية."],"open_fields":["عدد الأسئلة الكلي بالضبط (الوثيقة تقول 4 أسئلة متنوعة فقط)","توزيع درجات الجزئيات داخل كل سؤال","هل توجد مواصفة منفصلة للدراسات الاجتماعية في الصف الثالث الإعدادي بدرجة 20"],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Prepratory/Prepratory1/Term1/StudentBook/Social_Studies_Prep1_T1.pdf","read_from":"صفحة المحتويات في الكتاب، قرئت كصورة (ص 4 من ملف الكتاب)","total_pages":110,"units":[{"unit":"الوحدة الأولى: الملامح الطبيعية لقارة إفريقيا وحضاراتها القديمة","starts_page":8,"lessons":[{"lesson":"قارة إفريقيا (الموقع والكشوف الجغرافية)","page":8},{"lesson":"مظاهر سطح قارة إفريقيا","page":14},{"lesson":"نهر النيل والحضارات القديمة في إفريقيا","page":20}],"unit_review_page":26},{"unit":"الوحدة الثانية: الحضارة المصرية القديمة وعلاقتها بحضارات إفريقيا","starts_page":30,"lessons":[{"lesson":"عصر الدولة القديمة (عصر بناة الأهرام)","page":30},{"lesson":"عصر الدولة الوسطى (عصر الرخاء الاقتصادي)","page":36},{"lesson":"عصر الدولة الحديثة (عصر المجد الحربي)","page":42}],"unit_review_page":48},{"unit":"الوحدة الثالثة: النظم البيئية في قارة إفريقيا","starts_page":52,"lessons":[{"lesson":"نظم الغابات في إفريقيا (الغابات المدارية المطيرة وغابات البحر المتوسط)","page":52},{"lesson":"نظم الحشائش (الحارة والمعتدلة) والصحاري الحارة في إفريقيا","page":60},{"lesson":"النظم البيئية المائية في إفريقيا","page":68}],"unit_review_page":76},{"unit":"الوحدة الرابعة: علاقة مصر بإفريقيا خلال العصور الوسطى","starts_page":80,"lessons":[{"lesson":"انتشار الإسلام في إفريقيا","page":80},{"lesson":"دور مصر الحضاري في قارة إفريقيا","page":88}],"unit_review_page":94}],"final_review_page":96,"in_scope_term1":"الوحدات الأربع كلها في الترم الأول","note":"كل وحدة تنتهي بتقييم ختامي، والكتاب ينتهي بمراجعة عامة على الفصل الدراسي الأول"}}},{"subject_name":"الكمبيوتر وتكنولوجيا المعلومات والاتصالات","grade":"الصف الأول الإعدادي","academic_year":"2026-2027","system":"الإعدادية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"ict_prep1_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الأول الإعدادي","stage":"الإعدادية"},"subject":{"ar":"الكمبيوتر وتكنولوجيا المعلومات والاتصالات"},"audiences":["التعليم العام"],"blueprint_type":"per_item","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Ict_prep_all.pdf","document_pages":9,"read_from":"قراءة بصرية لصفحة الجدول (ص 6)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":24,"duration_minutes":null,"items":24,"blueprint_type":"per_item","structure":{"item_types":["اختيار إجابة","إنتاج إجابة"]},"allowed_item_types":["اختيار إجابة","إنتاج إجابة"],"types_not_in_spec":["صح وخطأ"],"cognitive_split_by_marks":{"تذكر":4,"فهم":6,"تطبيق":7,"مستويات عليا":7},"cognitive_percent":{"تذكر":10,"فهم":25,"تطبيق":30,"مستويات عليا":35},"coursework":"يتم حساب الدرجة النهائية للمادة في ضوء النهاية العظمى الحالية للمادة الدراسية كما جاء بالقرار 137 (2024/8/12)"},"open_fields":["الزمن الرسمي للامتحان","عدد الأسئلة الرسمي (الجدول يعطي عدد المفردات لا الأسئلة)"],"scope":{"default":"المقرر كاملًا كما في جدول المواصفات","units":[{"unit":"محتوى الترم الأول (تسعة دروس)","marks":24,"items":24,"branch_marks":{"المجموعة الأولى (الدروس 1-2)":5,"المجموعة الثانية (الدروس 3-5)":7,"المجموعة الثالثة (الدروس 6-7)":6,"المجموعة الرابعة (الدروس 8-9)":6},"lessons":["التكنولوجيا الخضراء (Green Technology)","التحول الرقمي (Digital Transformation)","أنظمة التشغيل (Operating Systems)","البرامج والأجهزة الرقمية والملحقة (Installation and remove of software and digital peripherals)","البريد الإلكتروني (E-mail)","الحوسبة السحابية (Cloud Computing)","جوجل ميت وإدارة مشروعك (Google Meet and manage your project)","تصميم قواعد البيانات (Databases Design)","النماذج والاستعلامات (Forms & Queries)"]}]},"official_wording":["وعلى أن يتم حساب الدرجة النهائية للمادة في ضوء النهاية العظمى الحالية للمادة الدراسية كما جاء بالقرار (137) 2024/8/12."],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Prepratory/Prepratory1/Term1/StudentBook/ICT_ARABIC_Prp1_TR1.pdf","read_from":"قائمة المحتويات في الكتاب، قرئت كصورة (ص 3)","total_pages":109,"units":[{"unit":"الفصل الأول: البرامج والتطبيقات الرقمية","starts_page":5,"lessons":[{"lesson":"التكنولوجيا الخضراء Green Technology","page":5},{"lesson":"التحول الرقمي وأهميته في حياتنا اليومية","page":11},{"lesson":"أنظمة التشغيل Operating Systems","page":19},{"lesson":"تثبيت وإزالة البرامج والأجهزة الرقمية الملحقة","page":27},{"lesson":"البريد الإلكتروني E-mail","page":42},{"lesson":"الحوسبة السحابية Cloud Computing","page":56},{"lesson":"جوجل ميت وإدارة مشروعك Google Meet","page":66},{"lesson":"تصميم قواعد البيانات Databases Design","page":75},{"lesson":"النماذج والاستعلامات Forms & Queries","page":87},{"lesson":"مشروعك الرقمي Your Digital Project","page":99}]}],"in_scope_term1":"الفصل الأول كاملًا","note":"الكتاب فصل واحد بعشرة دروس في الترم الأول"}}},{"subject_name":"البرمجة والذكاء الاصطناعي","grade":"الصف الأول الثانوي","academic_year":"2026-2027","system":"general","source_label":"كتاب «البرمجة والذكاء الاصطناعي - الصف الأول الثانوي (نسخة عربية)»","source_url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry1/Term1/StudentBook/ICT_AR__Sec1_Tr1.pdf","spec":{"schema":"zm-academy/exam-spec@1","pair":{"subject":"البرمجة والذكاء الاصطناعي","subject_key":"ict-programming","grade":"الصف الأول الثانوي","grade_key":"sec1","term":"الفصل الدراسي الأول","year":"2026-2027"},"assessment_kind":"pass_fail","added_to_total":false,"kind_note":"مادة نجاح ورسوب ولا تُضاف إلى المجموع؛ لا تُبنى على شكل 30 درجة ولا تُوزَّع على مستويات مثل مواد المجموع","paper":{"status":"غير منشور","evidence":"لا توجد مواصفة ورقة امتحان لمادة البرمجة والذكاء الاصطناعي في مكتبة الوزارة (books.json)، ولا توجد مواصفة من نوع «مواصفات» لهذه المادة","index_url":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"textbook":{"title_ar":"البرمجة والذكاء الاصطناعي - الصف الأول الثانوي (نسخة عربية)","title_en":"ICT - Grade 1 Secondary (English version)","url_ar":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry1/Term1/StudentBook/ICT_AR__Sec1_Tr1.pdf","url_en":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry1/Term1/StudentBook/ICT_EN__Sec1_Tr1.pdf","total_pages":218,"read_from":"فهرس الكتاب (طبقة نص مقروءة)"},"textbook_structure":{"units":[{"no":1,"unit":"الوحدة الأولى","starts_page":7,"topic":"المعلومات","lessons":[{"lesson":"ما هي المعلومات؟","page":7},{"lesson":"المعلومات والوسائط","page":8},{"lesson":"أخلاقيات المعلومات","page":12}]},{"no":2,"unit":"الوحدة الثانية","starts_page":16,"topic":"القوانين والحقوق في مجتمع المعلومات","lessons":[{"lesson":"البيانات الشخصية وحماية الخصوصية وحق الصورة","page":17},{"lesson":"حقوق الملكية الفكرية (الملكية الصناعية وحقوق المؤلف)","page":21},{"lesson":"استخدام المعلومات والكشف عنها","page":25}]},{"no":3,"unit":"الوحدة الثالثة","starts_page":29,"topic":"أمن المعلومات","lessons":[{"lesson":"أمن المعلومات والتهديدات المتنوعة","page":30},{"lesson":"التهديدات والتدابير المضادة (كلمات المرور والمصادقة)","page":34},{"lesson":"الاحتيال بالفواتير والحصول غير المصرح به وسياسة أمن المعلومات","page":38},{"lesson":"تقنيات المعلومات للسلامة: التشفير وأنواعه","page":41},{"lesson":"التوقيع الرقمي و SSL/TLS","page":44}]},{"no":4,"unit":"الوحدة الرابعة","starts_page":48,"topic":"تكنولوجيا المعلومات والمجتمع","lessons":[{"lesson":"تطور تكنولوجيا المعلومات والمجتمع المستقبلي","page":49},{"lesson":"التغيرات في الحياة التي تسببها تكنولوجيا المعلومات","page":50}]},{"no":5,"unit":"الوحدة الخامسة","starts_page":53,"topic":"الاتصالات","lessons":[{"lesson":"تطوير وسائل الاتصال","page":54},{"lesson":"الاتصال وأشكاله","page":56},{"lesson":"الإنترنت والاتصالات وخصائص التواصل عليه","page":58}]},{"no":6,"unit":"الوحدة السادسة","starts_page":61,"topic":"تصميم المعلومات","lessons":[{"lesson":"التناظري والرقمي","page":62},{"lesson":"النظام الثنائي وكمية البيانات (bits & Bytes)","page":64},{"lesson":"نظام العد العشري والثنائي والنظام السادس عشر","page":68},{"lesson":"التمثيل الرقمي للأحرف","page":70},{"lesson":"العمليات الحسابية على الأرقام الثنائية والمتممات","page":74}]},{"no":7,"unit":"الوحدة السابعة","starts_page":96,"topic":"الكمبيوترات","lessons":[]},{"no":8,"unit":"الوحدة الثامنة","starts_page":107,"topic":"الشبكات","lessons":[]},{"no":9,"unit":"الوحدة التاسعة","starts_page":124,"topic":"قواعد البيانات","lessons":[]},{"no":10,"unit":"الوحدة العاشرة","starts_page":135,"topic":"تحليل البيانات","lessons":[]},{"no":11,"unit":"الوحدة الحادية عشرة","starts_page":153,"topic":"المحاكاة","lessons":[]},{"no":12,"unit":"الوحدة الثانية عشرة","starts_page":167,"topic":"البرمجة","lessons":[]},{"no":13,"unit":"الوحدة الثالثة عشرة","starts_page":190,"topic":"الذكاء الاصطناعي التوليدي","lessons":[]}],"totals":{"units":13,"units_with_readable_titles":13},"note":"ثلاثة عشر وحدة مؤكدة بالعنوان ورقم الصفحة من فهرس الكتاب (ص 2-6 من ملف الـPDF)؛ الدروس مسجّلة للوحدات 1-6 فقط","read_from":"فهرس الكتاب كاملًا، قرئ كصور (ص 2-6 من ملف الـPDF)"},"what_a_paper_should_look_like":{"status":"اقتراح غير رسمي","model":"ورقة تقييم نجاح/رسوب لا تدخل المجموع","shape":{"total_marks":50,"pass_mark":25,"pass_percent":50,"duration_minutes":90,"question_count":25,"marks_per_question":2},"allowed_types":["اختيار من متعدد","إكمال الفراغ","مزاوجة","ترتيب خطوات","أسئلة عملية قصيرة (تحويل بين الأنظمة، قراءة كود)"],"forbidden_types":["صح وخطأ (قرار المستخدم: لا أسئلة صح وخطأ إطلاقًا)"],"coverage_rule":"سؤال واحد على الأقل من كل وحدة من الوحدات الثلاث عشرة، بشرط أن تكون الوحدة قد دُرست في الترم","note":"المادة مهارية في معظمها (تحويل بين الأنظمة، أمن معلومات، اتصالات)، فالورقة الأنسب عملية قصيرة لا حفظ"},"open_fields":["هل للمادة ورقة رسمية في 2026-2027","الدرجة الكلية الرسمية ودرجة النجاح","زمن الامتحان الرسمي","هل تُقيَّم عمليًا على الحاسب أم ورقيًا","دروس الوحدات 7-13 بالتفصيل"],"sources":{"library":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/books.json","book_index":"https://ellibrary.moe.gov.eg/Books/Books-sec/books.json"},"blueprint_type":"pass_fail"}},{"subject_name":"التاريخ","grade":"الصف الأول الثانوي","academic_year":"2026-2027","system":"general","source_label":"مواصفة امتحان مادة: التاريخ، الصف الأول والثاني الثانوي، فصل دراسي أول، العام الدراسي 2026-2027م","source_url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/History_sec_1_2.pdf","spec":{"schema":"zm-academy/exam-spec@1","id":"history_sec1_2026-2027_t1","generated_at":"2026-12-16T17:40:00+02:00","generated_by":"Instinct task agent, for ZM Academy AI exam assistant","language":"ar-EG","subject":{"ar":"التاريخ"},"grade":{"ar":"الصف الأول الثانوي","stage":"الثانوي العام","track":"التعليم العام"},"academic_year":"2026-2027","term":{"key":"term1","ar":"الفصل الدراسي الأول","status":"منشورة"},"audiences":[{"key":"general","ar":"عام، منازل، مسجونين، نزلاء مستشفى 57357 ومن في حكمهم","is_default":true}],"sources":[{"id":"nceee_exam_spec_history_sec_2026-2027_t1","kind":"exam_paper_specification","publisher":"المركز القومي للامتحانات والتقويم التربوي (NCEQE) - قسم تطوير الامتحانات","doc_title_ar":"مواصفة امتحان مادة: التاريخ، الصف الأول والثاني الثانوي، فصل دراسي أول، العام الدراسي 2026-2027م","pages":6,"sha256":"6e181fb91152f49585136138c709dd25de5026480079ec6eb0d27855d12a8fe0","byte_size":807586,"url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/History_sec_1_2.pdf","listed_in_index":true,"document_code":"غير مطبوع على الوثيقة","verified_visually":"الصفحات 3-6 (جداول الصفين ونسخة المسجونين والمستشفيات) قرئت كصور، والأرقام مطابقة للنص المستخدم","variants":[{"kind":"مسجونين/مستشفيات/57357","note":"جدول منفصل بنفس الأرقام في الصفحات 4-6"}]},{"id":"ellibrary_spec_index_2026-2027","kind":"ministry_index","url":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/","observed_at":"2026-12-16","finding":"إدخال تعليم عام للصفين الأول والثاني الثانوي، والملف نفسه يخدم الصفين"}],"paper":{"duration_minutes":90,"questions":15,"items":15,"total_marks":30,"structure":{"essay":{"count":5,"marks_distribution":{"3":5},"marks":15},"mcq":{"count":10,"marks_distribution":{"1":5,"2":5},"marks":15}},"split_by_marks":{"اختيار من متعدد":{"marks":15,"percent":50},"مقال قصير":{"marks":15,"percent":50}},"cognitive_split_by_marks":{"فهم":{"marks":15,"percent":50},"تطبيق":{"marks":12,"percent":40},"مستويات عليا":{"marks":3,"percent":10}},"unit_targets":{"total":30},"blueprint_type":"aggregate","blueprint_note":"الوثيقة تحدد عدد الأسئلة ودرجاتها الإجمالية لكل نوع، وتوزيع الدرجات على الوحدات والمستويات، ولا تحدد مستوى كل جزئية على حدة. المولّد يوزّع الجزئيات لتحقيق أهداف الوحدات والمستويات، ولا يخترع مستويات لكل جزئية.","allowed_item_types":["اختيار من متعدد (موضوعي)","مقال قصير"],"types_not_in_spec":["صواب وخطأ","إكمال","مزاوجة","مقال طويل"]},"scope":{"default":"وحدتا الترم الأول كما في جدول المواصفة","units":[{"unit":"الوحدة الأولى: مدخل لدراسة حضارة مصر والعالم القديم","weight_percent":25,"marks":8,"levels":{"فهم":4,"تطبيق":3,"مستويات عليا":1},"lessons":["الدرس الأول: الحضارة والتاريخ","الدرس الثاني: مصادر دراسة الحضارات","الدرس الثالث: عوامل قيام الحضارات"]},{"unit":"الوحدة الثانية: حضارة مصر القديمة (الفرعونية)","weight_percent":75,"marks":22,"levels":{"فهم":11,"تطبيق":9,"مستويات عليا":2},"lessons":["الدرس الأول: ملامح من تاريخ مصر القديمة","الدرس الثاني: الحياة الاقتصادية","الدرس الثالث: الحياة السياسية والإدارية","الدرس الرابع: الحياة الاجتماعية","الدرس الخامس: الحياة الدينية","الدرس السادس: الحياة الثقافية والفكرية"]}],"unit_weights_source":"جدول المواصفات: الوزن النسبي لكل وحدة ودرجاتها ومستوياتها","lesson_weights":"غير منشور - الوزن على مستوى الوحدة فقط"},"official_wording":{"paper_header_required":"المرحلة – الصف – المادة – الزمن – الفصل الدراسي – تاريخ الامتحان","general_controls":["أن تكون الورقة الامتحانية في حدود المقرر الدراسي المستهدف.","أن تتوزع الأسئلة علي نواتج التعلم للمادة وفق الوزن النسبي لها.","أن تغطي الأسئلة مستويات الصعوبة لتكون قادرة علي التمييز بين مستويات التحصيل الدراسي للطالب.","أن تتدرج الأسئلة في الورقة الامتحانية من السهل الي الصعب، و تشمل على المستويات المعرفية المختلفة.","أن تكون الأسئلة محددة وواضحة في صياغتها اللغوية.","أن تستوفي الورقة الامتحانية البيانات الأساسية (: المرحلة – الصف – المادة – الزمن – الفصل الدراسي – تاريخ الإمتحان).","جودة تنسيق الورقة الامتحانية بما يضمن مقروئيتها (, المسافات بين السطور – الهوامش – العناوين – تعليمات الأسئلة – جودة الطباعة – الخلو من الاخطاء اللغوية والطباعية).","إن (الأرقام – الإحصائيات – التواريخ - المعلومة الإثرائية) ليست أهدافاً إختبارية بل يمكن الاستدلال بها.","الزمن المخصص للامتحان ساعه ونصف للصف الاول الثانوي وساعتان للصف الثاني الثانوي، ويراعى ما يستجد من قرارات خاصة بهذه الفئة.","تتنوع الاسئلة ما بين اختيار من متعدد بنسبة 50% واسئلة مقاله قصيره بنسبة 50%."],"special_notes":["الشروط الواجب توافرها في محددات الإجابة: ألا تكون إجابة السؤال نصيًا من الكتاب المدرسي المقرر، وأن تكون الإجابة محددة وواضحة، والاتساق بين الدرجة المخصصة للسؤال المقالي والإجابة المطلوبة، ويسمح للطالب بالإجابة على السؤال بأي إجابة علمية منطقية في حدود ما تم دراسته.","توجيهات لمقدر الدرجات: الدرجة الكلية للامتحان (النهاية الكبرى والصغرى)، وتحديد عدد مفردات كل سؤال، والدرجة الكلية لكل سؤال، ودرجة كل مفردة."],"verbatim_source":"الوثيقة صفحات 2-3، نقل حرفي بعد تصحيح ترتيب الحروف الناتج عن استخراج النص"},"generator_rules":{"no_true_false":{"rule":"ممنوع صواب/خطأ","ministry_alignment":"متفق: المواصفة لا تعرف غير الاختيار من متعدد والمقال القصير","enforcement":"hard"},"quote_stems_from_ministry":{"rule":"نص السؤال يُقتبس من الكتاب المدرسي لما يكون فيه اقتباس","enforcement":"hard_when_quote_applies"},"exact_question_count":{"rule":"عدد الأسئلة كما يطلبه المدرس","ministry_default_items":15,"enforcement":"user_request_wins_with_label"},"scope_default_whole_subject":{"rule":"النطاق = وحدتا الترم الأول","enforcement":"hard_default"},"unit_weights_respected":{"rule":"لو الطلب مطابق، درجات كل وحدة حسب جدول المواصفة","enforcement":"hard_when_conformant"}},"deviations_from_ministry":[{"case":"عدد أسئلة مختلف عن 15","app_behavior":"ينفّذ ويعلّم «مخالف لمواصفة الوزارة (15 سؤالًا / 30 درجة)»"},{"case":"وحدة واحدة فقط","app_behavior":"ينفّذ ويعلّم «نطاق مخالف»، مع الحفاظ على 50/50 مقال/موضوعي ونسب المستويات"},{"case":"صواب وخطأ","app_behavior":"يرفض ويقترح اختيار من متعدد"}],"open_fields":[{"field":"الدرجة الكبرى للفصل الدراسي الأول","status":"غير منشورة في وثيقة التاريخ","evidence":"الوثيقة تحدد 30 درجة للورقة ولا تذكر توزيع درجة الترم"},{"field":"عدد بدائل سؤال الاختيار من متعدد","status":"غير منشور"},{"field":"مستوى كل جزئية على حدة","status":"غير منشور","evidence":"المستويات موزعة على الوحدة ككل"},{"field":"درجات الدروس","status":"غير منشور","evidence":"الوزن للوحدة فقط"},{"field":"نموذج إجابة أو روبرك","status":"غير منشور"},{"field":"مواصفات الترم الثاني","status":"غير منشور"}],"checks":[{"id":"sum_marks","assert":"essay_marks + mcq_marks == 30"},{"id":"levels_sum_30","assert":"sum(level_marks) == 30"},{"id":"units_sum_30","assert":"sum(unit marks) == 30"},{"id":"no_true_false","assert":"no item type outside MCQ/short essay"}],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry1/Term1/StudentBook/History_Sec1_Tr1.pdf","read_from":"صفحة المحتويات في الكتاب (ص 7-8 من ملف الـPDF) قرئت كصورة؛ عناوين الدروس من جدول المواصفة","total_pages":171,"units":[{"unit":"الوحدة الأولى: مدخل لدراسة حضارة مصر والعالم القديم","starts_page":4,"lessons":[{"lesson":"الدرس الأول: الحضارة والتاريخ","page":4},{"lesson":"الدرس الثاني: مصادر دراسة الحضارات","page":8},{"lesson":"الدرس الثالث: عوامل قيام الحضارات","page":12}]},{"unit":"الوحدة الثانية","starts_page":20,"lessons":[{"lesson":"الدرس الأول","page":20},{"lesson":"الدرس الثاني","page":25},{"lesson":"الدرس الثالث","page":34},{"lesson":"الدرس الرابع","page":44},{"lesson":"الدرس الخامس","page":51},{"lesson":"الدرس السادس","page":55}],"note":"عنوان الوحدة غير مقروء في صفحة المحتويات؛ الدروس ستة وتبدأ من ص20"},{"unit":"وحدة ثالثة (خارج ورقة الترم الأول)","starts_page":68,"lessons":[{"lesson":"غير مقروء","page":68},{"lesson":"غير مقروء","page":76}]},{"unit":"وحدة رابعة (خارج ورقة الترم الأول)","starts_page":86,"lessons":[{"lesson":"غير مقروء","page":86},{"lesson":"غير مقروء","page":95},{"lesson":"غير مقروء","page":104},{"lesson":"غير مقروء","page":114}]}],"in_scope_term1":["الوحدة الأولى","الوحدة الثانية"],"out_of_scope_term1":["الوحدة الثالثة","الوحدة الرابعة"],"note":"الوحدتان 3 و4 موجودتان في الكتاب وخارج ورقة الترم الأول حسب المواصفة؛ صفحة المحتويات تقع بعد المقدمة (ص 7) وبها أرقام صفحات مطبوعة"},"blueprint_type":"aggregate"}},{"subject_name":"التربية الدينية الإسلامية","grade":"الصف الأول الثانوي","academic_year":"2026-2027","system":"general","source_label":"مواصفة امتحان مادة: التربية الدينية الإسلامية، المرحلة الثانوية، فصل دراسي أول، العام الدراسي 2026/2027م","source_url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Islamic_sec_1_2.pdf","spec":{"schema":"zm-academy/exam-spec@1","id":"islamic-education_sec1_2026-2027_t1","generated_at":"2026-12-16T18:10:00+02:00","generated_by":"Instinct task agent, for ZM Academy AI exam assistant","language":"ar-EG","subject":{"ar":"التربية الدينية الإسلامية"},"grade":{"ar":"الصف الأول الثانوي","stage":"الثانوي العام","track":"التعليم العام"},"academic_year":"2026-2027","term":{"key":"term1","ar":"الفصل الدراسي الأول","status":"منشورة"},"audiences":[{"key":"general","ar":"النظام القديم والبكالوريا (الصف الأول) / النظام القديم (الصف الثاني)","is_default":true},{"key":"home_prison","ar":"المنازل والسجون ومن في حكمهم","note":"جدول منفصل بدرجة 40 و25 بندًا"}],"sources":[{"id":"nceee_exam_spec_islamic_sec_2026-2027_t1","kind":"exam_paper_specification","publisher":"المركز القومي للامتحانات والتقويم التربوي (NCEQE)","doc_title_ar":"مواصفة امتحان مادة: التربية الدينية الإسلامية، المرحلة الثانوية، فصل دراسي أول، العام الدراسي 2026/2027م","pages":7,"sha256":"aba7b1d0001764ec1c80fc174df2c987eb0df43c5a51d4a90538a975bb8497dc","byte_size":1336903,"url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Islamic_sec_1_2.pdf","listed_in_index":true,"document_code":"غير مطبوع على الوثيقة","verified_visually":"الصفحات 3-6 قرئت كصور: جدول الصف الأول (نظام قديم وبكالوريا) وجدول الصف الثاني (نظام قديم) وجداول المنازل والسجون","tables":{"1":"الصف الأول الثانوي (النظام القديم والبكالوريا) - 90 دقيقة","2":"الصف الثاني الثانوي (النظام القديم) - 90 دقيقة","3":"الصف الأول الثانوي (المنازل والسجون ومن في حكمهم) - 40 درجة","4":"الصف الثاني الثانوي (المنازل والسجون ومن في حكمهم) - 40 درجة"}},{"id":"ellibrary_spec_index_2026-2027","kind":"ministry_index","url":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/","observed_at":"2026-12-16"}],"paper":{"duration_minutes":90,"items":21,"total_marks":30,"blueprint_type":"aggregate","blueprint_note":"الوثيقة تعطي إجماليات فقط: عدد البنود 21، والدرجات 30، وتوزيع المستويات بالدرجات 6/9/9/6، وتوزيع المجالات. لا تحدد مستوى كل بند على حدة ولا تجمع الأسئلة الموضوعية والمقالية في صف إجمالي. المولّد يوزّع البنود لتحقيق أهداف المستويات والمجالات، ويستخدم النوعين كما في الجدول، ولا يخترع تفصيلًا لكل بند.","cognitive_split_by_marks":{"تذكر":{"items":5,"marks":6,"percent":20},"فهم":{"items":5,"marks":9,"percent":30},"تطبيق":{"items":8,"marks":9,"percent":30},"مستويات عليا":{"items":3,"marks":6,"percent":20}},"areas":[{"area":"القرآن الكريم","items":7,"marks":10},{"area":"الحديث الشريف","items":5,"marks":9},{"area":"التهذيب والبحوث","items":5,"marks":8},{"area":"السيرة النبوية","items":4,"marks":3}],"allowed_item_types":["موضوعي (اختيار من متعدد)","مقال"],"types_not_in_spec":["صواب وخطأ"],"type_split_note":"الجدول يستخدم «موضوعي» و«مقال» لكل مجال بلا صف إجمالي للنوع؛ المجموع المنشور للبنود 21 والدرجات 30"},"assessment":{"paper_marks":30,"correction":"تصحح الورقة الامتحانية من (30) درجة ثم تضاف (70) درجة أعمال سنة لتصبح الدرجة (100). ويشترط للنجاح حصول الطالب على ربع الدرجة في الورقة الامتحانية. (بناء على القرار الوزاري 234 بتاريخ 2025/9/17م)","extra_notes":["الوثيقة تحمل عنوان «للصف الأول الثانوي النظام (القديم والبكالوريا)».","جدول المنازل والسجون: 25 بندًا و40 درجة، والمستويات 8/12/12/8، وتعادل الدرجة في الكنترول لتصبح 100."]},"official_wording":{"paper_header_required":"المرحلة – الصف – المادة – الزمن – الدرجة – الفصل الدراسي – تاريخ الامتحان","general_controls":["أن تكون أسئلة الورقة الامتحانية في حدود المقرر الدراسي المستهدف.","أن تتوزع الأسئلة على نواتج التعلم للمادة وفق الوزن النسبي لها.","أن تغطي الأسئلة مستويات الصعوبة المختلفة لتكون قادرة على التمييز بين مستويات التحصيل الدراسي للطالب.","أن تتدرج الأسئلة في الورقة الامتحانية من الأسفل إلى الأصعب (كما وردت في الوثيقة: من الأصعب إلى الأسهل وفق ترتيب النص).","أن توازن الورقة الامتحانية بين المستويات المعرفية المختلفة.","أن تكون الأسئلة محددة وواضحة في صياغتها اللغوية.","أن تقيس أسئلة الامتحان ما درسه الطالب في مقرر التربية الإسلامية للفصل الدراسي الأول، في مجالات المادة.","أن تستوفي الورقة الامتحانية البيانات الأساسية (المرحلة – الصف – المادة – الزمن – الدرجة – الفصل الدراسي – تاريخ الامتحان).","أن يراعى جودة تنسيق الورقة الامتحانية بما يضمن مقروئيتها؛ (حجم الخط – نوع الخط – المسافات بين السطور)."],"verbatim_source":"الوثيقة صفحات 3 و4، نقل حرفي بعد تصحيح ترتيب الحروف"},"generator_rules":{"no_true_false":{"rule":"ممنوع صواب/خطأ","enforcement":"hard"},"quote_stems_from_ministry":{"rule":"الآيات والأحاديث تُقتبس من المقرر كما هي","enforcement":"hard_when_quote_applies"},"exact_question_count":{"rule":"عدد الأسئلة كما يطلبه المدرس","ministry_default_items":21,"enforcement":"user_request_wins_with_label"},"level_targets":{"rule":"نسب المستويات 20/30/30/20 بالدرجات","enforcement":"hard_when_conformant"},"areas_respected":{"rule":"درجات المجالات 10/9/8/3","enforcement":"hard_when_conformant"}},"deviations_from_ministry":[{"case":"عدد أسئلة مختلف عن 21","app_behavior":"ينفّذ ويعلّم «مخالف لمواصفة الوزارة (21 بندًا / 30 درجة)»"},{"case":"مجال واحد فقط","app_behavior":"ينفّذ ويعلّم «نطاق مخالف»، مع الحفاظ على نسب المستويات"},{"case":"صواب وخطأ","app_behavior":"يرفض ويقترح موضوعي بدلًا منه"}],"open_fields":[{"field":"عدد الأسئلة الموضوعية والمقالية كإجمالي","status":"غير مجموع في الوثيقة","evidence":"الجدول يفصّل النوع لكل مجال بلا صف إجمالي"},{"field":"مستوى كل بند على حدة","status":"غير منشور"},{"field":"درجة كل بند","status":"مذكورة كعمود لكل صف في الجدول، لكنها غير متسقة مع إجمالي المستويات في بعض الصفوف؛ اعتمدت إجماليات الجدول","evidence":"مثال: صف تذكر في جدول الصف الأول يعطي 5 بنود بـ6 درجات"},{"field":"عدد بدائل الاختيار من متعدد","status":"غير منشور"},{"field":"مواصفات الترم الثاني","status":"غير منشور"}],"checks":[{"id":"items_sum","assert":"sum(level items) == 21"},{"id":"marks_sum","assert":"sum(level marks) == 30"},{"id":"areas_sum","assert":"sum(area marks) == 30"}],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry1/Term1/StudentBook/deen_islamy_1sec_t1_t2.pdf","total_pages":112,"read_from":"صفحة المحتويات (ص 4 من ملف الـPDF) قرئت كصورة؛ الكتاب مش فيه طبقة نص قابلة للاستخراج","units":[{"unit":"الوحدة الأولى: إيمان وإحسان","starts_page":5,"lessons":[{"title":"الإيمان بالله الواحد الأحد","page":6},{"title":"النظافة من الإيمان","page":11},{"title":"حكمة الرسول ﷺ ورحمته","page":17}]},{"unit":"الوحدة الثانية: نظرات حول الزواج في الإسلام","starts_page":25,"lessons":[{"title":"الزواج في الإسلام","page":26},{"title":"الرسول ﷺ زوجًا","page":32},{"title":"الزوجة المعادلة","page":39}]},{"unit":"الوحدة الثالثة: الإسلام والعمل الصالح","starts_page":49,"lessons":[{"title":"الاستعداد ليوم القيامة بالعمل الصالح","page":50},{"title":"الدعاء ودوام الصلة بالله عز وجل","page":55},{"title":"الرسول ﷺ صائمًا","page":59}]}],"note":"الفهرس بيغطي الفصل الدراسي الأول فقط (الكتاب فيه الترمين)؛ كل وحدة بتبدأ بصفحة افتتاحية فيها نواتج التعلم والمهارات","status":"مقروء"},"blueprint_type":"aggregate"}},{"subject_name":"التربية الدينية المسيحية","grade":"الصف الأول الثانوي","academic_year":"2026-2027","system":"general","source_label":"مواصفة امتحان مادة: التربية الدينية المسيحية، المرحلة الثانوية للصف الأول والثاني والمنازل والسجون، فصل دراسي أول، العام الدراسي 2026/2027م","source_url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Christian_sec_1_2.pdf","spec":{"schema":"zm-academy/exam-spec@1","id":"christian-education_sec1_2026-2027_t1","generated_at":"2026-12-16T18:30:00+02:00","generated_by":"Instinct task agent, for ZM Academy AI exam assistant","language":"ar-EG","subject":{"ar":"التربية الدينية المسيحية"},"grade":{"ar":"الصف الأول الثانوي","stage":"الثانوي العام","track":"التعليم العام"},"academic_year":"2026-2027","term":{"key":"term1","ar":"الفصل الدراسي الأول","status":"منشورة"},"audiences":[{"key":"general","ar":"العام والبكالوريا (الصف الأول) / العام (الصف الثاني)","is_default":true},{"key":"home_prison","ar":"المنازل والسجون ومن في حكمهم","note":"جداول منفصلة في الصفحات 7-8"}],"sources":[{"id":"nceee_exam_spec_christian_sec_2026-2027_t1","kind":"exam_paper_specification","publisher":"المركز القومي للامتحانات والتقويم التربوي (NCEQE)","doc_title_ar":"مواصفة امتحان مادة: التربية الدينية المسيحية، المرحلة الثانوية للصف الأول والثاني والمنازل والسجون، فصل دراسي أول، العام الدراسي 2026/2027م","pages":8,"sha256":"7b7b5424065fef90b4cea455fa72c8c0f573bb3758558164481ac8f3cb36fe5c","byte_size":1495084,"url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Christian_sec_1_2.pdf","listed_in_index":true,"document_code":"غير مطبوع على الوثيقة","verified_visually":"جدولا الصفين الأول والثاني (الصفحتان 5 و6) قرئا كصور، والإجماليات مطابقة"},{"id":"ellibrary_spec_index_2026-2027","kind":"ministry_index","url":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/","observed_at":"2026-12-16"}],"paper":{"duration_minutes":90,"items":21,"total_marks":30,"blueprint_type":"aggregate","blueprint_note":"الوثيقة تعطي إجماليات البنود (21) والدرجات (30) وتوزيع المستويات (6/9/9/6) وتوزيع المحتوى على أربعة أسئلة، بلا مستوى لكل بند. المولّد يوزّع البنود لتحقيق الأهداف.","cognitive_split_by_marks":{"تذكر":{"items":5,"marks":6,"percent":20},"فهم":{"items":5,"marks":9,"percent":30},"تطبيق":{"items":8,"marks":9,"percent":30},"مستويات عليا":{"items":3,"marks":6,"percent":20}},"areas":[{"area":"نصوص من الكتاب المقدس وأقوال الآباء","items":7,"marks":10},{"area":"العقيدة والعبادة (السؤال الثاني)","items":5,"marks":9},{"area":"العقيدة والعبادة (السؤال الثالث)","items":5,"marks":8},{"area":"العقيدة وتاريخ الكنيسة","items":4,"marks":3}],"allowed_item_types":["موضوعي (اختيار من متعدد)","مقال"],"types_not_in_spec":["صواب وخطأ"],"type_split_note":"الجدول يستخدم «موضوعي» و«مقال» لكل سؤال بلا صف إجمالي للنوع"},"assessment":{"paper_marks":30,"correction":"تصحح الورقة الامتحانية من (30) ثم تضاف (70 درجة) أعمال سنة لتصبح الدرجة (100). ويشترط للنجاح حصول الطالب على ربع الدرجة في الورقة الامتحانية. (بناء على القرار الوزاري 234 بتاريخ 2025/9/17م)"},"official_wording":{"paper_header_required":"المرحلة – الصف – المادة – الزمن – الدرجة – الفصل الدراسي – تاريخ الامتحان","general_controls":["أن تكون أسئلة الورقة الإمتحانية في حدود المقرر الدراسي المستهدف.","أن تتوزع الأسئلة على نواتج التعلم للمادة وفق الوزن النسبي لها.","أن تغطي الأسئلة مستويات الصعوبة المختلفة لتكون قادرة على التمييز بين مستويات التحصيل الدراسي.","أن تتدرج الأسئلة في الورقة الامتحانية من الأسهل إلى الأصعب.","أن توازن الورقة الامتحانية بين المستويات المعرفية المختلفة.","أن تكون الأسئلة محددة وواضحة في صياغتها اللغوية.","أن تستوفي الورقة الامتحانية البيانات الأساسية (المرحلة – الصف – المادة – الزمن – الدرجة – الفصل الدراسي – تاريخ الامتحان).","بالنسبة للمحتوى: أن تقيس أسئلة الامتحان ما تمت دراسته من توزيع لمنهج التربية المسيحية.","أن تقيس أسئلة المحفوظات قدرة الطالب على الاستظهار الدقيق، وأسئلة العقائد والعبادات الفهم والتطبيق، وأسئلة تاريخ الكنيسة التحليل والربط."],"verbatim_source":"الوثيقة صفحات 2-6، نقل حرفي بعد تصحيح ترتيب الحروف"},"generator_rules":{"no_true_false":{"rule":"ممنوع صواب/خطأ","enforcement":"hard"},"quote_stems_from_ministry":{"rule":"نصوص الكتاب المقدس تُقتبس كما هي من المقرر","enforcement":"hard_when_quote_applies"},"exact_question_count":{"rule":"عدد الأسئلة كما يطلبه المدرس","ministry_default_items":21,"enforcement":"user_request_wins_with_label"},"level_targets":{"rule":"نسب المستويات 20/30/30/20 بالدرجات","enforcement":"hard_when_conformant"},"areas_respected":{"rule":"درجات المحتوى 10/9/8/3","enforcement":"hard_when_conformant"}},"deviations_from_ministry":[{"case":"عدد أسئلة مختلف عن 21","app_behavior":"ينفّذ ويعلّم «مخالف لمواصفة الوزارة (21 بندًا / 30 درجة)»"},{"case":"محتوى واحد فقط","app_behavior":"ينفّذ ويعلّم «نطاق مخالف»، مع الحفاظ على نسب المستويات"},{"case":"صواب وخطأ","app_behavior":"يرفض ويقترح موضوعي بدلًا منه"}],"open_fields":[{"field":"عدد الأسئلة الموضوعية والمقالية كإجمالي","status":"غير مجموع في الوثيقة"},{"field":"مستوى كل بند على حدة","status":"غير منشور"},{"field":"عدد بدائل الاختيار من متعدد","status":"غير منشور"},{"field":"مواصفات الترم الثاني","status":"غير منشور"}],"checks":[{"id":"items","assert":"sum(level items) == 21"},{"id":"marks","assert":"sum(level marks) == 30"},{"id":"areas","assert":"sum(area marks) == 30"}],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry1/Term1/StudentBook/Christian_1sec_t1.pdf","total_pages":160,"read_from":"صفحة محتويات الفصل الدراسي الأول (ص 4 من ملف الـPDF) قرئت كصورة","units":[{"unit":"الوحدة الأولى: العقيدة","starts_page":5,"lessons":[{"title":"الله واحد مثلث الأقانيم","page":2},{"title":"طبيعة السيد المسيح له المجد","page":10},{"title":"تدبير الخلاص (التجسد والفداء)","page":20},{"title":"سر الإفخارستيا (تأسيسه - ممارسته في الكنيسة الأولى) (عقائديًا)","page":29},{"title":"الوحي في الكتاب المقدس","page":36},{"title":"القديسة مريم والدة الإله في الكتاب المقدس وتعليم الآباء","page":42}]},{"unit":"الوحدة الثانية: العبادة","starts_page":47,"lessons":[{"title":"معالم الطريق الروحي (محاسبة النفس - القراءات والتدريبات الروحية)","page":48},{"title":"فعالية الصلاة والصوم","page":57},{"title":"التوبة والإعتراف والتناول (روحيًا)","page":62},{"title":"محفوظات (مزامير وصلوات وأقوال الآباء)","page":72}]}],"note":"الفصل الدراسي الأول = وحدتان فقط (العقيدة 6 دروس، العبادة 4 دروس)؛ أرقام الصفحات هي أرقام الكتاب المطبوعة كما وردت في الفهرس","status":"مقروء"},"blueprint_type":"aggregate"}},{"subject_name":"التربية الدينية الإسلامية","grade":"الصف الثالث الإعدادي","academic_year":"2026-2027","system":"الإعدادية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"islamic-education_prep3_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الثالث الإعدادي","stage":"الإعدادية"},"subject":{"ar":"التربية الدينية الإسلامية"},"audiences":["التعليم العام"],"blueprint_type":"per_item","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Islamic__prep_all.pdf","document_pages":14,"read_from":"قراءة بصرية لصفحتي الجدول (ص 13-14)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":40,"duration_minutes":90,"items":20,"questions":20,"blueprint_type":"per_item","structure":{"questions":20,"format":"بوكليت: ورقة الأسئلة هي ورقة الإجابة","item_types":["اختيار من متعدد","مقال"]},"allowed_item_types":["اختيار من متعدد","مقال"],"types_not_in_spec":["صح وخطأ"],"cognitive_split_by_marks":{"تذكر":8,"فهم":12,"تطبيق":12,"مستويات عليا":8},"cognitive_percent":{"تذكر":20,"فهم":30,"تطبيق":30,"مستويات عليا":20},"note":"جدول مختلف عن الصفين الأول والثاني: عشرون سؤالًا مرقّمًا بدرجات جزئية بدل 5 أسئلة × 3 بنود"},"open_fields":["هل تُضاف أعمال سنة للصف الثالث كما في الأول والثاني (الوثيقة لا تذكرها في جدول الصف الثالث)"],"scope":{"default":"المقرر كاملًا كما في جدول المواصفات","units":[{"unit":"العقائد","marks":10,"items":4,"questions":"1-4"},{"unit":"القرآن الكريم (يلتزم الطلاب بحفظ الآيات والأحاديث المشروحة وتفسير ألفاظها)","marks":11,"items":5,"questions":"5-9"},{"unit":"العبادات","marks":7,"items":4,"questions":"10-12"},{"unit":"السير والشخصيات","marks":6,"items":4,"questions":"13-17"},{"unit":"قيم وأخلاق","marks":6,"items":3,"questions":"18-20"}]},"official_wording":["مواصفة امتحان التربية الدينية الإسلامية للصف الثالث الإعدادي (بوكليت) - الفصل الدراسي الأول - الزمن ساعة ونصف."],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Prepratory/Prepratory3/Term1/StudentBook/Islamic_religion_prep3_t1.pdf","read_from":"صفحة المحتويات في الكتاب، قرئت كصورة (ص 5)","total_pages":82,"units":[{"unit":"الوحدة الأولى: قيم الإسلام في بناء الفرد والمجتمع","starts_page":6,"sections":[{"section":"العقيدة: من أسماء الله الحسنى (الغفور)","page":6},{"section":"القرآن والتفسير: سورة الحشر (الآيات 1-10)","page":10},{"section":"من أحكام التجويد: المد المنفصل بسبب الهمزة","page":14},{"section":"العبادات: الغُسل","page":16},{"section":"السير والشخصيات: التخطيط والأخذ بالأسباب في حياة الرسول، الإمام أبو حنيفة النعمان","page":19},{"section":"القيم والأخلاق: المسلم مُثابِر على الطاعات","page":25}],"unit_review_page":28},{"unit":"الوحدة الثانية: الإسلام دين وحياة","starts_page":30,"sections":[{"section":"العقيدة: أقوال لا تنسجم مع أخلاق المؤمن","page":30},{"section":"القرآن والتفسير: سورة الحشر (الآيات 11-24)","page":35},{"section":"من أحكام التجويد: المد العارض للسكون","page":39},{"section":"العبادات: من مسائل الصلاة (الأوقات المنهي عن الصلاة فيها)","page":41},{"section":"السير والشخصيات: الشورى منهج حياة وبناء أمة، إمام دار الهجرة مالك بن أنس","page":44},{"section":"القيم والأخلاق: الثقة بالله طريق النجاح","page":51}],"unit_review_page":55},{"unit":"الوحدة الثالثة: تحمل المسؤولية في الإسلام","starts_page":57,"sections":[{"section":"العقيدة: الطواهر الكونية وتقوية الإيمان بالله","page":57},{"section":"القرآن والتفسير: سورة المجادلة (الآيات 1-10)","page":60},{"section":"من أحكام التجويد: المد اللازم","page":64},{"section":"العبادات: من فضائل الصيام وفوائده","page":66},{"section":"السير والشخصيات: وصية الرسول للجيوش، الإمام الشافعي","page":69},{"section":"القيم والأخلاق: المسؤولية في الإسلام","page":75}],"unit_review_page":78}],"final_review_page":79,"in_scope_term1":"الوحدات الثلاث"}}},{"subject_name":"التربية الدينية المسيحية","grade":"الصف الثالث الإعدادي","academic_year":"2026-2027","system":"الإعدادية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"christian-education_prep3_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الثالث الإعدادي","stage":"الإعدادية"},"subject":{"ar":"التربية الدينية المسيحية"},"audiences":["التعليم العام"],"blueprint_type":"per_item","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Christian_prep_all.pdf","document_pages":13,"read_from":"قراءة بصرية لصفحتي الجدول (ص 12-13)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":40,"final_marks":20,"duration_minutes":90,"items":20,"questions":20,"blueprint_type":"per_item","structure":{"questions":20,"format":"بوكليت","item_types":["اختيار من متعدد","مقال"]},"allowed_item_types":["اختيار من متعدد","مقال"],"types_not_in_spec":["صح وخطأ"],"cognitive_split_by_marks":{"تذكر":8,"فهم":12,"تطبيق":12,"مستويات عليا":8},"cognitive_percent":{"تذكر":20,"فهم":30,"تطبيق":30,"مستويات عليا":20},"marks_note":"تُقسم الدرجة النهائية على 2 وتصحح (20) درجة، طبقًا للقرار الوزاري رقم 360 لسنة 2018"},"open_fields":["هل 20 درجة تدخل المجموع مباشرة أم تُضاف لها أعمال سنة"],"scope":{"default":"المقرر كاملًا كما في جدول المواصفات","units":[{"unit":"العقائد","marks":10,"items":4,"questions":"1-4"},{"unit":"المحفوظات (يلتزم الطلاب بحفظ الآيات الواردة في الوحدات)","marks":11,"items":5,"questions":"5-9"},{"unit":"العبادات","marks":7,"items":4,"questions":"10-13"},{"unit":"شخصيات كتابية وتاريخية","marks":6,"items":4,"questions":"14-17"},{"unit":"قيم وأخلاق","marks":6,"items":3,"questions":"18-20"}]},"official_wording":["ملحوظة: تُقسم الدرجة النهائية على (2) وتصحح (20) درجة، طبقًا للقرار الوزاري رقم (360) لسنة 2018م."],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Prepratory/Prepratory3/Term1/StudentBook/Cristian_Prp3_Tr1.pdf","read_from":"صفحة المحتويات في الكتاب، قرئت كصورة (ص 6)","total_pages":82,"units":[{"unit":"الوحدة الأولى: دعوة الله لنا","starts_page":7,"sections":[{"section":"العقيدة","page":7},{"section":"المحفوظات","page":10},{"section":"العبادة","page":13},{"section":"شخصيات كتابية","page":18},{"section":"شخصيات تاريخية","page":22},{"section":"القيم والأخلاق","page":25}],"unit_review_page":29},{"unit":"الوحدة الثانية: دستور إيماننا","starts_page":31,"sections":[{"section":"العقيدة","page":31},{"section":"المحفوظات","page":35},{"section":"العبادة","page":37},{"section":"شخصيات كتابية","page":41},{"section":"شخصيات تاريخية","page":44},{"section":"القيم والأخلاق","page":47}],"unit_review_page":51},{"unit":"الوحدة الثالثة: الإيمان المسيحي والمسؤولية","starts_page":53,"sections":[{"section":"العقيدة","page":53},{"section":"المحفوظات","page":57},{"section":"العبادة","page":59},{"section":"شخصيات كتابية","page":62},{"section":"شخصيات تاريخية","page":66},{"section":"القيم والأخلاق","page":70}],"unit_review_page":74}],"final_review_page":75,"in_scope_term1":"الوحدات الثلاث"}}},{"subject_name":"الدراسات الاجتماعية","grade":"الصف الثالث الإعدادي","academic_year":"2026-2027","system":"الإعدادية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"social-studies_prep3_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الثالث الإعدادي","stage":"الإعدادية"},"subject":{"ar":"الدراسات الاجتماعية"},"audiences":["التعليم العام"],"blueprint_type":"per_item","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Social_studies_prep_all.pdf","document_pages":10,"read_from":"طبقة نص مقروءة، جدول مواصفات الصف الثالث (ص 6)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":40,"final_marks":20,"marks_note":"الوثيقة تنص: تقسم الدرجة 40÷2 = 20 درجة","duration_minutes":120,"blueprint_type":"per_item","structure":{"questions":4,"objective_percent":30,"essay_percent":70,"objective_type":"اختيار من متعدد","essay_type":"مقالي قصير","format":"بوكليت"},"allowed_item_types":["اختيار من متعدد","مقالي قصير"],"types_not_in_spec":["صح وخطأ"],"cognitive_split_by_marks":{"فهم":14,"تطبيق ومهارة":14,"مستويات عليا":12},"note":"الجدول يعطي 40 درجة كمجموع، والدرجة النهائية 20 بعد القسمة على 2 — تعارض حسابي مسجّل في open_fields"},"scope":{"default":"الوحدات الأربع كاملة","units":[{"unit":"الوحدة الأولى: الملامح الطبيعية والحضارية لقارات العالم الجديد","weight_percent":27,"marks":10,"levels":{"فهم":4,"تطبيق ومهارة":4,"مستويات عليا":2},"lessons":["الدرس الأول: موقع ومظاهر سطح قارات العالم الجديد","الدرس الثاني: الحضارات القديمة في الأمريكتين","الدرس الثالث: الكشوف الجغرافية لقارات العالم الجديد"]},{"unit":"الوحدة الثانية: مصر في عصر محمد علي وخلفائه","weight_percent":26,"marks":10,"levels":{"فهم":3,"تطبيق ومهارة":3,"مستويات عليا":4},"lessons":["الدرس الأول: تولية محمد علي حكم مصر وتثبيت دعائم حكمه","الدرس الثاني: محمد علي وبناء دولة مصر الحديثة","الدرس الثالث: مصر في عصر خلفاء محمد علي"]},{"unit":"الوحدة الثالثة: النظم البيئية في قارات العالم الجديد","weight_percent":27,"marks":10,"levels":{"فهم":4,"تطبيق ومهارة":4,"مستويات عليا":2},"lessons":["الدرس الأول: نظم الغابات والحشائش في قارات العالم الجديد","الدرس الثاني: النظم البيئية الصحراوية والمائية في قارات العالم الجديد","الدرس الثالث: التغير المناخي وتأثيره على النظم البيئية"]},{"unit":"الوحدة الرابعة: الحركة الوطنية في مواجهة الاحتلال البريطاني","weight_percent":20,"marks":10,"levels":{"فهم":3,"تطبيق ومهارة":3,"مستويات عليا":4},"lessons":["الدرس الأول: الثورة العرابية وبداية الاحتلال البريطاني لمصر","الدرس الثاني: كفاح الحركة الوطنية وبناء الوعي الوطني (مصطفى كامل ومحمد فريد)"]}],"totals":{"marks":40,"weight_percent":100,"levels":{"فهم":14,"تطبيق ومهارة":14,"مستويات عليا":12}}},"official_wording":["الزمن المخصص لالمتحان لصفوف المرحلة الإعدادية (الأول – الثاني - الثالث) ساعتان.","تتنوع الاسئلة ما بين اسئلة موضوعية (اختيار من متعدد) بنسبة 30% والاسئلة المقالية القصيرة بنسبة 70%.","تكون الورقه الامتحانية للصفوف الثالث (أول - ثاني - ثالث) اعدادى على صورة بوكليت (ورقة الاسئلة هى ورقة الإجابة ويراع ترك مسافات مناسبة للإجابة).","المعلومة الإثرائية لا تدخل في أسئلة الامتحان كما أن (الأرقام – الإحصائيات – التواريخ) ليست أهدافا إختبارية."],"open_fields":["لماذا 40 درجة ثم القسمة على 2 بدلًا من 20 مباشرة","هل الدرجة المحتسبة 20 تدخل المجموع أم تُضاف لها أعمال سنة","عدد الأسئلة الكلي بالضبط وتوزيع درجات الجزئيات"],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Prepratory/Prepratory3/Term1/StudentBook/Social_studies_prep3_t1.pdf","read_from":"صفحة المحتويات في الكتاب، قرئت كصورة (ص 5-6 من ملف الكتاب)","total_pages":113,"units":[{"unit":"الوحدة الأولى: الملامح الطبيعية والحضارية لقارات العالم الجديد","starts_page":10,"lessons":[{"lesson":"موقع ومظاهر سطح قارات العالم الجديد","page":10},{"lesson":"الحضارات القديمة في الأمريكتين","page":20},{"lesson":"الكشوف الجغرافية لقارات العالم الجديد","page":26}],"unit_review_page":34},{"unit":"الوحدة الثانية: مصر في عصر محمد علي وخلفائه","starts_page":38,"lessons":[{"lesson":"تولية محمد علي حكم مصر وتثبيت دعائم حكمه","page":38},{"lesson":"محمد علي وبناء الدولة الحديثة في مصر","page":44},{"lesson":"مصر في عصر خلفاء محمد علي","page":52}],"unit_review_page":60},{"unit":"الوحدة الثالثة: النظم البيئية في قارات العالم الجديد","starts_page":64,"lessons":[{"lesson":"نظم الغابات والحشائش في قارات العالم الجديد","page":64},{"lesson":"النظم البيئية الصحراوية والمائية في قارات العالم الجديد","page":72},{"lesson":"التغير المناخي وتأثيره على النظم البيئية","page":80}],"unit_review_page":88},{"unit":"الوحدة الرابعة: الحركة الوطنية في مواجهة الاحتلال البريطاني","starts_page":92,"lessons":[{"lesson":"الثورة العرابية وبداية الاحتلال البريطاني لمصر","page":92},{"lesson":"كفاح الحركة الوطنية وبناء الوعي الوطني (مصطفى كامل ومحمد فريد)","page":100}],"unit_review_page":106}],"final_review_page":108,"in_scope_term1":"الوحدات الأربع كلها في الترم الأول","note":"كل وحدة تنتهي بتقييم ختامي، والكتاب ينتهي بمراجعة عامة على الفصل الدراسي الأول"}}},{"subject_name":"الكمبيوتر وتكنولوجيا المعلومات والاتصالات","grade":"الصف الثالث الإعدادي","academic_year":"2026-2027","system":"الإعدادية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"ict_prep3_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الثالث الإعدادي","stage":"الإعدادية"},"subject":{"ar":"الكمبيوتر وتكنولوجيا المعلومات والاتصالات"},"audiences":["التعليم العام"],"blueprint_type":"per_item","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Ict_prep_all.pdf","document_pages":9,"read_from":"قراءة بصرية لصفحة الجدول (ص 8)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":"غير مقروء (الجدول يعطي درجات جزئية كسرية 0.25 و0.5 و0.75 و1 و1.25 و1.5)","duration_minutes":null,"blueprint_type":"per_item","structure":{"item_types":["اختيار إجابة","إنتاج إجابة"]},"allowed_item_types":["اختيار إجابة","إنتاج إجابة"],"types_not_in_spec":["صح وخطأ"],"cognitive_split_by_marks":"درجات كسرية لكل مفردة: تذكر 0.25 لكل مفردة، فهم 0.25/0.75، تطبيق 0.5/1/1.5، عليا 0.5/1/1.5","note":"الجدول يعطي درجة المحتوى لكل فرع (1.5 و0.5 و1.25) ومجموع الدرجات لم يظهر في الصفحة المقروءة"},"open_fields":["مجموع الدرجات الكلي للورقة","الزمن الرسمي","عدد الأسئلة الرسمي","كيف تُجمع الدرجات الكسرية"],"scope":{"default":"المقرر كاملًا كما في جدول المواصفات","units":[{"unit":"الوحدة الأولى: الذكاء الاصطناعي ولغات البرمجة","content_marks":1.5,"lessons":["التفكير الحاسوبي وحل المشكلات","خوارزميات الذكاء الاصطناعي","السلاسل والقوائم Lists and strings في لغة Python","الدوال ذات المعاملات في Python","معالجة أخطاء مدخلات المستخدم في Python"]},{"unit":"الوحدة الثانية: الذكاء الاصطناعي والأمن السيبراني","content_marks":1.25,"lessons":["التنبؤ باستخدام نموذج الذكاء الاصطناعي","الذكاء الاصطناعي وحقوق الملكية الفكرية"]}]},"official_wording":["وعلى أن يتم حساب الدرجة النهائية للمادة في ضوء النهاية العظمى الحالية للمادة الدراسية كما جاء بالقرار (137) 2024/8/12."],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Prepratory/Prepratory3/Term1/StudentBook/ICT_ARABIC_Prp3_TR1.pdf","read_from":"فهرس الموضوعات في الكتاب، قرئت كصورة (ص 3)","total_pages":96,"units":[{"unit":"الوحدة الأولى: الذكاء الاصطناعي ولغات البرمجة","starts_page":4,"lessons":[{"lesson":"التفكير الحاسوبي وحل المشكلات","page":5},{"lesson":"خوارزميات الذكاء الاصطناعي","page":18},{"lesson":"السلاسل النصية Strings والقوائم Lists في لغة Python","page":31},{"lesson":"الدوال ذات المعاملات في لغة Python","page":43},{"lesson":"معالجة أخطاء مدخلات المستخدم في لغة Python","page":53}]},{"unit":"الوحدة الثانية: الذكاء الاصطناعي والأمن السيبراني","starts_page":64,"lessons":[{"lesson":"التنبؤ باستخدام نموذج الذكاء الاصطناعي","page":65},{"lesson":"الذكاء الاصطناعي وحقوق الملكية الفكرية","page":76},{"lesson":"الوعي السيبراني والألعاب الإلكترونية الخطرة","page":81},{"lesson":"الذكاء الاصطناعي والتزييف العميق (Deepfake)","page":87}]}],"in_scope_term1":"الوحدتان"}}},{"subject_name":"التربية الدينية الإسلامية","grade":"الصف الثالث الابتدائي","academic_year":"2026-2027","system":"الابتدائية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"islamic-education_prim3_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الثالث الابتدائي","stage":"الابتدائية"},"subject":{"ar":"التربية الدينية الإسلامية"},"audiences":["التعليم العام"],"blueprint_type":"aggregate","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Islamic_prim_3_4_5_6.pdf","document_pages":7,"read_from":"قراءة بصرية لجدول المواصفة الخاص بالصف داخل ملف PDF (الجدول غير قابل للاستخراج كنص)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":60,"duration_minutes":90,"blueprint_type":"aggregate","cognitive_percent":{"تذكر":50,"فهم":30,"تطبيق":10,"مستويات عليا":10},"note":"النسب المعرفية مطبوعة في كل جدول: تذكر 50%، فهم 30%، تطبيق 10%، مستويات عليا 10%","structure":{"questions":5,"question_basis":"سؤال لكل محور محتوى (أ/ب)","items_total":20,"items_by_level":{"تذكر":10,"فهم":5,"تطبيق":3,"مستويات عليا":2},"marks_by_level":{"تذكر":15,"فهم":9,"تطبيق":4,"مستويات عليا":2}},"total_marks_note":"الورقة مطبوعة على 30 درجة، والملاحظة في الجدول: «تصحح الورقة الامتحانية من (30) ثم تضرب في (2)» — أي 60 درجة نهائية","marks_printed":30,"allowed_item_types":["مقال","موضوعي"],"types_not_in_spec":["صح وخطأ"],"content_distribution":[{"content":"العقائد","marks":5,"items":3},{"content":"القرآن الكريم","marks":8,"items":4},{"content":"العبادات","marks":5,"items":4},{"content":"سير وشخصيات","marks":7,"items":5},{"content":"القيم والأخلاق","marks":5,"items":4}],"content_distribution_note":"من صف «المجموع» في جدول المواصفة: 20 بندًا و30 درجة موزعة على 5 محاور","school_work":"غير منشور في المواصفة (الدرجة النهائية = 30 × 2)"},"open_fields":[],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Primary/Primary3/Term1/StudentBook/Islamic_religion_prim3_t1.pdf","total_pages":88,"read_from":"فهرس الكتاب (ص 5-6 من ملف الـPDF) قرئ كصور؛ الكتاب مقسّم ثلاث وحدات كل وحدة بصفحة افتتاحية","units":[{"unit":"الوحدة الأولى: الثقة بالله","starts_page":7,"lessons":[{"axis":"المقدمة","title":"أركان الإيمان","page":8},{"axis":"القرآن والتفسير","title":"سورة الغاشية","page":14},{"axis":"العبادات","title":"صلاة الجمعة","page":17},{"axis":"السير والشخصيات","title":"عام الحزن","page":19},{"axis":"السير والشخصيات","title":"نبي الله زكريا","page":22},{"axis":"القيم والأخلاق","title":"الثقة بالله","page":25},{"title":"مراجعة على الوحدة الأولى","page":28}]},{"unit":"الوحدة الثانية: الإيمان والمحبة","starts_page":30,"lessons":[{"axis":"المقدمة","title":"بين الإسلام والإيمان","page":31},{"axis":"القرآن والتفسير","title":"سورة الأعلى","page":35},{"axis":"العبادات","title":"صلاة العيدين","page":39},{"axis":"السير والشخصيات","title":"رحلة النبي إلى الطائف ودعوة أهلها","page":43},{"axis":"السير والشخصيات","title":"نبي الله عيسى","page":48},{"axis":"القيم والأخلاق","title":"من صفات المؤمن: المحبة","page":52},{"title":"مراجعة على الوحدة الثانية","page":56}]},{"unit":"الوحدة الثالثة: الإيمان والصداقة","starts_page":58,"lessons":[{"axis":"المقدمة","title":"من أركان الإيمان: الإيمان بالله","page":59},{"axis":"القرآن والتفسير","title":"سورة الطارق","page":63},{"axis":"العبادات","title":"شروط صحة الصلاة","page":67},{"axis":"السير والشخصيات","title":"الإسراء والمعراج","page":72},{"axis":"السير والشخصيات","title":"أبو بكر الصديق","page":77},{"axis":"القيم والأخلاق","title":"الصداقة","page":80},{"title":"مراجعة على الوحدة الثالثة","page":83},{"title":"تقييمات الفصل الدراسي الأول","page":85}]}],"note":"كل وحدة بتبدأ بصفحة افتتاحية فيها أهداف الوحدة ودروسها؛ أرقام الصفحات من الفهرس المطبوع","status":"مقروء"},"official_wording":["الزمن: ساعة ونصف.","ملاحظة: بناءً على القرار الوزاري (136) بتاريخ 2024/8/12م، تصحح الورقة الامتحانية من (30) ثم تضرب في (2).","النسب المئوية للمستويات المعرفية: تذكر 50%، فهم 30%، تطبيق 10%، مستويات عليا 10%."]}},{"subject_name":"التربية الدينية المسيحية","grade":"الصف الثالث الابتدائي","academic_year":"2026-2027","system":"الابتدائية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"christian-education_prim3_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الثالث الابتدائي","stage":"الابتدائية"},"subject":{"ar":"التربية الدينية المسيحية"},"audiences":["التعليم العام"],"blueprint_type":"aggregate","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Christian_prim_3_4_5_6.pdf","document_pages":9,"read_from":"قراءة بصرية لجدول المواصفة الخاص بالصف داخل ملف PDF (الجدول غير قابل للاستخراج كنص)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":60,"duration_minutes":90,"blueprint_type":"aggregate","cognitive_percent":{"تذكر":50,"فهم":30,"تطبيق":10,"مستويات عليا":10},"note":"النسب المعرفية مطبوعة في كل جدول: تذكر 50%، فهم 30%، تطبيق 10%، مستويات عليا 10%","structure":{"questions":5,"question_basis":"سؤال لكل محور محتوى (أ/ب)","items_total":20,"items_by_level":{"تذكر":10,"فهم":5,"تطبيق":3,"مستويات عليا":2},"marks_by_level":{"تذكر":15,"فهم":9,"تطبيق":4,"مستويات عليا":2}},"total_marks_note":"الورقة مطبوعة على 30 درجة، والملاحظة في الجدول: «تصحح الورقة الامتحانية من (30) ثم تضرب في (2)» — أي 60 درجة نهائية","marks_printed":30,"allowed_item_types":["مقال","موضوعي"],"types_not_in_spec":["صح وخطأ"],"content_distribution":[{"content":"العقائد","marks":5,"items":3},{"content":"المحفوظات","marks":8,"items":4},{"content":"العبادات","marks":5,"items":4},{"content":"شخصيات كتابية وتاريخية","marks":7,"items":5},{"content":"القيم والأخلاق","marks":5,"items":4}],"content_distribution_note":"من صف «المجموع» في جدول المواصفة: 20 بندًا و30 درجة موزعة على 5 محاور","school_work":"غير منشور في المواصفة (الدرجة النهائية = 30 × 2)"},"open_fields":[],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Primary/Primary3/Term1/StudentBook/Cristian_religion_prim3_t1.pdf","total_pages":88,"read_from":"صفحة محتويات الكتاب (ص 4 من ملف الـPDF)","units":[{"unit":"الوحدة الأولى: تدبير الله لنا","starts_page":6,"lessons":[{"axis":"العقيدة","title":"آدم وحواء","page":6},{"axis":"المحفوظات","title":"بعض الآيات الذهبية","page":10},{"axis":"العبادة","title":"التناول - خميس العهد","page":13},{"axis":"شخصيات كتابية","title":"حياة يوسف الصديق (1) - الطفولة","page":17},{"axis":"شخصيات تاريخية","title":"الرعاة والمجوس","page":22},{"axis":"القيم والأخلاق","title":"الثقة بالله - دانيال في جب الأسود","page":27},{"title":"مراجعة على الوحدة الأولى","page":31},{"title":"مشروع جماعي","page":31}]},{"unit":"الوحدة الثانية: الرب يسوع على أرضنا","starts_page":33,"lessons":[{"axis":"العقيدة","title":"سلطان الرب يسوع على الأمراض - شفاء مريض بيت حسدا","page":33},{"axis":"المحفوظات","title":"بعض الآيات الذهبية","page":37},{"axis":"العبادة","title":"الصوم - دانيال والفتية الثلاثة","page":40},{"axis":"شخصيات كتابية","title":"حياة يوسف الصديق (2) - في السجن","page":44},{"axis":"شخصيات تاريخية","title":"العائلة المقدسة في مصر","page":49},{"axis":"القيم والأخلاق","title":"المحبة - عنقود العنب","page":54},{"title":"مراجعة على الوحدة الثانية","page":58},{"title":"مشروع جماعي","page":58}]},{"unit":"الوحدة الثالثة: المحبة والعطاء","starts_page":60,"lessons":[{"axis":"العقيدة","title":"سلطان الرب يسوع على الموت","page":60},{"axis":"المحفوظات","title":"بعض الآيات الذهبية","page":64},{"axis":"العبادة","title":"محبة الله والقريب - السامري الصالح","page":66},{"axis":"شخصيات كتابية","title":"حياة يوسف الصديق (3) - في قصر فرعون","page":70},{"axis":"شخصيات تاريخية","title":"القديس باخوميوس - الجندي الذي أحب المسيح","page":75},{"axis":"القيم والأخلاق","title":"الصداقة - داود ويوناثان","page":79},{"title":"مراجعة على الوحدة الثالثة","page":83},{"title":"مشروع جماعي","page":83},{"title":"اختبارات على الفصل الدراسي الأول","page":84}]}],"note":"كل وحدة بنفس النسق: العقيدة / المحفوظات / العبادة / شخصيات كتابية / شخصيات تاريخية / القيم والأخلاق","status":"مقروء"},"official_wording":["الزمن: ساعة ونصف.","ملاحظة: بناءً على القرار الوزاري (136) بتاريخ 2024/8/12م، تصحح الورقة الامتحانية من (30) ثم تضرب في (2).","النسب المئوية للمستويات المعرفية: تذكر 50%، فهم 30%، تطبيق 10%، مستويات عليا 10%."]}},{"subject_name":"علم النفس والاجتماع","grade":"الصف الثالث الثانوي","academic_year":"2026-2027","system":"general","source_label":"كتاب «علم النفس والاجتماع - الصف الثالث الثانوي» — غلاف الكتاب يحمل تاريخ 2020-2021 ولجنة تعديل 2016-2017: كتاب قديم معاد استخدامه في 2026-2027 بلا مواصفة جديدة","source_url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry3/Term1/StudentBook/Psychology_Sociology_Sec3.pdf","spec":{"schema":"zm-academy/exam-spec@1","pair":{"subject":"علم النفس والاجتماع","subject_key":"psychology-sociology","grade":"الصف الثالث الثانوي","grade_key":"sec3","term":"الفصل الدراسي الأول","year":"2026-2027"},"blueprint_type":"book_structure","paper":{"status":"غير منشور","evidence":"لا توجد مواصفة ورقة امتحان لعلم النفس والاجتماع للصف الثالث الثانوي في مكتبة الوزارة الإلكترونية (books.json: 597 مدخلًا، ولا مدخل لهذا الزوج)، ولا توجد أي مواصفة لأي مادة في الصف الثالث الثانوي","index_url":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"textbook":{"title":"علم النفس والاجتماع - الصف الثالث الثانوي","url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry3/Term1/StudentBook/Psychology_Sociology_Sec3.pdf","total_pages":121,"edition_note":"غلاف الكتاب يحمل تاريخ 2020-2021 ولجنة تعديل 2016-2017: كتاب قديم معاد استخدامه في 2026-2027 بلا مواصفة جديدة","read_from":"صفحة المحتويات داخل الكتاب (طبقة نص مقروءة)"},"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry3/Term1/StudentBook/Psychology_Sociology_Sec3.pdf","sections":[{"section":"علم النفس","units":[{"unit":"الوحدة الأولى: الذكاء والتعلم","starts_page":2,"chapters":[{"chapter":"الذكاء الواحد والذكاءات المتعددة","page":5},{"chapter":"نظريات التعلم وتطبيقاتها التربوية","page":10},{"chapter":"مبادئ التعلم الجيد وأسس الاستذكار الفعال","page":19}]},{"unit":"الوحدة الثانية: النمو الإنساني","starts_page":26,"chapters":[{"chapter":"النمو: تعريفه ومبادئه والعوامل المؤثرة فيه","page":28},{"chapter":"النمو في مرحلة الطفولة (الرضاعة - المبكرة - الوسطى - المتأخرة)","page":33},{"chapter":"النمو في مرحلة المراهقة","page":41}]},{"unit":"الوحدة الثالثة: الشخصية وأساليب التوافق النفسي والاجتماعي","starts_page":49,"chapters":[{"chapter":"الشخصية","page":51},{"chapter":"الاتجاهات والقيم","page":56},{"chapter":"أساليب التوافق","page":62},{"chapter":"أساليب حل الصراعات ومواجهة الإحباطات","page":67}]}]},{"section":"علم الاجتماع","units":[{"unit":"الوحدة الأولى: نظرية علم الاجتماع والعمليات الاجتماعية","starts_page":74,"chapters":[{"chapter":"النظرية الاجتماعية: بناؤها ووظائفها","page":75},{"chapter":"التفاعل الاجتماعي والعلاقات الاجتماعية","page":78},{"chapter":"العمليات الاجتماعية","page":81},{"chapter":"الظاهرة الاجتماعية","page":85}]},{"unit":"الوحدة الثانية: علم الاجتماع وقضايا التنمية","starts_page":88,"chapters":[{"chapter":"علاقة علم الاجتماع بالعلوم الأخرى","page":89},{"chapter":"الثقافة من منظور علم الاجتماع","page":93},{"chapter":"ثقافة العمل التطوعي","page":95},{"chapter":"ثقافة العمل الحر","page":98}]},{"unit":"الوحدة الثالثة: علم الاجتماع وبعض القضايا المجتمعية","starts_page":102,"chapters":[{"chapter":"توظيف البحوث الاجتماعية في خدمة قضايا التنمية","page":103},{"chapter":"العولمة","page":105},{"chapter":"التطرف","page":108}]}]}],"totals":{"units":6,"chapters":21,"psychology_chapters":10,"sociology_chapters":11}},"suggested_paper":{"status":"اقتراح غير رسمي - ليس منشورًا من الوزارة","basis":"مقترح مبني على شكل ورقة الصف الثاني الثانوي لنفس المادة في 2026-2027 (30 درجة، 23 جزئية، blueprint_type=per_item) + توزيع أبواب الكتاب","total_marks":30,"duration_minutes":120,"question_count":23,"split":[{"section":"علم النفس","marks":15,"items":12},{"section":"علم الاجتماع","marks":15,"items":11}],"allowed_types":["اختيار من متعدد","إكمال","مزاوجة","صح وخطأ (مستبعد بقرار المستخدم)","أسئلة مقالية قصيرة"],"user_rule":"لا أسئلة صح وخطأ إطلاقًا","note":"الأرقام هنا اجتهاد للتخطيط فقط، وليست مواصفة وزارية؛ لا تُقدَّم للطلاب كأنها رسمية"},"open_fields":["الدرجة الكلية الرسمية","زمن الامتحان الرسمي","عدد الأسئلة الرسمي","توزيع الدرجات على الأبواب","هل المادة داخل المجموع أم لا في نظام 2026-2027 للصف الثالث"],"sources":{"library":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/books.json","book_index":"https://ellibrary.moe.gov.eg/Books/Books-sec/books.json"}}},{"subject_name":"التربية الدينية الإسلامية","grade":"الصف الثاني الإعدادي","academic_year":"2026-2027","system":"الإعدادية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"islamic-education_prep2_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الثاني الإعدادي","stage":"الإعدادية"},"subject":{"ar":"التربية الدينية الإسلامية"},"audiences":["التعليم العام"],"blueprint_type":"per_item","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Islamic__prep_all.pdf","document_pages":14,"read_from":"قراءة بصرية لصفحة جدول المواصفات (صفحة الصورة)؛ الأرقام كلها مطبوعة في الجدول (ص 11-12، جدولا الصف الأول والثاني متطابقان في الأرقام)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":30,"duration_minutes":90,"items":15,"questions":5,"blueprint_type":"per_item","structure":{"questions":5,"items_per_question":3,"marks_per_question":6,"item_types":["اختيار من متعدد","مقال"]},"allowed_item_types":["اختيار من متعدد","مقال"],"types_not_in_spec":["صح وخطأ"],"cognitive_split_by_marks":{"تذكر":6,"فهم":9,"تطبيق":9,"مستويات عليا":6},"cognitive_percent":{"تذكر":20,"فهم":30,"تطبيق":30,"مستويات عليا":20},"coursework":"القرار الوزاري 137 بتاريخ 2024/8/12: تصحح الورقة من 30 ثم تضاف 70 درجة أعمال سنة لتصبح درجة الطالب 100"},"open_fields":["عناوين الدروس داخل كل مجال (الجدول يذكر المجالات فقط لا الدروس)"],"scope":{"default":"المقرر كاملًا كما في جدول المواصفات","units":[{"unit":"عقائد","marks":6,"items":3},{"unit":"القرآن الكريم","marks":6,"items":3},{"unit":"عبادات","marks":6,"items":3},{"unit":"السير والشخصيات","marks":6,"items":3},{"unit":"قيم وأخلاق","marks":6,"items":3}]},"official_wording":["بناء على القرار الوزارى (137) بتاريخ 2024/8/12م، تصحح الورقة الامتحانية من (30) ثم تضاف (70 درجة) أعمال السنة لتصبح درجة الطالب (100).","أن تقيس أسئلة الامتحان محتوى المقرر الدراسي في مادة التربية الإسلامية للفصل الدراسي الأول بمجالاته كافة وفق أوزانها."],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Prepratory/Prepratory2/Term1/StudentBook/Islamic_religion_prep2_t1.pdf","read_from":"صفحة المحتويات في الكتاب، قرئت كصورة (ص 4)","total_pages":80,"units":[{"unit":"الوحدة الأولى: بناء المجتمع المسلم","starts_page":6,"sections":[{"section":"العقيدة: من أسماء الله (الغني)","page":6},{"section":"القرآن والتفسير: سورة المنافقون","page":9},{"section":"من أحكام التجويد: التفخيم والترقيق","page":12},{"section":"العبادات: يُسر الإسلام في الصلاة","page":14},{"section":"السير والشخصيات: أعمال الرسول في المدينة، السيدة فاطمة الزهراء","page":18},{"section":"القيم والأخلاق: المسلم مُهذَّب النفس","page":25}],"unit_review_page":28},{"unit":"الوحدة الثانية: العفة والسماحة","starts_page":31,"sections":[{"section":"العقيدة: الإيمان بالقضاء والقدر","page":31},{"section":"القرآن والتفسير: سورة الجمعة (الآيات 1-8)","page":35},{"section":"من أحكام التجويد: أحكام النون الساكنة والتنوين (الإظهار والإدغام)","page":38},{"section":"العبادات: الصلوات ذوات الأسباب","page":40},{"section":"السير والشخصيات: المواطنة في مدينة الرسول، أم المؤمنين عائشة بنت أبي بكر","page":43},{"section":"القيم والأخلاق: المسلم عفيف اللسان","page":51}],"unit_review_page":54},{"unit":"الوحدة الثالثة: التوحيد","starts_page":57,"sections":[{"section":"العقيدة: التوحيد أساس الحرية","page":57},{"section":"القرآن والتفسير: سورة الجمعة (الآيات 9-11)","page":60},{"section":"من أحكام التجويد: أحكام النون الساكنة والتنوين (الإقلاب والإخفاء)","page":63},{"section":"العبادات: من أحكام الصيام","page":65},{"section":"السير والشخصيات: أحداث السنتين السابعة والثامنة للهجرة، أم المؤمنين أم سلمة","page":69},{"section":"القيم والأخلاق: المسلم مُتسامح مع الآخر","page":75}],"unit_review_page":78}],"in_scope_term1":"الوحدات الثلاث","note":"لا توجد مراجعة عامة في هذه الطبعة"}}},{"subject_name":"التربية الدينية المسيحية","grade":"الصف الثاني الإعدادي","academic_year":"2026-2027","system":"الإعدادية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"christian-education_prep2_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الثاني الإعدادي","stage":"الإعدادية"},"subject":{"ar":"التربية الدينية المسيحية"},"audiences":["التعليم العام"],"blueprint_type":"per_item","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Christian_prep_all.pdf","document_pages":13,"read_from":"قراءة بصرية لصفحة جدول المواصفات (صفحة الصورة)؛ الأرقام كلها مطبوعة في الجدول (ص 10-11)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":30,"duration_minutes":90,"items":15,"questions":5,"blueprint_type":"per_item","structure":{"questions":5,"items_per_question":3,"marks_per_question":6,"item_types":["اختيار من متعدد","مقال"]},"allowed_item_types":["اختيار من متعدد","مقال"],"types_not_in_spec":["صح وخطأ"],"cognitive_split_by_marks":{"تذكر":6,"فهم":9,"تطبيق":9,"مستويات عليا":6},"cognitive_percent":{"تذكر":20,"فهم":30,"تطبيق":30,"مستويات عليا":20},"coursework":"القرار 137 بتاريخ 2024/8/12: تصحح من 30 ثم تضاف 70 أعمال سنة = 100، ثم درجة الطالب × 40 على 100"},"open_fields":["عناوين الدروس داخل كل محور"],"scope":{"default":"المقرر كاملًا كما في جدول المواصفات","units":[{"unit":"عقائد","marks":6,"items":3},{"unit":"محفوظات","marks":6,"items":3},{"unit":"عبادات","marks":6,"items":3},{"unit":"شخصيات كتابية وتاريخية","marks":6,"items":3},{"unit":"قيم وأخلاق","marks":6,"items":3}]},"official_wording":["بناء على القرار الوزارى (137) بتاريخ 2024/8/12 م، تصحح الورقة الامتحانية من (30) ثم تضاف (70 درجة) أعمال السنة لتصبح درجة الطالب (100)، ثم تطبق المعادلة التالية: درجة الطالب × 40 على 100 = الدرجة الفعلية الحاصل عليها الطالب."],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Prepratory/Prepratory2/Term1/StudentBook/Cristian_religion_prep2_t1.pdf","read_from":"صفحة المحتويات في الكتاب، قرئت كصورة (ص 6)","total_pages":98,"units":[{"unit":"الوحدة الأولى: عناية الله بنا","starts_page":7,"sections":[{"section":"العقيدة","page":7},{"section":"المحفوظات","page":12},{"section":"العبادة","page":16},{"section":"شخصيات كتابية","page":22},{"section":"شخصيات تاريخية","page":26},{"section":"القيم والأخلاق","page":31}],"unit_review_page":35},{"unit":"الوحدة الثانية: الإيمان والطاعة","starts_page":37,"sections":[{"section":"العقيدة","page":37},{"section":"المحفوظات","page":42},{"section":"العبادة","page":46},{"section":"شخصيات كتابية","page":50},{"section":"شخصيات تاريخية","page":54},{"section":"القيم والأخلاق","page":58}],"unit_review_page":62},{"unit":"الوحدة الثالثة: الإيمان في مواجهة التحديات","starts_page":64,"sections":[{"section":"العقيدة","page":64},{"section":"المحفوظات","page":69},{"section":"العبادة","page":72},{"section":"شخصيات كتابية","page":78},{"section":"شخصيات تاريخية","page":82},{"section":"القيم والأخلاق","page":87}],"unit_review_page":91}],"final_review_page":92,"in_scope_term1":"الوحدات الثلاث"}}},{"subject_name":"الدراسات الاجتماعية","grade":"الصف الثاني الإعدادي","academic_year":"2026-2027","system":"الإعدادية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"social-studies_prep2_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الثاني الإعدادي","stage":"الإعدادية"},"subject":{"ar":"الدراسات الاجتماعية"},"audiences":["التعليم العام"],"blueprint_type":"per_item","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Social_studies_prep_all.pdf","document_pages":10,"read_from":"طبقة نص مقروءة، جدول مواصفات الصف الثاني (ص 5)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":30,"duration_minutes":120,"items":"غير محدد بعدد؛ الوزارة تحدد 4 أسئلة متنوعة","blueprint_type":"per_item","structure":{"questions":4,"objective_percent":30,"essay_percent":70,"objective_type":"اختيار من متعدد","essay_type":"مقالي قصير","format":"بوكليت: ورقة الأسئلة هي ورقة الإجابة مع مسافات كافية"},"allowed_item_types":["اختيار من متعدد","مقالي قصير"],"types_not_in_spec":["صح وخطأ"],"cognitive_split_by_marks":{"فهم":11,"تطبيق ومهارة":11,"مستويات عليا":8},"note":"الدرجة 30 على 4 أسئلة: 30% موضوعي و70% مقالي؛ التوزيع المعرفي مطبوع لكل وحدة"},"scope":{"default":"الوحدات الأربع كاملة","units":[{"unit":"الوحدة الأولى: الملامح الطبيعية لقارتي آسيا وأوروبا","weight_percent":21,"marks":6,"levels":{"فهم":2,"تطبيق ومهارة":2,"مستويات عليا":2},"lessons":["الدرس الأول: موقع ومظاهر سطح قارتي آسيا وأوروبا","الدرس الثاني: المعادن ومصادر الطاقة في قارتي آسيا وأوروبا"]},{"unit":"الوحدة الثانية: الحضارات القديمة في قارة آسيا وعلاقتها بمصر","weight_percent":34,"marks":11,"levels":{"فهم":4,"تطبيق ومهارة":4,"مستويات عليا":3},"lessons":["الدرس الأول: نماذج للحضارات القديمة بالشرق الأدنى","الدرس الثاني: نماذج لحضارات بلاد اليمن القديم","الدرس الثالث: نماذج للحضارات القديمة بالشرق الأقصى","الدرس الرابع: الحضارة الإسلامية"]},{"unit":"الوحدة الثالثة: النظم البيئية في قارتي آسيا وأوروبا","weight_percent":26,"marks":8,"levels":{"فهم":3,"تطبيق ومهارة":3,"مستويات عليا":2},"lessons":["الدرس الأول: نظم الغابات في قارتي آسيا وأوروبا","الدرس الثاني: نظم الحشائش ونظم الصحاري في قارتي آسيا وأوروبا","الدرس الثالث: النظم البيئية المائية في قارتي آسيا وأوروبا"]},{"unit":"الوحدة الرابعة: الحضارات القديمة في قارة أوروبا وعلاقتها بمصر","weight_percent":19,"marks":5,"levels":{"فهم":2,"تطبيق ومهارة":2,"مستويات عليا":1},"lessons":["الدرس الأول: الحضارة اليونانية","الدرس الثاني: الحضارة الرومانية"]}],"totals":{"marks":30,"weight_percent":100,"levels":{"فهم":11,"تطبيق ومهارة":11,"مستويات عليا":8}}},"official_wording":["الزمن المخصص لالمتحان لصفوف المرحلة الإعدادية (الأول – الثاني - الثالث) ساعتان.","تتنوع الاسئلة ما بين اسئلة موضوعية (اختيار من متعدد) بنسبة 30% والاسئلة المقالية القصيرة بنسبة 70%.","تكون الورقه الامتحانية للصفوف الثالث (أول - ثاني - ثالث) اعدادى على صورة بوكليت (ورقة الاسئلة هى ورقة الإجابة ويراع ترك مسافات مناسبة للإجابة).","المعلومة الإثرائية لا تدخل في أسئلة الامتحان كما أن (الأرقام – الإحصائيات – التواريخ) ليست أهدافا إختبارية."],"open_fields":["عدد الأسئلة الكلي بالضبط (الوثيقة تقول 4 أسئلة متنوعة فقط)","توزيع درجات الجزئيات داخل كل سؤال","هل توجد مواصفة منفصلة للدراسات الاجتماعية في الصف الثالث الإعدادي بدرجة 20"],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Prepratory/Prepratory2/Term1/StudentBook/Social_studies_prep2_t1.pdf","read_from":"صفحة المحتويات في الكتاب، قرئت كصورة (ص 4 من ملف الكتاب)","total_pages":106,"units":[{"unit":"الوحدة الأولى: الملامح الطبيعية لقارتي آسيا وأوروبا","starts_page":8,"lessons":[{"lesson":"موقع ومظاهر سطح قارتي آسيا وأوروبا","page":8},{"lesson":"المعادن ومصادر الطاقة في قارتي آسيا وأوروبا","page":16}],"unit_review_page":24},{"unit":"الوحدة الثانية: الحضارات القديمة في قارة آسيا وعلاقتها بمصر","starts_page":28,"lessons":[{"lesson":"نماذج للحضارات القديمة بالشرق الأدنى","page":28},{"lesson":"نماذج لحضارات بلاد اليمن القديم","page":36},{"lesson":"نماذج للحضارات القديمة بالشرق الأقصى","page":42},{"lesson":"الحضارة الإسلامية","page":48}],"unit_review_page":54},{"unit":"الوحدة الثالثة: النظم البيئية في قارتي آسيا وأوروبا","starts_page":58,"lessons":[{"lesson":"نظم الغابات في قارتي آسيا وأوروبا","page":58},{"lesson":"نظم الحشائش ونظم الصحاري في قارتي آسيا وأوروبا","page":64},{"lesson":"النظم البيئية المائية في قارتي آسيا وأوروبا","page":70}],"unit_review_page":78},{"unit":"الوحدة الرابعة: الحضارات القديمة في قارة أوروبا وعلاقتها بمصر","starts_page":82,"lessons":[{"lesson":"الحضارة اليونانية","page":82},{"lesson":"الحضارة الرومانية","page":88}],"unit_review_page":94}],"final_review_page":96,"in_scope_term1":"الوحدات الأربع كلها في الترم الأول","note":"كل وحدة تنتهي بتقييم ختامي، والكتاب ينتهي بمراجعة عامة على الفصل الدراسي الأول"}}},{"subject_name":"الكمبيوتر وتكنولوجيا المعلومات والاتصالات","grade":"الصف الثاني الإعدادي","academic_year":"2026-2027","system":"الإعدادية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"ict_prep2_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الثاني الإعدادي","stage":"الإعدادية"},"subject":{"ar":"الكمبيوتر وتكنولوجيا المعلومات والاتصالات"},"audiences":["التعليم العام"],"blueprint_type":"per_item","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Ict_prep_all.pdf","document_pages":9,"read_from":"قراءة بصرية لصفحة الجدول (ص 7)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":24,"duration_minutes":null,"items":24,"blueprint_type":"per_item","structure":{"item_types":["اختيار إجابة","إنتاج إجابة"]},"allowed_item_types":["اختيار إجابة","إنتاج إجابة"],"types_not_in_spec":["صح وخطأ"],"cognitive_split_by_marks":{"تذكر":4,"فهم":6,"تطبيق":7,"مستويات عليا":7},"cognitive_percent":{"تذكر":10,"فهم":25,"تطبيق":30,"مستويات عليا":35},"coursework":"يتم حساب الدرجة النهائية للمادة في ضوء النهاية العظمى الحالية للمادة الدراسية كما جاء بالقرار 137 (2024/8/12)"},"open_fields":["توزيع درجات الوحدة الثانية على دروسها","الزمن الرسمي","عدد الأسئلة الرسمي"],"scope":{"default":"المقرر كاملًا كما في جدول المواصفات","units":[{"unit":"الوحدة الأولى: الذكاء الاصطناعي وتطبيقاته","marks":5,"lessons":["الذكاء الاصطناعي وتطبيقاته وتأثيرها على التغيرات المناخية","التهديدات السيبرانية المتقدمة","البيانات الضخمة","البيانات الضخمة وعلاقتها بالذكاء الاصطناعي"]},{"unit":"الوحدة الثانية: تصميم وإنشاء مواقع الويب","marks":19,"lessons":["مبادئ تصميم واجهات المستخدم","إخفاء شبه للمواقع الإلكترونية","تنسيق صفحات الويب","مشروعي الرقمي لمدرستي","إنشاء موقع ويب بمساعدة الذكاء الاصطناعي"]}]},"official_wording":["وعلى أن يتم حساب الدرجة النهائية للمادة في ضوء النهاية العظمى الحالية للمادة الدراسية كما جاء بالقرار (137) 2024/8/12."],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Prepratory/Prepratory2/Term1/StudentBook/ICT_ARABIC_Prp2_TR1.pdf","read_from":"قائمة المحتويات في الكتاب، قرئت كصورة (ص 3)","total_pages":93,"units":[{"unit":"الوحدة الأولى: الذكاء الاصطناعي وحماية بياناتنا الرقمية","starts_page":4,"lessons":[{"lesson":"الأنظمة الذكية وتأثيرها على التغيرات المناخية","page":6},{"lesson":"التهديدات السيبرانية المتقدمة","page":23},{"lesson":"البيانات الضخمة","page":30},{"lesson":"البيانات الضخمة وعلاقتها بالذكاء الاصطناعي","page":37}]},{"unit":"الوحدة الثانية: تصميم وإنشاء مواقع الويب","starts_page":44,"lessons":[{"lesson":"مبادئ تصميم واجهات احترافية شيّقة للمواقع الإلكترونية","page":45},{"lesson":"تنسيق صفحات الويب Web page Format","page":59},{"lesson":"مشروعي الرقمي لمدرستي","page":68},{"lesson":"إنشاء موقعك الإلكتروني بمساعدة الذكاء الاصطناعي","page":79}]}],"in_scope_term1":"الوحدتان"}}},{"subject_name":"التاريخ","grade":"الصف الثاني الثانوي","academic_year":"2026-2027","system":"general","source_label":"مواصفة امتحان مادة: التاريخ، الصف الأول والثاني الثانوي، فصل دراسي أول، العام الدراسي 2026-2027م","source_url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/History_sec_1_2.pdf","spec":{"schema":"zm-academy/exam-spec@1","id":"history_sec2_2026-2027_t1","generated_at":"2026-12-16T17:40:00+02:00","generated_by":"Instinct task agent, for ZM Academy AI exam assistant","language":"ar-EG","subject":{"ar":"التاريخ"},"grade":{"ar":"الصف الثاني الثانوي","stage":"الثانوي العام","track":"التعليم العام"},"academic_year":"2026-2027","term":{"key":"term1","ar":"الفصل الدراسي الأول","status":"منشورة"},"audiences":[{"key":"general","ar":"عام، منازل، مسجونين، نزلاء مستشفى 57357 ومن في حكمهم","is_default":true}],"sources":[{"id":"nceee_exam_spec_history_sec_2026-2027_t1","kind":"exam_paper_specification","publisher":"المركز القومي للامتحانات والتقويم التربوي (NCEQE) - قسم تطوير الامتحانات","doc_title_ar":"مواصفة امتحان مادة: التاريخ، الصف الأول والثاني الثانوي، فصل دراسي أول، العام الدراسي 2026-2027م","pages":6,"sha256":"6e181fb91152f49585136138c709dd25de5026480079ec6eb0d27855d12a8fe0","byte_size":807586,"url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/History_sec_1_2.pdf","listed_in_index":true,"document_code":"غير مطبوع على الوثيقة","verified_visually":"الصفحات 3-6 (جداول الصفين ونسخة المسجونين والمستشفيات) قرئت كصور، والأرقام مطابقة للنص المستخدم","variants":[{"kind":"مسجونين/مستشفيات/57357","note":"جدول منفصل بنفس الأرقام في الصفحات 4-6"}]},{"id":"ellibrary_spec_index_2026-2027","kind":"ministry_index","url":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/","observed_at":"2026-12-16","finding":"إدخال تعليم عام للصفين الأول والثاني الثانوي، والملف نفسه يخدم الصفين"}],"paper":{"duration_minutes":120,"questions":18,"items":18,"total_marks":30,"structure":{"essay":{"count":6,"marks_distribution":{"3":3,"2":3},"marks":15},"mcq":{"count":12,"marks_distribution":{"1":9,"2":3},"marks":15}},"split_by_marks":{"اختيار من متعدد":{"marks":15,"percent":50},"مقال قصير":{"marks":15,"percent":50}},"cognitive_split_by_marks":{"فهم":{"marks":12,"percent":40},"تطبيق":{"marks":12,"percent":40},"مستويات عليا":{"marks":6,"percent":20}},"unit_targets":{"total":30},"blueprint_type":"aggregate","blueprint_note":"الوثيقة تحدد عدد الأسئلة ودرجاتها الإجمالية لكل نوع، وتوزيع الدرجات على الوحدات والمستويات، ولا تحدد مستوى كل جزئية على حدة. المولّد يوزّع الجزئيات لتحقيق أهداف الوحدات والمستويات، ولا يخترع مستويات لكل جزئية.","allowed_item_types":["اختيار من متعدد (موضوعي)","مقال قصير"],"types_not_in_spec":["صواب وخطأ","إكمال","مزاوجة","مقال طويل"]},"scope":{"default":"وحدتا الترم الأول كما في جدول المواصفة","units":[{"unit":"الوحدة الأولى: الحضارة العربية وظهور الإسلام","weight_percent":55,"marks":17,"levels":{"فهم":7,"تطبيق":7,"مستويات عليا":3},"lessons":["حضارات شبه الجزيرة العربية قبيل ظهور الإسلام","ظهور الإسلام","دعائم بناء الدولة الإسلامية","الأخطار التي واجهت الدولة الإسلامية في المدينة النبوية"]},{"unit":"الوحدة الثانية: الفتوحات الإسلامية وانتشار الإسلام","weight_percent":45,"marks":13,"levels":{"فهم":5,"تطبيق":5,"مستويات عليا":3},"lessons":["الدولة الإسلامية عقب وفاة النبي صلى الله عليه وسلم","الفتوحات الإسلامية في عصر الخلفاء الراشدين","الفتوحات الإسلامية في عصر الدولة الأموية","الفتوحات الإسلامية في عصر الدولة العباسية"]}],"unit_weights_source":"جدول المواصفات: الوزن النسبي لكل وحدة ودرجاتها ومستوياتها","lesson_weights":"غير منشور - الوزن على مستوى الوحدة فقط"},"official_wording":{"paper_header_required":"المرحلة – الصف – المادة – الزمن – الفصل الدراسي – تاريخ الامتحان","general_controls":["أن تكون الورقة الامتحانية في حدود المقرر الدراسي المستهدف.","أن تتوزع الأسئلة علي نواتج التعلم للمادة وفق الوزن النسبي لها.","أن تغطي الأسئلة مستويات الصعوبة لتكون قادرة علي التمييز بين مستويات التحصيل الدراسي للطالب.","أن تتدرج الأسئلة في الورقة الامتحانية من السهل الي الصعب، و تشمل على المستويات المعرفية المختلفة.","أن تكون الأسئلة محددة وواضحة في صياغتها اللغوية.","أن تستوفي الورقة الامتحانية البيانات الأساسية (: المرحلة – الصف – المادة – الزمن – الفصل الدراسي – تاريخ الإمتحان).","جودة تنسيق الورقة الامتحانية بما يضمن مقروئيتها (, المسافات بين السطور – الهوامش – العناوين – تعليمات الأسئلة – جودة الطباعة – الخلو من الاخطاء اللغوية والطباعية).","إن (الأرقام – الإحصائيات – التواريخ - المعلومة الإثرائية) ليست أهدافاً إختبارية بل يمكن الاستدلال بها.","الزمن المخصص للامتحان ساعه ونصف للصف الاول الثانوي وساعتان للصف الثاني الثانوي، ويراعى ما يستجد من قرارات خاصة بهذه الفئة.","تتنوع الاسئلة ما بين اختيار من متعدد بنسبة 50% واسئلة مقاله قصيره بنسبة 50%."],"special_notes":["الشروط الواجب توافرها في محددات الإجابة: ألا تكون إجابة السؤال نصيًا من الكتاب المدرسي المقرر، وأن تكون الإجابة محددة وواضحة، والاتساق بين الدرجة المخصصة للسؤال المقالي والإجابة المطلوبة، ويسمح للطالب بالإجابة على السؤال بأي إجابة علمية منطقية في حدود ما تم دراسته.","توجيهات لمقدر الدرجات: الدرجة الكلية للامتحان (النهاية الكبرى والصغرى)، وتحديد عدد مفردات كل سؤال، والدرجة الكلية لكل سؤال، ودرجة كل مفردة."],"verbatim_source":"الوثيقة صفحات 2-3، نقل حرفي بعد تصحيح ترتيب الحروف الناتج عن استخراج النص"},"generator_rules":{"no_true_false":{"rule":"ممنوع صواب/خطأ","ministry_alignment":"متفق: المواصفة لا تعرف غير الاختيار من متعدد والمقال القصير","enforcement":"hard"},"quote_stems_from_ministry":{"rule":"نص السؤال يُقتبس من الكتاب المدرسي لما يكون فيه اقتباس","enforcement":"hard_when_quote_applies"},"exact_question_count":{"rule":"عدد الأسئلة كما يطلبه المدرس","ministry_default_items":18,"enforcement":"user_request_wins_with_label"},"scope_default_whole_subject":{"rule":"النطاق = وحدتا الترم الأول","enforcement":"hard_default"},"unit_weights_respected":{"rule":"لو الطلب مطابق، درجات كل وحدة حسب جدول المواصفة","enforcement":"hard_when_conformant"}},"deviations_from_ministry":[{"case":"عدد أسئلة مختلف عن 18","app_behavior":"ينفّذ ويعلّم «مخالف لمواصفة الوزارة (18 سؤالًا / 30 درجة)»"},{"case":"وحدة واحدة فقط","app_behavior":"ينفّذ ويعلّم «نطاق مخالف»، مع الحفاظ على 50/50 مقال/موضوعي ونسب المستويات"},{"case":"صواب وخطأ","app_behavior":"يرفض ويقترح اختيار من متعدد"}],"open_fields":[{"field":"الدرجة الكبرى للفصل الدراسي الأول","status":"غير منشورة في وثيقة التاريخ","evidence":"الوثيقة تحدد 30 درجة للورقة ولا تذكر توزيع درجة الترم"},{"field":"عدد بدائل سؤال الاختيار من متعدد","status":"غير منشور"},{"field":"مستوى كل جزئية على حدة","status":"غير منشور","evidence":"المستويات موزعة على الوحدة ككل"},{"field":"درجات الدروس","status":"غير منشور","evidence":"الوزن للوحدة فقط"},{"field":"نموذج إجابة أو روبرك","status":"غير منشور"},{"field":"مواصفات الترم الثاني","status":"غير منشور"}],"checks":[{"id":"sum_marks","assert":"essay_marks + mcq_marks == 30"},{"id":"levels_sum_30","assert":"sum(level_marks) == 30"},{"id":"units_sum_30","assert":"sum(unit marks) == 30"},{"id":"no_true_false","assert":"no item type outside MCQ/short essay"}],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry2/Term1/StudentBook/History_Sec2_Tr1.pdf","read_from":"صفحة افتتاح الوحدة الأولى (ص 9) قرئت كصورة: عنوان الوحدة وأربعة دروس؛ عناوين الوحدة الثانية من جدول المواصفة","total_pages":201,"units":[{"unit":"الوحدة الأولى: الحضارة العربية وظهور الإسلام","starts_page":9,"lessons":[{"lesson":"حضارات شبه الجزيرة العربية قبيل ظهور الإسلام","page":"غير مقروء"},{"lesson":"ظهور الإسلام","page":"غير مقروء"},{"lesson":"دعائم بناء الدولة الإسلامية","page":"غير مقروء"},{"lesson":"الأخطار التي واجهت الدولة الإسلامية في المدينة النبوية","page":"غير مقروء"}]},{"unit":"الوحدة الثانية: الفتوحات الإسلامية وانتشار الإسلام","starts_page":"غير مقروء","lessons":[{"lesson":"الدولة الإسلامية عقب وفاة النبي صلى الله عليه وسلم","page":"غير مقروء"},{"lesson":"الفتوحات الإسلامية في عصر الخلفاء الراشدين","page":"غير مقروء"},{"lesson":"الفتوحات الإسلامية في عصر الدولة الأموية","page":"غير مقروء"},{"lesson":"الفتوحات الإسلامية في عصر الدولة العباسية","page":"غير مقروء"}]}],"in_scope_term1":["الوحدة الأولى","الوحدة الثانية"],"note":"الكتاب نسخة مصورة بلا طبقة نص؛ صفحة المحتويات لم تظهر في الصفحات 1-40، وأرقام الصفحات غير متاحة، فالمخطط يعتمد على ترتيب الدروس في المواصفة"},"blueprint_type":"aggregate"}},{"subject_name":"التربية الدينية الإسلامية","grade":"الصف الثاني الثانوي","academic_year":"2026-2027","system":"general","source_label":"مواصفة امتحان مادة: التربية الدينية الإسلامية، المرحلة الثانوية، فصل دراسي أول، العام الدراسي 2026/2027م","source_url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Islamic_sec_1_2.pdf","spec":{"schema":"zm-academy/exam-spec@1","id":"islamic-education_sec2_2026-2027_t1","generated_at":"2026-12-16T18:10:00+02:00","generated_by":"Instinct task agent, for ZM Academy AI exam assistant","language":"ar-EG","subject":{"ar":"التربية الدينية الإسلامية"},"grade":{"ar":"الصف الثاني الثانوي","stage":"الثانوي العام","track":"التعليم العام"},"academic_year":"2026-2027","term":{"key":"term1","ar":"الفصل الدراسي الأول","status":"منشورة"},"audiences":[{"key":"general","ar":"النظام القديم والبكالوريا (الصف الأول) / النظام القديم (الصف الثاني)","is_default":true},{"key":"home_prison","ar":"المنازل والسجون ومن في حكمهم","note":"جدول منفصل بدرجة 40 و25 بندًا"}],"sources":[{"id":"nceee_exam_spec_islamic_sec_2026-2027_t1","kind":"exam_paper_specification","publisher":"المركز القومي للامتحانات والتقويم التربوي (NCEQE)","doc_title_ar":"مواصفة امتحان مادة: التربية الدينية الإسلامية، المرحلة الثانوية، فصل دراسي أول، العام الدراسي 2026/2027م","pages":7,"sha256":"aba7b1d0001764ec1c80fc174df2c987eb0df43c5a51d4a90538a975bb8497dc","byte_size":1336903,"url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Islamic_sec_1_2.pdf","listed_in_index":true,"document_code":"غير مطبوع على الوثيقة","verified_visually":"الصفحات 3-6 قرئت كصور: جدول الصف الأول (نظام قديم وبكالوريا) وجدول الصف الثاني (نظام قديم) وجداول المنازل والسجون","tables":{"1":"الصف الأول الثانوي (النظام القديم والبكالوريا) - 90 دقيقة","2":"الصف الثاني الثانوي (النظام القديم) - 90 دقيقة","3":"الصف الأول الثانوي (المنازل والسجون ومن في حكمهم) - 40 درجة","4":"الصف الثاني الثانوي (المنازل والسجون ومن في حكمهم) - 40 درجة"}},{"id":"ellibrary_spec_index_2026-2027","kind":"ministry_index","url":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/","observed_at":"2026-12-16"}],"paper":{"duration_minutes":90,"items":21,"total_marks":30,"blueprint_type":"aggregate","blueprint_note":"الوثيقة تعطي إجماليات فقط: عدد البنود 21، والدرجات 30، وتوزيع المستويات بالدرجات 6/9/9/6، وتوزيع المجالات. لا تحدد مستوى كل بند على حدة ولا تجمع الأسئلة الموضوعية والمقالية في صف إجمالي. المولّد يوزّع البنود لتحقيق أهداف المستويات والمجالات، ويستخدم النوعين كما في الجدول، ولا يخترع تفصيلًا لكل بند.","cognitive_split_by_marks":{"تذكر":{"items":5,"marks":6,"percent":20},"فهم":{"items":5,"marks":9,"percent":30},"تطبيق":{"items":8,"marks":9,"percent":30},"مستويات عليا":{"items":3,"marks":6,"percent":20}},"areas":[{"area":"القرآن الكريم","items":7,"marks":10},{"area":"الحديث الشريف","items":5,"marks":9},{"area":"التهذيب والبحوث","items":5,"marks":8},{"area":"السيرة النبوية","items":4,"marks":3}],"allowed_item_types":["موضوعي (اختيار من متعدد)","مقال"],"types_not_in_spec":["صواب وخطأ"],"type_split_note":"الجدول يستخدم «موضوعي» و«مقال» لكل مجال بلا صف إجمالي للنوع؛ المجموع المنشور للبنود 21 والدرجات 30"},"assessment":{"paper_marks":30,"correction":"تصحح الورقة الامتحانية من (30) درجة وتضاف (70) درجة أعمال السنة، ثم تحسب درجة الطالب وفق المعادلة: درجة الطالب × النهاية العظمى للمادة وهي (40) ÷ 100","extra_notes":["الوثيقة تحمل عنوان «للصف الثاني الثانوي - النظام القديم».","جدول المنازل والسجون للصف الثاني في الصفحة 6 بنفس البنية."]},"official_wording":{"paper_header_required":"المرحلة – الصف – المادة – الزمن – الدرجة – الفصل الدراسي – تاريخ الامتحان","general_controls":["أن تكون أسئلة الورقة الامتحانية في حدود المقرر الدراسي المستهدف.","أن تتوزع الأسئلة على نواتج التعلم للمادة وفق الوزن النسبي لها.","أن تغطي الأسئلة مستويات الصعوبة المختلفة لتكون قادرة على التمييز بين مستويات التحصيل الدراسي للطالب.","أن تتدرج الأسئلة في الورقة الامتحانية من الأسفل إلى الأصعب (كما وردت في الوثيقة: من الأصعب إلى الأسهل وفق ترتيب النص).","أن توازن الورقة الامتحانية بين المستويات المعرفية المختلفة.","أن تكون الأسئلة محددة وواضحة في صياغتها اللغوية.","أن تقيس أسئلة الامتحان ما درسه الطالب في مقرر التربية الإسلامية للفصل الدراسي الأول، في مجالات المادة.","أن تستوفي الورقة الامتحانية البيانات الأساسية (المرحلة – الصف – المادة – الزمن – الدرجة – الفصل الدراسي – تاريخ الامتحان).","أن يراعى جودة تنسيق الورقة الامتحانية بما يضمن مقروئيتها؛ (حجم الخط – نوع الخط – المسافات بين السطور)."],"verbatim_source":"الوثيقة صفحات 3 و4، نقل حرفي بعد تصحيح ترتيب الحروف"},"generator_rules":{"no_true_false":{"rule":"ممنوع صواب/خطأ","enforcement":"hard"},"quote_stems_from_ministry":{"rule":"الآيات والأحاديث تُقتبس من المقرر كما هي","enforcement":"hard_when_quote_applies"},"exact_question_count":{"rule":"عدد الأسئلة كما يطلبه المدرس","ministry_default_items":21,"enforcement":"user_request_wins_with_label"},"level_targets":{"rule":"نسب المستويات 20/30/30/20 بالدرجات","enforcement":"hard_when_conformant"},"areas_respected":{"rule":"درجات المجالات 10/9/8/3","enforcement":"hard_when_conformant"}},"deviations_from_ministry":[{"case":"عدد أسئلة مختلف عن 21","app_behavior":"ينفّذ ويعلّم «مخالف لمواصفة الوزارة (21 بندًا / 30 درجة)»"},{"case":"مجال واحد فقط","app_behavior":"ينفّذ ويعلّم «نطاق مخالف»، مع الحفاظ على نسب المستويات"},{"case":"صواب وخطأ","app_behavior":"يرفض ويقترح موضوعي بدلًا منه"}],"open_fields":[{"field":"عدد الأسئلة الموضوعية والمقالية كإجمالي","status":"غير مجموع في الوثيقة","evidence":"الجدول يفصّل النوع لكل مجال بلا صف إجمالي"},{"field":"مستوى كل بند على حدة","status":"غير منشور"},{"field":"درجة كل بند","status":"مذكورة كعمود لكل صف في الجدول، لكنها غير متسقة مع إجمالي المستويات في بعض الصفوف؛ اعتمدت إجماليات الجدول","evidence":"مثال: صف تذكر في جدول الصف الأول يعطي 5 بنود بـ6 درجات"},{"field":"عدد بدائل الاختيار من متعدد","status":"غير منشور"},{"field":"مواصفات الترم الثاني","status":"غير منشور"}],"checks":[{"id":"items_sum","assert":"sum(level items) == 21"},{"id":"marks_sum","assert":"sum(level marks) == 30"},{"id":"areas_sum","assert":"sum(area marks) == 30"}],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry2/Term1/StudentBook/Islamic_religion_Sec2_Tr1.pdf","read_from":"صفحة المحتويات داخل الكتاب (طبقة نص مقروءة)","total_pages":120,"units":[{"unit":"الوحدة الأولى: الإيمان والحياة","starts_page":6,"lessons":[{"lesson":"الإيمان بالله تعالى","page":6},{"lesson":"صلة الأرحام من دعائم الإيمان","page":11},{"lesson":"عوامل نجاح الرسول في دعوته","page":15}]},{"unit":"الوحدة الثانية: عالم الغيب","starts_page":22,"lessons":[{"lesson":"الإيمان بالملائكة","page":22},{"lesson":"الإسراء والمعراج","page":27},{"lesson":"صلاة الكسوف والخسوف","page":38}]},{"unit":"الوحدة الثالثة: التخطيط والنجاح","starts_page":44,"lessons":[{"lesson":"درس أول (عنوانه غير مقروء في طبقة النص)","page":44},{"lesson":"صلاة الجماعة","page":49},{"lesson":"التخطيط للهجرة","page":54}]}],"in_scope_term1":["الوحدات الثلاث كما في الكتاب"],"note":"ثلاث وحدات وتسعة دروس في الترم الأول"},"blueprint_type":"aggregate"}},{"subject_name":"التربية الدينية المسيحية","grade":"الصف الثاني الثانوي","academic_year":"2026-2027","system":"general","source_label":"مواصفة امتحان مادة: التربية الدينية المسيحية، المرحلة الثانوية للصف الأول والثاني والمنازل والسجون، فصل دراسي أول، العام الدراسي 2026/2027م","source_url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Christian_sec_1_2.pdf","spec":{"schema":"zm-academy/exam-spec@1","id":"christian-education_sec2_2026-2027_t1","generated_at":"2026-12-16T18:30:00+02:00","generated_by":"Instinct task agent, for ZM Academy AI exam assistant","language":"ar-EG","subject":{"ar":"التربية الدينية المسيحية"},"grade":{"ar":"الصف الثاني الثانوي","stage":"الثانوي العام","track":"التعليم العام"},"academic_year":"2026-2027","term":{"key":"term1","ar":"الفصل الدراسي الأول","status":"منشورة"},"audiences":[{"key":"general","ar":"العام والبكالوريا (الصف الأول) / العام (الصف الثاني)","is_default":true},{"key":"home_prison","ar":"المنازل والسجون ومن في حكمهم","note":"جداول منفصلة في الصفحات 7-8"}],"sources":[{"id":"nceee_exam_spec_christian_sec_2026-2027_t1","kind":"exam_paper_specification","publisher":"المركز القومي للامتحانات والتقويم التربوي (NCEQE)","doc_title_ar":"مواصفة امتحان مادة: التربية الدينية المسيحية، المرحلة الثانوية للصف الأول والثاني والمنازل والسجون، فصل دراسي أول، العام الدراسي 2026/2027م","pages":8,"sha256":"7b7b5424065fef90b4cea455fa72c8c0f573bb3758558164481ac8f3cb36fe5c","byte_size":1495084,"url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Christian_sec_1_2.pdf","listed_in_index":true,"document_code":"غير مطبوع على الوثيقة","verified_visually":"جدولا الصفين الأول والثاني (الصفحتان 5 و6) قرئا كصور، والإجماليات مطابقة"},{"id":"ellibrary_spec_index_2026-2027","kind":"ministry_index","url":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/","observed_at":"2026-12-16"}],"paper":{"duration_minutes":90,"items":21,"total_marks":30,"blueprint_type":"aggregate","blueprint_note":"الوثيقة تعطي إجماليات البنود (21) والدرجات (30) وتوزيع المستويات (6/9/9/6) وتوزيع المحتوى على أربعة أسئلة، بلا مستوى لكل بند. المولّد يوزّع البنود لتحقيق الأهداف.","cognitive_split_by_marks":{"تذكر":{"items":5,"marks":6,"percent":20},"فهم":{"items":5,"marks":9,"percent":30},"تطبيق":{"items":8,"marks":9,"percent":30},"مستويات عليا":{"items":3,"marks":6,"percent":20}},"areas":[{"area":"نصوص من الكتاب المقدس وأقوال الآباء","items":7,"marks":10},{"area":"العقيدة والعبادة (السؤال الثاني)","items":5,"marks":9},{"area":"العقيدة والعبادة (السؤال الثالث)","items":5,"marks":8},{"area":"العقيدة وتاريخ الكنيسة","items":4,"marks":3}],"allowed_item_types":["موضوعي (اختيار من متعدد)","مقال"],"types_not_in_spec":["صواب وخطأ"],"type_split_note":"الجدول يستخدم «موضوعي» و«مقال» لكل سؤال بلا صف إجمالي للنوع"},"assessment":{"paper_marks":30,"correction":"تصحح الورقة الامتحانية من (30) درجة وتضاف (70) درجة أعمال السنة، ثم تحسب درجة الطالب وفق المعادلة: درجة الطالب × النهاية العظمى للمادة وهي (40) ÷ 100"},"official_wording":{"paper_header_required":"المرحلة – الصف – المادة – الزمن – الدرجة – الفصل الدراسي – تاريخ الامتحان","general_controls":["أن تكون أسئلة الورقة الإمتحانية في حدود المقرر الدراسي المستهدف.","أن تتوزع الأسئلة على نواتج التعلم للمادة وفق الوزن النسبي لها.","أن تغطي الأسئلة مستويات الصعوبة المختلفة لتكون قادرة على التمييز بين مستويات التحصيل الدراسي.","أن تتدرج الأسئلة في الورقة الامتحانية من الأسهل إلى الأصعب.","أن توازن الورقة الامتحانية بين المستويات المعرفية المختلفة.","أن تكون الأسئلة محددة وواضحة في صياغتها اللغوية.","أن تستوفي الورقة الامتحانية البيانات الأساسية (المرحلة – الصف – المادة – الزمن – الدرجة – الفصل الدراسي – تاريخ الامتحان).","بالنسبة للمحتوى: أن تقيس أسئلة الامتحان ما تمت دراسته من توزيع لمنهج التربية المسيحية.","أن تقيس أسئلة المحفوظات قدرة الطالب على الاستظهار الدقيق، وأسئلة العقائد والعبادات الفهم والتطبيق، وأسئلة تاريخ الكنيسة التحليل والربط."],"verbatim_source":"الوثيقة صفحات 2-6، نقل حرفي بعد تصحيح ترتيب الحروف"},"generator_rules":{"no_true_false":{"rule":"ممنوع صواب/خطأ","enforcement":"hard"},"quote_stems_from_ministry":{"rule":"نصوص الكتاب المقدس تُقتبس كما هي من المقرر","enforcement":"hard_when_quote_applies"},"exact_question_count":{"rule":"عدد الأسئلة كما يطلبه المدرس","ministry_default_items":21,"enforcement":"user_request_wins_with_label"},"level_targets":{"rule":"نسب المستويات 20/30/30/20 بالدرجات","enforcement":"hard_when_conformant"},"areas_respected":{"rule":"درجات المحتوى 10/9/8/3","enforcement":"hard_when_conformant"}},"deviations_from_ministry":[{"case":"عدد أسئلة مختلف عن 21","app_behavior":"ينفّذ ويعلّم «مخالف لمواصفة الوزارة (21 بندًا / 30 درجة)»"},{"case":"محتوى واحد فقط","app_behavior":"ينفّذ ويعلّم «نطاق مخالف»، مع الحفاظ على نسب المستويات"},{"case":"صواب وخطأ","app_behavior":"يرفض ويقترح موضوعي بدلًا منه"}],"open_fields":[{"field":"عدد الأسئلة الموضوعية والمقالية كإجمالي","status":"غير مجموع في الوثيقة"},{"field":"مستوى كل بند على حدة","status":"غير منشور"},{"field":"عدد بدائل الاختيار من متعدد","status":"غير منشور"},{"field":"مواصفات الترم الثاني","status":"غير منشور"}],"checks":[{"id":"items","assert":"sum(level items) == 21"},{"id":"marks","assert":"sum(level marks) == 30"},{"id":"areas","assert":"sum(area marks) == 30"}],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry2/Term1/StudentBook/Christian_religion_Sec2_Tr1.pdf","total_pages":152,"read_from":"صفحة محتويات الفصل الدراسي الأول (ص 6 من ملف الـPDF) قرئت كصورة","units":[{"unit":"الوحدة الأولى: العقيدة","starts_page":1,"lessons":[{"title":"الصفات الإلهية للسيد المسيح له المجد","page":2},{"title":"تدبير الخلاص (القيامة والصعود)","page":10},{"title":"استحالة تحريف الكتاب المقدس","page":20},{"title":"قانون الإيمان","page":29}]},{"unit":"الوحدة الثانية: تاريخ الكنيسة","starts_page":39,"lessons":[{"title":"مدرسة الإسكندرية اللاهوتية","page":40},{"title":"الأنبا أنطونيوس أبو الرهبان","page":48},{"title":"البابا تيموثاوس ومجمع القسطنطينية","page":56},{"title":"معالم الحضارة القبطية (من القرن الخامس حتى الثالث عشر)","page":62},{"title":"محفوظات (من الإنجيل وصلوات قصيرة)","page":70}]}],"note":"الفصل الدراسي الأول = وحدتان (9 دروس) + نماذج امتحانات عامة ص 76-77","status":"مقروء"},"blueprint_type":"aggregate"}},{"subject_name":"الجغرافيا","grade":"الصف الثاني الثانوي","academic_year":"2026-2027","system":"general","source_label":"مواصفة امتحان مادة الجغرافيا، الصف الثاني الثانوي، فصل دراسي أول، العام الدراسي 2026-2027م","source_url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Geography_sec_2.pdf","spec":{"schema":"zm-academy/exam-spec@1","id":"geography_sec2_2026-2027_t1","generated_at":"2026-12-16T18:20:00+02:00","generated_by":"Instinct task agent, for ZM Academy AI exam assistant","language":"ar-EG","subject":{"ar":"الجغرافيا"},"grade":{"ar":"الصف الثاني الثانوي","stage":"الثانوي العام","track":"التعليم العام"},"academic_year":"2026-2027","term":{"key":"term1","ar":"الفصل الدراسي الأول","status":"منشورة"},"audiences":[{"key":"general","ar":"التعليم العام، والمنازل والسجون ونزلاء مستشفى 57357 ومن في حكمهم","is_default":true}],"sources":[{"id":"nceee_exam_spec_geography_sec2_2026-2027_t1","kind":"exam_paper_specification","publisher":"المركز القومي للامتحانات والتقويم التربوي (NCEQE)","doc_title_ar":"مواصفة امتحان مادة الجغرافيا، الصف الثاني الثانوي، فصل دراسي أول، العام الدراسي 2026-2027م","pages":4,"sha256":"c248a1764af678f7e4436f3fa67fcdc36c3d003af0687daba792bf50f0e77372","byte_size":497813,"url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Geography_sec_2.pdf","listed_in_index":true,"document_code":"غير مطبوع على الوثيقة","verified_visually":"جدولا الصفحتين 3 و4 مقروءان نصيًا ومتطابقان في الأرقام"},{"id":"ellibrary_spec_index_2026-2027","kind":"ministry_index","url":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/","observed_at":"2026-12-16"}],"paper":{"duration_minutes":120,"reading_review_minutes":0,"items":18,"total_marks":30,"questions":2,"structure":{"essay":{"count":6,"marks_distribution":{"3":3,"2":3},"marks":15},"mcq":{"count":12,"marks_distribution":{"1":9,"2":3},"marks":15}},"split_by_marks":{"اختيار من متعدد":{"marks":15,"percent":50},"مقال قصير":{"marks":15,"percent":50}},"cognitive_split_by_marks":{"فهم":{"marks":12,"percent":40},"تطبيق":{"marks":12,"percent":40},"مستويات عليا":{"marks":6,"percent":20}},"blueprint_type":"aggregate","blueprint_note":"الوثيقة تحدد عدد الأسئلة ودرجاتها لكل نوع وتوزيع الدرجات على الوحدتين والمستويات، ولا تحدد مستوى كل جزئية. المولّد يوزّع الجزئيات لتحقيق الأهداف.","allowed_item_types":["اختيار من متعدد (موضوعي)","مقال قصير"],"types_not_in_spec":["صواب وخطأ","إكمال","مزاوجة"]},"scope":{"default":"وحدتا الترم الأول","units":[{"unit":"الوحدة الأولى: مدخل إلى جغرافية التنمية","weight_percent":30,"marks":9,"levels":{"فهم":3,"تطبيق":3,"مستويات عليا":3},"topics":["أ. جغرافية التنمية ومجالاتها","ب. التقنيات الحديثة ودورها في جغرافية التنمية"]},{"unit":"الوحدة الثانية: جغرافية التنمية وموارد البيئة","weight_percent":70,"marks":21,"levels":{"فهم":9,"تطبيق":9,"مستويات عليا":3},"topics":["أ. البيئة نظامها ومواردها","ب. الموارد المائية وأساليب إدارتها","ج. الموارد المعدنية ومصادر الطاقة وأساليب إدارتها"]}],"unit_weights_source":"جدول المواصفات: الوزن النسبي 30% و70%","lesson_weights":"غير منشور"},"assessment":{"paper_marks":30,"term_total":"غير منشور في الوثيقة","note":"الوثيقة تذكر 30 درجة للورقة فقط"},"official_wording":{"paper_header_required":"المرحلة – الصف – المادة – الزمن – الدرجة – الفصل الدراسي – تاريخ الامتحان","general_controls":["أن تكون أسئلة الورقة الامتحانية في حدود المقرر الدراسي المستهدف.","أن تتوزع الأسئلة على نواتج التعلم للمادة وفق الوزن النسبي لها.","أن تغطي الأسئلة مستويات الصعوبة المختلفة لتكون قادرة على التمييز بين مستويات التحصيل الدراسي للطالب.","أن تتدرج الأسئلة من الأسهل إلى الأصعب.","أن توازن الورقة الامتحانية بين المستويات المعرفية المختلفة.","أن تكون الأسئلة محددة وواضحة في صياغتها اللغوية.","أن تستوفي الورقة الامتحانية البيانات الأساسية (المرحلة – الصف – المادة – الزمن – الدرجة – الفصل الدراسي – تاريخ الامتحان).","المعلومة الإثرائية لا تدخل في أسئلة الامتحان.","الزمن المخصص للامتحان للصف الثاني الثانوي ساعتين.","تضم الورقة الامتحانية أسئلة مقالية بنسبة 50% وأسئلة موضوعية بنسبة 50% يجيب عليها الطالب جميعاً، على أن تكون درجات الورقة الامتحانية من (30) درجة، مع مراعاة تطبيق القرارات."],"verbatim_source":"الوثيقة صفحات 2-4، نقل حرفي بعد تصحيح ترتيب الحروف"},"generator_rules":{"no_true_false":{"rule":"ممنوع صواب/خطأ","enforcement":"hard"},"quote_stems_from_ministry":{"rule":"نص السؤال يُقتبس من الكتاب المدرسي لما فيه اقتباس","enforcement":"hard_when_quote_applies"},"exact_question_count":{"rule":"عدد الأسئلة كما يطلبه المدرس","ministry_default_items":18,"enforcement":"user_request_wins_with_label"},"scope_default_whole_subject":{"rule":"النطاق = وحدتا الترم الأول","enforcement":"hard_default"},"no_enrichment_facts":{"rule":"المعلومة الإثرائية لا تُستخدم كسؤال","enforcement":"hard"}},"deviations_from_ministry":[{"case":"عدد أسئلة مختلف عن 18","app_behavior":"ينفّذ ويعلّم «مخالف لمواصفة الوزارة (18 سؤالًا / 30 درجة)»"},{"case":"وحدة واحدة فقط","app_behavior":"ينفّذ ويعلّم «نطاق مخالف»، مع الحفاظ على 50/50 و40/40/20"},{"case":"صواب وخطأ","app_behavior":"يرفض ويقترح اختيار من متعدد"}],"open_fields":[{"field":"الدرجة الكبرى للفصل الدراسي الأول","status":"غير منشورة في وثيقة الجغرافيا"},{"field":"عدد بدائل سؤال الاختيار من متعدد","status":"غير منشور"},{"field":"مستوى كل جزئية","status":"غير منشور"},{"field":"درجات الموضوعات","status":"غير منشورة، الوزن للوحدة فقط"},{"field":"نموذج إجابة أو روبرك","status":"غير منشور"},{"field":"مواصفات الترم الثاني","status":"غير منشور"}],"checks":[{"id":"marks","assert":"essay 15 + mcq 15 == 30"},{"id":"levels","assert":"12 + 12 + 6 == 30"},{"id":"units","assert":"9 + 21 == 30"}],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry2/Term1/StudentBook/geo_sec2_book.pdf","total_pages":169,"read_from":"صفحة المحتويات (ص 6 من ملف الـPDF) قرئت كصورة؛ والكتاب فيه بعدها صفحة محتويات تانية للأنشطة والتدريبات","units":[{"unit":"الوحدة الأولى: مدخل إلى جغرافية التنمية","starts_page":2,"lessons":[{"title":"جغرافية التنمية ومجالاتها","page":2},{"title":"التقنيات الحديثة ودورها في جغرافية التنمية","page":8}]},{"unit":"الوحدة الثانية: جغرافية التنمية وموارد البيئة","starts_page":16,"lessons":[{"title":"البيئة نظامها ومواردها","page":16},{"title":"الموارد المائية وأساليب إدارتها","page":24},{"title":"الموارد المعدنية ومصادر الطاقة وأساليب إدارتها","page":34}]},{"unit":"الوحدة الثالثة: جغرافية التنمية الاقتصادية","starts_page":48,"lessons":[{"title":"ماهية التنمية الاقتصادية","page":48},{"title":"التنمية الزراعية والحيوانية","page":55},{"title":"التنمية الصناعية","page":70},{"title":"التنمية السياحية","page":79}]},{"unit":"الوحدة الرابعة: جغرافية التنمية البشرية","starts_page":88,"lessons":[{"title":"ماهية التنمية البشرية","page":88},{"title":"مؤشرات التنمية البشرية","page":94},{"title":"نماذج تنموية رائدة","page":102},{"title":"مستقبل التنمية في الوطن العربي","page":111}]}],"final_review_page":120,"note":"عنوان الكتاب: «جغرافية التنمية: نماذج عالمية وتطبيقات عربية» — أربع وحدات، 12 درسًا؛ صفحة الأنشطة والتدريبات بترقيم منفصل (2، 5، 10، 16، 24)","status":"مقروء"},"blueprint_type":"aggregate"}},{"subject_name":"المواطنة وحقوق الإنسان","grade":"الصف الثاني الثانوي","academic_year":"2026-2027","system":"general","source_label":"مواصفة امتحان مادة المواطنة وحقوق الإنسان، الصف الثاني الثانوي، الفصل الدراسي الأول، العام الدراسي 2026-2027م","source_url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Nat_Edu_sec_2.pdf","spec":{"schema":"zm-academy/exam-spec@1","id":"citizenship_sec2_2026-2027_t1","generated_at":"2026-12-16T18:20:00+02:00","generated_by":"Instinct task agent, for ZM Academy AI exam assistant","language":"ar-EG","subject":{"ar":"المواطنة وحقوق الإنسان"},"grade":{"ar":"الصف الثاني الثانوي","stage":"الثانوي العام","track":"التعليم العام"},"academic_year":"2026-2027","term":{"key":"term1","ar":"الفصل الدراسي الأول","status":"منشورة"},"audiences":[{"key":"general","ar":"التعليم العام","is_default":true}],"sources":[{"id":"nceee_exam_spec_citizenship_sec2_2026-2027_t1","kind":"exam_paper_specification","publisher":"المركز القومي للامتحانات والتقويم التربوي (NCEQE)","doc_title_ar":"مواصفة امتحان مادة المواطنة وحقوق الإنسان، الصف الثاني الثانوي، الفصل الدراسي الأول، العام الدراسي 2026-2027م","pages":4,"sha256":"7abddd3050749b3e994e67246b9ed0013bda170ee1b3b0a9d6c577165278ee69","byte_size":1106895,"url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Nat_Edu_sec_2.pdf","listed_in_index":true,"document_code":"غير مطبوع على الوثيقة","verified_visually":"الجدولان والمعايير مقروءة نصيًا؛ الأرقام متسقة مع إجمالياتها"},{"id":"ellibrary_spec_index_2026-2027","kind":"ministry_index","url":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/","observed_at":"2026-12-16"}],"paper":{"duration_minutes":90,"reading_review_minutes":10,"note_time":"ساعة ونصف، مع مراعاة 10 دقائق لقراءة الورقة","questions":2,"items":11,"total_marks":30,"sections":[{"question":1,"type":"اختيار من متعدد","items":7,"marks":15,"items_detail":[{"chapter":"الفصل الأول","level":"فهم","marks":2},{"chapter":"الفصل الأول","level":"فهم","marks":2},{"chapter":"الفصل الأول","level":"فهم","marks":2},{"chapter":"الفصل الأول","level":"فهم","marks":2},{"chapter":"الفصل الثاني","level":"فهم","marks":2},{"chapter":"الفصل الثاني","level":"فهم","marks":2},{"chapter":"الفصل الثاني","level":"مستويات عليا","marks":3}]},{"question":2,"type":"مقال قصير","items":4,"marks":15,"items_detail":[{"chapter":"الفصل الأول","level":"تطبيق","marks":4},{"chapter":"الفصل الأول","level":"تطبيق","marks":4},{"chapter":"الفصل الثاني","level":"تطبيق","marks":4},{"chapter":"الفصل الثاني","level":"مستويات عليا","marks":3}]}],"split_by_marks":{"اختيار من متعدد":{"marks":15,"percent":50},"مقال قصير":{"marks":15,"percent":50}},"cognitive_split_by_marks":{"فهم":{"marks":12,"percent":40},"تطبيق":{"marks":12,"percent":40},"مستويات عليا":{"marks":6,"percent":20}},"blueprint_type":"per_item","blueprint_note":"الوثيقة تحدد لكل جزئية فصلها ومستواها ودرجتها، فالمواصفة per_item.","computed_check":{"items":11,"marks":30,"objective_marks":15,"essay_marks":15,"level_marks":{"فهم":12,"مستويات عليا":6,"تطبيق":12}},"item_blueprint":[{"slot":1,"question":1,"chapter":"الفصل الأول","cognitive_level":"فهم","type":"اختيار من متعدد","marks":2,"note":""},{"slot":2,"question":1,"chapter":"الفصل الأول","cognitive_level":"فهم","type":"اختيار من متعدد","marks":2,"note":""},{"slot":3,"question":1,"chapter":"الفصل الأول","cognitive_level":"فهم","type":"اختيار من متعدد","marks":2,"note":""},{"slot":4,"question":1,"chapter":"الفصل الأول","cognitive_level":"فهم","type":"اختيار من متعدد","marks":2,"note":""},{"slot":5,"question":1,"chapter":"الفصل الثاني","cognitive_level":"فهم","type":"اختيار من متعدد","marks":2,"note":""},{"slot":6,"question":1,"chapter":"الفصل الثاني","cognitive_level":"فهم","type":"اختيار من متعدد","marks":2,"note":""},{"slot":7,"question":1,"chapter":"الفصل الثاني","cognitive_level":"مستويات عليا","type":"اختيار من متعدد","marks":3,"note":""},{"slot":8,"question":2,"chapter":"الفصل الأول","cognitive_level":"تطبيق","type":"مقال قصير","marks":4,"note":""},{"slot":9,"question":2,"chapter":"الفصل الأول","cognitive_level":"تطبيق","type":"مقال قصير","marks":4,"note":""},{"slot":10,"question":2,"chapter":"الفصل الثاني","cognitive_level":"تطبيق","type":"مقال قصير","marks":4,"note":""},{"slot":11,"question":2,"chapter":"الفصل الثاني","cognitive_level":"مستويات عليا","type":"مقال قصير","marks":3,"note":""}],"allowed_item_types":["اختيار من متعدد (موضوعي)","مقال قصير"],"types_not_in_spec":["صواب وخطأ","إكمال","مزاوجة"]},"scope":{"default":"الفصلان الأول والثاني كما في الجدول","units":[{"unit":"الفصل الأول","marks":12},{"unit":"الفصل الثاني","marks":18}],"note":"الوثيقة تربط كل جزئية بفصل، ولا تذكر عناوين الوحدات؛ عناوين الفصول تُقرأ من الكتاب المدرسي عند بناء المسودة.","lesson_weights":"غير منشور"},"assessment":{"paper_marks":30,"criteria_printed":["الدرجة الكلية للورقة الامتحانية (30 درجة) مع مراعاة قسمة الدرجة على (4) لتصبح الدرجة (7.5)","الدرجة الكبرى للفصل الدراسي الأول (25 درجة) والصغرى (12.5 درجة) — وردت في الجدول الثاني للوثيقة"],"note":"الوثيقة تحمل نصين مختلفين لحساب الدرجة في الجدولين، ولم أستطع التوفيق بينهما؛ مسجلان كما هما ولا يُعتمد أي منهما في المولّد."},"official_wording":{"paper_header_required":"المرحلة – الصف – المادة – الزمن – الدرجة – الفصل الدراسي – تاريخ الامتحان","general_controls":["أن تكون أسئلة الورقة الامتحانية في حدود المقرر الدراسي المستهدف.","أن تتوزع الأسئلة على نواتج التعلم للمادة وفق الوزن النسبي لها.","أن تغطي الأسئلة مستويات الصعوبة المختلفة لتكون قادرة على التمييز بين مستويات التحصيل الدراسي للطالب.","أن تتدرج الأسئلة من الأسهل إلى الأصعب.","أن توازن الورقة الامتحانية بين المستويات المعرفية المختلفة.","أن تكون الأسئلة محددة وواضحة في صياغتها اللغوية.","أن تستوفي الورقة الامتحانية البيانات الأساسية (المرحلة – الصف – المادة – الزمن – الدرجة – الفصل الدراسي – تاريخ الامتحان)."],"special_criteria":["أن تكون الأسئلة بنسبة (50%) أسئلة موضوعية (اختيار من متعدد)، ونسبة (50%) أسئلة مقال قصير، ونسبة المستويات المعرفية على النحو التالي: (الفهم 40%، التطبيق 40%، المستويات العليا 20%).","أن تتناسب الأسئلة مع الزمن المحدد للإجابة عنها (ساعة ونصف)، حيث يراعي زمن (10) عشر دقائق."],"verbatim_source":"الوثيقة صفحات 2-4، نقل حرفي بعد تصحيح ترتيب الحروف"},"generator_rules":{"no_true_false":{"rule":"ممنوع صواب/خطأ","enforcement":"hard"},"quote_stems_from_ministry":{"rule":"نص السؤال يُقتبس من الكتاب المدرسي لما فيه اقتباس","enforcement":"hard_when_quote_applies"},"exact_question_count":{"rule":"عدد الأسئلة كما يطلبه المدرس","ministry_default_items":11,"enforcement":"user_request_wins_with_label"},"scope_default_whole_subject":{"rule":"النطاق = الفصلان الأول والثاني","enforcement":"hard_default"},"marks_follow_blueprint":{"rule":"توزيع الدرجات كما في الجدول (2/3 للاختيار و4/3 للمقال)","enforcement":"hard_when_conformant"}},"deviations_from_ministry":[{"case":"عدد أسئلة مختلف عن 11","app_behavior":"ينفّذ ويعلّم «مخالف لمواصفة الوزارة (11 جزئية / 30 درجة)»"},{"case":"فصل واحد فقط","app_behavior":"ينفّذ ويعلّم «نطاق مخالف»، مع الحفاظ على النسب"},{"case":"صواب وخطأ","app_behavior":"يرفض ويقترح اختيار من متعدد"}],"open_fields":[{"field":"عناوين الوحدات/الفصول","status":"غير مذكورة في المواصفة","evidence":"الجدول يذكر «الفصل الأول/الثاني» فقط"},{"field":"طريقة حساب الدرجة النهائية","status":"نصان متعارضان في الوثيقة","evidence":"قسمة على 4 لتصبح 7.5، مقابل درجة كبرى 25 وصغرى 12.5"},{"field":"عدد بدائل الاختيار من متعدد","status":"غير منشور"},{"field":"درجات الموضوعات","status":"غير منشورة"},{"field":"نموذج إجابة أو روبرك","status":"غير منشور"},{"field":"مواصفات الترم الثاني","status":"غير منشور"}],"checks":[{"id":"items","assert":"len(item_blueprint) == 11"},{"id":"marks","assert":"sum(marks) == 30"},{"id":"levels","assert":"12/12/6"}],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry2/Term1/StudentBook/Citizenship_and_Human_Rights_Sec2_Tr1.pdf","read_from":"صفحة المحتويات في الكتاب، قرئت كصورة (ص 4 من ملف الـPDF)","total_pages":96,"units":[{"unit":"الفصل الأول: المواطنة (واجبات وحقوق)","starts_page":6,"sections":[{"section":"عناصر الدولة","page":6},{"section":"مقومات الدولة المدنية","page":6},{"section":"المواطنة","page":9},{"section":"المواطنة والدولة المدنية","page":10},{"section":"مكونات المواطنة","page":10},{"section":"شروط تحقيق المواطنة","page":10},{"section":"أبعاد المواطنة","page":11},{"section":"واجبات وحقوق المواطن","page":12},{"section":"أهمية تدعيم المواطنة في المجتمع","page":13},{"section":"مؤسسات تنمية المواطنة","page":14},{"section":"المواطنة الرقمية","page":17}]},{"unit":"الفصل الثاني: حقوق الإنسان","starts_page":30,"sections":[{"section":"مفهوم حقوق الإنسان","page":30},{"section":"المصادر الرئيسية لحقوق الإنسان","page":30},{"section":"خصائص حقوق الإنسان","page":33},{"section":"تصنيف حقوق الإنسان","page":34},{"section":"حقوق الإنسان في ضوء المواثيق الدولية والعالمية","page":38},{"section":"حقوق الإنسان في المجتمع المصري","page":39},{"section":"المجلس القومي لحقوق الإنسان","page":39},{"section":"المنظمات غير الحكومية لحقوق الإنسان","page":40}]},{"unit":"الفصل الثالث: المرأة المصرية (رحلة عمل وكفاح)","starts_page":42,"sections":[{"section":"مكانة المرأة المصرية عبر التاريخ","page":42},{"section":"دور المجتمع في النهوض بالمرأة","page":46},{"section":"المرأة في الاتفاقيات والمواثيق الدولية","page":47},{"section":"المجلس القومي للمرأة","page":49},{"section":"نماذج نسائية رائدة","page":50}]},{"unit":"الفصل الرابع: العمل التطوعي ومنظمات المجتمع المدني","starts_page":54,"sections":[{"section":"العمل التطوعي","page":54},{"section":"العمل التطوعي وبناء المجتمع","page":54},{"section":"الشباب والعمل التطوعي","page":55},{"section":"صفات المتطوع الفعال","page":56},{"section":"أشكال العمل التطوعي","page":57},{"section":"مجالات العمل التطوعي","page":57},{"section":"المبادئ الحاكمة للتطوع المؤسسي","page":58},{"section":"فوائد العمل التطوعي","page":58},{"section":"المجتمع المدني: تعريفه","page":59},{"section":"العلاقة بين المجتمع المدني ومؤسسات الدولة","page":59},{"section":"شروط المجتمع المدني","page":60},{"section":"مكونات المجتمع المدني","page":61},{"section":"وظائف منظمات المجتمع المدني","page":62},{"section":"دور المجتمع المدني في تحقيق التنمية","page":63}]}],"final_review_page":65,"in_scope_term1":"الفصول الأربعة كما في المواصفة (الفصل الأول والثاني)","note":"المواصفة تقسم الدرجات على الفصل الأول (12) والثاني (18)، والكتاب فيه أربعة فصول؛ الفصلان الثالث والرابع خارج نطاق الورقة على الأرجح ويحتاجان تأكيدًا"},"blueprint_type":"per_item"}},{"subject_name":"علم النفس والاجتماع","grade":"الصف الثاني الثانوي","academic_year":"2026-2027","system":"general","source_label":"مواصفة امتحان مادة: علم النفس والاجتماع، الصف الثاني الثانوي العام، الفصل الدراسي الأول، العام الدراسي 2026/2027م","source_url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Psychology_sec_2.pdf","spec":{"schema":"zm-academy/exam-spec@1","id":"psychology-sociology_sec2_2026-2027_t1","generated_at":"2026-12-16T17:10:00+02:00","generated_by":"Instinct task agent, for ZM Academy AI exam assistant","language":"ar-EG","subject":{"ar":"علم النفس والاجتماع","parts":["علم النفس","علم الاجتماع"]},"grade":{"ar":"الصف الثاني الثانوي","stage":"الثانوي العام","track":"التعليم العام"},"academic_year":"2026-2027","term":{"key":"term1","ar":"الفصل الدراسي الأول","status":"منشورة"},"audiences":[{"key":"general","ar":"تعليم عام بمصر، المنازل والمستشفيات ومن على شاكلتهم","table":"أ/ب","is_default":true}],"sources":[{"id":"nceee_exam_spec_psychology_sec2_2026-2027_t1","kind":"exam_paper_specification","publisher":"المركز القومي للامتحانات والتقويم التربوي (NCEQE) - قسم تطوير الامتحانات","doc_title_ar":"مواصفة امتحان مادة: علم النفس والاجتماع، الصف الثاني الثانوي العام، الفصل الدراسي الأول، العام الدراسي 2026/2027م","pages":8,"sha256":"4e1ee73bcd2c98fafb4b9d73f2069e863bb86256c9ebf7a815a43cc335d7376b","byte_size":1006030,"url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Psychology_sec_2.pdf","listed_in_index":true,"index_entry":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/ - الثانوي العام / الصف الثاني الثانوي / الفصل الدراسى الأول / علم النفس والاجتماع","document_code":"غير مطبوع على الوثيقة (لا يوجد كود مستند على الغلاف، بخلاف مواصفة الفلسفة)","verified_visually":"الصفحات 1-8 قرئت كصور؛ الجداول والمعايير مطابقة للنص المستخدم","variants":[{"kind":"دمج","url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/Inclusive_Education_TR1/Psychology_sec_2.pdf"},{"kind":"أبناؤنا في الخارج","url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/Our_stud_abroad/Psychology_sec_2.pdf"}]},{"id":"moe_textbook_psychology_sociology_sec2_2026-2027_t1","kind":"student_textbook","publisher":"وزارة التربية والتعليم والتعليم الفني","doc_title_ar":"علم النفس والاجتماع - الصف الثاني الثانوي - الفصل الدراسي الأول","url":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry2/Term1/StudentBook/Psychologyand_sociology_Sec2_Tr1.pdf","pages":181,"sha256":"b62c108b303cc73e8a85dee51eb018821d7e7f1c21f550998a5bb0bbff77c6ff","note":"الكتاب يحتوي أربع وحدات لكل فرع (علم النفس وعلم الاجتماع)، لكن جدول المواصفة يشير إلى الوحدتين الأولى والثانية فقط"},{"id":"ellibrary_spec_index_2026-2027","kind":"ministry_index","url":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/","observed_at":"2026-12-16","finding":"الإدخال موجود للتعليم العام، وللدمج، ولأبنائنا في الخارج"}],"paper":{"duration_minutes":120,"reading_review_minutes":15,"note_time":"ساعتان للإجابة، مع مراعاة 15 دقيقة لقراءة الورقة ومراجعة الإجابة (داخل الزمن)","questions":4,"items":23,"total_marks":30,"sections":[{"question":1,"section":"علم النفس","type":"اختيار من متعدد","items":7,"marks_per_item":1,"marks":7},{"question":2,"section":"علم النفس","type":"مقال قصير","items":4,"marks_per_item":2,"marks":8},{"question":3,"section":"علم الاجتماع","type":"اختيار من متعدد","items":8,"marks_per_item":1,"marks":8},{"question":4,"section":"علم الاجتماع","type":"مقال قصير","items":4,"marks":7,"items_detail":[{"topic":"الموضوع الثاني - الوحدة الثانية","level":"فهم","marks":2},{"topic":"الموضوع الثالث - الوحدة الأولى","level":"تطبيق","marks":2},{"topic":"الموضوع الثاني - الوحدة الأولى","level":"مستويات عليا","marks":1},{"topic":"الموضوع الرابع - الوحدة الثانية","level":"مستويات عليا","marks":2}]}],"section_split":{"علم النفس":{"marks":15,"items":11},"علم الاجتماع":{"marks":15,"items":12}},"split_by_marks":{"اختيار من متعدد":{"marks":15,"percent":50},"مقال قصير":{"marks":15,"percent":50}},"cognitive_split_by_marks":{"فهم":{"marks":12,"percent":40},"تطبيق":{"marks":12,"percent":40},"مستويات عليا":{"marks":6,"percent":20}},"computed_check":{"items":23,"marks":30,"objective_marks":15,"essay_marks":15,"level_marks":{"فهم":12,"تطبيق":12,"مستويات عليا":6},"section_marks":{"علم النفس":15,"علم الاجتماع":15},"section_items":{"علم النفس":11,"علم الاجتماع":12},"unit_marks":{"علم النفس - الوحدة الأولى":7,"علم النفس - الوحدة الثانية":8,"علم الاجتماع - الوحدة الأولى":7,"علم الاجتماع - الوحدة الثانية":8}},"item_blueprint":[{"slot":1,"question":1,"section":"علم النفس","unit":"الوحدة الأولى","topic":"الموضوع الأول","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":2,"question":1,"section":"علم النفس","unit":"الوحدة الأولى","topic":"الموضوع الثالث","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":3,"question":1,"section":"علم النفس","unit":"الوحدة الثانية","topic":"الموضوع الأول","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":4,"question":1,"section":"علم النفس","unit":"الوحدة الثانية","topic":"الموضوع الثالث","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":5,"question":1,"section":"علم النفس","unit":"الوحدة الثانية","topic":"الموضوع الأول","cognitive_level":"تطبيق","type":"اختيار من متعدد","marks":1},{"slot":6,"question":1,"section":"علم النفس","unit":"الوحدة الثانية","topic":"الموضوع الثالث","cognitive_level":"تطبيق","type":"اختيار من متعدد","marks":1},{"slot":7,"question":1,"section":"علم النفس","unit":"الوحدة الأولى","topic":"الموضوع الثالث","cognitive_level":"مستويات عليا","type":"اختيار من متعدد","marks":1},{"slot":8,"question":2,"section":"علم النفس","unit":"الوحدة الثانية","topic":"الموضوع الثاني","cognitive_level":"فهم","type":"مقال قصير","marks":2},{"slot":9,"question":2,"section":"علم النفس","unit":"الوحدة الأولى","topic":"الموضوع الثاني","cognitive_level":"تطبيق","type":"مقال قصير","marks":2},{"slot":10,"question":2,"section":"علم النفس","unit":"الوحدة الأولى","topic":"الموضوع الرابع","cognitive_level":"تطبيق","type":"مقال قصير","marks":2},{"slot":11,"question":2,"section":"علم النفس","unit":"الوحدة الثانية","topic":"الموضوع الرابع","cognitive_level":"مستويات عليا","type":"مقال قصير","marks":2},{"slot":12,"question":3,"section":"علم الاجتماع","unit":"الوحدة الأولى","topic":"الموضوع الأول","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":13,"question":3,"section":"علم الاجتماع","unit":"الوحدة الأولى","topic":"الموضوع الرابع","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":14,"question":3,"section":"علم الاجتماع","unit":"الوحدة الثانية","topic":"الموضوع الأول","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":15,"question":3,"section":"علم الاجتماع","unit":"الوحدة الثانية","topic":"الموضوع الثالث","cognitive_level":"فهم","type":"اختيار من متعدد","marks":1},{"slot":16,"question":3,"section":"علم الاجتماع","unit":"الوحدة الأولى","topic":"الموضوع الأول","cognitive_level":"تطبيق","type":"اختيار من متعدد","marks":1},{"slot":17,"question":3,"section":"علم الاجتماع","unit":"الوحدة الأولى","topic":"الموضوع الرابع","cognitive_level":"تطبيق","type":"اختيار من متعدد","marks":1},{"slot":18,"question":3,"section":"علم الاجتماع","unit":"الوحدة الثانية","topic":"الموضوع الأول","cognitive_level":"تطبيق","type":"اختيار من متعدد","marks":1},{"slot":19,"question":3,"section":"علم الاجتماع","unit":"الوحدة الثانية","topic":"الموضوع الثالث","cognitive_level":"تطبيق","type":"اختيار من متعدد","marks":1},{"slot":20,"question":4,"section":"علم الاجتماع","unit":"الوحدة الثانية","topic":"الموضوع الثاني","cognitive_level":"فهم","type":"مقال قصير","marks":2},{"slot":21,"question":4,"section":"علم الاجتماع","unit":"الوحدة الأولى","topic":"الموضوع الثالث","cognitive_level":"تطبيق","type":"مقال قصير","marks":2},{"slot":22,"question":4,"section":"علم الاجتماع","unit":"الوحدة الأولى","topic":"الموضوع الثاني","cognitive_level":"مستويات عليا","type":"مقال قصير","marks":1},{"slot":23,"question":4,"section":"علم الاجتماع","unit":"الوحدة الثانية","topic":"الموضوع الرابع","cognitive_level":"مستويات عليا","type":"مقال قصير","marks":2}],"allowed_item_types":["اختيار من متعدد (موضوعي)","مقال قصير"],"types_not_in_spec":["صواب وخطأ","إكمال","مزاوجة","مقال طويل"],"document_defect":"في السؤال الرابع (علم الاجتماع) الجزئية الأولى مطبوع «درجة درجتان» بلا فصل واضح؛ حساب العمود (1×1 درجة + 2×3 درجات = 7 درجات) وحساب المستويات (12/12/6) يثبتان أنها درجتان. سُجّلت درجتان.","blueprint_type":"per_item","blueprint_note":"الوثيقة تحدد لكل جزئية موضوعها ووحدتها ومستواها ودرجتها، فالمواصفة per_item."},"scope":{"default":"الوحدتان الأولى والثانية من كل فرع (علم النفس وعلم الاجتماع)، كما في جدول المواصفة","important":"الكتاب المدرسي فيه أربع وحدات لكل فرع، لكن جدول المواصفة لا يشير إلا إلى الوحدتين الأولى والثانية. الوحدتان الثالثة والرابعة خارج نطاق ورقة الترم الأول حسب المواصفة المنشورة، وتُعلَّم «غير مشمولة في المواصفة» لو طلب المدرس أسئلة منها.","units":[{"section":"علم النفس","unit":"الوحدة الأولى: أساسيات فهم علم النفس","marks":7,"items":6,"topics":[{"no":"الأول","title":"نشأة علم النفس وتطوره","page":"2"},{"no":"الثاني","title":"تعريف علم النفس وأهدافه","page":"6"},{"no":"الثالث","title":"مجالات علم النفس وفروعه","page":"10"},{"no":"الرابع","title":"مناهج البحث في علم النفس","page":"14"}]},{"section":"علم النفس","unit":"الوحدة الثانية: الدوافع والانفعالات في حياتنا اليومية","marks":8,"items":5,"topics":[{"no":"الأول","title":"دوافع السلوك الإنساني","page":"20"},{"no":"الثاني","title":"الانفعالات","page":"26"},{"no":"الثالث","title":"أساليب التوافق","page":"32"},{"no":"الرابع","title":"أساليب حل الصراعات ومواجهة الإحباطات","page":"39"}]},{"section":"علم الاجتماع","unit":"الوحدة الأولى: تعريف علم الاجتماع، رواده، منهجية دراسته","marks":7,"items":5,"topics":[{"no":"الأول","title":"تعريف علم الاجتماع وأهمية دراسته","page":"88"},{"no":"الثاني","title":"الرواد المؤسسون لعلم الاجتماع","page":"92"},{"no":"الثالث","title":"مناهج البحث في علم الاجتماع","page":"98"},{"no":"الرابع","title":"فروع علم الاجتماع","page":"101"}]},{"section":"علم الاجتماع","unit":"الوحدة الثانية: البناء الاجتماعي والتنشئة الاجتماعية والضبط الاجتماعي","marks":8,"items":5,"topics":[{"no":"الأول","title":"البناء الاجتماعي","page":"106"},{"no":"الثاني","title":"الجامعات الاجتماعية (الجماعات الاجتماعية)","page":"109"},{"no":"الثالث","title":"النظم الاجتماعية","page":"112"},{"no":"الرابع","title":"التغير الاجتماعي","page":"116"},{"no":"الخامس","title":"التنشئة الاجتماعية","page":"121"},{"no":"السادس","title":"الضبط الاجتماعي","page":"128"}]}],"scope_note":"جدول المواصفة يشير إلى الموضوع الأول حتى الرابع فقط في الوحدتين. الوحدة الثانية لعلم الاجتماع فيها موضوعان إضافيان (التنشئة والضبط) غير مذكورين في الجدول.","unit_weights_source":"جدول المواصفات (أ) - 15 درجة لكل فرع، والدرجات موزعة على الأسئلة الأربعة","lesson_weights":"غير منشور - الوزارة تربط كل جزئية بموضوع ووحدة، لا بدرجة لكل موضوع"},"assessment":{"term_max":60,"term_breakdown":{"اختبار الفصل الدراسي الأول":30},"paper_marks":30,"condition":"يشترط حصول الطالب على ربع الدرجة في اختبار الفصل الدراسي الأول (الورقة الامتحانية)","formula":"درجة الطالب × النهاية العظمى الحالية للمادة ÷ 100 = الدرجة الحاصل عليها الطالب","decrees":"القرار الوزاري 138 لسنة 2024 و234 لسنة 2025","note":"الوثيقة تذكر 60 درجة كدرجة كبرى للفصل الدراسي الأول، ومنها 30 درجة لاختبار الفصل الدراسي الأول؛ لا تذكر توزيع الـ30 الباقية"},"official_wording":{"paper_header_required":"المرحلة – الصف – المادة – الزمن – الدرجة – الفصل الدراسي – تاريخ الامتحان","general_controls":["أن تكون أسئلة الورقة الامتحانية في حدود المقرر الدراسي المستهدف.","أن تتوزع الأسئلة على نواتج التعلم للمادة وفق الوزن النسبي لها.","أن تغطي الأسئلة مستويات الصعوبة المختلفة لتكون قادرة على التمييز بين مستويات التحصيل الدراسي للطالب.","أن تتدرج الأسئلة في الورقة الامتحانية من الأسهل إلى الأصعب.","أن توازن الورقة الامتحانية بين المستويات المعرفية المختلفة.","أن تكون الأسئلة محددة وواضحة في صياغتها اللغوية.","أن تستوفي الورقة الامتحانية البيانات الأساسية (المرحلة – الصف – المادة – الزمن – الدرجة – الفصل الدراسي – تاريخ الامتحان).","جودة تنسيق الورقة الامتحانية بما يضمن مقروئيتها؛ حجم الخط – نوع الخط – المسافات بين السطور – الهوامش – العناوين – تعليمات الأسئلة – جودة الطباعة – الخلو من الأخطاء اللغوية والطباعة."],"special_criteria":["أن تكون الأسئلة بنسبة (50%) مقال قصير (صياغات متنوعة)، ونسبة (50%) أسئلة موضوعية (اختيار من متعدد). ملحوظة: يتم حساب النسبة المئوية للأسئلة المقالية إلى الأسئلة الموضوعية وفقًا لمجموع الدرجات وليس لعدد الجزئيات، أي (15 درجة) للأسئلة الموضوعية (اختيار من متعدد)، (15) درجة للأسئلة المقالية (مقال قصير).","وتقيس المستويات المعرفية على النحو التالي: (الفهم 40%، التطبيق 40%، المستويات العليا 20%).","أن تتناسب الأسئلة مع الزمن المحدد للإجابة عنها (ساعتان) حيث يراعي زمن (15 دقيقة لقراءة الورقة الامتحانية ومراجعة الإجابة).","الدرجة الكبرى للفصل الدراسي الأول من (60 درجة) و{ درجة اختبار الفصل الدراسي الأول 30 درجة} ويشترط حصول الطالب على ربع الدرجة في اختبار الفصل الدراسي الأول (الورقة الامتحانية).","على واضع الامتحان الالتزام بالقرار الوزاري رقم (138) لسنة 2024، 234 لسنة 2025، المنظم للدراسة والامتحانات للعام الدراسي 2026/2027م."],"formula_note":"ملحوظة هامة: يطبق المعادلة الموضحة التالية: درجة الطالب × النهاية العظمى الحالية للمادة ÷ 100 = الدرجة الحاصل عليها الطالب.","verbatim_source":"الوثيقة الرسمية صفحات 2 و5، نقل حرفي بعد تصحيح ترتيب الحروف الناتج عن استخراج النص، ومُتحقق منه بصريًا"},"generator_rules":{"no_true_false":{"rule":"ممنوع صواب/خطأ","ministry_alignment":"متفق: المواصفة لا تعرف غير الاختيار من متعدد والمقال القصير","enforcement":"hard"},"quote_stems_from_ministry":{"rule":"نص السؤال يُقتبس من الكتاب المدرسي 2026-2027 لما يكون فيه اقتباس","enforcement":"hard_when_quote_applies"},"exact_question_count":{"rule":"عدد الأسئلة كما يطلبه المدرس","ministry_default_items":23,"ministry_questions":4,"enforcement":"user_request_wins_with_label"},"scope_default_whole_subject":{"rule":"النطاق = الوحدتان الأولى والثانية من الفرعين","ministry_scope":"علم النفس 15 + علم الاجتماع 15","enforcement":"hard_default"},"marks_follow_blueprint":{"rule":"التوزيع الرسمي: 7+8 لعلم النفس و8+7 لعلم الاجتماع","enforcement":"hard_when_conformant"},"levels_follow_blueprint":{"rule":"المستويات 40/40/20 بالدرجات","enforcement":"hard_when_conformant"},"section_identity":{"rule":"الورقة فيها فرعان، وكل فرع 15 درجة؛ لا تخلط أسئلة الفرعين في سؤال واحد","enforcement":"hard"}},"deviations_from_ministry":[{"case":"المدرس طلب عدد أسئلة مختلف عن 23","app_behavior":"ينفّذ ويعلّم المسودة «مخالف لمواصفة الوزارة (23 جزئية / 30 درجة)»"},{"case":"المدرس طلب فرعًا واحدًا فقط (علم نفس أو اجتماع)","app_behavior":"ينفّذ ويعلّم «نطاق مخالف: المواصفة تقسم 15/15 على الفرعين»، مع الحفاظ على 50/50 و40/40/20 داخل الفرع"},{"case":"المدرس طلب أسئلة من الوحدة الثالثة أو الرابعة","app_behavior":"ينفّذ ويعلّم «خارج نطاق جدول المواصفة، الوحدتان 1 و2 فقط»، لأن الكتاب فيه أربع وحدات"},{"case":"المدرس طلب صواب وخطأ","app_behavior":"يرفض ويقترح اختيار من متعدد"}],"open_fields":[{"field":"عدد بدائل سؤال الاختيار من متعدد","status":"غير منشور"},{"field":"درجات كل موضوع على حدة","status":"غير منشور","evidence":"التوزيع على مستوى السؤال والوحدة"},{"field":"نموذج إجابة أو روبرك للمقال القصير","status":"غير منشور"},{"field":"توزيع الـ30 درجة الباقية من الـ60","status":"غير منشور"},{"field":"كود المستند","status":"غير مطبوع على الوثيقة"},{"field":"موضوعا التنشئة والضبط في الوحدة الثانية لعلم الاجتماع","status":"غير مذكورين في جدول المواصفة","evidence":"الجدول يشير للموضوع الأول حتى الرابع فقط"}],"checks":[{"id":"sum_marks","assert":"sum(item.marks) == 30"},{"id":"count_items","assert":"len(item_blueprint) == 23"},{"id":"essay_objective_50_50","assert":"essay_marks == objective_marks == 15"},{"id":"levels_40_40_20","assert":"level_marks == {فهم:12, تطبيق:12, عليا:6}"},{"id":"section_split_15_15","assert":"section_marks == {علم النفس:15, علم الاجتماع:15}"},{"id":"no_true_false","assert":"no item.type in ['صواب وخطأ']"}],"textbook_structure":{"status":"مقروء","source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Secondry/Secondry2/Term1/StudentBook/Psychologyand_sociology_Sec2_Tr1.pdf","total_pages":181,"read_from":"صفحتَي المحتويات (ص 4 و5 من ملف الـPDF) — نص قابل للاستخراج","sections":["أولًا: علم النفس","ثانيًا: علم الاجتماع"],"units":[{"unit":"علم النفس — الوحدة الأولى: أساسيات فهم علم النفس","starts_page":1,"lessons":[{"title":"نشأة علم النفس وتطوره","page":2},{"title":"تعريف علم النفس وأهدافه","page":6},{"title":"مجالات علم النفس وفروعه","page":10},{"title":"مناهج البحث في علم النفس","page":14}]},{"unit":"علم النفس — الوحدة الثانية: الدوافع والانفعالات في حياتنا اليومية","starts_page":19,"lessons":[{"title":"دوافع السلوك الإنساني","page":20},{"title":"الانفعالات","page":26},{"title":"أساليب التوافق","page":32},{"title":"أساليب حل الصراعات ومواجهة الإحباطات","page":39}]},{"unit":"علم النفس — الوحدة الثالثة: العمليات المعرفية","starts_page":43,"lessons":[{"title":"الإحساس","page":44},{"title":"الانتباه","page":49},{"title":"الإدراك","page":53},{"title":"الذاكرة","page":57},{"title":"التفكير","page":64}]},{"unit":"علم النفس — الوحدة الرابعة: نظريات التعلم وتطبيقاتها التربوية","starts_page":69,"lessons":[{"title":"نظريات التعلم وتطبيقاتها التربوية","page":70},{"title":"مبادئ التعلم الجيد وأسس الاستذكار الفعال","page":81}]},{"unit":"علم الاجتماع — الوحدة الأولى: تعريف علم الاجتماع، رواده، منهجية دراسته","starts_page":87,"lessons":[{"title":"تعريف علم الاجتماع وأهمية دراسته","page":88},{"title":"الرواد المؤسسون لعلم الاجتماع","page":92},{"title":"مناهج البحث في علم الاجتماع","page":98},{"title":"فروع علم الاجتماع","page":101}]},{"unit":"علم الاجتماع — الوحدة الثانية: البناء الاجتماعى والتنشئة الاجتماعية والضبط الاجتماعى","starts_page":105,"lessons":[{"title":"البناء الاجتماعى","page":106},{"title":"الجامعات الاجتماعية","page":109},{"title":"النظم الاجتماعية","page":112},{"title":"التغير الاجتماعى","page":116},{"title":"التنشئة الاجتماعية","page":121},{"title":"الضبط الاجتماعى","page":128}]},{"unit":"علم الاجتماع — الوحدة الثالثة: الثقافة","starts_page":133,"lessons":[{"title":"مفهوم الثقافة","page":134},{"title":"ثقافة العمل التطوعى","page":138},{"title":"ثقافة العمل الحر","page":143}]},{"unit":"علم الاجتماع — الوحدة الرابعة: العولمة والمشكلات الاجتماعية","starts_page":149,"lessons":[{"title":"العولمة","page":150},{"title":"المشكلة الاجتماعية","page":154}]}],"final_review_page":161,"note":"الكتاب قسمان (علم النفس 4 وحدات، علم الاجتماع 4 وحدات) = 8 وحدات و29 موضوعًا. الاختبارات: الفصل الأول ص161، الثاني ص165، المراجع ص169. أرقام الصفحات مطبوعة قبل عنوان كل موضوع في الفهرس"},"blueprint_type":"per_item"}},{"subject_name":"التربية الدينية الإسلامية","grade":"الصف الخامس الابتدائي","academic_year":"2026-2027","system":"الابتدائية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"islamic-education_prim5_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الخامس الابتدائي","stage":"الابتدائية"},"subject":{"ar":"التربية الدينية الإسلامية"},"audiences":["التعليم العام"],"blueprint_type":"aggregate","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Islamic_prim_3_4_5_6.pdf","document_pages":7,"read_from":"قراءة بصرية لجدول المواصفة الخاص بالصف داخل ملف PDF (الجدول غير قابل للاستخراج كنص)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":60,"duration_minutes":90,"blueprint_type":"aggregate","cognitive_percent":{"تذكر":50,"فهم":30,"تطبيق":10,"مستويات عليا":10},"note":"النسب المعرفية مطبوعة في كل جدول: تذكر 50%، فهم 30%، تطبيق 10%، مستويات عليا 10%","structure":{"questions":5,"question_basis":"سؤال لكل محور محتوى (أ/ب)","items_total":20,"items_by_level":{"تذكر":10,"فهم":5,"تطبيق":3,"مستويات عليا":2},"marks_by_level":{"تذكر":15,"فهم":9,"تطبيق":4,"مستويات عليا":2}},"total_marks_note":"الورقة مطبوعة على 30 درجة، والملاحظة في الجدول: «تصحح الورقة الامتحانية من (30) ثم تضرب في (2)» — أي 60 درجة نهائية","marks_printed":30,"allowed_item_types":["مقال","موضوعي"],"types_not_in_spec":["صح وخطأ"],"content_distribution":[{"content":"العقائد","marks":5,"items":3},{"content":"القرآن الكريم","marks":8,"items":4},{"content":"العبادات","marks":5,"items":4},{"content":"سير وشخصيات","marks":7,"items":5},{"content":"القيم والأخلاق","marks":5,"items":4}],"content_distribution_note":"من صف «المجموع» في جدول المواصفة: 20 بندًا و30 درجة موزعة على 5 محاور","school_work":"غير منشور في المواصفة (الدرجة النهائية = 30 × 2)"},"open_fields":[],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Primary/Primary5/Term1/StudentBook/Islamic_prim5_tr1.pdf","total_pages":96,"read_from":"فهرس الكتاب (ص 4-5 من ملف الـPDF) قرئ كصور","units":[{"unit":"الوحدة الأولى: الإيمان والسلام","starts_page":6,"lessons":[{"axis":"العقيدة","title":"الإيمان بالكتب السماوية","page":7},{"axis":"القرآن والتفسير","title":"سورة الإنسان (تلاوة وحفظ وتفسير)","page":11},{"axis":"القرآن والتفسير","title":"أحكام النون الساكنة والتنوين","page":16},{"axis":"العبادات","title":"شهر رمضان","page":20},{"axis":"السير والشخصيات","title":"صلح الحديبية","page":24},{"axis":"السير والشخصيات","title":"أبو ذر الغفاري","page":28},{"axis":"القيم والأخلاق","title":"حق الجار","page":32},{"title":"مراجعة على الوحدة الأولى","page":37}]},{"unit":"الوحدة الثانية: طريق الإيمان","starts_page":38,"lessons":[{"axis":"العقيدة","title":"القرآن الكريم (آخر الكتب السماوية)","page":39},{"axis":"القرآن والتفسير","title":"سورة القيامة (تلاوة وحفظ وتفسير)","page":43},{"axis":"القرآن والتفسير","title":"مخارج الحروف","page":48},{"axis":"العبادات","title":"معنى الصوم","page":51},{"axis":"السير والشخصيات","title":"رسائل النبي ﷺ إلى الملوك","page":55},{"axis":"السير والشخصيات","title":"زيد بن ثابت","page":58},{"axis":"القيم والأخلاق","title":"طلب العلم","page":62},{"title":"مراجعة على الوحدة الثانية","page":66}]},{"unit":"الوحدة الثالثة: الدين والتواضع","starts_page":68,"lessons":[{"axis":"العقيدة","title":"نزول القرآن الكريم","page":69},{"axis":"القرآن والتفسير","title":"سورة المدثر (تلاوة وحفظ وتفسير)","page":73},{"axis":"العبادات","title":"شروط الصوم وآدابه","page":78},{"axis":"السير والشخصيات","title":"غزوة خيبر","page":82},{"axis":"السير والشخصيات","title":"سعد بن أبي وقاص","page":86},{"axis":"القيم والأخلاق","title":"التواضع خلق المسلم","page":89},{"title":"مراجعة على الوحدة الثالثة","page":93},{"title":"تقييمات (التقييم النهائي)","page":94}]}],"status":"مقروء"},"official_wording":["الزمن: ساعة ونصف.","ملاحظة: بناءً على القرار الوزاري (136) بتاريخ 2024/8/12م، تصحح الورقة الامتحانية من (30) ثم تضرب في (2).","النسب المئوية للمستويات المعرفية: تذكر 50%، فهم 30%، تطبيق 10%، مستويات عليا 10%."]}},{"subject_name":"التربية الدينية المسيحية","grade":"الصف الخامس الابتدائي","academic_year":"2026-2027","system":"الابتدائية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"christian-education_prim5_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الخامس الابتدائي","stage":"الابتدائية"},"subject":{"ar":"التربية الدينية المسيحية"},"audiences":["التعليم العام"],"blueprint_type":"aggregate","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Christian_prim_3_4_5_6.pdf","document_pages":9,"read_from":"قراءة بصرية لجدول المواصفة الخاص بالصف داخل ملف PDF (الجدول غير قابل للاستخراج كنص)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":60,"duration_minutes":90,"blueprint_type":"aggregate","cognitive_percent":{"تذكر":50,"فهم":30,"تطبيق":10,"مستويات عليا":10},"note":"النسب المعرفية مطبوعة في كل جدول: تذكر 50%، فهم 30%، تطبيق 10%، مستويات عليا 10%","structure":{"questions":5,"question_basis":"سؤال لكل محور محتوى (أ/ب)","items_total":20,"items_by_level":{"تذكر":10,"فهم":5,"تطبيق":3,"مستويات عليا":2},"marks_by_level":{"تذكر":15,"فهم":9,"تطبيق":4,"مستويات عليا":2}},"total_marks_note":"الورقة مطبوعة على 30 درجة، والملاحظة في الجدول: «تصحح الورقة الامتحانية من (30) ثم تضرب في (2)» — أي 60 درجة نهائية","marks_printed":30,"allowed_item_types":["مقال","موضوعي"],"types_not_in_spec":["صح وخطأ"],"content_distribution":[{"content":"العقائد","marks":5,"items":3},{"content":"المحفوظات","marks":8,"items":4},{"content":"العبادات","marks":5,"items":4},{"content":"شخصيات كتابية وتاريخية","marks":7,"items":5},{"content":"القيم والأخلاق","marks":5,"items":4}],"content_distribution_note":"من صف «المجموع» في جدول المواصفة: 20 بندًا و30 درجة موزعة على 5 محاور","school_work":"غير منشور في المواصفة (الدرجة النهائية = 30 × 2)"},"open_fields":[],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Primary/Primary5/Term1/StudentBook/Cristian_reliogion_prim5_t1.pdf","total_pages":98,"read_from":"صفحة محتويات الكتاب (ص 6 من ملف الـPDF) قرئت كصورة","units":[{"unit":"الوحدة الأولى: الطاعة والبركة","starts_page":7,"lessons":[{"axis":"العقيدة","title":"الملائكة","page":7},{"axis":"المحفوظات","title":"الموعظة على الجبل (مت 5: 1-16) - بعض الآيات الذهبية","page":12},{"axis":"العبادة","title":"الكنيسة في العهد القديم: فلك نوح","page":18},{"axis":"شخصيات كتابية","title":"داود (1) الراعي الصغير","page":23},{"axis":"شخصيات تاريخية","title":"السامرية - لقاء عند البئر","page":27},{"axis":"القيم والأخلاق","title":"حق الجار - إيليا والأرملة","page":31},{"title":"مراجعة على الوحدة الأولى","page":35}]},{"unit":"الوحدة الثانية: المحبة والتسامح","starts_page":37,"lessons":[{"axis":"العقيدة","title":"التجلي","page":37},{"axis":"المحفوظات","title":"بعض الآيات الذهبية","page":42},{"axis":"العبادة","title":"الكنيسة في العهد القديم - خيمة الاجتماع","page":46},{"axis":"شخصيات كتابية","title":"داود (2): المحارب","page":50},{"axis":"شخصيات تاريخية","title":"يوحنا الحبيب","page":54},{"axis":"القيم والأخلاق","title":"السعي في طلب العلم - الدكتور مجدي يعقوب","page":58},{"title":"مراجعة على الوحدة الثانية","page":63}]},{"unit":"الوحدة الثالثة: التواضع والتوبة","starts_page":65,"lessons":[{"axis":"العقيدة","title":"رموز العذراء مريم في العهد القديم","page":65},{"axis":"المحفوظات","title":"بعض الآيات الذهبية","page":70},{"axis":"العبادة","title":"التوبة - الابن الضال","page":74},{"axis":"شخصيات كتابية","title":"حياة داود (3) - داود الملك","page":79},{"axis":"شخصيات تاريخية","title":"الأنبا هيدرا","page":83},{"axis":"القيم والأخلاق","title":"التواضع - غسل الأرجل","page":87},{"title":"مراجعة على الوحدة الثالثة","page":91},{"title":"اختبارات على الفصل الدراسي الأول","page":92}]}],"note":"أرقام آيات المحفوظات مطبوعة في الفهرس لكن بعضها غير واضح في الصورة، فسُجّلت العناوين وأرقام الصفحات فقط","status":"مقروء"},"official_wording":["الزمن: ساعة ونصف.","ملاحظة: بناءً على القرار الوزاري (136) بتاريخ 2024/8/12م، تصحح الورقة الامتحانية من (30) ثم تضرب في (2).","النسب المئوية للمستويات المعرفية: تذكر 50%، فهم 30%، تطبيق 10%، مستويات عليا 10%."]}},{"subject_name":"الدراسات الاجتماعية","grade":"الصف الخامس الابتدائي","academic_year":"2026-2027","system":"الابتدائية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"social-studies_prim5_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الخامس الابتدائي","stage":"الابتدائية"},"subject":{"ar":"الدراسات الاجتماعية"},"audiences":["التعليم العام"],"blueprint_type":"aggregate","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Social_studies_prim_4_5_6.pdf","document_pages":6,"read_from":"قراءة بصرية لجدول مواصفات الصف داخل ملف PDF + طبقة نص مقروءة للضوابط العامة","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":30,"duration_minutes":90,"blueprint_type":"aggregate","structure":{"questions":4,"pattern":"كل سؤال من شقين: (أ) موضوعي و(ب) مقال","marks_per_question":[8,7,8,7],"marks_check":"7+8+7+8 = 30","note":"تتضمن الورقة أسئلة لقياس مهارة قراءة الخريطة"},"allowed_item_types":["موضوعي","مقال"],"types_not_in_spec":["صح وخطأ"],"cognitive_split_by_marks":"النسب نفسها في الصفوف الثلاثة (15/40/30/15) — مسجّلة من جداول الصفوف الرابع والخامس والسادس","cognitive_percent":{"تذكر":15,"فهم":40,"تطبيق":30,"مستويات عليا":15},"content_distribution":[{"unit":"الوحدة الأولى: مصر موقع متميز وطبيعة متنوعة","weight_percent":40,"marks":12,"marks_by_level":{"تذكر":2,"فهم":5,"تطبيق":4,"عليا":1},"lessons":["موقع مصر الفلكي","مظاهر سطح مصر","مناخ مصر","النباتات الطبيعية والحيوانات البرية"]},{"unit":"الوحدة الثانية: الحضارة المصرية القديمة","weight_percent":32,"marks":10,"marks_by_level":{"تذكر":1,"فهم":4,"تطبيق":3,"عليا":2},"lessons":["عوامل قيام الحضارة المصرية القديمة","حياة المصري القديم (عصور ما قبل التاريخ)","حياة المصري القديم (العصور التاريخية)","مصر في عصري البطالمة والرومان"]},{"unit":"الوحدة الثالثة: كنوز مصر","weight_percent":28,"marks":8,"marks_by_level":{"تذكر":1,"فهم":3,"تطبيق":3,"عليا":1},"lessons":["الثروة المعدنية ومصادر الطاقة","موارد المياه","المشروعات القومية (رؤية مصر للمستقبل)"]}]},"scope":{"default":"الوحدات الثلاث","units":[{"unit":"الوحدة الأولى: مصر موقع متميز وطبيعة متنوعة","lessons":["موقع مصر الفلكي","مظاهر سطح مصر","مناخ مصر","النباتات الطبيعية والحيوانات البرية"]},{"unit":"الوحدة الثانية: الحضارة المصرية القديمة","lessons":["عوامل قيام الحضارة المصرية القديمة","حياة المصري القديم (عصور ما قبل التاريخ)","حياة المصري القديم (العصور التاريخية)","مصر في عصري البطالمة والرومان"]},{"unit":"الوحدة الثالثة: كنوز مصر","lessons":["الثروة المعدنية ومصادر الطاقة","موارد المياه","المشروعات القومية (رؤية مصر للمستقبل)"]}],"note":"الوحدات والدروس من جدول مواصفات الصف نفسه (وليس من فهرس الكتاب)"},"official_wording":["الزمن المخصص للامتحان لصفوف الصف الرابع والخامس والسادس (ساعة ونصف).","أن تضم الورقة الامتحانية أسئلة موضوعية ومقالية حسب القرارات الوزارية، يجب عليها الطلاب جميعًا، على أن تكون درجات الورقة الامتحانية من (30) درجة.","السؤال الأول: (أ) موضوعي (ب) مقال — وكذلك الأسئلة الثاني والثالث والرابع.","تضم الورقة الامتحانية أربعة أسئلة يجيب عليها الطالب جميعًا (7+8+7+8 = 30).","تتضمن الورقة الامتحانية أسئلة لقياس مهارة قراءة الخريطة.","المعلومة الإثرائية لا تدخل في أسئلة الامتحان (الأرقام – الإحصائيات – التواريخ) ليست أهدافًا اختبارية."],"open_fields":[{"field":"عدد الجزئيات داخل كل شق","status":"غير منشور","evidence":"المواصفة تطبع 4 أسئلة × شقين (أ موضوعي، ب مقال) ودرجاتها 8+7+8+7، بدون عدد جزئيات لكل شق"}],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Primary/Primary5/Term1/StudentBook/Social_studies_prim5_t1.pdf","total_pages":98,"read_from":"صفحة المحتويات (ص 4 من ملف الـPDF) قرئت كصورة؛ والكتاب فيه «خريطة المنهج» (ص 5) تربط كل درس بالمفاهيم والمهارات والقيم والقضايا المعاصرة","units":[{"unit":"الوحدة الأولى: مصر موقع متميز وطبيعة متنوعة","starts_page":6,"lessons":[{"title":"موقع مصر الفلكي","page":8},{"title":"مظاهر سطح مصر","page":14},{"title":"مناخ مصر","page":22},{"title":"النباتات الطبيعية والحيوانات البرية","page":30},{"title":"تقييم الوحدة الأولى","page":36}]},{"unit":"الوحدة الثانية: الحضارة المصرية القديمة","starts_page":38,"lessons":[{"title":"عوامل قيام الحضارة المصرية القديمة","page":40},{"title":"حياة المصري القديم «عصور ما قبل التاريخ»","page":46},{"title":"حياة المصري القديم «العصور التاريخية»","page":52},{"title":"مصر في عصري البطالمة والرومان","page":58},{"title":"تقييم الوحدة الثانية","page":64}]},{"unit":"الوحدة الثالثة: كنوز مصر","starts_page":66,"lessons":[{"title":"الثروة المعدنية ومصادر الطاقة","page":68},{"title":"موارد المياه","page":76},{"title":"المشروعات القومية (رؤية مصر للمستقبل)","page":83},{"title":"تقييم الوحدة الثالثة","page":91},{"title":"مراجعة عامة على الفصل الدراسي الأول","page":93}]}],"status":"مقروء"}}},{"subject_name":"تكنولوجيا المعلومات والاتصالات","grade":"الصف الخامس الابتدائي","academic_year":"2026-2027","system":"الابتدائية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"ict_prim5_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الخامس الابتدائي","stage":"الابتدائية"},"subject":{"ar":"تكنولوجيا المعلومات والاتصالات"},"audiences":["التعليم العام"],"blueprint_type":"aggregate","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Ict_4_5_6.pdf","document_pages":6,"read_from":"قراءة بصرية لجدول مواصفات الورقة (ص 5 من PDF) وجداول محاور المنهج (ص 3-5)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":60,"duration_minutes":"غير منشور في المواصفة","blueprint_type":"aggregate","structure":{"questions":"غير منشور","pattern":"أسئلة اختيار من متعدد فقط","note":"المواصفة تنص: «امتحان الفصل الدراسي يُعقد في نهاية كل فصل دراسي، ويكون نوع الأسئلة اختيار من متعدد، ويقيس نواتج التعلم المستهدفة في الفصل الدراسي كاملًا»"},"total_marks_note":"درجة امتحان الفصل الدراسي 60 درجة (من أصل 100 للمادة)","allowed_item_types":["اختيار من متعدد"],"types_not_in_spec":["صح وخطأ","مقال"],"subject_total":{"total":100,"exam":60,"homework":10,"class_workbook":5,"weekly_assessment":10,"monthly_exam":15,"monthly_assessment":10,"attendance_behaviour":5,"printed_total":"100","computed_sum":115,"note":"الجدول يطبع مجموع 100 درجة، لكن مجموع البنود المطبوعة (60+10+5+10+15+10+5) = 115 — تعارض حسابي في الوثيقة، مسجّل كما هو"},"in_total":"نعم — للمادة درجة نهائية من 100 تُحسب وفق القرار الوزاري (151) بتاريخ 2026/8/18"},"scope":{"default":"الوحدتان","units":[{"unit":"الوحدة الأولى: دور التكنولوجيا في حياتنا","lessons":["الأجهزة الملحقة بالحاسب الآلي","الشبكات وأنواعها","أنظمة التواصل الذكية","مشكلات الاتصال بالإنترنت وخطوات حلها","الملفات الرقمية وكيفية التعامل معها","مشاركة المعلومات: متى وأين وكيف؟"]},{"unit":"الوحدة الثانية: احتياطات الأمن والسلامة الرقمية","lessons":["أساليب حماية البيانات والمعلومات","إدارة كلمات المرور","طرق التعامل مع المواقع الإلكترونية الاحتيالية","حقوق النشر","الأمن الوقائي وانتقاء المصادر الرقمية","توثيق المعلومات"]}]},"open_fields":[{"field":"عدد الأسئلة","status":"غير منشور","evidence":"المواصفة تحدد النوع (اختيار من متعدد) والدرجة (60) فقط، بدون عدد أسئلة"},{"field":"الزمن","status":"غير منشور","evidence":"لا يوجد زمن مطبوع في وثيقة المواصفة"}],"textbook_structure":{"status":"مقروء","source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Primary/Primary5/Term1/StudentBook/ICT_ARABIC_Prim5_TR1.pdf","total_pages":46,"read_from":"صفحة قائمة المحتويات قرئت كصورة وكذا نص PDF","units":[{"unit":"الوحدة الأولى: دور تكنولوجيا المعلومات في حياتنا","starts_page":6,"lessons":[{"title":"الأجهزة الملحقة بالحاسب الآلي","page":7},{"title":"الشبكات وأنواعها","page":10},{"title":"أنظمة التواصل الذكية","page":13},{"title":"مشكلات الاتصال بالإنترنت وخطوات حلها","page":16},{"title":"الملفات الرقمية وكيفية التعامل معها","page":19},{"title":"مشاركة المعلومات: متى وأين وكيف؟","page":23}]},{"unit":"الوحدة الثانية: احتياطات الأمن والسلامة الرقمية","starts_page":26,"lessons":[{"title":"أساليب حماية البيانات والمعلومات","page":27},{"title":"إدارة كلمات المرور","page":30},{"title":"طرق التعامل مع المواقع الإلكترونية الاحتيالية","page":33},{"title":"حقوق النشر","page":35},{"title":"الأمن الوقائي وانتقاء المصادر الرقمية","page":38},{"title":"توثيق المعلومات","page":41}]}],"note":"فهرس «الموضوعات» في ص 5؛ 6 دروس لكل وحدة"},"official_wording":["امتحان الفصل الدراسي: 60 درجة، الواجب المنزلي 10، كراسة الحصة 5، التقييم الأسبوعي 10، الاختبار الشهري 15، التقييم الشهري 10، المواظبة والسلوك 5، مجموع الدرجات 100 درجة.","يتم حساب الدرجة النهائية للمادة في ضوء ما ورد في القرار (151) بتاريخ 2026/8/18."]}},{"subject_name":"التربية الدينية الإسلامية","grade":"الصف الرابع الابتدائي","academic_year":"2026-2027","system":"الابتدائية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"islamic-education_prim4_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الرابع الابتدائي","stage":"الابتدائية"},"subject":{"ar":"التربية الدينية الإسلامية"},"audiences":["التعليم العام"],"blueprint_type":"aggregate","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Islamic_prim_3_4_5_6.pdf","document_pages":7,"read_from":"قراءة بصرية لجدول المواصفة الخاص بالصف داخل ملف PDF (الجدول غير قابل للاستخراج كنص)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":60,"duration_minutes":90,"blueprint_type":"aggregate","cognitive_percent":{"تذكر":50,"فهم":30,"تطبيق":10,"مستويات عليا":10},"note":"النسب المعرفية مطبوعة في كل جدول: تذكر 50%، فهم 30%، تطبيق 10%، مستويات عليا 10%","structure":{"questions":5,"question_basis":"سؤال لكل محور محتوى (أ/ب)","items_total":20,"items_by_level":{"تذكر":10,"فهم":5,"تطبيق":3,"مستويات عليا":2},"marks_by_level":{"تذكر":15,"فهم":9,"تطبيق":4,"مستويات عليا":2}},"total_marks_note":"الورقة مطبوعة على 30 درجة، والملاحظة في الجدول: «تصحح الورقة الامتحانية من (30) ثم تضرب في (2)» — أي 60 درجة نهائية","marks_printed":30,"allowed_item_types":["مقال","موضوعي"],"types_not_in_spec":["صح وخطأ"],"content_distribution":[{"content":"العقائد","marks":5,"items":3},{"content":"القرآن الكريم","marks":8,"items":4},{"content":"العبادات","marks":5,"items":4},{"content":"سير وشخصيات","marks":7,"items":5},{"content":"القيم والأخلاق","marks":5,"items":4}],"content_distribution_note":"من صف «المجموع» في جدول المواصفة: 20 بندًا و30 درجة موزعة على 5 محاور","school_work":"غير منشور في المواصفة (الدرجة النهائية = 30 × 2)"},"open_fields":[],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Primary/Primary4/Term1/StudentBook/Islamic_religion_prim4_t1.pdf","total_pages":98,"read_from":"فهرس الكتاب (ص 5-6 من ملف الـPDF) قرئ كصور","units":[{"unit":"الوحدة الأولى: الدين والكرم","starts_page":6,"lessons":[{"axis":"العقيدة","title":"الإيمان بالرسل","page":7},{"axis":"القرآن والتفسير","title":"سورة الانفطار (حفظ وتلاوة وتفسير)","page":11},{"axis":"القرآن والتفسير","title":"أحكام لام (أل)","page":16},{"axis":"العبادات","title":"الزكاة","page":19},{"axis":"السير والشخصيات","title":"بناء المسجد النبوي","page":23},{"axis":"السير والشخصيات","title":"أبو أيوب الأنصاري","page":26},{"axis":"القيم والأخلاق","title":"إكرام الضيف","page":29},{"title":"مراجعة على الوحدة الأولى","page":33}]},{"unit":"الوحدة الثانية: الأخوة في الدين","starts_page":35,"lessons":[{"axis":"العقيدة","title":"وظيفة الرسل","page":36},{"axis":"القرآن والتفسير","title":"سورة التكوير (حفظ وتلاوة وتفسير)","page":40},{"axis":"القرآن والتفسير","title":"أحكام النون الساكنة والتنوين (الإظهار الحلقي)","page":45},{"axis":"العبادات","title":"شروط الزكاة","page":48},{"axis":"السير والشخصيات","title":"المواءاة بين المهاجرين والأنصار","page":51},{"axis":"السير والشخصيات","title":"عبد الرحمن بن عوف","page":54},{"axis":"القيم والأخلاق","title":"الاعتماد على النفس","page":58},{"title":"مراجعة على الوحدة الثانية","page":62}]},{"unit":"الوحدة الثالثة: الدين وقبول الآخر","starts_page":64,"lessons":[{"axis":"العقيدة","title":"بين النبوة والرسالة","page":65},{"axis":"القرآن والتفسير","title":"سورة عبس (حفظ وتلاوة وتفسير)","page":68},{"axis":"القرآن والتفسير","title":"مراجعة على أحكام (لام أل) - الإظهار الحلقي","page":74},{"axis":"العبادات","title":"أنواع الزكاة","page":77},{"axis":"السير والشخصيات","title":"وثيقة المدينة وأسس الدولة الإسلامية","page":80},{"axis":"السير والشخصيات","title":"عثمان بن عفان","page":83},{"axis":"القيم والأخلاق","title":"السخاء","page":87},{"title":"مراجعة على الوحدة الثالثة","page":90},{"title":"تقييمات (مراجعة عامة)","page":92}]}],"status":"مقروء"},"official_wording":["الزمن: ساعة ونصف.","ملاحظة: بناءً على القرار الوزاري (136) بتاريخ 2024/8/12م، تصحح الورقة الامتحانية من (30) ثم تضرب في (2).","النسب المئوية للمستويات المعرفية: تذكر 50%، فهم 30%، تطبيق 10%، مستويات عليا 10%."]}},{"subject_name":"التربية الدينية المسيحية","grade":"الصف الرابع الابتدائي","academic_year":"2026-2027","system":"الابتدائية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"christian-education_prim4_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الرابع الابتدائي","stage":"الابتدائية"},"subject":{"ar":"التربية الدينية المسيحية"},"audiences":["التعليم العام"],"blueprint_type":"aggregate","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Christian_prim_3_4_5_6.pdf","document_pages":9,"read_from":"قراءة بصرية لجدول المواصفة الخاص بالصف داخل ملف PDF (الجدول غير قابل للاستخراج كنص)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":60,"duration_minutes":90,"blueprint_type":"aggregate","cognitive_percent":{"تذكر":50,"فهم":30,"تطبيق":10,"مستويات عليا":10},"note":"النسب المعرفية مطبوعة في كل جدول: تذكر 50%، فهم 30%، تطبيق 10%، مستويات عليا 10%","structure":{"questions":5,"question_basis":"سؤال لكل محور محتوى (أ/ب)","items_total":20,"items_by_level":{"تذكر":10,"فهم":5,"تطبيق":3,"مستويات عليا":2},"marks_by_level":{"تذكر":15,"فهم":9,"تطبيق":4,"مستويات عليا":2}},"total_marks_note":"الورقة مطبوعة على 30 درجة، والملاحظة في الجدول: «تصحح الورقة الامتحانية من (30) ثم تضرب في (2)» — أي 60 درجة نهائية","marks_printed":30,"allowed_item_types":["مقال","موضوعي"],"types_not_in_spec":["صح وخطأ"],"content_distribution":[{"content":"العقائد","marks":5,"items":3},{"content":"المحفوظات","marks":8,"items":4},{"content":"العبادات","marks":5,"items":4},{"content":"شخصيات كتابية وتاريخية","marks":7,"items":5},{"content":"القيم والأخلاق","marks":5,"items":4}],"content_distribution_note":"من صف «المجموع» في جدول المواصفة: 20 بندًا و30 درجة موزعة على 5 محاور","school_work":"غير منشور في المواصفة (الدرجة النهائية = 30 × 2)"},"open_fields":[],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Primary/Primary4/Term1/StudentBook/Cristian_religion_prim4_t1.pdf","total_pages":98,"read_from":"صفحة محتويات الكتاب (ص 6 من ملف الـPDF) قرئت كصورة","units":[{"unit":"الوحدة الأولى: محبة الآخرين","starts_page":7,"lessons":[{"axis":"العقيدة","title":"تدبير الخلاص - بشارة الملاك لزكريا","page":7},{"axis":"المحفوظات","title":"تسبحة العذراء (لو 1: 46-55) - بعض الآيات الذهبية","page":11},{"axis":"العبادة","title":"يارب علمنا أن نصلي","page":15},{"axis":"شخصيات كتابية","title":"يشوع بن نون","page":19},{"axis":"شخصيات تاريخية","title":"العذراء وأيوبات - زيارة سماوية","page":23},{"axis":"القيم والأخلاق","title":"ضيافة الغرباء - أليشع والمرأة الشونمية","page":28},{"title":"مراجعة على الوحدة الأولى","page":33}]},{"unit":"الوحدة الثانية: الصلاة ومشيئة الله","starts_page":35,"lessons":[{"axis":"العقيدة","title":"طفولة السيد المسيح","page":35},{"axis":"المحفوظات","title":"(لو 2: 20-32) - بعض الآيات الذهبية","page":40},{"axis":"العبادة","title":"قوة الصلاة - إيليا والمطر","page":44},{"axis":"شخصيات كتابية","title":"دوركاس وباراق","page":49},{"axis":"شخصيات تاريخية","title":"القديس أنبا نوفر","page":54},{"axis":"القيم والأخلاق","title":"الاعتماد على النفس - زكا العشار","page":59},{"title":"مراجعة على الوحدة الثانية","page":63}]},{"unit":"الوحدة الثالثة: الشجاعة والسخاء","starts_page":65,"lessons":[{"axis":"العقيدة","title":"يوحنا يمهد الطريق للسيد المسيح","page":65},{"axis":"المحفوظات","title":"بعض الآيات الذهبية","page":70},{"axis":"العبادة","title":"الصوم - التجربة على الجبل","page":72},{"axis":"شخصيات كتابية","title":"جدعون","page":76},{"axis":"شخصيات تاريخية","title":"أمير الشهداء - مارجرجس","page":80},{"axis":"القيم والأخلاق","title":"السخاء - الأرملة والفلسين","page":85},{"title":"مراجعة على الوحدة الثالثة","page":89},{"title":"اختبارات على الفصل الدراسي الأول","page":90}]}],"status":"مقروء"},"official_wording":["الزمن: ساعة ونصف.","ملاحظة: بناءً على القرار الوزاري (136) بتاريخ 2024/8/12م، تصحح الورقة الامتحانية من (30) ثم تضرب في (2).","النسب المئوية للمستويات المعرفية: تذكر 50%، فهم 30%، تطبيق 10%، مستويات عليا 10%."]}},{"subject_name":"الدراسات الاجتماعية","grade":"الصف الرابع الابتدائي","academic_year":"2026-2027","system":"الابتدائية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"social-studies_prim4_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الرابع الابتدائي","stage":"الابتدائية"},"subject":{"ar":"الدراسات الاجتماعية"},"audiences":["التعليم العام"],"blueprint_type":"aggregate","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Social_studies_prim_4_5_6.pdf","document_pages":6,"read_from":"قراءة بصرية لجدول مواصفات الصف داخل ملف PDF + طبقة نص مقروءة للضوابط العامة","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":30,"duration_minutes":90,"blueprint_type":"aggregate","structure":{"questions":4,"pattern":"كل سؤال من شقين: (أ) موضوعي و(ب) مقال","marks_per_question":[8,7,8,7],"marks_check":"7+8+7+8 = 30","note":"تتضمن الورقة أسئلة لقياس مهارة قراءة الخريطة"},"allowed_item_types":["موضوعي","مقال"],"types_not_in_spec":["صح وخطأ"],"cognitive_split_by_marks":"النسب نفسها في الصفوف الثلاثة (15/40/30/15) — مسجّلة من جداول الصفوف الرابع والخامس والسادس","cognitive_percent":{"تذكر":15,"فهم":40,"تطبيق":30,"مستويات عليا":15},"content_distribution":[{"unit":"الوحدة الأولى: (اتجاهاتنا ترسم خطواتنا)","weight_percent":30,"marks":9,"marks_by_level":{"تذكر":1,"فهم":3,"تطبيق":3,"عليا":2},"lessons":["الأماكن والاتجاهات من حولنا","الخريطة في حياتنا","تطور الخريطة","مصادر جمع المعلومات"]},{"unit":"الوحدة الثانية: (مدينتنا وحياتنا اليومية)","weight_percent":33,"marks":10,"marks_by_level":{"تذكر":1,"فهم":5,"تطبيق":3,"عليا":1},"lessons":["كيف تبدو مدينتنا","تطور مدينتنا","الأماكن الخدمية في مدينتنا","مدينتنا في المستقبل","أين تقع محافظتي؟"]},{"unit":"الوحدة الثالثة: (مصر ووطننا)","weight_percent":37,"marks":11,"marks_by_level":{"تذكر":2,"فهم":4,"تطبيق":4,"عليا":1},"lessons":["علم وطننا مصر","مصر على خريطة العالم","تضاريس أرضنا الجميلة","ثروات مصر الطبيعية والبشرية","المعالم التاريخية في مصر"]}]},"scope":{"default":"الوحدات الثلاث","units":[{"unit":"الوحدة الأولى: (اتجاهاتنا ترسم خطواتنا)","lessons":["الأماكن والاتجاهات من حولنا","الخريطة في حياتنا","تطور الخريطة","مصادر جمع المعلومات"]},{"unit":"الوحدة الثانية: (مدينتنا وحياتنا اليومية)","lessons":["كيف تبدو مدينتنا","تطور مدينتنا","الأماكن الخدمية في مدينتنا","مدينتنا في المستقبل","أين تقع محافظتي؟"]},{"unit":"الوحدة الثالثة: (مصر ووطننا)","lessons":["علم وطننا مصر","مصر على خريطة العالم","تضاريس أرضنا الجميلة","ثروات مصر الطبيعية والبشرية","المعالم التاريخية في مصر"]}],"note":"الوحدات والدروس من جدول مواصفات الصف نفسه (وليس من فهرس الكتاب)"},"official_wording":["الزمن المخصص للامتحان لصفوف الصف الرابع والخامس والسادس (ساعة ونصف).","أن تضم الورقة الامتحانية أسئلة موضوعية ومقالية حسب القرارات الوزارية، يجب عليها الطلاب جميعًا، على أن تكون درجات الورقة الامتحانية من (30) درجة.","السؤال الأول: (أ) موضوعي (ب) مقال — وكذلك الأسئلة الثاني والثالث والرابع.","تضم الورقة الامتحانية أربعة أسئلة يجيب عليها الطالب جميعًا (7+8+7+8 = 30).","تتضمن الورقة الامتحانية أسئلة لقياس مهارة قراءة الخريطة.","المعلومة الإثرائية لا تدخل في أسئلة الامتحان (الأرقام – الإحصائيات – التواريخ) ليست أهدافًا اختبارية."],"open_fields":[{"field":"عدد الجزئيات داخل كل شق","status":"غير منشور","evidence":"المواصفة تطبع 4 أسئلة × شقين (أ موضوعي، ب مقال) ودرجاتها 8+7+8+7، بدون عدد جزئيات لكل شق"}],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Primary/Primary4/Term1/StudentBook/Social_studies_prim4_t1.pdf","total_pages":114,"read_from":"صفحة المحتويات (ص 4 من ملف الـPDF) مقروءة نصًا وصورة","units":[{"unit":"الوحدة الأولى: اتجاهاتنا ترسم خطواتنا","starts_page":8,"lessons":[{"title":"الأماكن والاتجاهات من حولنا","page":10},{"title":"الخريطة في حياتنا","page":20},{"title":"تطور الخريطة","page":25},{"title":"مصادر جمع المعلومات","page":31},{"title":"تقييم الوحدة الأولى","page":36}]},{"unit":"الوحدة الثانية: مدينتنا وحياتنا اليومية","starts_page":38,"lessons":[{"title":"كيف تبدو مدينتنا؟","page":40},{"title":"تطور مدينتنا","page":46},{"title":"الأماكن الخدمية في مدينتنا","page":52},{"title":"مدينتنا في المستقبل","page":58},{"title":"أين تقع محافظتي؟","page":62},{"title":"تقييم الوحدة الثانية","page":68}]},{"unit":"الوحدة الثالثة: مصر وطننا","starts_page":70,"lessons":[{"title":"علم وطننا مصر","page":72},{"title":"مصر على خريطة العالم","page":78},{"title":"تضاريس أرضنا الجميلة","page":84},{"title":"ثروات مصر الطبيعية والبشرية","page":90},{"title":"المعالم التاريخية في مصر","page":98},{"title":"تقييم الوحدة الثالثة","page":106},{"title":"مراجعة عامة على الفصل الدراسي الأول","page":108}]}],"status":"مقروء"}}},{"subject_name":"تكنولوجيا المعلومات والاتصالات","grade":"الصف الرابع الابتدائي","academic_year":"2026-2027","system":"الابتدائية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"ict_prim4_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف الرابع الابتدائي","stage":"الابتدائية"},"subject":{"ar":"تكنولوجيا المعلومات والاتصالات"},"audiences":["التعليم العام"],"blueprint_type":"aggregate","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Ict_4_5_6.pdf","document_pages":6,"read_from":"قراءة بصرية لجدول مواصفات الورقة (ص 5 من PDF) وجداول محاور المنهج (ص 3-5)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":60,"duration_minutes":"غير منشور في المواصفة","blueprint_type":"aggregate","structure":{"questions":"غير منشور","pattern":"أسئلة اختيار من متعدد فقط","note":"المواصفة تنص: «امتحان الفصل الدراسي يُعقد في نهاية كل فصل دراسي، ويكون نوع الأسئلة اختيار من متعدد، ويقيس نواتج التعلم المستهدفة في الفصل الدراسي كاملًا»"},"total_marks_note":"درجة امتحان الفصل الدراسي 60 درجة (من أصل 100 للمادة)","allowed_item_types":["اختيار من متعدد"],"types_not_in_spec":["صح وخطأ","مقال"],"subject_total":{"total":100,"exam":60,"homework":10,"class_workbook":5,"weekly_assessment":10,"monthly_exam":15,"monthly_assessment":10,"attendance_behaviour":5,"printed_total":"100","computed_sum":115,"note":"الجدول يطبع مجموع 100 درجة، لكن مجموع البنود المطبوعة (60+10+5+10+15+10+5) = 115 — تعارض حسابي في الوثيقة، مسجّل كما هو"},"in_total":"نعم — للمادة درجة نهائية من 100 تُحسب وفق القرار الوزاري (151) بتاريخ 2026/8/18"},"scope":{"default":"الوحدتان","units":[{"unit":"الوحدة الأولى: دور التكنولوجيا في حياتنا","lessons":["أدوات الاستكشافات العلمية","أجهزة الحاسب ومكوناتها","أنظمة التشغيل","التكنولوجيا المساعدة","المشكلات التكنولوجية الشائعة وحلولها","مصادر جمع البيانات وتحليلها والمراجعة"]},{"unit":"الوحدة الثانية: احتياطات الأمن والسلامة الرقمية","lessons":["الحماية من مخاطر شبكة الإنترنت","الاستخدام الصحيح والأخلاقي لتكنولوجيا المعلومات","عمليات البحث على شبكة الإنترنت","الجهات المسئولة عن حل مشكلات الإنترنت","الأمان الرقمي","مشروع تطبيقي"]}]},"open_fields":[{"field":"عدد الأسئلة","status":"غير منشور","evidence":"المواصفة تحدد النوع (اختيار من متعدد) والدرجة (60) فقط، بدون عدد أسئلة"},{"field":"الزمن","status":"غير منشور","evidence":"لا يوجد زمن مطبوع في وثيقة المواصفة"}],"textbook_structure":{"status":"مقروء","source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Primary/Primary4/Term1/StudentBook/ICT_ARABIC_Prim4_TR1.pdf","total_pages":55,"read_from":"صفحة قائمة المحتويات قرئت كصورة وكذا نص PDF","units":[{"unit":"الوحدة الأولى: دور تكنولوجيا المعلومات في حياتنا","starts_page":4,"lessons":[{"title":"أدوات الاستكشافات العلمية","page":5},{"title":"أجهزة الحاسب ومكوناتها","page":9},{"title":"أنظمة التشغيل","page":13},{"title":"التكنولوجيا المساعدة","page":17},{"title":"المشكلات التكنولوجية الشائعة وحلولها","page":21},{"title":"مصادر جمع البيانات وتحليلها","page":25}]},{"unit":"الوحدة الثانية: احتياطات الأمن والسلامة الرقمية","starts_page":29,"lessons":[{"title":"الحماية من مخاطر شبكة الإنترنت","page":30},{"title":"الاستخدام الصحيح والأخلاقي لتكنولوجيا المعلومات","page":34},{"title":"عمليات البحث على شبكة الإنترنت","page":28},{"title":"الجهات المسئولة عن حل مشكلات الإنترنت","page":42},{"title":"الأمان الرقمي","page":46},{"title":"مشروع تطبيقي","page":50}]}],"note":"الوحدة الأولى 6 دروس والثانية 6 دروس. صفحة الدرس الثالث بالوحدة الثانية مطبوعة «28» في الفهرس وهي على الأرجح خطأ مطبعي (تأتي بعد 34 وقبل 42)؛ سُجّلت كما هي"},"official_wording":["امتحان الفصل الدراسي: 60 درجة، الواجب المنزلي 10، كراسة الحصة 5، التقييم الأسبوعي 10، الاختبار الشهري 15، التقييم الشهري 10، المواظبة والسلوك 5، مجموع الدرجات 100 درجة.","يتم حساب الدرجة النهائية للمادة في ضوء ما ورد في القرار (151) بتاريخ 2026/8/18."]}},{"subject_name":"التربية الدينية الإسلامية","grade":"الصف السادس الابتدائي","academic_year":"2026-2027","system":"الابتدائية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"islamic-education_prim6_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف السادس الابتدائي","stage":"الابتدائية"},"subject":{"ar":"التربية الدينية الإسلامية"},"audiences":["التعليم العام"],"blueprint_type":"aggregate","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Islamic_prim_3_4_5_6.pdf","document_pages":7,"read_from":"قراءة بصرية لجدول المواصفة الخاص بالصف داخل ملف PDF (الجدول غير قابل للاستخراج كنص)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":60,"duration_minutes":90,"blueprint_type":"aggregate","cognitive_percent":{"تذكر":50,"فهم":30,"تطبيق":10,"مستويات عليا":10},"note":"النسب المعرفية مطبوعة في كل جدول: تذكر 50%، فهم 30%، تطبيق 10%، مستويات عليا 10%","structure":{"questions":5,"question_basis":"سؤال لكل محور محتوى (أ/ب)","items_total":20,"items_by_level":{"تذكر":10,"فهم":5,"تطبيق":3,"مستويات عليا":2},"marks_by_level":{"تذكر":15,"فهم":9,"تطبيق":4,"مستويات عليا":2}},"total_marks_note":"الورقة مطبوعة على 30 درجة، والملاحظة في الجدول: «تصحح الورقة الامتحانية من (30) ثم تضرب في (2)» — أي 60 درجة نهائية","marks_printed":30,"allowed_item_types":["مقال","موضوعي"],"types_not_in_spec":["صح وخطأ"],"content_distribution":[{"content":"العقائد","marks":5,"items":3},{"content":"القرآن الكريم","marks":8,"items":4},{"content":"العبادات","marks":5,"items":4},{"content":"سير وشخصيات","marks":7,"items":5},{"content":"القيم والأخلاق","marks":5,"items":4}],"content_distribution_note":"من صف «المجموع» في جدول المواصفة: 20 بندًا و30 درجة موزعة على 5 محاور","school_work":"غير منشور في المواصفة (الدرجة النهائية = 30 × 2)"},"open_fields":[],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Primary/Primary6/Term1/StudentBook/Islamic_Education_Primary6_T1.pdf","total_pages":98,"read_from":"فهرس الكتاب (ص 5-6 من ملف الـPDF) قرئ كصور؛ نص الكتاب مش قابل للاستخراج الآلي (خط مُدمج)","units":[{"unit":"الوحدة الأولى: الرحمة والرفق","starts_page":5,"lessons":[{"axis":"العقيدة","title":"الإيمان باليوم الآخر","page":7},{"axis":"القرآن والتفسير","title":"سورة المعارج (تلاوة وحفظ وتفسير)","page":11},{"axis":"القرآن والتفسير","title":"ورَدِّل القرآن ترتيلًا: أحكام الاستعاذة والبسملة","page":17},{"axis":"العبادات","title":"الحج","page":20},{"axis":"السير والشخصيات","title":"غزوة حنين","page":23},{"axis":"السير والشخصيات","title":"الصحابي الجليل أبو هريرة","page":28},{"axis":"القيم والأخلاق","title":"الرفق بالحيوان","page":33},{"title":"مراجعة على الوحدة الأولى","page":38}]},{"unit":"الوحدة الثانية: الأخوة في الدين","starts_page":39,"lessons":[{"axis":"العقيدة","title":"الإيمان بالبعث والنشور","page":40},{"axis":"القرآن والتفسير","title":"سورة الحاقة (تلاوة وحفظ وتفسير)","page":44},{"axis":"القرآن والتفسير","title":"أحكام الميم الساكنة","page":50},{"axis":"العبادات","title":"أركان الحج","page":53},{"axis":"السير والشخصيات","title":"حصار الطائف","page":57},{"axis":"السير والشخصيات","title":"الإمام أبو حنيفة النعمان","page":61},{"axis":"القيم والأخلاق","title":"الاجتهاد في العلم","page":64},{"title":"مراجعة على الوحدة الثانية","page":68}]},{"unit":"الوحدة الثالثة: التقوى والعمل الصالح","starts_page":69,"lessons":[{"axis":"العقيدة","title":"الإيمان بالحساب والجزاء","page":70},{"axis":"القرآن والتفسير","title":"سورة القلم (تلاوة وحفظ وتفسير)","page":74},{"axis":"العبادات","title":"آداب الحج","page":80},{"axis":"السير والشخصيات","title":"غزوة تبوك","page":83},{"axis":"السير والشخصيات","title":"الإمام مالك بن أنس","page":86},{"axis":"القيم والأخلاق","title":"التقوى","page":89},{"title":"مراجعة على الوحدة الثالثة","page":93},{"title":"تقييمات الفصل الدراسي (التقييم النهائي)","page":94}]}],"status":"مقروء"},"official_wording":["الزمن: ساعة ونصف.","ملاحظة: بناءً على القرار الوزاري (136) بتاريخ 2024/8/12م، تصحح الورقة الامتحانية من (30) ثم تضرب في (2).","النسب المئوية للمستويات المعرفية: تذكر 50%، فهم 30%، تطبيق 10%، مستويات عليا 10%."]}},{"subject_name":"التربية الدينية المسيحية","grade":"الصف السادس الابتدائي","academic_year":"2026-2027","system":"الابتدائية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"christian-education_prim6_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف السادس الابتدائي","stage":"الابتدائية"},"subject":{"ar":"التربية الدينية المسيحية"},"audiences":["التعليم العام"],"blueprint_type":"aggregate","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Christian_prim_3_4_5_6.pdf","document_pages":9,"read_from":"قراءة بصرية لجدول المواصفة الخاص بالصف داخل ملف PDF (الجدول غير قابل للاستخراج كنص)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":60,"duration_minutes":90,"blueprint_type":"aggregate","cognitive_percent":{"تذكر":50,"فهم":30,"تطبيق":10,"مستويات عليا":10},"note":"النسب المعرفية مطبوعة في كل جدول: تذكر 50%، فهم 30%، تطبيق 10%، مستويات عليا 10%","structure":{"questions":5,"question_basis":"سؤال لكل محور محتوى (أ/ب)","items_total":20,"items_by_level":{"تذكر":10,"فهم":5,"تطبيق":3,"مستويات عليا":2},"marks_by_level":{"تذكر":15,"فهم":9,"تطبيق":4,"مستويات عليا":2}},"total_marks_note":"الورقة مطبوعة على 30 درجة، والملاحظة في الجدول: «تصحح الورقة الامتحانية من (30) ثم تضرب في (2)» — أي 60 درجة نهائية","marks_printed":30,"allowed_item_types":["مقال","موضوعي"],"types_not_in_spec":["صح وخطأ"],"content_distribution":[{"content":"العقائد","marks":5,"items":3},{"content":"المحفوظات","marks":8,"items":4},{"content":"العبادات","marks":5,"items":4},{"content":"شخصيات كتابية وتاريخية","marks":7,"items":5},{"content":"القيم والأخلاق","marks":5,"items":4}],"content_distribution_note":"من صف «المجموع» في جدول المواصفة: 20 بندًا و30 درجة موزعة على 5 محاور","school_work":"غير منشور في المواصفة (الدرجة النهائية = 30 × 2)"},"open_fields":[],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Primary/Primary6/Term1/StudentBook/Christian_Education_Primary6_T1.pdf","total_pages":98,"read_from":"صفحة محتويات الكتاب (ص 6 من ملف الـPDF)","units":[{"unit":"الوحدة الأولى: الله في حياة قديسيه","starts_page":7,"lessons":[{"axis":"العقيدة","title":"الله واحد مثلث الأقانيم","page":7},{"axis":"المحفوظات","title":"(مت 5: 42-48) بعض الآيات الذهبية","page":11},{"axis":"العبادة","title":"قوة الصلاة والصوم","page":15},{"axis":"شخصيات كتابية","title":"حياة اليشع النبي","page":19},{"axis":"شخصيات تاريخية","title":"القديس مارمرقس الرسول (كاروز الديار المصرية)","page":23},{"axis":"القيم والأخلاق","title":"الرفق بالحيوان - حمار بلعام","page":27},{"title":"مراجعة على الوحدة الأولى","page":31}]},{"unit":"الوحدة الثانية: الصبر والاجتهاد","starts_page":33,"lessons":[{"axis":"العقيدة","title":"وحدة الكتاب المقدس","page":33},{"axis":"المحفوظات","title":"(مت 6: 1-4) - (مت 6: 5-8)","page":39},{"axis":"العبادة","title":"كيف نطلب في صلاتنا - عرس قانا الجليل","page":44},{"axis":"شخصيات كتابية","title":"حياة إرميا النبي","page":48},{"axis":"شخصيات تاريخية","title":"سمعان الشيخ","page":52},{"axis":"القيم والأخلاق","title":"الاجتهاد في العلم - ديديموس","page":56},{"title":"مراجعة على الوحدة الثانية","page":60}]},{"unit":"الوحدة الثالثة: سلطان الرب يسوع","starts_page":62,"lessons":[{"axis":"العقيدة","title":"سلطان الرب يسوع في الخلق - المولود أعمى","page":62},{"axis":"المحفوظات","title":"بعض الآيات الذهبية","page":67},{"axis":"العبادة","title":"التوبة","page":71},{"axis":"شخصيات كتابية","title":"إشعياء النبي","page":75},{"axis":"شخصيات تاريخية","title":"الأخوة - لعازر ومريم ومرثا","page":79},{"axis":"القيم والأخلاق","title":"التقوى - الأنبا بيشوي","page":84},{"title":"مراجعة على الوحدة الثالثة","page":89},{"title":"اختبارات على الفصل الدراسي الأول","page":90}]}],"note":"عنوان درس العبادة في الوحدة الثالثة ظهر في النص المستخرج بخط غير واضح (التوبة - اسم يوناني)، سُجّل «التوبة» فقط","status":"مقروء"},"official_wording":["الزمن: ساعة ونصف.","ملاحظة: بناءً على القرار الوزاري (136) بتاريخ 2024/8/12م، تصحح الورقة الامتحانية من (30) ثم تضرب في (2).","النسب المئوية للمستويات المعرفية: تذكر 50%، فهم 30%، تطبيق 10%، مستويات عليا 10%."]}},{"subject_name":"الدراسات الاجتماعية","grade":"الصف السادس الابتدائي","academic_year":"2026-2027","system":"الابتدائية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"social-studies_prim6_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف السادس الابتدائي","stage":"الابتدائية"},"subject":{"ar":"الدراسات الاجتماعية"},"audiences":["التعليم العام"],"blueprint_type":"aggregate","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Social_studies_prim_4_5_6.pdf","document_pages":6,"read_from":"قراءة بصرية لجدول مواصفات الصف داخل ملف PDF + طبقة نص مقروءة للضوابط العامة","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":30,"duration_minutes":90,"blueprint_type":"aggregate","structure":{"questions":4,"pattern":"كل سؤال من شقين: (أ) موضوعي و(ب) مقال","marks_per_question":[8,7,8,7],"marks_check":"7+8+7+8 = 30","note":"تتضمن الورقة أسئلة لقياس مهارة قراءة الخريطة"},"allowed_item_types":["موضوعي","مقال"],"types_not_in_spec":["صح وخطأ"],"cognitive_split_by_marks":"النسب نفسها في الصفوف الثلاثة (15/40/30/15) — مسجّلة من جداول الصفوف الرابع والخامس والسادس","cognitive_percent":{"تذكر":15,"فهم":40,"تطبيق":30,"مستويات عليا":15},"content_distribution":[{"unit":"الوحدة الأولى: وطننا العربي خصائص وتحديات","weight_percent":36,"marks":11,"marks_by_level":{"تذكر":2,"فهم":5,"تطبيق":2,"عليا":2},"lessons":["وطننا العربي (الموقع - الأهمية)","تضاريس وطننا العربي","وطننا العربي (المناخ - النبات الطبيعي)","التحديات البيئية في وطننا العربي"]},{"unit":"الوحدة الثانية: الدولة الإسلامية من النشأة إلى العالمية","weight_percent":33,"marks":10,"marks_by_level":{"تذكر":1,"فهم":4,"تطبيق":4,"عليا":1},"lessons":["شبه الجزيرة العربية (قبل وبعد ظهور الإسلام)","الهجرة وعالمية الدعوة","إنجازات الخلفاء الراشدين","الدولة الإسلامية (الأمويون - العباسيون)"]},{"unit":"الوحدة الثالثة: وطننا العربي والتنمية الاقتصادية","weight_percent":31,"marks":9,"marks_by_level":{"تذكر":1,"فهم":3,"تطبيق":4,"عليا":1},"lessons":["النشاط الزراعي في وطننا العربي","الثروة الحيوانية والسمكية","المعادن ومصادر الطاقة","النشاط السياحي","التجارة في وطننا العربي"]}]},"scope":{"default":"الوحدات الثلاث","units":[{"unit":"الوحدة الأولى: وطننا العربي خصائص وتحديات","lessons":["وطننا العربي (الموقع - الأهمية)","تضاريس وطننا العربي","وطننا العربي (المناخ - النبات الطبيعي)","التحديات البيئية في وطننا العربي"]},{"unit":"الوحدة الثانية: الدولة الإسلامية من النشأة إلى العالمية","lessons":["شبه الجزيرة العربية (قبل وبعد ظهور الإسلام)","الهجرة وعالمية الدعوة","إنجازات الخلفاء الراشدين","الدولة الإسلامية (الأمويون - العباسيون)"]},{"unit":"الوحدة الثالثة: وطننا العربي والتنمية الاقتصادية","lessons":["النشاط الزراعي في وطننا العربي","الثروة الحيوانية والسمكية","المعادن ومصادر الطاقة","النشاط السياحي","التجارة في وطننا العربي"]}],"note":"الوحدات والدروس من جدول مواصفات الصف نفسه (وليس من فهرس الكتاب)"},"official_wording":["الزمن المخصص للامتحان لصفوف الصف الرابع والخامس والسادس (ساعة ونصف).","أن تضم الورقة الامتحانية أسئلة موضوعية ومقالية حسب القرارات الوزارية، يجب عليها الطلاب جميعًا، على أن تكون درجات الورقة الامتحانية من (30) درجة.","السؤال الأول: (أ) موضوعي (ب) مقال — وكذلك الأسئلة الثاني والثالث والرابع.","تضم الورقة الامتحانية أربعة أسئلة يجيب عليها الطالب جميعًا (7+8+7+8 = 30).","تتضمن الورقة الامتحانية أسئلة لقياس مهارة قراءة الخريطة.","المعلومة الإثرائية لا تدخل في أسئلة الامتحان (الأرقام – الإحصائيات – التواريخ) ليست أهدافًا اختبارية."],"open_fields":[{"field":"عدد الجزئيات داخل كل شق","status":"غير منشور","evidence":"المواصفة تطبع 4 أسئلة × شقين (أ موضوعي، ب مقال) ودرجاتها 8+7+8+7، بدون عدد جزئيات لكل شق"}],"textbook_structure":{"source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Primary/Primary6/Term1/StudentBook/Social_Studies_Primary6_T1.pdf","total_pages":114,"read_from":"صفحة المحتويات (ص 4 من ملف الـPDF) قرئت كصورة؛ والكتاب فيه «خريطة المنهج» (ص 5) تربط كل درس بالمفاهيم والمهارات والقيم والقضايا المعاصرة","units":[{"unit":"الوحدة الأولى: وطننا العربي (خصائص وتحديات)","starts_page":6,"lessons":[{"title":"وطننا العربي (الموقع - الأهمية)","page":8},{"title":"تضاريس وطننا العربي","page":16},{"title":"وطننا العربي (المناخ - النبات الطبيعي)","page":24},{"title":"التحديات البيئية في وطننا العربي","page":30},{"title":"تقييم الوحدة الأولى","page":37}]},{"unit":"الوحدة الثانية: الدولة الإسلامية من النشأة إلى العالمية","starts_page":40,"lessons":[{"title":"شبه الجزيرة العربية (قبل وبعد ظهور الإسلام)","page":42},{"title":"الهجرة وعالمية الدعوة","page":50},{"title":"إنجازات الخلفاء الراشدين","page":56},{"title":"الدولة الإسلامية (الأمويون - العباسيون)","page":64},{"title":"تقييم الوحدة الثانية","page":71}]},{"unit":"الوحدة الثالثة: وطننا العربي والتنمية الاقتصادية","starts_page":73,"lessons":[{"title":"النشاط الزراعي في وطننا العربي","page":76},{"title":"الثروة الحيوانية والسمكية في وطننا العربي","page":84},{"title":"المعادن ومصادر الطاقة في وطننا العربي","page":92},{"title":"النشاط السياحي في وطننا العربي","page":100},{"title":"تقييم الوحدة الثالثة","page":106},{"title":"مراجعة عامة على الفصل الدراسي الأول","page":108}]}],"status":"مقروء"}}},{"subject_name":"تكنولوجيا المعلومات والاتصالات","grade":"الصف السادس الابتدائي","academic_year":"2026-2027","system":"الابتدائية","source_label":"","source_url":"","spec":{"schema":"zm-academy/exam-spec@1","id":"ict_prim6_2026-2027_t1","language":"ar","academic_year":"2026-2027","term":"الفصل الدراسي الأول","grade":{"ar":"الصف السادس الابتدائي","stage":"الابتدائية"},"subject":{"ar":"تكنولوجيا المعلومات والاتصالات"},"audiences":["التعليم العام"],"blueprint_type":"aggregate","generator_rules":{"no_true_false":true,"quote_stems_from_ministry":true,"exact_question_count":true,"scope_default":"المقرر كاملًا إلا إذا حُددت وحدة"},"sources":{"document":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/paper_test_specs/General_education/General_education/Ict_4_5_6.pdf","document_pages":6,"read_from":"قراءة بصرية لجدول مواصفات الورقة (ص 5 من PDF) وجداول محاور المنهج (ص 3-5)","index":"https://ellibrary.moe.gov.eg/ExamPaperSpecifications/"},"generated_by":"spec task agent","paper":{"total_marks":60,"duration_minutes":"غير منشور في المواصفة","blueprint_type":"aggregate","structure":{"questions":"غير منشور","pattern":"أسئلة اختيار من متعدد فقط","note":"المواصفة تنص: «امتحان الفصل الدراسي يُعقد في نهاية كل فصل دراسي، ويكون نوع الأسئلة اختيار من متعدد، ويقيس نواتج التعلم المستهدفة في الفصل الدراسي كاملًا»"},"total_marks_note":"درجة امتحان الفصل الدراسي 60 درجة (من أصل 100 للمادة)","allowed_item_types":["اختيار من متعدد"],"types_not_in_spec":["صح وخطأ","مقال"],"subject_total":{"total":100,"exam":60,"homework":10,"class_workbook":5,"weekly_assessment":10,"monthly_exam":15,"monthly_assessment":10,"attendance_behaviour":5,"printed_total":"100","computed_sum":115,"note":"الجدول يطبع مجموع 100 درجة، لكن مجموع البنود المطبوعة (60+10+5+10+15+10+5) = 115 — تعارض حسابي في الوثيقة، مسجّل كما هو"},"in_total":"نعم — للمادة درجة نهائية من 100 تُحسب وفق القرار الوزاري (151) بتاريخ 2026/8/18"},"scope":{"default":"الوحدتان","units":[{"unit":"الوحدة الأولى: دور التكنولوجيا في حياتنا","lessons":["شبكات الكمبيوتر","التكنولوجيا المستقبلية"]},{"unit":"الوحدة الثانية: احتياطات الأمن والسلامة الرقمية","lessons":["غير مقروء (تكملة جدول الصف السادس تحتاج قراءة بصرية)"]}]},"open_fields":[{"field":"عدد الأسئلة","status":"غير منشور","evidence":"المواصفة تحدد النوع (اختيار من متعدد) والدرجة (60) فقط، بدون عدد أسئلة"},{"field":"الزمن","status":"غير منشور","evidence":"لا يوجد زمن مطبوع في وثيقة المواصفة"}],"textbook_structure":{"status":"مقروء","source":"https://elearnningcontent.blob.core.windows.net/elearnningcontent/2026_2027/Primary/Primary6/Term1/StudentBook/ICT_ARABIC_Prim6_TR1.pdf","total_pages":57,"read_from":"صفحة قائمة المحتويات قرئت كصورة وكذا نص PDF","units":[{"unit":"الوحدة الأولى: دور تكنولوجيا المعلومات في حياتنا","starts_page":7,"lessons":[{"title":"شبكات الكمبيوتر","page":8},{"title":"التكنولوجيا المستقبلية","page":11},{"title":"التكنولوجيا المتطورة لذوي الاحتياجات الخاصة","page":14},{"title":"أدوات البحث الرقمي","page":17},{"title":"كيف تعمل أنظمة تشغيل الأجهزة","page":20},{"title":"أنا مصمم مواقع إنترنت","page":24}]},{"unit":"الوحدة الثانية: احتياطات الأمن والسلامة الرقمية","starts_page":28,"lessons":[{"title":"عالم الألعاب الإلكترونية: متعة وأمان","page":29},{"title":"حماية بياناتي الرقمية","page":34},{"title":"كن بطل الأمن السيبراني","page":38},{"title":"التداول المالي","page":43},{"title":"الحوسبة السحابية","page":48},{"title":"تطبيقات التخزين السحابي","page":53}]}],"note":"قائمة المحتويات في ص 5؛ 6 دروس لكل وحدة"},"official_wording":["امتحان الفصل الدراسي: 60 درجة، الواجب المنزلي 10، كراسة الحصة 5، التقييم الأسبوعي 10، الاختبار الشهري 15، التقييم الشهري 10، المواظبة والسلوك 5، مجموع الدرجات 100 درجة.","يتم حساب الدرجة النهائية للمادة في ضوء ما ورد في القرار (151) بتاريخ 2026/8/18."]}}];
const SEED_EXAM_PAIR_STATUS = [{"subject":"الفلسفة والمنطق","grade":"الصف الثاني الثانوي","academic_year":"2026-2027","status":"not_taught","reason":"إدخال في الفهرس بيشاور على وثيقة أولى ثانوي، والمادة نفسها غير مقررة على تانية ثانوي في 2026-2027","evidence_count":4,"source_id":"philosophy_sec2_2026-2027_t1"},{"subject":"الفلسفة والمنطق","grade":"الصف الثالث الثانوي","academic_year":"2026-2027","status":"not_taught","reason":"لا كتاب ولا مواصفة للفلسفة في الصف الثالث الثانوي 2026-2027","evidence_count":2,"source_id":"philosophy_sec3_2026-2027_t1"},{"subject":"علم النفس والاجتماع","grade":"الصف الثالث الثانوي","academic_year":"2026-2027","status":"not_published","reason":"المادة مقررة ولها كتاب، لكن مفيش مواصفة منشورة للصف الثالث الثانوي 2026-2027","evidence_count":3,"source_id":"psychology_sec3_2026-2027_t1"}];
const EXAM_BLUEPRINT_FIELDS = ['academic_year','subject','grade','total_questions','duration_minutes','allowed_types','sections','scope','marks','instructions','source_label','source_url'];
let examBlueprintSeedDone=false;
async function ensureExamBlueprints(env){
  // Grade 2 carries two systems this year (الثانوي العام and البكالوريا المصرية), so the key keeps
  // them apart. Rows are seeded from code, so rebuilding the table costs nothing.
  const existing=await env.DB.prepare("SELECT name FROM pragma_table_info('exam_blueprints')").all().catch(()=>({results:[]}));
  const existingNames=(existing.results||[]).map(row=>String(row.name));
  if(existingNames.length&&(!existingNames.includes('system')||!existingNames.includes('blueprint_type'))){
    await env.DB.prepare('DROP TABLE exam_blueprints').run();
  }
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS exam_blueprints (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_name TEXT NOT NULL,
    grade TEXT NOT NULL,
    system TEXT NOT NULL DEFAULT 'general',
    blueprint_type TEXT NOT NULL DEFAULT 'per_item',
    academic_year TEXT NOT NULL DEFAULT '${CURRENT_CURRICULUM_YEAR}',
    spec_json TEXT NOT NULL,
    source_label TEXT,
    source_url TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(subject_name,grade,academic_year,system)
  )`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS exam_pair_status (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subject_name TEXT NOT NULL,
    grade TEXT NOT NULL,
    academic_year TEXT NOT NULL DEFAULT '${CURRENT_CURRICULUM_YEAR}',
    status TEXT NOT NULL DEFAULT 'not_published',
    reason TEXT NOT NULL DEFAULT '',
    evidence_count INTEGER NOT NULL DEFAULT 0,
    source_id TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(subject_name,grade,academic_year)
  )`).run();
  // The Ministry spec shipped with the code is the source of truth for its pair: re-seeding on a
  // deploy is how an updated document replaces an older one, and it keeps a fresh database usable.
  if(examBlueprintSeedDone) return;
  examBlueprintSeedDone=true;
  for(const seed of SEED_EXAM_BLUEPRINTS){
    try{
      await env.DB.prepare(`INSERT INTO exam_blueprints(subject_name,grade,system,academic_year,blueprint_type,spec_json,source_label,source_url)
        VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(subject_name,grade,academic_year,system) DO UPDATE SET blueprint_type=excluded.blueprint_type,spec_json=excluded.spec_json,source_label=excluded.source_label,source_url=excluded.source_url,updated_at=datetime('now')
        WHERE exam_blueprints.spec_json<>excluded.spec_json`)
        .bind(seed.subject_name,seed.grade,seed.system||'general',seed.academic_year,blueprintTypeOf(seed.spec),JSON.stringify(seed.spec),seed.source_label||null,seed.source_url||null).run();
    }catch(error){ console.error('EXAM_BLUEPRINT_SEED_FAILED', error?.message||error); }
  }
  for(const pair of SEED_EXAM_PAIR_STATUS){
    try{
      await env.DB.prepare(`INSERT INTO exam_pair_status(subject_name,grade,academic_year,status,reason,evidence_count,source_id)
        VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(subject_name,grade,academic_year) DO UPDATE SET status=excluded.status,reason=excluded.reason,evidence_count=excluded.evidence_count,source_id=excluded.source_id,updated_at=datetime('now')
        WHERE exam_pair_status.status<>excluded.status OR exam_pair_status.reason<>excluded.reason`)
        .bind(pair.subject,pair.grade,pair.academic_year,pair.status,pair.reason||'',Number(pair.evidence_count||0),pair.source_id||null).run();
    }catch(error){ console.error('EXAM_PAIR_STATUS_SEED_FAILED', error?.message||error); }
  }
}
// Two shapes exist: a paper that fixes every slot (unit, topic, level, marks), and one that fixes
// only totals (counts per type, marks per type, level split, unit weights).
function blueprintTypeOf(spec){
  const stated=String((spec&&spec.blueprint_type)||'').toLowerCase();
  // The bundle names four shapes: a per-item paper, an aggregate one, a pass/fail assessment that is
  // not in the total, and a pair with no paper at all where the book is the source.
  if(['aggregate','per_item','pass_fail','book_structure'].includes(stated)) return stated;
  const sections=((spec&&spec.paper&&spec.paper.sections)||[]);
  return sections.some(sec=>Array.isArray(sec.items_detail)&&sec.items_detail.length)?'per_item':'aggregate';
}
function cleanExamBlueprint(raw){
  // The Ministry document is the contract, so the whole object is kept: dropping fields it does not
  // know about (paper, official_wording, deviations) silently removed the numbers the generator
  // and the labels depend on.
  if(!raw||typeof raw!=='object'||Array.isArray(raw)) return {};
  return raw;
}
async function examBlueprintFor(env, subjectName, grade, system){
  const key=clean(system,20)||'general';
  try{
    await ensureExamBlueprints(env);
    const row = await env.DB.prepare(`SELECT spec_json,source_label,source_url,academic_year,blueprint_type FROM exam_blueprints
      WHERE ${arabicNormSql('subject_name')}=${arabicNormSql('?')} AND ${arabicNormSql('grade')}=${arabicNormSql('?')} AND system=? AND academic_year=?
      ORDER BY updated_at DESC LIMIT 1`).bind(subjectName, grade, key, CURRENT_CURRICULUM_YEAR).first();
    if(row){
      // safeJsonParse lives inside the request handler, not at module scope: calling it here threw
      // a ReferenceError that the catch below swallowed, so every pair looked unpublished.
      let parsed=null;
      try{ parsed=JSON.parse(String(row.spec_json||'{}')); }catch(error){ parsed=null; }
      const spec = cleanExamBlueprint(parsed);
      if(Object.keys(spec).length) return {ok:true, spec, blueprint_type:row.blueprint_type||blueprintTypeOf(spec), system:key, academic_year:row.academic_year, source_label:row.source_label||'', source_url:row.source_url||''};
    }
    // No paper: say why. A subject not taught in this grade is a different fact from a paper the
    // Ministry has not published yet, and the panel must not blur the two.
    const statusRow = await env.DB.prepare(`SELECT status,reason FROM exam_pair_status
      WHERE ${arabicNormSql('subject_name')}=${arabicNormSql('?')} AND ${arabicNormSql('grade')}=${arabicNormSql('?')} AND academic_year=? LIMIT 1`)
      .bind(subjectName, grade, CURRENT_CURRICULUM_YEAR).first();
    if(statusRow) return {ok:false, status:String(statusRow.status||'not_published'), reason:String(statusRow.reason||''), system:key};
    return {ok:false, status:'not_published', reason:'', system:key};
  }catch(error){
    console.error('EXAM_BLUEPRINT_LOOKUP_FAILED', error?.message||error);
    return {ok:false, status:'error', reason:'', system:key};
  }
}
// The model writes usable questions but its own arithmetic is not the paper's: a 21-item draft came
// back worth 36 marks, with no duration and no unit on any item. The admin route applies the same
// rule the teacher route inlines: the paper's marks per slot, its duration, and each item's unit.
// The paper fixes each section's type and item count. Reading that as a plan lets the draft be built
// section by section, so the objective/essay split matches the paper instead of drifting.
function examBlueprintTypeOf(sectionType){
  const text=String(sectionType||'');
  if(/مقال|تحليل|essay|short answer/i.test(text)) return 'essay';
  if(/اختيار|موضوعي|mcq|objective/i.test(text)) return 'mcq';
  return '';
}
function examBlueprintTypePlan(blueprint){
  const spec=(blueprint&&blueprint.ok&&blueprint.spec)||{};
  const paper=spec.paper||{};
  const plan=[];
  // Primary social studies prints four questions, each with an objective part and an essay part.
  // That is eight items in two types, not a mixed bag, so the plan is built from the printed shape.
  const structure=paper.structure||{};
  const shapeText=String(structure.pattern||'')+' '+String(structure.note||'');
  const twoPart=/شقين|شقي?ن|موضوعي.*مقال|مقال.*موضوعي/.test(shapeText);
  const questionCount=Number((structure.questions||paper.questions)||0);
  if(twoPart&&questionCount>0&&!(Array.isArray(paper.sections)&&paper.sections.length)){
    return [{type:'mcq',items:questionCount,unit:''},{type:'essay',items:questionCount,unit:''}];
  }
  for(const section of (paper.sections||[])){
    const type=examBlueprintTypeOf(section.type);
    const items=Number(section.items)||0;
    if(!type||!items) return [];
    plan.push({type,items,unit:section.unit||''});
  }
  return plan;
}
function examQuestionType(question){
  const declared=String((question&&question.type)||'');
  if(declared==='mcq'||declared==='essay') return declared;
  return Array.isArray(question&&question.options)&&question.options.length?'mcq':'essay';
}
function examBlueprintSlots(blueprint){
  const spec=(blueprint&&blueprint.ok&&blueprint.spec)||{};
  const paper=spec.paper||{};
  // The total is unknown here, so every mark the slots would carry would be a guess.
  if(examPaperMarksUnreadable(spec)) return {slots:[],duration:Number(paper.duration_minutes)>0?Number(paper.duration_minutes):null};
  const slots=[];
  for(const section of (paper.sections||[])){
    const items=Number(section.items)||0;
    const sectionMarks=Number(section.marks)||0;
    const per=Number(section.marks_per_item)||(items?Math.floor(sectionMarks/items):0)||1;
    let remainder=items?Math.max(0,sectionMarks-per*items):0;
    for(let k=0;k<items;k+=1){
      const marks=per+(remainder>0?1:0);
      if(remainder>0) remainder-=1;
      slots.push({marks,unit:section.unit||''});
    }
  }
  const fixed=Array.isArray(spec.item_blueprint)&&spec.item_blueprint.length?spec.item_blueprint:slots;
  return {slots:fixed,duration:Number(paper.duration_minutes)>0?Number(paper.duration_minutes):null};
}
function applyBlueprintSlots(blueprint, questions){
  const {slots,duration}=examBlueprintSlots(blueprint);
  if(slots.length&&Array.isArray(questions)){
    questions.forEach((question,idx)=>{
      const slot=slots[Math.min(idx,slots.length-1)]||null;
      if(!slot) return;
      if(questions.length===slots.length&&Number(slot.marks)>0) question.points=Number(slot.marks);
      if(slot.unit&&(questions.length===slots.length||!question.unit)) question.unit=slot.unit;
    });
  }
  return duration;
}
// The book is content order and nothing else: units, lessons or chapters, page ranges. It carries no
// cognitive level, so a book-tier draft must not claim one; levels only ever come from a paper.
function examBookOutline(spec){
  const tb=(spec&&spec.textbook_structure)||{};
  const units=[];
  const pushUnit=(u)=>{
    const items=(u.lessons||u.chapters||[]).map(x=>({title:String(x.lesson||x.chapter||x.name||'').trim(), page:x.page||x.starts_page||null})).filter(x=>x.title);
    const title=String(u.unit||u.name||u.title||'').trim();
    if(title||items.length) units.push({title, starts_page:u.starts_page||null, items});
  };
  for(const sec of (tb.sections||[])) for(const unit of (sec.units||[])) pushUnit(unit);
  for(const unit of (tb.units||[])) pushUnit(unit);
  return {units, total_pages:Number(tb.total_pages||0), read_from:String(tb.read_from||'')};
}
// The paper can distribute its marks over fewer chapters than the book has. The extra chapters are
// then out of scope for a generated paper, and that is a flagged assumption rather than a fact.
function examBookScopeSplit(spec){
  const book=(spec&&spec.textbook_structure)||{};
  const scope=(spec&&spec.scope)||{};
  const units=(book.units||[]).map(u=>String(u.unit||u.name||u.title||'').trim()).filter(Boolean);
  const scopeUnits=(scope.units||[]).map(u=>String(u.unit||u.name||'').trim()).filter(Boolean);
  if(!units.length||!scopeUnits.length||scopeUnits.length>=units.length) return {inScope:units,outOfScope:[]};
  const inScope=[], outOfScope=[];
  for(const title of units){
    const key=examNorm(title);
    const inside=scopeUnits.some(name=>{const n=examNorm(name);return n&&(key.startsWith(n)||key.includes(n));});
    (inside?inScope:outOfScope).push(title);
  }
  return {inScope, outOfScope};
}
function examBlueprintPassFailPrompt(spec, askedCount){
  const what=(spec&&spec.what_a_paper_should_look_like)||{};
  const shape=what.shape||{};
  const lines=['الورقة هنا تقييم نجاح ورسوب، مش ورقة 30 درجة، ومش بتضاف للمجموع. الشكل المطلوب:'];
  if(Number(shape.total_marks)>0) lines.push('- '+shape.total_marks+' درجة، النجاح '+Number(shape.pass_mark||0)+'، '+Number(shape.duration_minutes||0)+' دقيقة، '+Number(shape.question_count||0)+' سؤال'+(Number(shape.marks_per_question)>0?('، كل سؤال '+shape.marks_per_question+' درجة'):'')+'.');
  if(Array.isArray(what.allowed_types)&&what.allowed_types.length) lines.push('- أنواع الأسئلة: '+what.allowed_types.join(' · ')+' — عملية قصيرة، مش حفظ.');
  if(Array.isArray(what.forbidden_types)&&what.forbidden_types.length) lines.push('- ممنوع: '+what.forbidden_types.join(' · ')+'.');
  const coverage=String(what.coverage_rule||'').trim();
  if(coverage) lines.push('- '+coverage);
  if(Number(askedCount)>0) lines.push('- عدد الأسئلة المطلوب في المسودة: '+Number(askedCount)+'.');
  return lines.join('\n');
}
function examBlueprintBookPrompt(spec, askedCount){
  const outline=examBookOutline(spec);
  if(!outline.units.length) return '';
  const lines=['الكتاب هو المرجع الوحيد لهذه المادة، والترتيب: وحدة ثم دروسها أو أبوابها بترتيب الصفحات:'];
  for(const unit of outline.units.slice(0,8)){
    const items=unit.items.slice(0,12).map(x=>x.title+(x.page?(' [ص '+x.page+']'):'')).join(' · ');
    lines.push('- '+unit.title+(unit.starts_page?(' (من ص '+unit.starts_page+')'):'')+(items?(': '+items):''));
  }
  lines.push('- الكتاب ترتيب محتوى بس: مفيش فيه مستويات معرفية. ممنوع تدّعي توزيع مستويات (تذكر/فهم/تطبيق/مهارات عليا) ولا تحط مستوى لكل سؤال، لأن ده مش موجود في الكتاب.');
  if(outline.units.length===1) lines.push('- الكتاب فصل واحد فيه '+outline.units[0].items.length+' درس، فغطّيهم كلهم بالترتيب.');
  if(Number(askedCount)>0) lines.push('- عدد الأسئلة المطلوب: '+Number(askedCount)+'، وسؤال واحد على الأقل من كل وحدة.');
  return lines.join('\n');
}
function examBlueprintPrompt(blueprint, askedCount, topic){
  if(!blueprint||!blueprint.ok) return '';
  const spec=blueprint.spec||{}, paper=spec.paper||{}, scope=spec.scope||{};
  if(blueprint.blueprint_type==='book_structure') return examBlueprintBookPrompt(spec, askedCount);
  if(blueprint.blueprint_type==='pass_fail') return examBlueprintPassFailPrompt(spec, askedCount);
  if(blueprint.blueprint_type==='aggregate') return examBlueprintAggregatePrompt(spec, paper, scope, askedCount);
  const lines=['نظام الورقة الرسمي من الوزارة لهذه المادة والصف — التزم بيه حرفيًا في الأنواع والدرجات والمستويات:'];
  const marksText=examPaperMarksUnreadable(spec)?'مجموع الدرجات غير مقروء في الوثيقة':(Number(paper.total_marks)>0?(Number(paper.total_marks)+' درجة'):'');
  if(paper.duration_minutes||paper.items) lines.push(`- الورقة الرسمية الكاملة (مرجع للأنواع والنسب والدرجات، ومش عدد المسودة المطلوبة): ${paper.questions||''} أسئلة · ${paper.items||''} جزئية · ${marksText} · ${paper.duration_minutes||''} دقيقة${paper.reading_review_minutes?` (منها ${paper.reading_review_minutes} للقراءة والمراجعة)`:''}`);
  const sections=(paper.sections||[]).map(sec=>{
    const parts=[`س${sec.question}`,sec.unit,sec.type,`${sec.items} جزئية`,`${sec.marks} درجة`,sec.cognitive_level];
    if(Array.isArray(sec.items_detail)&&sec.items_detail.length) parts.push(sec.items_detail.map(d=>`${d.chapter} ${d.level} ${d.marks}`).join(' / '));
    else if(sec.chapters) parts.push(Object.entries(sec.chapters).map(([k,v])=>`${k}: ${v}`).join(' / '));
    return parts.filter(Boolean).join(' — ');
  });
  if(sections.length) lines.push('- الأقسام الرسمية: '+sections.join(' | '));
  // The paper fixes how many items are objective and how many are essay. Without this the model
  // drifted to 13 mcq / 8 essay for a paper that is 15 / 6, and the draft still called itself
  // conformant.
  const typeCounts={};
  for(const sec of (paper.sections||[])){
    const type=String(sec.type||'').trim(); if(!type) continue;
    typeCounts[type]=(typeCounts[type]||0)+Number(sec.items||0);
  }
  if(Object.keys(typeCounts).length) lines.push('- عدد الجزئيات بكل نوع كما في الورقة: '+Object.entries(typeCounts).map(([type,n])=>type+' '+n).join(' · ')+' — طبّق النسبة دي على العدد المطلوب ('+askedCount+') بدل الأعداد المطلقة بتاعة الورقة الكاملة.');
  // Some papers name their own item types («اختيار إجابة»، «إنتاج إجابة»). We store two, so say how
  // the paper's names map onto ours instead of dropping the paper's wording.
  const named=Object.keys(typeCounts).filter(type=>!/اختيار من متعدد|مقال/.test(type));
  if(named.length) lines.push('- أسماء الأنواع في الوثيقة ('+named.join(' · ')+') تتحول عندنا لـmcq (اختيار) وessay (إنتاج/مقال)، وبنفس الأعداد المذكورة.');
  const plain=(value)=>value&&typeof value==='object'&&!Array.isArray(value)?value:{};
  const byType=plain(paper.split_by_marks), byLevel=plain(paper.cognitive_split_by_marks);
  if(Object.keys(byType).length) lines.push('- توزيع الدرجات على الأنواع: '+Object.entries(byType).map(([k,v])=>`${k} ${v&&v.marks} (${v&&v.percent}%)`).join(' · '));
  if(Object.keys(byLevel).length) lines.push('- توزيع المستويات: '+Object.entries(byLevel).map(([k,v])=>`${k} ${v&&v.marks} (${v&&v.percent}%)`).join(' · '));
  // Primary religion papers print their own percentages (mostly recall) and must not inherit the
  // secondary ratios.
  const percent=plain(paper.cognitive_percent);
  if(Object.keys(percent).length) lines.push('- النسب المعرفية المطبوعة في الوثيقة لهذا الصف: '+Object.entries(percent).map(([k,v])=>`${k} ${v}%`).join(' · ')+' — التزم بيها زي ما هي، وما تستخدمش نسب صف تاني.');
  if(!Object.keys(byLevel).length&&!Object.keys(percent).length&&paper.cognitive_split_by_marks) lines.push('- التوزيع المعرفي في الوثيقة مش مقروء بالكامل، فممنوع تفترض نسب مستويات من عندك.');
  const units=(scope.units||[]).map(u=>`${u.unit}${u.marks?` (${u.marks} درجة)`:''}: `+(u.chapters||[]).map(c=>`${c.chapter}${c.printed_pages?` [${c.printed_pages}]`:''} ${(c.topics||[]).join('، ')}`).join(' | '));
  if(units.length) lines.push('- نطاق المنهج: '+units.join(' || '));
  const split=examBookScopeSplit(spec);
  if(split.outOfScope.length) lines.push('- أبواب في الكتاب برّه نطاق الورقة (الورقة بتوزع درجاتها على '+split.inScope.length+' بس): '+split.outOfScope.join(' · ')+' — ماتجيبش منها ولا سؤال.');
  const wording=spec.official_wording||{};
  if(Array.isArray(wording.general_controls)&&wording.general_controls.length) lines.push('- تعليمات الورقة الرسمية: '+wording.general_controls.join(' | '));
  lines.push('- ممنوع صواب/خطأ تمامًا. النوعان المسموحان فقط: اختيار من متعدد ومقال قصير.');
  lines.push(`- عدد الجزئيات في هذه المسودة يحدده الطلب (${askedCount}) بالظبط، ولو رقم الورقة الرسمية فوق مختلف فهو للورقة الكاملة مش للمسودة. نوع كل جزئية ودرجتها ومستواها يتبع الجدول الرسمي، مع الحفاظ على نسب الأنواع والمستويات المطبوعة.`);
  return lines.join('\n');
}
// An aggregate paper fixes totals, never a level per item: the draft distributes its own items to
// hit the published counts and marks, and must not claim a slot the specification never fixed.
function examBlueprintAggregatePrompt(spec, paper, scope, askedCount){
  const lines=['نظام ورقة الوزارة لهذه المادة والصف يحدد الإجماليات فقط — وصّل لنفس الأرقام من غير ما تنسب كل سؤال لمستوى محدد في المواصفة:'];
  if(paper.duration_minutes||paper.items) lines.push(`- الورقة الرسمية: ${paper.questions||''} أسئلة · ${paper.items||''} جزئية · ${paper.total_marks||''} درجة · ${paper.duration_minutes||''} دقيقة`);
  const byType=paper.split_by_marks||paper.count_by_type||{};
  if(Object.keys(byType).length) lines.push('- العدد والدرجات لكل نوع: '+Object.entries(byType).map(([k,v])=>`${k} ${v.items||v.questions||''} جزئية / ${v.marks||''} درجة`).join(' · '));
  const byLevel=paper.cognitive_split_by_marks||paper.cognitive_split||{};
  if(Object.keys(byLevel).length) lines.push('- توزيع المستويات المطلوب إجمالًا: '+Object.entries(byLevel).map(([k,v])=>`${k} ${v.marks||v.percent||''}`).join(' · '));
  const units=(scope.units||[]).map(u=>`${u.unit}${u.marks?` (${u.marks} درجة)`:''}${u.weight?` (وزن ${u.weight})`:''}`);
  if(units.length) lines.push('- أوزان الوحدات: '+units.join(' · '));
  lines.push('- وزّع الأسئلة على الأنواع والمستويات والوحدات بحيث تتحقق الإجماليات المنشورة، وممنوع تنسب سؤالًا لمستوى أو خانة في المواصفة لأنها مش بتحددها.');
  lines.push('- ممنوع صواب/خطأ. النوعان المسموحان: اختيار من متعدد ومقال قصير.');
  lines.push(`- عدد الجزئيات في هذه المسودة يحدده الطلب (${askedCount})، والإجماليات المنشورة تُحفظ كنسب.`);
  return lines.join('\n');
}
// A request that departs from the official paper is still answered, but it is named as a
// departure instead of being passed off as a Ministry paper.
function blueprintDeviation(blueprint, askedCount, topic){
  if(!blueprint||!blueprint.ok) return '';
  const spec=blueprint.spec||{}, paper=spec.paper||{}, scope=spec.scope||{};
  const notes=[];
  const items=Number(paper.items||0);
  if(items&&Number(askedCount)!==items) notes.push(`عدد الجزئيات المطلوب (${askedCount}) مش زي مواصفة الوزارة (${items} جزئية / ${paper.total_marks||''} درجة)`);
  const units=(scope.units||[]).map(u=>String(u.unit||'')).filter(Boolean);
  const topicNorm=examNorm(topic||'');
  const named=units.filter(unit=>{ const n=examNorm(unit); return n&&topicNorm&&topicNorm.includes(n); });
  if(units.length>1&&named.length===1) notes.push('المطلوب في وحدة واحدة، والمواصفة بتقسم الدرجات على الوحدتين');
  // A textbook can hold units the published table leaves out of this term's paper; a request for
  // one of those is answered but labelled, never passed off as covered.
  const ordinals={'الأولى':1,'الاولي':1,'الاولى':1,'الثانية':2,'الثالثة':3,'الرابعة':4,'الخامسة':5,'السادسة':6};
  const ordinalOf=(text)=>{ const m=String(text||'').match(/الوحدة\s*(?:ال)?(الأولى|الاولي|الاولى|الثانية|الثالثة|الرابعة|الخامسة|السادسة|[1-6])/); if(!m) return 0; const token=m[1]; return ordinals[token]||Number(token)||0; };
  const inScope=units.map(ordinalOf).filter(Boolean);
  const asked=ordinalOf(topic);
  if(asked&&inScope.length&&!inScope.includes(asked)) notes.push(`المطلوب من الوحدة ${asked} وهي خارج نطاق جدول المواصفة (المشمول: ${inScope.join(' و ')})`);
  return notes.join(' و ');
}
// Which tier a pair resolves to: the Ministry paper first, then the book's units and chapters, then
// the plain unverified label. A pass/fail subject keeps its own shape, and a book whose map could not
// be read says so instead of presenting a chapter order it does not have.
// A paper's total can be a sentence rather than a number when the page could not be read, and one
// pair's item marks are fractional. Neither may be turned into an assumed 30 or 24.
function examPaperMarksUnreadable(spec){
  const paper=(spec&&spec.paper)||{};
  const raw=paper.total_marks;
  if(raw===undefined||raw===null||raw==='') return !(Array.isArray(paper.sections)&&paper.sections.length);
  if(typeof raw==='number') return !Number.isFinite(raw)||raw<=0;
  const text=String(raw);
  if(/غير\s*مقروء|مش\s*مقروء|unreadable/i.test(text)) return true;
  return !Number.isFinite(Number(text));
}
function examSpecTier(spec){
  const s=spec||{};
  const stated=String(s.blueprint_type||'').toLowerCase();
  const paper=s.paper||{};
  if(stated==='pass_fail') return 'pass_fail';
  if(stated==='book_structure') return 'book';
  if((Array.isArray(paper.sections)&&paper.sections.length)||Number(paper.items)>0||Number(paper.total_marks)>0) return 'ministry';
  if(stated==='per_item'||stated==='aggregate') return 'ministry';
  const tb=s.textbook_structure||{};
  if(Array.isArray(tb.units)&&tb.units.length) return 'book';
  if(tb&&typeof tb==='object'&&Object.keys(tb).length) return 'book_unreadable';
  return 'unverified';
}
function examSpecBookMapUnreadable(spec){
  const tb=(spec&&spec.textbook_structure)||{};
  const text=String(tb.status||'')+' '+String(tb.note||'')+' '+String(tb.read_from||'');
  return /غير\s*مقروء|مش\s*مقروء|unreadable/i.test(text);
}
function examSpecBookTitle(spec){
  const book=(spec&&spec.textbook)||{};
  return String(book.title||book.title_ar||'').trim();
}
// The Ministry publishes a separate paper for each audience of the same subject and grade: general
// education, home/hospital/prison, three inclusive groups, students abroad and the blind. The spec
// keeps them under `audiences`, and the general paper stays the default. A teacher who names an
// audience gets that audience's paper; the one paper that needs a question type this app never
// writes (the inclusive group-1 paper carries صواب/خطأ) is refused plainly instead of being
// generated with the Ministry's own type quietly swapped for another.
const EXAM_AUDIENCE_WORDS=[
  {key:'students_abroad',words:['أبناؤنا في الخارج','ابناونا في الخارج','ابناؤنا في الخارج','الطلاب في الخارج']},
  {key:'inclusive_group2',words:['ضعاف البصر','ضعيف البصر']},
  {key:'inclusive_group3',words:['ضعاف السمع','ضعيف السمع']},
  {key:'inclusive_group1',words:['دمج','مدمج','المدمجين','المدمجون','إعاقة ذهنية','اعاقه ذهنيه','متلازمة داون','داون','بطيئي التعلم','بطيئو التعلم','طيف توحد','الشلل الدماغي']},
  {key:'blind',words:['مكفوفين','المكفوفين','كفيف']},
  {key:'home_hospital_prison',words:['منازل','المستشفيات','السجون']}
];
function examAudienceFromTopic(spec, topic){
  const text=examNorm(topic||'');
  const list=Array.isArray((spec||{}).audiences)?spec.audiences:[];
  if(!text||!list.length) return '';
  const hit=EXAM_AUDIENCE_WORDS.find(group=>list.some(a=>String(a&&a.key||'')===group.key)&&group.words.some(word=>text.includes(examNorm(word))));
  return hit?hit.key:'';
}
function examAudienceEntry(spec, key){
  const list=Array.isArray((spec||{}).audiences)?spec.audiences:[];
  return list.find(a=>String(a&&a.key||'')===key)||null;
}
function examAudiencePaper(spec, key){
  const paper=(spec||{}).paper||{};
  if(!key||key==='general') return paper;
  const entry=examAudienceEntry(spec,key);
  return entry&&entry.paper?entry.paper:paper;
}
function examAudienceNeedsForbiddenType(paper){
  const types=[].concat((paper&&paper.allowed_item_types)||[]).join(' ');
  return /صواب\s*و\s*خطأ|صح\s*و\s*غلط/.test(types);
}
// The blueprint for the audience the request names, or the general paper when it names none.
function examBlueprintForTopic(blueprint, topic){
  if(!blueprint||!blueprint.ok) return {blueprint, audience:'', refused:''};
  const key=examAudienceFromTopic(blueprint.spec, topic);
  if(!key) return {blueprint, audience:'', refused:''};
  const paper=examAudiencePaper(blueprint.spec, key);
  if(examAudienceNeedsForbiddenType(paper)){
    const entry=examAudienceEntry(blueprint.spec,key);
    return {blueprint, audience:key, refused:String((entry&&entry.ar)||key)};
  }
  return {blueprint:{...blueprint, spec:{...(blueprint.spec||{}), paper}, audience:key}, audience:key, refused:''};
}
// A draft built for another audience says which paper it followed, with that paper's own size.
function examAudienceNote(blueprint){
  const key=String((blueprint&&blueprint.audience)||'');
  if(!key||key==='general') return '';
  const spec=(blueprint&&blueprint.spec)||{};
  const paper=spec.paper||{};
  const entry=examAudienceEntry(spec,key);
  const label=String((entry&&entry.ar)||key);
  const size=[Number(paper.items)>0?Number(paper.items)+' جزئية':'',Number(paper.total_marks)>0?Number(paper.total_marks)+' درجة':'',Number(paper.duration_minutes)>0?Number(paper.duration_minutes)+' دقيقة':''].filter(Boolean).join(' / ');
  return 'والمسودة على مواصفة فئة «'+label+'»'+(size?' ('+size+')':'')+'.';
}
function blueprintNote(subjectName, grade, blueprint, askedCount, topic){
  if(!blueprint||!blueprint.ok){
    if(blueprint&&blueprint.status==='not_taught') return 'المادة «'+subjectName+'» مش مقررة على '+grade+' في '+CURRENT_CURRICULUM_YEAR+'، فمفيش ورقة وزارة أصلًا. المسودة دي شكلها عام — راجعها قبل ما تبني عليها امتحان.';
    return 'المادة مقررة على '+grade+' لكن الوزارة لسه مانشرتش مواصفة ورقتها في '+CURRENT_CURRICULUM_YEAR+'، فالمسودة مش مبنية على نظام الوزارة وشكلها عام.';
  }
  const tier=examSpecTier(blueprint.spec);
  if(tier==='pass_fail'){
    const shape=(((blueprint.spec||{}).what_a_paper_should_look_like||{}).shape)||{};
    const size=Number(shape.total_marks)>0?(' ('+shape.total_marks+' درجة، النجاح '+Number(shape.pass_mark||0)+'، '+Number(shape.duration_minutes||0)+' دقيقة)'):'';
    return 'المادة «'+subjectName+'» مادة نجاح ورسوب ومش بتضاف للمجموع، فالمسودة على شكل ورقة التقييم بتاعتها'+size+'، ومش متبنية على شكل 30 درجة ولا على توزيع مستويات مواد المجموع.';
  }
  if(tier==='book'||tier==='book_unreadable'){
    const title=examSpecBookTitle(blueprint.spec);
    const tb=(blueprint.spec||{}).textbook_structure||{};
    const units=Array.isArray(tb.units)?tb.units.length:0;
    const totals=tb.totals||{};
    const chapters=Number(totals.chapters||0);
    const map=units?(' — '+units+' وحدة'+(chapters?(' و'+chapters+' باب'):'')):'';
    const head='مفيش ورقة وزارية منشورة لـ«'+subjectName+'» — '+grade+'، فالمسودة متبنية على '+(title?('كتاب «'+title+'»'):'كتاب المادة')+map;
    // Content order only: the book never carries a cognitive level, so the draft claims none.
    const noLevels=' والكتاب ترتيب محتوى بس (وحدات ودروس وصفحات) من غير مستويات معرفية، فالمسودة مش بتدّعي توزيع مستويات.';
    const mapNote=String(tb.note||'');
    const termOnly=/الفصل الدراسي الأول فقط|الترم الأول فقط/.test(mapNote)
      ? ' وفهرس الكتاب اللي عندنا بيغطي الترم الأول بس، والكتاب فيه الترمين، فالمسودة على الترم الأول.'
      : '';
    if(units===1) return head+noLevels+termOnly+' الكتاب فصل واحد، فالمسودة بتغطي دروسه بالترتيب.'+(examSpecBookMapUnreadable(blueprint.spec)?' وفهرس الكتاب مش مقروء آليًا فترتيب الأبواب مش مضمون.':'');
    if(tier==='book_unreadable'||examSpecBookMapUnreadable(blueprint.spec)) return head+'، لكن فهرس الكتاب مش مقروء آليًا فترتيب الأبواب مش مضمون.'+noLevels;
    const edition=String(((blueprint.spec||{}).textbook||{}).edition_note||'').trim();
    const suggestion=String(((blueprint.spec||{}).suggested_paper||{}).status||'').trim();
    return head+'.'+noLevels+termOnly+(edition?(' ملاحظة: '+edition+'.'):'')+(suggestion?(' أي شكل ورقة مقترح هنا غير رسمي: '+suggestion+'.'):'');
  }
  const base=blueprint.blueprint_type==='aggregate'
    ? 'المسودة متبعة لإجماليات ورقة الوزارة لـ«'+subjectName+'» — '+grade+' (العدد والأنواع والدرجات وتوزيع المستويات)، من غير تخصيص مستوى لكل سؤال.'
    : 'المسودة متبنية على نظام ورقة الوزارة لـ«'+subjectName+'» — '+grade+(blueprint.source_label?' ('+blueprint.source_label+')':'')+'.';
  // One paper prints 40 marks in its table and 20 in its text. A teacher should not have to read a
  // list of open fields to notice that, so it gets its own sentence first, and the draft says which
  // number it actually used instead of leaving the choice invisible.
  const paperNums=(blueprint.spec||{}).paper||{};
  const tableMarks=Number(paperNums.total_marks||0), finalMarks=Number(paperNums.final_marks||0);
  const arabicNum=(n)=>String(n).replace(/[0-9]/g,d=>'٠١٢٣٤٥٦٧٨٩'[Number(d)]);
  const durationRaw=((blueprint.spec||{}).paper||{}).duration_minutes;
  const durationUnreadable=durationRaw!==undefined&&durationRaw!==null&&durationRaw!==''&&!(Number(durationRaw)>0);
  const durationNote=durationUnreadable?' ومدة الورقة كمان مش مقروءة في الوثيقة، فمفيش مدة مفترضة.':'';
  const paperObj=((blueprint.spec||{}).paper)||{};
  const cognitiveRaw=paperObj.cognitive_split_by_marks;
  const cognitiveNote=(cognitiveRaw&&(typeof cognitiveRaw!=='object'||Array.isArray(cognitiveRaw))&&!paperObj.cognitive_percent)
    ? ' والتوزيع المعرفي في الوثيقة مش مقروء بالكامل، فمفيش نسب مستويات مفترضة.' : '';
  const scopeSplit=examBookScopeSplit(blueprint.spec);
  const scopeNote=scopeSplit.outOfScope.length
    ? ' والكتاب فيه '+scopeSplit.outOfScope.length+' باب برّه نطاق الورقة ('+scopeSplit.outOfScope.join(' · ')+')، والمسودة مش بتضمّهم لحد ما يتأكد النطاق.'
    : '';
  const printedMarks=Number(paperNums.marks_printed||0);
  const scaledNote=(printedMarks>0&&Number(paperNums.total_marks)>0&&printedMarks!==Number(paperNums.total_marks))
    ? ' والورقة مطبوعة على '+arabicNum(printedMarks)+' درجة وبتتضاعف للنهائي '+arabicNum(Number(paperNums.total_marks))+' زي ما الوثيقة بتقول.'
    : '';
  // A subject table can print a total its own rows do not add up to; that is recorded, not fixed.
  const subjectTotal=paperNums.subject_total||{};
  const printedTotal=Number(String(subjectTotal.printed_total||'').replace(/[^0-9.]/g,''))||0;
  const computedSum=Number(subjectTotal.computed_sum||0)||0;
  const subjectTotalNote=(printedTotal>0&&computedSum>0&&printedTotal!==computedSum)
    ? ' وجدول المادة بيطبع مجموع '+arabicNum(printedTotal)+' درجة وبنوده بتجمع '+arabicNum(computedSum)+'، وسايبينها زي ما هي في الوثيقة.'
    : '';
  const marksUnreadable=examPaperMarksUnreadable(blueprint.spec)
    ? 'مجموع الدرجات مش مقروء في المواصفة نفسها، فمش هفترض ٣٠ ولا ٢٤ — راجعه من الوثيقة قبل النشر. '
    : '';
  const scaleNote=String(paperNums.marks_note||'')+' '+String(paperNums.total_marks_note||'');
  const scaled=/(×|x\s*2|ضرب|تضرب|مضروب)/.test(scaleNote)&&!/تعارض/.test(scaleNote);
  const marksConflict=tableMarks>0&&finalMarks>0&&tableMarks!==finalMarks&&!scaled
    ? 'المواصفة نفسها فيها تعارض: الجدول بيقول '+arabicNum(tableMarks)+' درجة والنص بيقول '+arabicNum(finalMarks)+'. راجعها قبل النشر. والمسودة بتحسب على '+arabicNum(tableMarks)+' زي الجدول، فلو المعتمد '+arabicNum(finalMarks)+' عدّلها قبل النشر.'
    : '';
  const dev=blueprintDeviation(blueprint, askedCount, topic);
  // The document itself leaves some fields open, and one paper prints 40 marks in its table then 20
  // in its text. The draft names those instead of picking a number the Ministry did not settle.
  const openFields=Array.isArray((blueprint.spec||{}).open_fields)?blueprint.spec.open_fields.filter(Boolean):[];
  // open_fields entries are objects in some specs; printing them raw put «[object Object]» in a
  // sentence a teacher reads.
  const fieldText=(entry)=>typeof entry==='string'?entry:(entry&&typeof entry==='object'
    ?(entry.question||entry.text||entry.note||Object.values(entry).filter(v=>typeof v==='string').join(' — ')||'حقل مفتوح')
    :String(entry));
  const openNote=openFields.length?(' حقول لسه مفتوحة في المواصفة نفسها ومش هخترعها: '+openFields.slice(0,4).map(fieldText).filter(Boolean).join(' · ')+'.'):'';
  return (marksConflict?(marksConflict+' '):'')+(dev?base+' ومخالف لمواصفة الوزارة: '+dev+'.':base)+openNote+(marksUnreadable?(' '+marksUnreadable.trim()):'')+durationNote+cognitiveNote+scopeNote+scaledNote+subjectTotalNote;
}
async function examCurriculumFor(env, grade, subjectNames){
  let row=null;
  try{ row=await env.DB.prepare('SELECT published_json FROM homepage_settings WHERE id=1').first(); }catch(error){ row=null; }
  const settings=sanitizeHomepageSettings(parseHomepageJson(row?.published_json));
  const wanted=examNorm(grade);
  const gradeReferences=(settings.officialReferences||[]).filter(r=>r.visible!==false&&examNorm(r.grade)===wanted);
  const referenceHay=(reference)=>examNorm([reference.title,...(reference.units||[]).map(u=>(u.title||'')+' '+(u.topics||''))].join(' '));
  const resolved=[];
  const ambiguous=[];
  for(const name of (subjectNames||[])){
    const words=examDistinctiveWords(name);
    let best=null,bestScore=0,tied=[];
    for(const reference of gradeReferences){
      const hay=referenceHay(reference);
      const score=words.filter(word=>examWordHit(hay,word)).length;
      if(score>bestScore){ best=reference; bestScore=score; tied=[reference]; }
      else if(score===bestScore&&score>0) tied.push(reference);
    }
    // A generic label such as "الرياضيات" can match several official tracks in one grade.
    // Picking the first would silently choose a curriculum, so a tie is reported instead.
    if(best&&tied.length>1) ambiguous.push({subject:name,candidates:tied.map(reference=>reference.title)});
    else if(best) resolved.push({subject:name,reference:best,score:bestScore});
  }
  const units=[];
  const seen=new Set();
  for(const item of resolved){
    for(const unit of (item.reference.units||[])){
      const label=(unit.title||unit.topics||'').trim();
      if(!label) continue;
      const key=examNorm(label);
      if(seen.has(key)) continue;
      seen.add(key);
      units.push({label,topics:unit.topics||''});
    }
  }
  return {gradeReferences,resolved,ambiguous,units};
}
// Which units this request must cover: all of them for a whole-syllabus request, and otherwise
// only the units the topic actually names. A topic outside the unit list forces no unit.
function examRequiredUnits(topic, units){
  if(examAsksWholeSyllabus(topic)) return {whole:true,required:units.slice()};
  const words=examDistinctiveWords(topic);
  const hits=(units||[]).filter(unit=>{
    const hay=examNorm(unit.label+' '+(unit.topics||''));
    return words.some(word=>examWordHit(hay,word));
  });
  return {whole:false,required:hits};
}
// Coverage is taken from the unit each question declares, which is a structure we can check.
// A keyword scan is kept only as a hint: it can suggest a gap, never certify that a unit was
// taught or that the questions are pedagogically right.
function examStructuredCoverage(questions, units){
  const labels=new Set((units||[]).map(unit=>examNorm(unit.label)));
  const declared=(questions||[]).map(question=>examNorm(question.unit||''));
  // The paper names a unit «المنطق» where the curriculum index calls it «الوحدة الثانية: المنطق».
  // Exact equality reported a draft that covered both units as covering neither.
  const names=(declaredLabel,unitLabel)=>!!declaredLabel&&!!unitLabel&&(declaredLabel===unitLabel||unitLabel.includes(declaredLabel)||declaredLabel.includes(unitLabel));
  const unknown=[...new Set(declared.filter(Boolean).filter(label=>![...labels].some(unitLabel=>names(label,unitLabel))))];
  const covered=(units||[]).map(unit=>({label:unit.label,covered:declared.some(label=>names(label,examNorm(unit.label)))}));
  const undeclared=(questions||[]).length>0&&declared.every(label=>!label);
  return {covered,unknown,undeclared};
}
function examKeywordHint(questions, units){
  const hay=(questions||[]).map(q=>examNorm((q.text||'')+' '+(q.explanation||''))).join(' | ');
  return (units||[]).map(unit=>{
    const words=examDistinctiveWords(unit.label).length?examDistinctiveWords(unit.label):examDistinctiveWords(unit.topics);
    return {label:unit.label, mentioned:words.some(word=>examWordHit(hay,word))};
  });
}

// One model answer rarely honours a large count, and a fixed token cap truncates the JSON.
// Questions are collected in chunks until the requested number arrives or the model stops
// adding anything, and the caller is told exactly what was produced.
// A teacher often writes the number in the topic line ("٣٠ سؤال على الوحدة الأولى") and leaves
// the number box alone. The number in the text is the request, so it wins, and the box is told
// what was used. Arabic-Indic digits are accepted.
const EXAM_COUNT_CAP = 200;
function examCountFromText(text){
  const raw=String(text||'').replace(/[\u0660-\u0669]/g,(digit)=>String(digit.charCodeAt(0)-0x0660)).replace(/[\u06F0-\u06F9]/g,(digit)=>String(digit.charCodeAt(0)-0x06F0));
  // «30 سوال 25 اختيار متعدد و5 اسئله مقالي» names a total and a split. A number that belongs to a
  // type («5 اسئله مقالي») is that type's count, not the paper's total.
  const pattern=/(\d{1,3})\s*(?:سؤال|سوال|أسئلة|اسئله|اسئلة)/g;
  let match;
  while((match=pattern.exec(raw))){
    const after=raw.slice(match.index+match[0].length,match.index+match[0].length+24);
    if(/^\s*(?:مقالي|مقالية|مقال|اختيار|موضوعي)/.test(after)) continue;
    const value=Number(match[1]);
    if(Number.isFinite(value)&&value>0) return Math.min(EXAM_COUNT_CAP,value);
  }
  return 0;
}
// Scales a paper's section plan to the count the teacher asked for, keeping the paper's type mix as
// a ratio. A plan that cannot be scaled (fewer items asked than sections) returns nothing and the
// caller fills the draft in plain batches.
function scaleExamPlanToCount(plan,count){
  const sections=Array.isArray(plan)?plan:[];
  const total=sections.reduce((sum,section)=>sum+Number(section.items||0),0);
  const wanted=Math.floor(Number(count)||0);
  if(!sections.length||!total||wanted<sections.length) return [];
  if(total===wanted) return sections.map(section=>({...section}));
  const raw=sections.map(section=>Number(section.items||0)*wanted/total);
  const items=raw.map(value=>Math.max(1,Math.floor(value)));
  let left=wanted-items.reduce((sum,n)=>sum+n,0);
  const byRemainder=raw.map((value,index)=>({index,remainder:value-Math.floor(value)})).sort((a,b)=>b.remainder-a.remainder);
  for(let k=0;left>0&&k<byRemainder.length*4;k+=1){ items[byRemainder[k%byRemainder.length].index]+=1; left-=1; }
  while(left<0){ const biggest=items.indexOf(Math.max(...items)); if(items[biggest]<=1) break; items[biggest]-=1; left+=1; }
  return sections.map((section,index)=>({...section,items:items[index]}));
}
// The draft's name is what the teacher called it, not the sentence he asked in: «واسم الاختبار
// امتحان تجريبي للصف الأول الثانوي» names the paper, and the instruction around it does not.
function examTitleFromText(text){
  const raw=String(text||'');
  const match=raw.match(/(?:اسم|عنوان)\s*(?:ال)?اختبار\s*[:：]?\s*([^]+)$/);
  if(!match) return '';
  let title=match[1];
  title=title.replace(/\s+(?:و\s*)?(?:عدد|العدد)\s*(?:ال)?(?:أسئلة|اسئله|اسئلة|جزئيات).*$/,'');
  title=title.replace(/[\s:：\-–—"'«».,،؛;]+$/,'').replace(/^[\s:：\-–—"'«».,،؛;]+/,'');
  return clean(title,160);
}
// A request that names its own split («25 اختيار متعدد و5 أسئله مقالي») is obeyed instead of the
// paper's ratio: the teacher said how many of each.
function examTypePlanFromText(text){
  const raw=String(text||'').replace(/[\u0660-\u0669]/g,(digit)=>String(digit.charCodeAt(0)-0x0660)).replace(/[\u06F0-\u06F9]/g,(digit)=>String(digit.charCodeAt(0)-0x06F0));
  const mcq=raw.match(/(\d{1,3})\s*(?:سؤال|سوال|أسئلة|اسئله|اسئلة)?\s*(?:اختيار|موضوعي)/);
  const essay=raw.match(/(\d{1,3})\s*(?:سؤال|سوال|أسئلة|اسئله|اسئلة)?\s*(?:مقالي|مقالية|مقال)/);
  const plan=[];
  if(mcq) plan.push({type:'mcq',items:Number(mcq[1]),unit:''});
  if(essay) plan.push({type:'essay',items:Number(essay[1]),unit:''});
  return plan.every(section=>Number(section.items)>0)?plan:[];
}
// With no name stated, a short title beats the prompt: the model's own title if it is a title, and
// otherwise the subject and grade.
function examDraftTitle(topic,modelTitle,subjectName,grade){
  const stated=examTitleFromText(topic);
  if(stated) return stated;
  const model=clean(modelTitle,160);
  const prompt=clean(topic,500);
  const instruction=!model||model===prompt||/^(?:اعمل|اعملي|جهز|جهزي|اكتب|اكتبي|عايز|محتاج)/.test(model)||/\d+\s*(?:سؤال|سوال|أسئلة|اسئله|اسئلة)/.test(model);
  if(!instruction&&model.length<=80) return model;
  return ('اختبار '+(subjectName||'')).trim()+(grade?(' — '+grade):'');
}
async function generateExamQuestions(env, subjectName, grade, topic, count, parts, blueprint, typePlan){
  const wanted=Math.max(1,Math.min(EXAM_COUNT_CAP,Number(count)||5));
  const collected=[];
  // Every accepted stem, across every section: a section built in parallel has to be told what the
  // other sections already wrote, or it repeats them and its retry has nothing new to go on.
  const written=[];
  const seen=new Set();
  // The provider answers small batches much faster than one big one: asking for twelve questions
  // in a single call pushed the model past the per-call timeout. Six per call, and a wall-clock
  // budget so a long draft still returns instead of being cut off with nothing.
  const startedAt=Date.now();
  const budgetMs=90000;
  // A 21-item paper is four batches. Run two at a time: sequentially the fourth batch started after
  // the wall budget was already spent, so a full Ministry paper failed while a five-item sample
  // worked. Two in flight keeps the provider load the same shape it answers reliably.
  const CONCURRENT_BATCHES=2;
  let firstFailure=null;
  // The paper's own item count is not the draft's count. A teacher asking for 30 got the paper's
  // numbers repeated back at him (a 21-item paper produced 5 questions and the loop gave up), so the
  // plan is scaled to what was asked: the paper keeps its type split as a ratio, the count is the
  // teacher's.
  const statedPlan=Array.isArray(typePlan)?typePlan.filter(section=>section&&Number(section.items)>0):[];
  const statedTotal=statedPlan.reduce((sum,section)=>sum+Number(section.items),0);
  const plan=statedTotal===wanted?statedPlan.map(section=>({...section})):scaleExamPlanToCount(examBlueprintTypePlan(blueprint),wanted);
  const planTotal=plan.reduce((sum,section)=>sum+section.items,0);
  const usePlan=plan.length>0&&planTotal===wanted;
  if(usePlan){
    // Build the paper section by section: each section's type and count are fixed by the paper, so a
    // model that mixes types freely can no longer change the split. Two sections in flight, the same
    // provider load the small batches are known to answer.
    const done=new Map();
    let cursor=0;
    const buildSection=async()=>{
      while(cursor<plan.length&&Date.now()-startedAt<budgetMs){
        const section=plan[cursor]; cursor+=1;
        const got=[];
        let stalls=0;
        // A section scaled up to a large count needs more than eight batches: the cap follows its size.
        for(let attempt=0;attempt<Math.max(8,Math.ceil(section.items/6)+6)&&got.length<section.items&&Date.now()-startedAt<budgetMs;attempt+=1){
          const ask=Math.min(6,section.items-got.length);
          const before=got.length;
          const gen=await generateExamJson(env, subjectName, grade, topic, ask, parts, [], blueprint, section.type, {avoid:written.slice(-12), focus:section.unit});
          if(!gen.ok){ firstFailure=firstFailure||gen; continue; }
          for(const question of (gen.questions||[])){
            if(examQuestionType(question)!==section.type) continue;
            const key=examNorm(question.text);
            if(seen.has(key)) continue;
            seen.add(key); got.push(question); written.push(question.text);
            if(got.length>=section.items) break;
          }
          // A model that keeps returning the other type makes no progress; stop instead of burning calls.
          if(got.length===before){ stalls+=1; if(stalls>=2) break; } else stalls=0;
        }
        done.set(section,got);
      }
    };
    await Promise.all([buildSection(),buildSection()]);
    for(const section of plan) collected.push(...(done.get(section)||[]));
  }
  // Without a sectioned paper the draft is filled in chunks of six.
  let stalledRounds=0;
  while(!usePlan && collected.length<wanted && Date.now()-startedAt<budgetMs){
    const need=wanted-collected.length;
    const asks=[];
    for(let slot=0; slot<Math.min(CONCURRENT_BATCHES,Math.ceil(need/6)); slot+=1){
      asks.push(Math.min(6, Math.max(1, need-slot*6)));
    }
    const focusLabels=(parts||[]).map(part=>String(part.label||'')).filter(Boolean);
    const focus=focusLabels.length?focusLabels[Math.floor(collected.length/6)%focusLabels.length]:'';
    const avoid=collected.map(question=>question.text);
    const results=await Promise.all(asks.map(ask=>generateExamJson(env, subjectName, grade, topic, ask, parts, [], blueprint, null, {avoid, focus})));
    let added=0;
    for(const gen of results){
      if(!gen.ok){ firstFailure=firstFailure||gen; continue; }
      for(const question of (gen.questions||[])){
        const key=examNorm(question.text);
        if(seen.has(key)) continue;
        seen.add(key); collected.push(question); written.push(question.text); added+=1;
        if(collected.length>=wanted) break;
      }
      if(collected.length>=wanted) break;
    }
    // A batch that repeats what is already collected used to end the draft at five questions. One
    // stalled round is retried; only a second one in a row means the model has nothing new to add.
    if(!added){ stalledRounds+=1; if(stalledRounds>=2) break; } else stalledRounds=0;
  }
  if(!collected.length && firstFailure) return firstFailure;
  // The model often leaves unit empty even when the topic names the unit. Filling it from the
  // topic keeps the coverage check honest instead of warning about a draft that is on target.
  const unitLabels=(parts||[]).map(part=>String(part.label||'')).filter(Boolean);
  const topicNorm=examNorm(topic);
  const topicUnit=topicNorm.length>=5?unitLabels.find(label=>{const n=examNorm(label);return n&&(topicNorm===n||topicNorm.includes(n)||n.includes(topicNorm));}):'';
  if(topicUnit){
    for(const question of collected){
      const own=examNorm(question.unit||'');
      if(!own||!unitLabels.some(label=>examNorm(label)===own)) question.unit=topicUnit;
    }
  }
  return {ok:true,questions:collected.slice(0,wanted),requested:wanted,delivered:Math.min(collected.length,wanted),topicUnit};
}
async function generateExamJson(env, subjectName, grade, topic, count, parts, missingLabels, blueprint, forcedType, opts){
  const requested=aiProvider(env,undefined);
  if(!requested.key) return {ok:false,status:503,error:'المساعد غير متاح حاليًا. جرّب بعد قليل.'};
  const alternate=aiProvider(env,requested.name==='nvidia'?'gemini':'nvidia');
  const chain=alternate.key&&alternate.name!==requested.name?[requested,alternate]:[requested];
  const style='أسلوب أسئلة الوزارة المصرية: كل سؤال يبدأ بمقولة أو مثال أو موقف قصير في سطر، وبعده المطلوب في سطر تحته، بتراكيب زي «تشير المقولة السابقة إلى…» و«تعكس المقولة السابقة…» و«يعكس المثال السابق…» و«يدل ما سبق على…». الاختيارات في سؤال الاختيار من متعدد أربعة، قصيرة ومتوازية في الطول، وواحد فقط صحيح. السؤال المقالي يطلب تحليلًا أو تفسيرًا أو مقارنة على المقولة نفسها، من غير ما يعيد صياغة المقولة. اللغة عربية امتحانية مصرية واضحة، بلا حشو وبلا صياغة كتابية عامة. جملة المطلوب تحت الشاهد لازم تطابق نوع الشاهد نفسه: لو الشاهد مقولة أو عبارة فاستخدم «تشير المقولة السابقة إلى…» أو «تعكس العبارة السابقة…»، ولو موقف فاستخدم «يعكس الموقف السابق…»، ولو مثال فاستخدم «يعكس المثال السابق…». ممنوع أي اسم تاني مكانهم زي «المورد» أو «النص» أو «العبارة» في غير موضعها. مثال للشكل (سؤالان جوه questions، للشكل فقط وممنوع تكرارهما أو نسخ محتواهما): {"title":"اختبار قصير","questions":[{"type":"mcq","question_text":"«العلم نور والجهل ظلام». تشير المقولة السابقة إلى…","options":["قيمة العلم في بناء الفرد","رفض التعليم","تساوي العلم والجهل","ضعف أثر المعرفة"],"correct_answer":"قيمة العلم في بناء الفرد","points":1,"explanation":"..."},{"type":"essay","question_text":"«بالعلم تُبنى الأمم». حلل المقولة السابقة موضحًا أثر العلم في نهضة المجتمع.","points":2,"explanation":"..."}]}';
  const sys='أنت تكتب أسئلة اختبار لمدرس. '+style+' ارجع JSON فقط بدون أي شرح وبدون علامات كود، بالشكل: {"title":"...","questions":[{"type":"mcq","question_text":"...","options":["..","..","..",".."],"correct_answer":"نص الاختيار الصحيح كما هو","points":1,"explanation":"..."},{"type":"essay","question_text":"...","points":2,"explanation":"إجابة نموذجية موجزة","unit":"عنوان الجزء من القايمة"}]}. الأنواع المسموحة: mcq وessay فقط. ممنوع تمامًا أي سؤال صح أو خطأ في أي مسودة ومهما كان عدد الأسئلة المطلوب. essay سؤال مقالي مفتوح بلا اختيارات وبلا إجابة صح أو خطأ. الأسئلة بالعربي وبمستوى الصف المذكور.';
  const curriculum=(parts||[]).map(part=>`- ${part.label}${part.topics?': '+part.topics:''}`).join('\n');
  const avoidList=(opts&&Array.isArray(opts.avoid)?opts.avoid:[]).map(text=>String(text||'').replace(/\s+/g,' ').trim()).filter(Boolean).slice(-12);
  const avoidBlock=avoidList.length?`\nالأسئلة دي اتكتبت خلاص في المسودة، وممنوع تكرارها أو إعادة صياغتها: ${avoidList.map(text=>'«'+text+'»').join(' · ')}`:'';
  const focusBlock=(opts&&opts.focus)?`\nالدفعة دي تركّز على: ${opts.focus}`:'';
  const titleBlock=examTitleFromText(topic)?`\nاسم الاختبار في الرد لازم يكون بالظبط: «${examTitleFromText(topic)}»`:"";
  const mustCover=(missingLabels||[]).length?`\nالمسودة السابقة ما غطّتش: ${missingLabels.join('، ')}. لازم يكون فيه سؤال واحد على الأقل في كل جزء منهم.`:'';
  const blueprintBlock=examBlueprintPrompt(blueprint, count, topic);
  // A section of the paper has one type. Asking for it explicitly is what makes the draft match the
  // paper's 15 objective / 6 essay split instead of drifting to 14/7.
  const forcedLine=forcedType==='mcq'
    ? '\nنوع كل الأسئلة في الرد: اختيار من متعدد فقط، كل سؤال بأربعة اختيارات وواحد صحيح، وبلا أي سؤال مقالي.'
    : forcedType==='essay'
      ? '\nنوع كل الأسئلة في الرد: مقال قصير فقط، بلا اختيارات وبلا إجابة صح أو خطأ.'
      : '';
  const prompt=`المادة: ${subjectName}\nالصف: ${grade}\nالموضوع المطلوب: ${topic}\nعدد الأسئلة المطلوبة في الرد ده: ${count} — لازم ترجع ${count} سؤال بالظبط، كلهم مختلفين عن بعض، ولو نظام الورقة الرسمية بيذكر عدد تاني فهو للورقة الكاملة مش للرد ده`+
    (curriculum?`\nأجزاء المنهج الرسمي، وكل سؤال لازم يحدد الجزء اللي بيغطيه في الحقل unit بنص العنوان بالظبط من القايمة دي:\n${curriculum}`:'')+
    (forcedType?'':`\nلازم يكون فيه سؤال مقالي واحد على الأقل وسؤال اختيار من متعدد واحد على الأقل.`)+
    (blueprintBlock?`\n${blueprintBlock}`:'')+
    (curriculum?`\nكل سؤال ياخد "unit" من القايمة فوق زي ما هي، وممنوع تخترع اسم جزء مش موجود.`:'')+
    (curriculum&&!topicNamesUnit(topic,(parts||[]).map(part=>part.label))?`\nالموضوع مش محدد لجزء معين، فلازم تغطي كل الأجزاء المذكورة فوق، وسؤال واحد على الأقل من كل جزء.`:'')+(curriculum?'\nلو الموضوع المطلوب نفسه هو اسم جزء من القايمة، حط اسم الجزء ده زي ما هو في unit لكل سؤال في الرد.':'')+mustCover+forcedLine+avoidBlock+focusBlock+titleBlock;
  // A single failed model call used to lose the whole draft, so each provider gets one retry
  // inside the same request, and the failure names the stage that actually broke.
  let stage='';
  for(const provider of chain){
    for(let attempt=1; attempt<=2; attempt+=1){
      const ctl=typeof AbortController==='function'?new AbortController():null;
      const timer=ctl?setTimeout(()=>{ try{ ctl.abort(); }catch(e){} },22000):null;
      try{
        // A big max_tokens made this endpoint answer a four-character reply in 32 seconds, so the
        // output budget stays close to what the batch actually needs.
        const resp=await fetch(provider.endpoint,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${provider.key}`},body:JSON.stringify({model:provider.model,max_tokens:Math.min(2200,500+Number(count||5)*220),messages:[{role:'system',content:sys},{role:'user',content:prompt}]}),...(ctl?{signal:ctl.signal}:{})});
        if(!resp.ok){
          stage='provider_http_'+Number(resp.status||0);
          // The free tier answers 503 "high demand" in bursts; a short pause beats hammering it.
          if([429,500,502,503,504].includes(Number(resp.status||0))) await new Promise(done=>setTimeout(done,1200));
          continue;
        }
        const data=await resp.json().catch(()=>null);
        const parsed=parseExamJson(data?.choices?.[0]?.message?.content||'',count);
        if(parsed) return {ok:true,...parsed};
        stage='invalid_reply';
      }catch(error){
        stage=(error&&error.name==='AbortError')?'timeout':'network';
        console.error('EXAM_AI_FAILED',String(error?.message||error).slice(0,200));
      }finally{ if(timer) clearTimeout(timer); }
    }
  }
  return {ok:false,status:502,stage,error:examAiFailureMessage(stage)};
}
// An exam belongs to one teacher profile. Teacher-authored exams are matched through the
// account that created them; an admin picks the profile explicitly, and an exam with no owner
// is visible to nobody rather than to every student in the grade.
// This runs outside the request handler, where the handler's own ensureColumn helper is not in
// scope: calling it there threw a ReferenceError that was swallowed, so the column was never
// added and every query that reads it failed. It checks and alters on its own, and remembers the
// answer for the isolate so a hot route pays for it once.
let examOwnerColumnReady=false;
async function ensureExamOwnerColumn(env){
  if(examOwnerColumnReady) return true;
  const columnsOf=async()=>{
    const info=await env.DB.prepare("SELECT name FROM pragma_table_info('exams')").all();
    return (info.results||[]).map(row=>String(row.name));
  };
  try{
    let names=await columnsOf();
    if(!names.includes('owner_teacher_profile_id')){
      try{ await env.DB.prepare('ALTER TABLE exams ADD COLUMN owner_teacher_profile_id INTEGER').run(); }
      catch(error){ if(!/duplicate column/i.test(String(error?.message||error))) throw error; }
      names=await columnsOf();
    }
    examOwnerColumnReady=names.includes('owner_teacher_profile_id');
    if(!examOwnerColumnReady) console.error('EXAM_OWNER_COLUMN_FAILED','column still missing after alter');
    return examOwnerColumnReady;
  }catch(error){ console.error('EXAM_OWNER_COLUMN_FAILED',error?.message||error); return false; }
}
async function teacherProfileExists(env, profileId){
  try{
    const row=await env.DB.prepare('SELECT id FROM academy_teacher_profiles WHERE id=? AND COALESCE(is_active,1)=1').bind(Number(profileId)).first();
    return !!row;
  }catch(error){ console.error('TEACHER_PROFILE_CHECK_FAILED',error?.message||error); return false; }
}
function examOwnerProfileId(body){
  const raw=Number(body?.owner_teacher_profile_id||0);
  return Number.isInteger(raw)&&raw>0?raw:0;
}
function topicNamesUnit(topic, labels){
  const t=examNorm(topic||'');
  if(!t) return false;
  return (labels||[]).some(label=>{const n=examNorm(label);return n&&(t===n||t.includes(n)||n.includes(t));});
}
function examAiFailureMessage(stage){
  if(stage==='timeout') return 'المساعد ما ردّش في الوقت المسموح بعد محاولتين. جرّب تاني بعد شوية أو قلّل عدد الأسئلة.';
  if(stage==='invalid_reply') return 'رد المساعد مكانش بصيغة صالحة بعد محاولتين. جرّب تاني.';
  if(stage==='network') return 'تعذر الوصول لخدمة المساعد بعد محاولتين. جرّب تاني بعد شوية.';
  const code=String(stage||'').replace('provider_http_','');
  if(code==='503'||code==='429') return 'خدمة المساعد مشغولة دلوقتي (خطأ '+code+') بعد محاولتين. جرّب تاني بعد دقيقة، أو قلّل عدد الأسئلة.';
  if(code&&code!=='0') return 'خدمة المساعد ردّت بخطأ '+code+' بعد محاولتين. جرّب تاني بعد شوية.';
  return 'تعذر تجهيز المسودة الآن. جرّب تاني بعد شوية.';
}
function parseExamJson(text, max){
  const s=String(text||''); const a=s.indexOf('{'), z=s.lastIndexOf('}');
  if(a<0||z<=a) return null;
  let obj; try{ obj=JSON.parse(s.slice(a,z+1)); }catch(e){ return null; }
  const out=[];
  for(const q of (Array.isArray(obj?.questions)?obj.questions:[]).slice(0,max)){
    const type=q?.type;
    // The model once wrote «المورد السابق» instead of «المقولة السابقة». The stem noun has
    // to match the stimulus, so the known mismatch is repaired rather than shipped.
    const text=clean(String(q?.question_text||'').replace(/المورد السابق/g,'المقولة السابقة').replace(/المورد/g,'المقولة'),4000);
    if(!text) continue;
    const points=Number(q?.points)>0&&Number(q.points)<=1000?Number(q.points):1;
    const explanation=clean(q?.explanation,2000);
    if(type==='mcq'){
      const options=(Array.isArray(q.options)?q.options:[]).map(o=>clean(String(o),500)).filter(Boolean);
      const correct=clean(String(q.correct_answer??''),500);
      if(options.length<2||!options.includes(correct)) continue;
      out.push({type,text,options,correct,points,explanation,unit:clean(q?.unit,200)});
    } else if(type==='true_false'){
      // Ministry papers for this academy are MCQ and essay only, so a true/false question is
      // dropped here as well as being forbidden in the prompt.
      continue;
      if(q.correct_answer!==true&&q.correct_answer!==false) continue;
      out.push({type,text,options:[],correct:q.correct_answer,points,explanation,unit:clean(q?.unit,200)});
    } else if(type==='essay'){
      // An essay is marked by hand, so it never carries a correct answer.
      out.push({type,text,options:[],correct:null,points,explanation,unit:clean(q?.unit,200)});
    }
  }
  if(!out.length) return null;
  return {title:clean(obj?.title,160),questions:out};
}

function aiProvider(env, wanted) {
  const build = (name) => name === 'nvidia'
    ? {
        name,
        key: clean(env.NVIDIA_API_KEY, 300),
        endpoint: clean(env.NVIDIA_API_URL, 300) || 'https://integrate.api.nvidia.com/v1/chat/completions',
        model: clean(env.NVIDIA_MODEL, 120) || 'nvidia/nemotron-3.5-lightning-30b-a3b'
      }
    : {
        name: 'gemini',
        key: clean(env.AI_API_KEY || env.OPENAI_API_KEY, 300),
        endpoint: clean(env.AI_API_URL, 300) || 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
        model: clean(env.AI_MODEL, 120) || 'gemini-flash-lite-latest'
      };
  const ask = clean(wanted, 20).toLowerCase();
  const fallback = clean(env.AI_PROVIDER, 20).toLowerCase() === 'nvidia' ? 'nvidia' : 'gemini';
  const first = ask === 'nvidia' || ask === 'gemini' ? ask : fallback;
  const primary = build(first);
  return primary.key ? primary : build(first === 'nvidia' ? 'gemini' : 'nvidia');
}

// Every teacher account belongs in the directory: a teacher with no profile row is invisible to
// the exam owner picker and to the gallery. This links or creates the row for each account, and
// runs on every read so the list is complete without anyone pressing a sync button.
async function syncTeacherDirectoryProfiles(env){
  // This runs at module scope, where the request handler's ensureColumn is not in scope: calling
  // it threw on every attempt, so the auto-link never ran and the picker's "sync" fallback answered
  // 500. The column is checked here instead, and a column that already exists is success.
  try{
    const columns = await tableColumns(env, 'academy_teacher_profiles');
    if(!columns.includes('teacher_admin_id')){
      await env.DB.prepare('ALTER TABLE academy_teacher_profiles ADD COLUMN teacher_admin_id INTEGER').run();
    }
  }catch(error){ console.error('TEACHER_DIRECTORY_SYNC_COLUMN_FAILED', error?.message||error); }
  const accounts = await env.DB.prepare("SELECT id,username,COALESCE(NULLIF(TRIM(display_name),''),username) AS label FROM admin_users WHERE COALESCE(role,'super_admin')='teacher' AND COALESCE(is_active,1)=1 ORDER BY id").all();
  let linked = 0, created = 0;
  for (const account of accounts.results || []) {
    const already = await env.DB.prepare('SELECT id FROM academy_teacher_profiles WHERE teacher_admin_id=?').bind(account.id).first();
    if (already) continue;
    const byName = await env.DB.prepare("SELECT id FROM academy_teacher_profiles WHERE COALESCE(teacher_admin_id,0)=0 AND TRIM(display_name)=TRIM(?) LIMIT 1").bind(account.label).first();
    if (byName) {
      await env.DB.prepare('UPDATE academy_teacher_profiles SET teacher_admin_id=? WHERE id=?').bind(account.id, byName.id).run();
      linked += 1;
    } else {
      await env.DB.prepare('INSERT INTO academy_teacher_profiles(display_name,subject,grade,is_active,teacher_admin_id) VALUES(?,?,?,1,?)')
        .bind(clean(account.label,120), '', '', account.id).run();
      created += 1;
    }
  }
  return {linked, created};
}
// Deleting an exam takes its questions, its attempts and their results, and any retake requests
// with it: a half-deleted exam would leave results nobody can open. The attempt count comes back
// so the panel can name exactly what went before the second confirmation.
async function deleteExamCascade(env, examId){
  const counted = await env.DB.prepare('SELECT COUNT(*) AS c FROM exam_attempts WHERE exam_id=?').bind(examId).first();
  const attempts = Number(counted?.c || 0);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM exam_attempts WHERE exam_id=?').bind(examId),
    env.DB.prepare('DELETE FROM exam_questions WHERE exam_id=?').bind(examId),
    env.DB.prepare('DELETE FROM exams WHERE id=?').bind(examId)
  ]);
  // Retake requests live in their own table, which an older database may not have yet.
  await env.DB.prepare('DELETE FROM exam_retake_requests WHERE exam_id=?').bind(examId).run().catch(()=>{});
  return attempts;
}
// ===== محادثات المساعد المحفوظة =====
// الجداول بتاعت المحادثات مش بتتعمل من الكود؛ لازم الميجريشن تتطبق أولاً.
// لغاية ما تتطبق، المساعد بيفضل يشتغل زي اليوم من غير حفظ، ومفيش أي تغيير في الداتابيز.
let aiHistoryTables = null;
async function aiHistoryReady(env) {
  if (aiHistoryTables !== null) return aiHistoryTables;
  try {
    await env.DB.prepare('SELECT 1 FROM ai_conversations LIMIT 1').all();
    aiHistoryTables = true;
  } catch {
    aiHistoryTables = false;
  }
  return aiHistoryTables;
}
function aiConversationTitle(prompt) {
  const t = String(prompt || '').replace(/\s+/g, ' ').trim();
  if (!t) return 'محادثة جديدة';
  return t.length > 60 ? t.slice(0, 60) + '…' : t;
}
async function aiTouchConversation(env, conversationId, studentId, added) {
  try {
    await env.DB.prepare(`UPDATE ai_conversations SET updated_at = datetime('now'), last_message_at = datetime('now'), message_count = message_count + ? WHERE id = ? AND student_id = ?`)
      .bind(Number(added) || 0, conversationId, studentId).run();
  } catch (e) { try { console.error('ai_conversation_touch_failed', String(e?.message || e).slice(0, 200)); } catch {} }
}
// حد أقصى 100 محادثة للطالب: الأقدم بتتشال هي ورسايلها، والطالب نفسه مش بيتأثر.
async function aiTrimConversations(env, studentId) {
  try {
    await env.DB.prepare(`DELETE FROM ai_conversations WHERE student_id = ? AND id NOT IN (SELECT id FROM ai_conversations WHERE student_id = ? ORDER BY updated_at DESC, id DESC LIMIT 100)`)
      .bind(studentId, studentId).run();
    await env.DB.prepare(`DELETE FROM ai_conversation_messages WHERE student_id = ? AND conversation_id NOT IN (SELECT id FROM ai_conversations WHERE student_id = ?)`)
      .bind(studentId, studentId).run();
  } catch (e) { try { console.error('ai_conversation_trim_failed', String(e?.message || e).slice(0, 200)); } catch {} }
}
async function aiAppendAssistant(env, conversationId, studentId, text, provider, model) {
  try {
    await env.DB.prepare(`INSERT INTO ai_conversation_messages(conversation_id, student_id, role, content, provider, model, created_at) VALUES(?,?, 'assistant', ?, ?, ?, datetime('now'))`)
      .bind(conversationId, studentId, text, provider || null, model || null).run();
    await aiTouchConversation(env, conversationId, studentId, 1);
  } catch (e) { try { console.error('ai_history_save_failed', String(e?.message || e).slice(0, 200)); } catch {} }
}
function aiTextFromSse(raw) {
  let text = '';
  for (const line of String(raw || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const d = JSON.parse(payload);
      const delta = d?.choices?.[0]?.delta?.content;
      if (delta) text += delta;
    } catch {}
  }
  return text.slice(0, 8000);
}
// بيمرر الستريم زي ما هو وبيجمع نص الرد عشان يتحفظ في المحادثة بعد ما يخلص.
function aiPersistStream(env, ctx, body, conversationId, studentId, provider, model) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let raw = '';
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        const text = aiTextFromSse(raw);
        if (text) {
          const saving = aiAppendAssistant(env, conversationId, studentId, text, provider, model);
          if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(saving);
          else await saving;
        }
        controller.close();
        return;
      }
      raw += decoder.decode(value, { stream: true });
      controller.enqueue(value);
    }
  });
}

// بيرجّع رد المزود كما هو (SSE) عشان الصفحة ترسم النص وهو بيتولد.
function streamReply(request, env, body, model, extraHeaders) {
  return new Response(body, {
    status: 200,
    headers: {
      ...corsHeaders(request, env),
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
      ...(model ? { "x-ai-model": model } : {}),
      ...(extraHeaders || {})
    },
  });
}
// One place that turns a provider failure into something readable in the Worker log.
// كاب على طول رد المساعد: الردود الطويلة هي اللي بتخلي الطالب يستنى نص دقيقة على الموبايل.
function aiMaxTokens(env, fallback) {
  const n = Number(env && env.AI_MAX_TOKENS);
  return Number.isFinite(n) && n >= 64 ? Math.min(4000, Math.floor(n)) : fallback;
}
// أي مفتاح أو توكن ممكن يبان في نص المزود يتشال قبل ما النص يرجع في الرد.
function aiRedact(text, key) {
  let s = String(text == null ? '' : text);
  if (key && String(key).length >= 8) s = s.split(String(key)).join('[redacted]');
  s = s.replace(/([?&]key=)[^&\s"']+/gi, '$1[redacted]');
  s = s.replace(/\bAIza[0-9A-Za-z_\-]{20,}/g, '[redacted]');
  s = s.replace(/\bsk-[0-9A-Za-z_\-]{16,}/g, '[redacted]');
  return s.slice(0, 200);
}
// سبب فشل المزود يرجع مع الكود الثابت، عشان الـ502 الجاي يقول ليه بدل صندوق فاضي.
function aiErrorDetail(resp, data, key, fallbackText) {
  const raw = (data && (data.error?.message || data.message || data.error)) || fallbackText || '';
  const message = typeof raw === 'string' ? raw : JSON.stringify(raw);
  return { provider_status: Number(resp && resp.status) || 0, provider_message: aiRedact(message, key) };
}
function logAiUpstreamError(scope, resp, data) {
  try {
    const providerMessage = (data && (data.error?.message || data.message)) || (typeof data === 'string' ? data : '');
    console.error('ai_upstream_error', scope, Number(resp?.status) || '', String(providerMessage).slice(0, 300));
  } catch {}
}
async function ensureTeacherDirectoryProfiles(env) {
  // Each step stands alone. A CREATE that loses a lock race must not skip the column adds behind it,
  // which is how a teacher portal route ended up asking for a column that was never added.
  const step=async(label,fn)=>{ try{ return await fn(); }catch(error){ console.error('TEACHER_DIRECTORY_ENSURE_STEP_FAILED',label,error?.message||error); return null; } };
  await step('create',()=>env.DB.prepare(`CREATE TABLE IF NOT EXISTS academy_teacher_profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',
    grade TEXT NOT NULL DEFAULT '',bio TEXT NOT NULL DEFAULT '',photo_url TEXT,contact_url TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`).run());
  const columns=await step('columns',()=>env.DB.prepare('PRAGMA table_info(academy_teacher_profiles)').all());
  const columnNames=new Set(((columns&&columns.results)||[]).map(x=>x.name));
  if(!columnNames.has('teacher_admin_id')) {
    await step('add_teacher_admin_id',()=>env.DB.prepare('ALTER TABLE academy_teacher_profiles ADD COLUMN teacher_admin_id INTEGER').run());
  }
  // The card itself always stays in the directory: a student signing up picks a teacher from it.
  // What is optional is its content, so the panel asks the teacher to complete it and remembers
  // an answer of "no photo" instead of asking the same person twice.
  if(!columnNames.has('card_request_status')) await step('add_card_request_status',()=>env.DB.prepare("ALTER TABLE academy_teacher_profiles ADD COLUMN card_request_status TEXT NOT NULL DEFAULT ''").run());
  if(!columnNames.has('card_request_sent_at')) await step('add_card_request_sent_at',()=>env.DB.prepare('ALTER TABLE academy_teacher_profiles ADD COLUMN card_request_sent_at TEXT').run());
  if(!columnNames.has('card_request_answered_at')) await step('add_card_request_answered_at',()=>env.DB.prepare('ALTER TABLE academy_teacher_profiles ADD COLUMN card_request_answered_at TEXT').run());
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS teacher_assignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,teacher_admin_id INTEGER NOT NULL,
    grade TEXT NOT NULL,subject TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(teacher_admin_id,grade,subject)
  )`).run();
  const teachers=await env.DB.prepare(`SELECT a.id AS teacher_id,
    COALESCE(NULLIF(TRIM(a.display_name),''),a.username) AS display_name,
    GROUP_CONCAT(DISTINCT ta.subject) AS subjects,
    GROUP_CONCAT(DISTINCT ta.grade) AS grades
    FROM admin_users a JOIN teacher_assignments ta ON ta.teacher_admin_id=a.id
    WHERE a.role='teacher' AND COALESCE(a.is_active,1)=1
    GROUP BY a.id ORDER BY a.id`).all();
  for(const teacher of teachers.results||[]) {
    const subject=String(teacher.subjects||'').split(',').map(x=>x.trim()).filter(Boolean).join('، ');
    const grade=String(teacher.grades||'').split(',').map(x=>x.trim()).filter(Boolean).join('، ');
    if(!subject||!grade)continue;
    const existing=await env.DB.prepare('SELECT id FROM academy_teacher_profiles WHERE teacher_admin_id=? ORDER BY id LIMIT 1').bind(teacher.teacher_id).first();
    if(existing) {
      await env.DB.prepare('UPDATE academy_teacher_profiles SET display_name=?,subject=?,grade=? WHERE id=?')
        .bind(teacher.display_name,subject,grade,existing.id).run();
    } else {
      await env.DB.prepare(`INSERT INTO academy_teacher_profiles
        (teacher_admin_id,display_name,subject,grade,is_active)
        SELECT ?,?,?,?,1 WHERE NOT EXISTS
        (SELECT 1 FROM academy_teacher_profiles WHERE teacher_admin_id=?)`)
        .bind(teacher.teacher_id,teacher.display_name,subject,grade,teacher.teacher_id).run();
    }
  }
}

// ---------------------------------------------------------------------------
// Video sections: a material (the "file") holds sections of 10-15 minutes, each
// sold with the material and each carrying its own allowance of views.
// ---------------------------------------------------------------------------
const VIDEO_SECTION_MAX_SECONDS = 20 * 60;
const VIDEO_SECTION_MAX_BYTES = 1024 * 1024 * 1024;
const VIDEO_DEFAULT_VIEWS = 3;
// Where video sections live when R2 is not available: a private repo the Worker reaches
// with a token the admin pastes once. The student never sees this URL.
const VIDEO_GITHUB_REPO_DEFAULT = 'ziadmohsen2410-zm/zm-academy-video';
const VIDEO_VIEW_GRACE_MINUTES = 2;
const VIDEO_URL_TTL_SECONDS = 1800;
const VIDEO_UPLOAD_PART_BYTES = 20 * 1024 * 1024;

async function ensureVideoSchema(env){
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS video_sections(id INTEGER PRIMARY KEY AUTOINCREMENT,material_id INTEGER NOT NULL,position INTEGER NOT NULL DEFAULT 1,title TEXT NOT NULL,duration_seconds INTEGER NOT NULL DEFAULT 0,size_bytes INTEGER NOT NULL DEFAULT 0,file_key TEXT,upload_id TEXT,content_type TEXT,created_by TEXT,created_at TEXT NOT NULL DEFAULT (datetime(\'now\')))'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_video_sections_material ON video_sections(material_id,position)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS video_entitlements(id INTEGER PRIMARY KEY AUTOINCREMENT,student_id INTEGER NOT NULL,section_id INTEGER NOT NULL,views_allowed INTEGER NOT NULL DEFAULT 3,views_used INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL DEFAULT (datetime(\'now\')),UNIQUE(student_id,section_id))'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS video_view_events(id INTEGER PRIMARY KEY AUTOINCREMENT,student_id INTEGER NOT NULL,section_id INTEGER NOT NULL,started_at TEXT NOT NULL DEFAULT (datetime(\'now\')),ip_hash TEXT,user_agent TEXT)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_video_view_events ON video_view_events(student_id,section_id,started_at DESC)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS video_unlock_requests(id INTEGER PRIMARY KEY AUTOINCREMENT,section_id INTEGER NOT NULL,student_id INTEGER NOT NULL,reason TEXT,requested_views INTEGER NOT NULL DEFAULT 3,granted_views INTEGER,status TEXT NOT NULL DEFAULT \'pending\',created_at TEXT NOT NULL DEFAULT (datetime(\'now\')),reviewed_at TEXT,reviewed_by TEXT,note TEXT,UNIQUE(section_id,student_id))'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS video_secrets(name TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at TEXT NOT NULL DEFAULT (datetime(\'now\')))'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS video_section_parts(section_id INTEGER NOT NULL,part_index INTEGER NOT NULL,size_bytes INTEGER NOT NULL,asset_id TEXT NOT NULL,asset_name TEXT,created_at TEXT NOT NULL DEFAULT (datetime(\'now\')),PRIMARY KEY(section_id,part_index))'),
  ]);
  for (const [col, def] of [['price',"REAL NOT NULL DEFAULT 0"],['payment_method',"TEXT NOT NULL DEFAULT ''"],['payment_reference',"TEXT NOT NULL DEFAULT ''"],['payment_proof','TEXT'],['payment_status',"TEXT NOT NULL DEFAULT 'not_required'"]]) {
    await ensureServiceColumn(env, 'video_unlock_requests', col, def);
  }
}

// The playback link is signed with a secret the worker generates once and keeps in D1, so
// nothing has to be configured by hand and no key ever leaves the database.

// The storage token used to sit in D1 as plain text, so anyone holding a database dump, a
// backup or a console could take it and push to the private storage repo. It is sealed now
// with AES-GCM under a key derived from a Worker secret, which means the stored value is
// useless on its own. Rows written before this change are plain text and are sealed the
// first time they are read.
const VIDEO_SECRET_PREFIX = "enc:v1:";
let videoSealCache = { source: "", key: null };
function videoSealSource(env) {
  // A dedicated secret wins; otherwise the storage token itself, which the video pipeline
  // cannot work without, and finally the setup key. No new secret has to be configured.
  return String(env.VIDEO_SECRET_KEY || env.GITHUB_STORAGE_TOKEN || env.ADMIN_SETUP_KEY || "").trim();
}
async function videoSealKey(env) {
  const source = videoSealSource(env);
  if (!source) return null;
  if (videoSealCache.source === source && videoSealCache.key) return videoSealCache.key;
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(source), "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("zm-academy-video-secrets"), info: new TextEncoder().encode("aes-gcm-256-v1") },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
  videoSealCache = { source, key };
  return key;
}
const secretToBase64Url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const secretFromBase64Url = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
async function sealVideoSecret(env, plain) {
  const value = String(plain || "").trim();
  if (!value) return "";
  const key = await videoSealKey(env);
  if (!key) return "";
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value));
  return VIDEO_SECRET_PREFIX + secretToBase64Url(iv) + "." + secretToBase64Url(new Uint8Array(sealed));
}
async function openVideoSecret(env, stored) {
  const raw = String(stored || "");
  if (!raw) return "";
  if (!raw.startsWith(VIDEO_SECRET_PREFIX)) return raw;
  const key = await videoSealKey(env);
  if (!key) return "";
  const parts = raw.slice(VIDEO_SECRET_PREFIX.length).split(".");
  if (parts.length !== 2) return "";
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: secretFromBase64Url(parts[0]) }, key, secretFromBase64Url(parts[1]));
    return new TextDecoder().decode(plain);
  } catch (error) {
    console.error("VIDEO_SECRET_UNREADABLE", error?.message || error);
    return "";
  }
}
async function readVideoSecret(env, name) {
  const row = await env.DB.prepare("SELECT value FROM video_secrets WHERE name=?").bind(name).first();
  const stored = String(row?.value || "");
  if (!stored) return "";
  const plain = await openVideoSecret(env, stored);
  if (plain && !stored.startsWith(VIDEO_SECRET_PREFIX)) {
    // Seal the row that predates this change, once, so it stops being readable on its own.
    try {
      const sealed = await sealVideoSecret(env, plain);
      if (sealed) await env.DB.prepare("UPDATE video_secrets SET value=?, updated_at=datetime('now') WHERE name=?").bind(sealed, name).run();
    } catch (error) {
      console.error("VIDEO_SECRET_SEAL_FAILED", error?.message || error);
    }
  }
  return plain;
}
async function writeVideoSecret(env, name, plain) {
  const sealed = await sealVideoSecret(env, plain);
  if (!sealed) return false;
  await env.DB.prepare(
    "INSERT INTO video_secrets(name,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(name) DO UPDATE SET value=excluded.value,updated_at=datetime('now')"
  ).bind(name, sealed).run();
  return true;
}

// Video can live in a private GitHub repo instead of R2, because R2 needs a card the
// teacher does not have. The Worker holds the token, resolves a short-lived signed URL
// per part, and streams the bytes itself, so a student never receives a usable link.
// A section is stored as numbered release assets (s<id>.p1, s<id>.p2, ...) because a
// phone upload arrives in 20 MB pieces and GitHub takes one file per asset.
const VIDEO_GH_URL_CACHE = new Map();
async function videoGithubConfig(env){
  await ensureVideoSchema(env);
  let token='', repo='';
  try{
    token=String(await readVideoSecret(env,'github_token')||'').trim();
    const r=await env.DB.prepare("SELECT value FROM video_secrets WHERE name='github_repo'").first();
    repo=(r?.value||'').trim();
  }catch(error){ console.error('VIDEO_GH_CONFIG_FAILED',error?.message||error); }
  if(!token) token=String(env.GITHUB_STORAGE_TOKEN||'').trim();
  if(!repo) repo=VIDEO_GITHUB_REPO_DEFAULT;
  if(!token||!repo) return null;
  return {token,repo};
}
async function ghApi(env, cfg, path, opts={}){
  const response=await fetch('https://api.github.com'+path,{...opts,headers:{Authorization:'Bearer '+cfg.token,Accept:'application/vnd.github+json','User-Agent':'zm-academy',...(opts.headers||{})}});
  const text=await response.text();
  let body=null;
  try{ body=text?JSON.parse(text):null; }catch(error){ body=null; }
  return {status:response.status,body,headers:response.headers};
}
async function ghReleaseId(env, cfg, materialId){
  const tag='material-'+Number(materialId);
  const found=await ghApi(env,cfg,'/repos/'+cfg.repo+'/releases/tags/'+encodeURIComponent(tag));
  if(found.status===200&&found.body?.id) return Number(found.body.id);
  if(found.status!==404) return 0;
  const payload={tag_name:tag,name:tag,body:'Video sections for material '+Number(materialId),prerelease:true};
  const created=await ghApi(env,cfg,'/repos/'+cfg.repo+'/releases',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  if(created.status===201) return Number(created.body?.id||0);
  if(created.status===422){
    // GitHub will not cut a release in a repository that has no commits, and a freshly
    // created private repo is exactly that. Give it a first commit and try once more.
    const commits=await ghApi(env,cfg,'/repos/'+cfg.repo+'/commits?per_page=1');
    if(commits.status!==200||!Array.isArray(commits.body)||!commits.body.length){
      await ghApi(env,cfg,'/repos/'+cfg.repo+'/contents/README.md',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:'Initialize video storage',content:btoa('# ZM Academy video storage\n\nVideo sections are stored as release assets.\n')})});
      const retry=await ghApi(env,cfg,'/repos/'+cfg.repo+'/releases',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      return retry.status===201?Number(retry.body?.id||0):0;
    }
  }
  return 0;
}
async function ghUploadAsset(env, cfg, releaseId, name, bytes, contentType){
  const response=await fetch('https://uploads.github.com/repos/'+cfg.repo+'/releases/'+releaseId+'/assets?name='+encodeURIComponent(name),{method:'POST',headers:{Authorization:'Bearer '+cfg.token,Accept:'application/vnd.github+json','Content-Type':contentType||'application/octet-stream','User-Agent':'zm-academy'},body:bytes});
  const text=await response.text();
  let body=null;
  try{ body=text?JSON.parse(text):null; }catch(error){ body=null; }
  return {status:response.status,body};
}
async function ghAssetUrl(env, cfg, assetId){
  const key=String(assetId);
  const cached=VIDEO_GH_URL_CACHE.get(key);
  const now=Date.now();
  if(cached&&cached.expiresAt>now+15000) return cached.url;
  const response=await fetch('https://api.github.com/repos/'+cfg.repo+'/releases/assets/'+Number(assetId),{headers:{Authorization:'Bearer '+cfg.token,Accept:'application/octet-stream','User-Agent':'zm-academy'},redirect:'manual'});
  const location=response.headers.get('location');
  if(location){
    VIDEO_GH_URL_CACHE.set(key,{url:location,expiresAt:now+240000});
    return location;
  }
  if(response.status===200) return 'https://api.github.com/repos/'+cfg.repo+'/releases/assets/'+Number(assetId);
  return '';
}
async function ghDeleteAsset(env, cfg, assetId){
  try{ await ghApi(env,cfg,'/repos/'+cfg.repo+'/releases/assets/'+Number(assetId),{method:'DELETE'}); }catch(error){ console.error('VIDEO_GH_DELETE_FAILED',error?.message||error); }
}
// Which parts cover a byte range of the whole section, in order.
function videoPartsSlice(parts, start, end){
  const slice=[]; let offset=0;
  for(const part of parts){
    const size=Number(part.size_bytes||0);
    const partStart=offset;
    const partEnd=offset+size-1;
    offset+=size;
    if(partEnd<start) continue;
    if(partStart>end) break;
    slice.push({asset_id:part.asset_id,from:Math.max(start,partStart)-partStart,to:Math.min(end,partEnd)-partStart});
  }
  return slice;
}
async function ghStreamRange(env, cfg, parts, start, end){
  const slice=videoPartsSlice(parts,start,end);
  if(!slice.length) return null;
  const encoder=new TextEncoder();
  const stream=new ReadableStream({
    async start(controller){
      try{
        for(const piece of slice){
          const url=await ghAssetUrl(env,cfg,piece.asset_id);
          if(!url) throw new Error('asset-url-missing');
          const response=await fetch(url,{headers:{Range:'bytes='+piece.from+'-'+piece.to}});
          if(!response.ok||!response.body) throw new Error('asset-fetch-'+response.status);
          const reader=response.body.getReader();
          for(;;){ const {done,value}=await reader.read(); if(done) break; controller.enqueue(value); }
        }
        controller.close();
      }catch(error){
        console.error('VIDEO_GH_STREAM_FAILED',error?.message||error);
        try{ controller.error(error); }catch(inner){}
      }
    }
  });
  return stream;
}

async function videoSecret(env){
  const existing=await readVideoSecret(env,'playback');
  if(existing) return existing;
  const bytes=crypto.getRandomValues(new Uint8Array(32));
  const value=[...bytes].map((b)=>b.toString(16).padStart(2,'0')).join('');
  // Written sealed, then read back, so two isolates that race here still agree on one secret.
  await writeVideoSecret(env,'playback',value);
  const saved=await readVideoSecret(env,'playback');
  return saved||value;
}
async function videoSignature(env, studentId, sectionId, expiresAt){
  const secret=await videoSecret(env);
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const mac=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(`video:${studentId}:${sectionId}:${expiresAt}`));
  return [...new Uint8Array(mac)].map((b)=>b.toString(16).padStart(2,'0')).join('');
}
async function videoPlaybackUrl(env, origin, studentId, sectionId){
  const expiresAt=Math.floor(Date.now()/1000)+VIDEO_URL_TTL_SECONDS;
  const signature=await videoSignature(env,studentId,sectionId,expiresAt);
  return `${origin}/api/video/${sectionId}/stream?u=${studentId}&e=${expiresAt}&s=${signature}`;
}

// A student may watch a section when the material is free, or when an order for that
// material has been approved by the admin.
async function videoAccess(env, studentId, materialId){
  const material=await env.DB.prepare('SELECT id,title,is_free,type,price FROM materials WHERE id=?').bind(Number(materialId)).first();
  if(!material) return {allowed:false,reason:'material-missing'};
  if(Number(material.is_free)) return {allowed:true,material,paid:false};
  const order=await env.DB.prepare("SELECT id FROM orders WHERE student_id=? AND material_id=? AND status IN ('approved','completed') ORDER BY id DESC LIMIT 1").bind(Number(studentId),Number(materialId)).first();
  if(order) return {allowed:true,material,paid:true,order_id:Number(order.id)};
  return {allowed:false,reason:'not-purchased',material};
}

// The allowance row is created on first play, so a section added after a purchase still
// gets its own three views.
async function videoEntitlement(env, studentId, sectionId){
  await env.DB.prepare('INSERT OR IGNORE INTO video_entitlements(student_id,section_id,views_allowed) VALUES(?,?,?)').bind(Number(studentId),Number(sectionId),VIDEO_DEFAULT_VIEWS).run();
  return await env.DB.prepare('SELECT views_allowed,views_used FROM video_entitlements WHERE student_id=? AND section_id=?').bind(Number(studentId),Number(sectionId)).first();
}

// A play start inside the grace window does not spend another view: a refresh, a network
// drop or a resume must not cost a student one of three.
async function videoGraceActive(env, studentId, sectionId){
  const last=await env.DB.prepare('SELECT started_at FROM video_view_events WHERE student_id=? AND section_id=? ORDER BY id DESC LIMIT 1').bind(Number(studentId),Number(sectionId)).first();
  if(!last?.started_at) return false;
  const when=Date.parse(String(last.started_at).replace(' ','T')+'Z');
  if(!Number.isFinite(when)) return false;
  return Date.now()-when < VIDEO_VIEW_GRACE_MINUTES*60*1000;
}

// Serves one section. Authenticated by the signed link alone, because a <video> element
// cannot send a session header. Range requests are passed to R2 so seeking works.
async function streamVideoSection(request, env, sectionId){
  const gh=env.VIDEOS?null:await videoGithubConfig(env);
  if(!env.VIDEOS&&!gh) return reply(request, env, {success:false,error:'تخزين الفيديو لسه مش متفعّل على السيرفر.'},503);
  const url=new URL(request.url);
  const studentId=Number(url.searchParams.get('u')||0);
  const expiresAt=Number(url.searchParams.get('e')||0);
  const signature=String(url.searchParams.get('s')||'');
  if(!studentId||!expiresAt||!signature) return reply(request, env, {success:false,error:'رابط التشغيل غير صالح.'},403);
  if(Math.floor(Date.now()/1000)>expiresAt) return reply(request, env, {success:false,error:'انتهت صلاحية الرابط، افتح الدرس تاني.'},403);
  const expected=await videoSignature(env,studentId,sectionId,expiresAt);
  if(expected!==signature) return reply(request, env, {success:false,error:'رابط التشغيل غير صالح.'},403);
  const section=await env.DB.prepare('SELECT id,material_id,file_key,content_type FROM video_sections WHERE id=?').bind(sectionId).first();
  if(!section?.file_key) return reply(request, env, {success:false,error:'الجزء ده لسه مش مرفوع.'},404);
  const access=await videoAccess(env,studentId,section.material_id);
  if(!access.allowed) return reply(request, env, {success:false,error:'مش مسموح تشوف الجزء ده.'},403);
  if(gh){
    const partRows=await env.DB.prepare('SELECT part_index,size_bytes,asset_id FROM video_section_parts WHERE section_id=? ORDER BY part_index').bind(sectionId).all();
    const parts=partRows.results||[];
    if(!parts.length) return reply(request, env, {success:false,error:'الجزء ده لسه مش مرفوع.'},404);
    const total=parts.reduce((sum,row)=>sum+Number(row.size_bytes||0),0);
    if(!total) return reply(request, env, {success:false,error:'الجزء ده لسه مش مرفوع.'},404);
    const ghHeaders={
      'content-type': section.content_type||'video/mp4',
      'accept-ranges': 'bytes',
      'content-disposition': 'inline',
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    };
    const rangeHeader=request.headers.get('range');
    if(!rangeHeader){
      const body=await ghStreamRange(env,gh,parts,0,total-1);
      if(!body) return reply(request, env, {success:false,error:'تعذر قراءة الملف من التخزين.'},502);
      return new Response(body,{status:200,headers:{...corsHeaders(request,env),...ghHeaders,'content-length':String(total)}});
    }
    const rangeMatch=/bytes=(\d*)-(\d*)/.exec(rangeHeader);
    const start=rangeMatch&&rangeMatch[1]!==''?Number(rangeMatch[1]):0;
    const end=rangeMatch&&rangeMatch[2]!==''?Number(rangeMatch[2]):total-1;
    if(!Number.isFinite(start)||!Number.isFinite(end)||start>end||start>=total){
      return new Response(null,{status:416,headers:{...corsHeaders(request,env),'content-range':'bytes */'+total}});
    }
    const last=Math.min(end,total-1);
    const body=await ghStreamRange(env,gh,parts,start,last);
    if(!body) return reply(request, env, {success:false,error:'تعذر قراءة الملف من التخزين.'},502);
    return new Response(body,{status:206,headers:{...corsHeaders(request,env),...ghHeaders,'content-length':String(last-start+1),'content-range':'bytes '+start+'-'+last+'/'+total}});
  }
  const head=await env.VIDEOS.head(section.file_key);
  if(!head) return reply(request, env, {success:false,error:'الملف مش موجود في التخزين.'},404);
  const total=Number(head.size||0);
  const range=request.headers.get('range');
  const baseHeaders={
    'content-type': section.content_type||'video/mp4',
    'accept-ranges': 'bytes',
    'content-disposition': 'inline',
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
  };
  if(!range){
    const object=await env.VIDEOS.get(section.file_key);
    if(!object) return reply(request, env, {success:false,error:'الملف مش موجود في التخزين.'},404);
    return new Response(object.body,{status:200,headers:{...corsHeaders(request,env),...baseHeaders,'content-length':String(total)}});
  }
  const match=/bytes=(\d*)-(\d*)/.exec(range);
  const start=match&&match[1]!==''?Number(match[1]):0;
  const end=match&&match[2]!==''?Number(match[2]):total-1;
  if(!Number.isFinite(start)||!Number.isFinite(end)||start>end||start>=total){
    return new Response(null,{status:416,headers:{...corsHeaders(request,env),'content-range':`bytes */${total}`}});
  }
  const length=Math.min(end,total-1)-start+1;
  const object=await env.VIDEOS.get(section.file_key,{range:{offset:start,length}});
  if(!object) return reply(request, env, {success:false,error:'الملف مش موجود في التخزين.'},404);
  return new Response(object.body,{status:206,headers:{...corsHeaders(request,env),...baseHeaders,'content-length':String(length),'content-range':`bytes ${start}-${start+length-1}/${total}`}});
}

async function videoSectionPayload(env, studentId, materialId){
  const rows=await env.DB.prepare('SELECT id,position,title,duration_seconds,size_bytes,file_key FROM video_sections WHERE material_id=? ORDER BY position,id').bind(Number(materialId)).all();
  const sections=[];
  for(const row of rows.results||[]){
    const ent=await videoEntitlement(env,studentId,row.id);
    const used=Number(ent?.views_used||0), allowed=Number(ent?.views_allowed||VIDEO_DEFAULT_VIEWS);
    const request=await env.DB.prepare('SELECT status,requested_views FROM video_unlock_requests WHERE student_id=? AND section_id=?').bind(Number(studentId),row.id).first();
    sections.push({
      id:Number(row.id),
      position:Number(row.position||1),
      title:row.title,
      duration_seconds:Number(row.duration_seconds||0),
      ready:!!row.file_key,
      views_allowed:allowed,
      views_used:used,
      views_left:Math.max(0,allowed-used),
      unlock_request:request?.status||null,
    });
  }
  return sections;
}

export { encryptWebPushPayload, vapidAuthorization, b64urlBytes, b64urlToBytes, jwkRawPublic, fcmSignedJwt };

// One place that turns a broadcast row into deliveries, so a manual send, a scheduled send
// and "send now" all resolve the audience and push the same way.
async function pushBroadcast(env, row, ctx){
  const recipients=await broadcastRecipients(env,clean(row.audience_type,30)||'all',clean(row.audience_value,120));
  let pushed=0;
  if(recipients.length){
    const pushPayload={title:row.title,body:row.body,type:row.type||'general',link:'',important:!!row.is_important,tag:'broadcast:'+row.id};
    try{ await sendWebPushForRecipients(env,recipients,pushPayload,ctx); }catch(error){ console.error('BROADCAST_WEBPUSH_FAILED',error?.message||error); }
    try{ pushed=await sendFcmForRecipients(env,recipients,pushPayload,ctx); }catch(error){ console.error('BROADCAST_FCM_FAILED',error?.message||error); }
  }
  return {recipients:recipients.length,pushed};
}
// A broadcast saved with a date is not sent by the compose action. This runs on the
// cron trigger, claims each due row so two runs cannot send it twice, and pushes it.
async function sendDueBroadcasts(env, ctx){
  await ensureNotificationSendColumns(env);
  const due=await env.DB.prepare("SELECT id,title,body,type,audience_type,audience_value,is_important,sent_attempts FROM notifications WHERE sent_at IS NULL AND cancelled_at IS NULL AND scheduled_at IS NOT NULL AND datetime(scheduled_at)<=datetime('now') ORDER BY id LIMIT 20").all();
  const out=[];
  for(const row of due.results||[]){
    const claimed=await env.DB.prepare('UPDATE notifications SET sent_at=? WHERE id=? AND sent_at IS NULL').bind(new Date().toISOString(),Number(row.id)).run();
    if(!Number(claimed.meta?.changes||0)) continue;
    try{
      const sent=await pushBroadcast(env,row,ctx);
      out.push({id:Number(row.id),recipients:sent.recipients,pushed:sent.pushed});
    }catch(error){
      const attempts=Number(row.sent_attempts||0)+1;
      // Three tries, five minutes apart. After that the row stays marked sent so it cannot
      // retry forever, and the failure is left in the worker log with its id.
      await env.DB.prepare('UPDATE notifications SET sent_at=?,sent_attempts=? WHERE id=?').bind(attempts>=3?new Date().toISOString():null,attempts,Number(row.id)).run();
      console.error('SCHEDULED_BROADCAST_FAILED',Number(row.id),error?.message||error);
      out.push({id:Number(row.id),failed:true,attempts});
    }
  }
  return out;
}
// The schema helper above keeps an allowlist that does not include notifications, and the
// cron runs outside that scope, so these two columns are added directly. A duplicate-column
// error just means another run already added them.
async function ensureNotificationSendColumns(env){
  for(const ddl of [
    'ALTER TABLE notifications ADD COLUMN sent_attempts INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE notifications ADD COLUMN cancelled_at TEXT'
  ]){
    try{ await env.DB.prepare(ddl).run(); }
    catch(error){ const message=String(error?.message||error); if(!/duplicate column|already exists/i.test(message)) console.error('NOTIFICATION_COLUMN_FAILED',ddl,message); }
  }
}
// Every cron run leaves a row here, so a scheduled send can be checked from the database
// instead of guessed at from the logs.
async function recordCronRun(env, outcome){
  try{
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS cron_runs(id INTEGER PRIMARY KEY AUTOINCREMENT,ran_at TEXT NOT NULL DEFAULT (datetime(\'now\')),kind TEXT NOT NULL,due INTEGER NOT NULL DEFAULT 0,result TEXT)').run();
    await env.DB.prepare('INSERT INTO cron_runs(kind,due,result) VALUES(?,?,?)').bind(clean(outcome?.kind,30)||'scheduled',Number(outcome?.due||0),clean(JSON.stringify(outcome?.result??null),2000)).run();
  }catch(error){ console.error('CRON_RUN_RECORD_FAILED',error?.message||error); }
}
export default {
  async scheduled(event, env, ctx) {
    try{
      const out=await sendDueBroadcasts(env,ctx);
      console.log('SCHEDULED_BROADCASTS',JSON.stringify(out));
      await recordCronRun(env,{kind:'scheduled',due:out.length,result:out});
    }
    catch(error){
      console.error('SCHEDULED_RUN_FAILED',error?.message||error);
      await recordCronRun(env,{kind:'scheduled-error',due:0,result:{error:error?.message||String(error)}});
    }
  },
  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (error) {
      const url = new URL(request.url);
      const requestId = crypto.randomUUID();
      console.error("Worker Error:", {
        requestId,
        method: request.method,
        path: url.pathname,
        message: error?.message || String(error),
        stack: error?.stack || null
      });

      return reply(
        request,
        env,
        {
          success: false,
          error: env.DEBUG_ERRORS === "1" ? (error?.message || String(error)) : "Internal server error.",
          request_id: requestId
        },
        500
      );
    }
  },
};
