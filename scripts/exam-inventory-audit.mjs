#!/usr/bin/env node
// Read-only: what exam rows exist in production right now, per account, plus the audit trail
// of exam deletes. Prints rows only; it never writes.
import { readFileSync } from 'node:fs';
const API = 'https://api.cloudflare.com/client/v4';
function databaseId() {
  const toml = readFileSync('wrangler.toml', 'utf8');
  const m = toml.match(/^database_id\s*=\s*"([^"]+)"/m);
  if (!m) throw new Error('no database_id');
  return m[1];
}
async function query(accountId, token, dbId, sql, params = []) {
  const r = await fetch(`${API}/accounts/${accountId}/d1/database/${dbId}/query`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ sql, params }),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || body.success === false) {
    const reason = body?.errors?.map((e) => e.message).join('; ') || r.status;
    throw new Error(`query failed: ${reason}`);
  }
  return body.result?.[0]?.results || [];
}
const show = (label, rows) => {
  console.log(`\n### ${label} (${rows.length} rows)`);
  for (const row of rows) console.log('  ' + JSON.stringify(row));
};
async function main() {
  const accountId = String(process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
  const token = String(process.env.CLOUDFLARE_API_TOKEN || '').trim();
  if (!accountId || !token) throw new Error('missing credentials');
  const dbId = databaseId();
  const q = (sql, params) => query(accountId, token, dbId, sql, params);
  console.log(`now_utc=${new Date().toISOString()}`);
  show('exams columns', await q("SELECT name,type FROM pragma_table_info('exams')"));
  show('all exams', await q('SELECT id,title,status,subject_id,grade,created_by,owner_teacher_profile_id,created_at,updated_at FROM exams ORDER BY id'));
  show('exams per created_by', await q('SELECT created_by, status, COUNT(*) AS n FROM exams GROUP BY created_by, status ORDER BY created_by'));
  show('admin_users', await q("SELECT id,username,role,display_name,COALESCE(is_active,1) AS active FROM admin_users ORDER BY id"));
  show('teacher profiles', await q('SELECT id,teacher_admin_id,display_name,COALESCE(is_hidden,0) AS hidden FROM academy_teacher_profiles ORDER BY id'));
  show('attempts per exam', await q('SELECT exam_id, COUNT(*) AS attempts FROM exam_attempts GROUP BY exam_id ORDER BY exam_id'));
  show('questions per exam', await q('SELECT exam_id, COUNT(*) AS questions FROM exam_questions GROUP BY exam_id ORDER BY exam_id'));
  show('exam delete audit rows (last 2 days)', await q("SELECT id,created_at,actor_type,actor_label,action,entity_type,entity_id,details_json FROM audit_logs WHERE created_at >= datetime('now','-2 days') AND (action LIKE '%exam%delete%' OR action LIKE '%delete%exam%') ORDER BY id DESC LIMIT 50"));
  show('all audit rows last 6h touching exams', await q("SELECT id,created_at,actor_type,actor_label,action,entity_type,entity_id,substr(COALESCE(details_json,''),1,200) AS details FROM audit_logs WHERE created_at >= datetime('now','-6 hours') AND (entity_type='exam' OR action LIKE '%exam%') ORDER BY id DESC LIMIT 60"));
}
main().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
