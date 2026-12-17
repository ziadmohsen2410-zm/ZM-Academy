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
async function apiGet(accountId, token, path) {
  const r = await fetch(`${API}/accounts/${accountId}/${path}`, { headers: { authorization: `Bearer ${token}` } });
  const body = await r.json().catch(() => ({}));
  return body.result || [];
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
async function main() {
  const accountId = String(process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
  const token = String(process.env.CLOUDFLARE_API_TOKEN || '').trim();
  if (!accountId || !token) throw new Error('missing credentials');
  const dbId = databaseId();
  console.log(`now_utc=${new Date().toISOString()} db=${dbId}`);
  const dbs = await apiGet(accountId, token, 'd1/database');
  console.log('### d1 databases: ' + dbs.map((d) => `${d.name}=${d.uuid}`).join(', '));
  const q = (sql, params) => query(accountId, token, dbId, sql, params);
  const show = async (label, sql, params) => {
    try { const rows = await q(sql, params); console.log(`\n### ${label} (${rows.length})`); for (const row of rows) console.log('  ' + JSON.stringify(row)); }
    catch (e) { console.log(`\n### ${label} FAILED: ${e.message}`); }
  };
  await show('tables with exam in name', "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%exam%' ORDER BY name");
  await show('all exams', 'SELECT id,title,status,subject_id,grade,created_by,owner_teacher_profile_id,created_at,updated_at FROM exams ORDER BY id');
  await show('exams per created_by', 'SELECT created_by,status,COUNT(*) AS n,MIN(id) AS min_id,MAX(id) AS max_id FROM exams GROUP BY created_by,status');
  await show('admin_users', 'SELECT id,username,role,display_name FROM admin_users ORDER BY id');
  await show('teacher profiles', 'SELECT * FROM academy_teacher_profiles ORDER BY id');
  await show('attempts total', 'SELECT COUNT(*) AS attempts, COUNT(DISTINCT exam_id) AS exams FROM exam_attempts');
  await show('attempts per exam', 'SELECT exam_id,COUNT(*) AS attempts FROM exam_attempts GROUP BY exam_id ORDER BY exam_id');
  await show('questions per exam', 'SELECT exam_id,COUNT(*) AS questions FROM exam_questions GROUP BY exam_id ORDER BY exam_id');
  await show('exam audit last 3 days', "SELECT id,created_at,actor_type,actor_label,action,entity_type,entity_id,substr(COALESCE(details_json,''),1,300) AS details FROM audit_logs WHERE created_at >= datetime('now','-3 days') AND (entity_type='exam' OR action LIKE '%exam%') ORDER BY id DESC LIMIT 100");
  await show('all audit last 4 hours', "SELECT id,created_at,actor_type,actor_label,action,entity_type,entity_id FROM audit_logs WHERE created_at >= datetime('now','-4 hours') ORDER BY id DESC LIMIT 80");
}
main().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
