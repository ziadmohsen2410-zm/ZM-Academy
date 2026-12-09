// The admin screen "إدارة معرض المدرسين في الصفحة الرئيسية" lists, adds, edits, hides and
// uploads a photo for the teachers shown on the public site. The screen calls
// /api/admin/platform/teacher-directory*, and before this the Worker only had /teachers
// (list + add) and DELETE /teachers/:id, so the screen could not load, edit or upload anything.
// These tests hold the routes, their permissions and the hide-not-delete behaviour.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (name) => fs.readFileSync(path.join(process.cwd(), name), 'utf8');
const worker = read('worker.js');
const admin = read('admin.html');

function galleryBlock() {
  const start = worker.indexOf("path.startsWith('/api/admin/platform/teacher-directory')");
  assert.notEqual(start, -1, 'the gallery route block exists in the Worker');
  const end = worker.indexOf("return reply(request,env,{success:false,error:'Not found'},404);", start);
  assert.notEqual(end, -1, 'the gallery block ends with the platform 404');
  return worker.slice(start, end);
}

test('the worker answers every gallery path the admin screen calls', () => {
  for (const called of [
    '/api/admin/platform/teacher-directory',
    '/api/admin/platform/teacher-directory/photo',
  ]) assert.ok(admin.includes(called), 'the admin screen calls ' + called);
  assert.ok(admin.includes("'/api/admin/platform/teacher-directory/'+teacherGalleryEditId"), 'the screen calls the single entry path');
  assert.ok(admin.includes("api('/api/admin/platform/teacher-directory')"), 'the screen loads the list from the gallery path');
  assert.ok(admin.includes("'/api/admin/platform/teacher-directory/'+Number(t.id),{method:'DELETE'}"), 'the screen hides through the gallery path');
});

test('the gallery routes cover list, add, edit, hide and photo upload', () => {
  const body = galleryBlock();
  assert.ok(body.includes("if (path === '/api/admin/platform/teacher-directory')"), 'the collection route exists');
  assert.ok(body.includes("if (method === 'GET')") && body.includes('teachers:rows.results||[]'), 'list returns teachers');
  assert.ok(body.includes("if (method === 'POST')"), 'add exists');
  assert.ok(body.includes("method === 'PATCH' || method === 'PUT'"), 'edit exists');
  assert.ok(body.includes("if (method === 'DELETE')"), 'hide exists');
  assert.ok(body.includes("path === '/api/admin/platform/teacher-directory/photo' && method === 'POST'"), 'photo upload exists');
  assert.ok(body.includes('uploadToGitHub(env, bytes'), 'the photo uses the existing storage path');
  assert.ok(body.includes('photo_url:photoUrl'), 'the upload returns the url the screen saves');
});

test('the gallery respects admin permissions and keeps rows when hiding', () => {
  const body = galleryBlock();
  assert.ok(body.includes("hasPerm(admin.role,'roles')") && body.includes("hasPerm(admin.role,'content')"), 'permission gate matches the panel');
  assert.ok(/UPDATE academy_teacher_profiles SET is_active=0 WHERE id=\?/.test(body), 'hide sets is_active=0 instead of deleting');
  assert.ok(!/DELETE FROM academy_teacher_profiles/.test(body), 'the gallery never deletes a profile row');
  assert.ok(body.includes('teacher.gallery.create') && body.includes('teacher.gallery.update') && body.includes('teacher.gallery.hide') && body.includes('teacher.gallery.photo'), 'every change is audited');
});

test('the gallery validates what it stores', () => {
  const body = galleryBlock();
  assert.ok(body.includes("if (!name) return reply(request,env,{success:false,error:'اكتب اسم المدرس.'},400)"), 'a name is required');
  assert.ok(body.includes('الروابط يجب أن تبدأ بـ https://'), 'links must be https');
  assert.ok(body.includes('5*1024*1024'), 'photo size is capped');
  assert.ok(body.includes("'image/jpeg' : png ? 'image/png' : webp ? 'image/webp'"), 'only real image bytes are accepted');
  assert.ok(body.includes('لا يوجد تغيير لحفظه.'), 'an empty edit is rejected');
  assert.ok(body.includes('المدرس غير موجود في المعرض.'), 'an unknown id is a 404, not a silent success');
});

test('the public teacher directory and the gallery read the same table', () => {
  const publicRoute = worker.slice(worker.indexOf('path === "/api/public/teachers"'), worker.indexOf('path === "/api/public/teachers"') + 700);
  assert.ok(publicRoute.includes('FROM academy_teacher_profiles'), 'the public list reads the gallery table');
  assert.ok(galleryBlock().includes('academy_teacher_profiles'), 'the gallery writes the same table');
});
