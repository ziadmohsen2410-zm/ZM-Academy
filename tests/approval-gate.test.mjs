import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const worker = read('worker.js');
const admin = read('admin.html');

test('a new student account waits for approval before it can sign in', () => {
  // التسجيل بيدخل الحساب على pending، ومش بيبقى approved من نفسه.
  assert.match(worker, /INSERT INTO students\s*\(name, phone, parent_phone, grade, school, governorate, approval_status\)\s*VALUES \(\?, \?, \?, \?, \?, \?, 'pending'\)/);
  // الدخول بيرفض الحساب اللي لسه مستني، برسالة واحدة واضحة.
  assert.match(worker, /if \(approval\?\.approval_status !== "approved"\) return reply\(request, env, \{success:false,code:"ACCOUNT_APPROVAL_REQUIRED"/);
  assert.match(worker, /حسابك بانتظار موافقة الإدارة/);
  // والجلسة نفسها بتتأكد من الاعتماد في كل طلب، مش وقت الدخول بس.
  assert.match(worker, /if \(!row \|\| row\.approval_status !== 'approved'\) return null;/);
});

test('a new parent account waits for approval too', () => {
  assert.match(worker, /INSERT INTO parents\(name,email,phone,username,password_hash,approval_status\) VALUES\(\?,\?,\?,\?,\?,'pending'\)/);
  assert.match(worker, /if \(parent\.approval_status !== "approved"\) return reply\(request, env, \{success:false,code:"ACCOUNT_APPROVAL_REQUIRED"/);
  assert.match(worker, /if \(Number\(row\.is_active\) === 0 \|\| row\.approval_status !== "approved" \|\| row\.archived_at\) return null;/);
});

test('the pending accounts list carries role, phone and grade for both kinds of account', () => {
  assert.match(worker, /path==='\/api\/admin\/platform\/pending-accounts'/);
  assert.match(worker, /role:'طالب'/);
  assert.match(worker, /role:'ولي أمر'/);
  assert.match(worker, /grade:r\.grade\|\|''/);
  assert.match(worker, /phone:r\.phone\|\|''/);
  // محمي بصلاحية، مش مفتوح لأي أدمن.
  assert.match(worker, /pending-accounts'\) \{\s*\n\s*if \(!hasPerm\(admin\.role,'students'\) && !hasPerm\(admin\.role,'parents'\)\)/);
});

test('the pending queue counts new accounts and links to their list', () => {
  assert.match(worker, /const newAccounts=await count\(`SELECT \(SELECT COUNT\(\*\) FROM students WHERE COALESCE\(approval_status,'approved'\)='pending'\)/);
  assert.match(worker, /\{key:'new-accounts',label:'حسابات جديدة بانتظار الموافقة',count:newAccounts,section:'pending-accounts'\}/);
});

test('approving or rejecting a new account is written to the audit log', () => {
  assert.match(worker, /action: decision==='approved' \? 'student\.account\.approved' : 'student\.account\.rejected'/);
  assert.match(worker, /action:decision==='approved'\?'parent\.account\.approved':'parent\.account\.rejected'/);
  // وقرار الطالب بقى محتاج صلاحية، زي باقي إجراءات الإدارة.
  assert.match(worker, /if \(method === "POST" && studentApprovalMatch\) \{\s*\n\s*const approvalActor = await env\.DB\.prepare\("SELECT display_name, username, role FROM admin_users WHERE id\=\?"\)\.bind\(session\.admin_id\)\.first\(\);\s*\n\s*if \(!hasPerm\(approvalActor\?\.role \|\| 'invalid', 'students'\)\)/);
});

test('the admin screen has the pending accounts list with approve and reject', () => {
  assert.match(admin, /<section id="sec-pending-accounts" class="section">/);
  assert.match(admin, /\['pending-accounts','الحسابات الجديدة'/);
  assert.match(admin, /async function loadPendingAccounts\(\)/);
  assert.match(admin, /window\.__reviewAccount=async\(type,id,decision\)/);
  assert.match(admin, /'\/api\/admin\/students\/'\+id\+'\/approval'/);
  assert.match(admin, /'\/api\/admin\/platform\/parent-applications\/'\+id\+'\/review'/);
  assert.match(admin, /if\(key==='pending-accounts'\) return loadPendingAccounts\(\);/);
  assert.match(admin, /'pending-accounts':'students'/);
});
