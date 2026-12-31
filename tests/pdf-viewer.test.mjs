import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../student.html", import.meta.url), "utf8");

test("viewer toolbar sits outside the scrolling box so zoom and pan cannot move it", () => {
  const viewer = html.indexOf('<div id="pdfViewer"');
  const top = html.indexOf('<div class="viewerTop">', viewer);
  const scroller = html.indexOf('<div id="viewerScroller">', viewer);
  assert.ok(viewer > 0 && top > viewer && scroller > top, "toolbar must come before, not inside, #viewerScroller");
  assert.match(html, /#pdfViewer\{[^}]*overflow:hidden/);
  assert.match(html, /#viewerScroller\{[^}]*overflow:auto/);
});

test("pages are redrawn at device pixel ratio times zoom, with a memory cap", () => {
  assert.match(html, /function pdfTargetRatio\(/);
  assert.match(html, /dpr\*pdfZoom/);
  assert.match(html, /pdfMaxBitmapPixels/);
  assert.doesNotMatch(html, /Math\.min\(window\.devicePixelRatio\|\|1,1\.5\)/);
  assert.doesNotMatch(html, /\.viewerPages\{[^}]*will-change:transform/);
});

test("personal watermark is always three single-line rows built from the student's own name and phone", () => {
  const start = html.indexOf("function createPersonalWatermark()");
  const body = html.slice(start, html.indexOf("function openMaterialItem(", start));
  assert.match(body, /currentStudent\?\.name/);
  assert.match(body, /currentStudent\?\.phone/);
  assert.match(body, /rotate|wmStamp/);
  assert.match(html, /\.wmStamp\{[^}]*white-space:nowrap[^}]*rotate\(-30deg\)/s);
  assert.match(html, /\.wmBrand\{[^}]*height:1\.25em/);
});

test("academy footer line sits in a reserved strip under every page and image", () => {
  const start = html.indexOf("function createPersonalWatermark()");
  const body = html.slice(start, html.indexOf("function openMaterialItem(", start));
  assert.ok(html.includes("0111 533 6341"), "footer line must carry the academy number");
  assert.match(html, /\.wmFooter\{[^}]*left:0;right:0;bottom:0;height:var\(--wm-strip/s, "footer sits in the reserved strip, not on the page");
  assert.doesNotMatch(html, /\.wmFooter\{[^}]*border-radius/s, "the footer must not be an overlay pill");
  assert.match(body, /pageBox\.style\.paddingBottom/, "the page card reserves the strip under the page");
  assert.match(body, /wmFooter/, "the footer is built with the page watermark");
  assert.match(body, /footerBand/, "the strip stays clear of stamps");
  assert.ok(html.includes("imageBox.append(image,createPersonalWatermark())"));
});

test("print button files a request with the academy; the student never downloads or sends the file", () => {
  const admin = readFileSync(new URL("../admin.html", import.meta.url), "utf8");
  const worker = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
  assert.match(html, /id="printPdfBtn"/);
  assert.ok(html.includes('الطباعة لسه مش مفعّلة'), 'print button visible with not-activated label before activation');
  assert.ok(html.includes('btn.hidden=!activePrintMaterial'), 'print button shown for documents even before activation');
  assert.ok(html.indexOf('id="printPdfBtn"') < html.indexOf('id="completePdfBtn"'), "print sits in the top toolbar row");
  assert.match(html, /printEnabled/);
  assert.match(admin, /طباعة الملفات/);
  assert.match(admin, /id="printWhatsapp"/);
  assert.match(admin, /id="printLibraryName"/);
  assert.match(admin, /id="savePrintSettingsBtn"/);
  // Student side: a request only, optionally naming his own library.
  assert.match(html, /id="printSheet"/);
  assert.match(html, /id="printRequestBtn"/);
  assert.match(html, /id="printStudentLibraryName"/);
  assert.match(html, /id="printStudentLibraryWhatsapp"/);
  assert.match(html, /\/api\/student\/print-requests/);
  assert.ok(html.includes('الملف مش هينزل على تليفونك'), 'student is told the file never downloads to his phone');
  assert.ok(!html.includes('نزّل الملف'), 'no download option for the student');
  assert.ok(!html.includes('downloadPrintFile'), 'no student download code remains');
  assert.ok(!html.includes('رابط المذكرة في الأكاديمية'), "no academy link is sent to the library");
  // Worker: request stored with student/material snapshot, admins notified,
  // same material-access checks as viewing.
  assert.match(worker, /CREATE TABLE IF NOT EXISTS print_requests/);
  assert.match(worker, /path === "\/api\/student\/print-requests"/);
  assert.match(worker, /title:'طلب طباعة جديد'/);
  assert.match(worker, /'طلب طباعة جديد'/);
  // Admin side: complete mints a one-time server link and opens WhatsApp to
  // the library with the ZM Academy message; no download on admin/student.
  assert.match(admin, /طلبات الطباعة/);
  assert.match(admin, /إتمام الطباعة/);
  assert.match(admin, /\/api\/admin\/platform\/print-requests/);
  assert.match(admin, /\/api\/admin\/materials\/'\+encodeURIComponent\(req\.material_id\)\+'\/download/);
  assert.match(admin, /navigator\.share\(\{files:\[file\]\}\)/, 'backup share is file-only');
  assert.ok(!admin.includes('shareData'), 'no combined text+file share remains');
  assert.match(admin, /نزّل الملف عندي \(احتياطي\)/);
  assert.match(admin, /افتح محادثة المكتبة بالرسالة والرابط/);
  assert.match(admin, /\/send-link/);
  assert.match(worker, /CREATE TABLE IF NOT EXISTS print_file_links/);
  assert.match(worker, /\/api\/print-file\//);
  assert.match(admin, /preparedPrintFiles/, 'the file is prepared first, then sent from a fresh tap');
  // Printing is its own menu section, outside settings, with no duplicate inside.
  assert.match(admin, /id="sec-printing"/);
  assert.match(admin, /\['printing','الطباعة','طلبات الطباعة وإعداد المكتبة'\]/);
  const settingsSection = admin.slice(admin.indexOf('id="sec-settings"'), admin.indexOf('id="sec-media"'));
  assert.ok(!settingsSection.includes('printSettingsCard'), 'print settings are not duplicated inside settings');
  assert.ok(!settingsSection.includes('printRequestsCard'), 'print requests are not duplicated inside settings');
  const printingSection = admin.slice(admin.indexOf('id="sec-printing"'), admin.indexOf('id="sec-settings"'));
  assert.ok(printingSection.includes('printSettingsCard') && printingSection.includes('printRequestsCard'), 'printing section holds the library setup and the requests');
  assert.match(admin, /new File\(\[blob\]/);
  const msgStart = admin.indexOf("function buildLibraryPrintMessage");
  const msg = admin.slice(msgStart, admin.indexOf("async function loadPrintRequests", msgStart));
  assert.match(msg, /'ZM Academy'/);
  assert.match(msg, /الطالب: /);
  assert.match(msg, /رقم تليفون الطالب: /);
  assert.match(msg, /المذكرة: /);
  assert.match(msg, /المكتبة: /);
  assert.match(msg, /رابط ملف الطباعة من السيرفر/);
  assert.match(msg, /يرجى عدم إرسال الملف لأحد، ومسح الملف بعد الطباعة\./);
});
