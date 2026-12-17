#!/usr/bin/env node
// Read-only final check: exam 28 and the account around it. Prints rows only; never writes.
import { readFileSync } from 'node:fs';
const API = 'https://api.cloudflare.com/client/v4';
function databaseId() { const m = readFileSync('wrangler.toml','utf8').match(/^database_id\s*=\s*"([^"]+)"/m); if(!m) throw new Error('no database_id'); return m[1]; }
async function query(accountId, token, dbId, sql, params = []) {
  const r = await fetch(`${API}/accounts/${accountId}/d1/database/${dbId}/query`, { method:'POST', headers:{'content-type':'application/json',authorization:`Bearer ${token}`}, body: JSON.stringify({sql, params}) });
  const body = await r.json().catch(()=>({}));
  if(!r.ok || body.success===false) throw new Error(`query failed: ${(body?.errors||[]).map(e=>e.message).join('; ')||r.status}`);
  return body.result?.[0]?.results || [];
}
async function main(){
  const accountId=String(process.env.CLOUDFLARE_ACCOUNT_ID||'').trim(), token=String(process.env.CLOUDFLARE_API_TOKEN||'').trim();
  const q=(sql,p)=>query(accountId,token,databaseId(),sql,p);
  const show=async(label,sql,p)=>{try{const rows=await q(sql,p);console.log(`\n### ${label} (${rows.length})`);for(const r of rows)console.log('  '+JSON.stringify(r));}catch(e){console.log(`\n### ${label} FAILED: ${e.message}`);}};
  await show('exam 28 row', 'SELECT id,title,status,subject_id,grade,created_by,owner_teacher_profile_id,duration_minutes,attempts_allowed,show_results,starts_at,ends_at,created_at,updated_at FROM exams WHERE id=28');
  await show('exam 28 question summary', "SELECT COUNT(*) AS total, SUM(CASE WHEN TRIM(COALESCE(question_text,''))='' THEN 1 ELSE 0 END) AS empty_text, SUM(CASE WHEN TRIM(COALESCE(correct_answer_json,''))='' THEN 1 ELSE 0 END) AS empty_answer, SUM(COALESCE(points,0)) AS points_total, MIN(order_index) AS first_order, MAX(order_index) AS last_order FROM exam_questions WHERE exam_id=28");
  await show('exam 28 question types', 'SELECT type, COUNT(*) AS n FROM exam_questions WHERE exam_id=28 GROUP BY type');
  await show('exam 28 questions (id,type,points,order,text head)', "SELECT id,type,points,order_index,substr(question_text,1,60) AS text_head FROM exam_questions WHERE exam_id=28 ORDER BY order_index,id");
  await show('attempts on exam 28', 'SELECT COUNT(*) AS attempts FROM exam_attempts WHERE exam_id=28');
  await show('account totals', "SELECT (SELECT COUNT(*) FROM students) AS students, (SELECT COUNT(*) FROM parents) AS parents, (SELECT COUNT(*) FROM subjects) AS subjects, (SELECT COUNT(*) FROM admin_users) AS admin_users, (SELECT COUNT(*) FROM academy_teacher_profiles) AS teacher_profiles");
  await show('content tables', "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('materials','lessons','video_lessons','notifications','payments','orders') ORDER BY name");
  await show('materials/lessons counts', "SELECT (SELECT COUNT(*) FROM materials) AS materials, (SELECT COUNT(*) FROM video_lessons) AS video_lessons");
}
main().catch((e)=>{console.error('FAILED:',e.message);process.exit(1);});
