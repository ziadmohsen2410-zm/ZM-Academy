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

test("academy footer line prints at the foot of every page and image, clear of the stamps", () => {
  const start = html.indexOf("function createPersonalWatermark()");
  const body = html.slice(start, html.indexOf("function openMaterialItem(", start));
  assert.ok(html.includes("0111 533 6341"), "footer line must carry the academy number");
  assert.match(html, /\.wmFooter\{[^}]*left:50%[^}]*bottom:calc/s);
  assert.match(html, /\.wmFooter\{[^}]*border-radius:999px[^}]*background:var\(--wm-page-bg/s, "footer needs its own page-coloured backing");
  assert.match(html, /function refreshFooterBackings\(\)/);
  assert.match(body, /wmFooter/, "the footer is built with the page watermark");
  assert.match(body, /footerBand/, "the bottom strip stays clear of stamps");
  assert.ok(html.includes("imageBox.append(image,createPersonalWatermark())"));
});
