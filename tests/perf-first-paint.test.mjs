import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = f => fs.readFileSync(new URL("../" + f, import.meta.url), "utf8");

test("fonts never block first paint (no CSS @import chain)", () => {
  for (const f of ["assets/zm-design-2026.css", "portal-theme.css", "teacher-theme.css", "social-pages.css"])
    assert.doesNotMatch(read(f), /@import[^;]*fonts\.googleapis/, f);
  const js = read("assets/zm-design-2026.js");
  assert.match(js, /zmAfterPaint\(\(\) => \{ window\.__zmFontsReady/);
  assert.match(js, /display=swap/);
});

test("student portal does not load the PDF library up front", () => {
  const student = read("student.html");
  assert.doesNotMatch(student, /<script src="\.\/assets\/pdfjs\/pdf\.min\.js"><\/script>/);
  assert.match(student, /function ensurePdfJs\(\)/);
  assert.match(student, /await ensurePdfJs\(\);/);
});

test("background paints after content, observers are throttled", () => {
  const js = read("assets/zm-design-2026.js") + read("assets/zm-curriculum-bg.js");
  assert.match(js, /zmAfterPaint\(zmLoadCurriculum\)/);
  assert.ok(read("assets/zm-design-2026.js").length < 40000, "design layer stays light, curriculum table is split out");
  assert.match(js, /sigTimer = setTimeout/);
  assert.match(js, /adTimer = setTimeout/);
});

test("header logo and hero/background images stay light on the phone", () => {
  const size = f => fs.statSync(new URL("../" + f, import.meta.url)).size;
  assert.ok(size("assets/brand-logo-192.svg") < 20000, "192 logo");
  assert.ok(size("assets/brand-logo-192.svg") < 20000, "header logo");
  assert.ok(size("assets/hero-mark-dark.svg") < 70000, "hero dark");
  assert.ok(size("assets/hero-mark-light.svg") < 70000, "hero light");
  for (const f of fs.readdirSync(new URL("../assets/curr/", import.meta.url)))
    assert.ok(size("assets/curr/" + f) < 75000, f);
  assert.match(read("index.html"), /<img src="\.\/assets\/brand-logo-192\.svg"/);
});
