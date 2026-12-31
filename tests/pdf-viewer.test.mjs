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

test("print button sends the file itself to the admin-set library WhatsApp, never a link", () => {
  const admin = readFileSync(new URL("../admin.html", import.meta.url), "utf8");
  assert.match(html, /id="printPdfBtn"/);
  assert.ok(html.includes('الطباعة لسه مش مفعّلة'), 'print button visible with not-activated label before admin sets number');
  assert.ok(html.includes('btn.hidden=!activePrintMaterial'), 'print button shown for documents even before activation');
  assert.ok(html.indexOf('id="printPdfBtn"') < html.indexOf('id="completePdfBtn"'), "print sits in the top toolbar row");
  assert.match(html, /printEnabled/);
  assert.match(html, /printWhatsapp/);
  assert.match(html, /https:\/\/wa\.me\//);
  assert.match(html, /normalizeWhatsappNumber/);
  assert.match(admin, /طباعة الملفات/);
  assert.match(admin, /id="printWhatsapp"/);
  assert.match(admin, /id="printLibraryName"/);
  assert.match(admin, /id="savePrintSettingsBtn"/);
  const start = html.indexOf("function buildPrintMessage()");
  const body = html.slice(start, html.indexOf("loadPrintConfig();", start));
  assert.match(body, /lines\.push\('ZM Academy'\)/);
  assert.ok(body.indexOf("'ZM Academy'") < body.indexOf("printConfig?.message"), "message starts with ZM Academy");
  assert.match(body, /currentStudent\?\.name/);
  assert.match(body, /currentStudent\?\.phone/);
  assert.match(body, /رقم تليفون الطالب: /);
  assert.match(body, /المذكرة: /);
  assert.match(body, /المكتبة: /);
  assert.match(body, /الملف نفسه مرفق مع الرسالة دي للطباعة\./);
  assert.ok(!html.includes("رابط المذكرة في الأكاديمية"), "no academy link is sent to the library");
  // The file itself travels: device share sheet with the file attached, or
  // a download plus the library chat on its exact number for attaching.
  assert.match(body, /navigator\.canShare/);
  assert.match(body, /navigator\.share\(shareData\)/);
  assert.match(body, /files:\[file\]/);
  assert.match(body, /downloadPrintFile\(file\)/);
  assert.match(body, /window\.open\(buildPrintWhatsappUrl\(\)/);
  // The bytes come from the on-device copy or the student's own session,
  // the same permission check as viewing - never a public URL.
  assert.match(body, /caches\.open\("zm-material-v1"\)/);
  assert.match(body, /\/api\/student\/materials\/"\+encodeURIComponent\(material\.id\)\+"\/view"/);
  assert.match(body, /"Authorization":"Bearer "\+token/);
  assert.match(html, /id="printSheet"/);
  assert.match(html, /id="printShareBtn"/);
  assert.match(html, /id="printChatBtn"/);
  assert.ok(admin.includes("ملف المذكرة نفسه"), "admin explains the file itself is sent");
});
