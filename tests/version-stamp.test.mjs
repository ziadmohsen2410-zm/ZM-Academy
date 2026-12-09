import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parseBuildId, stampGradle } from "../scripts/version-stamp.mjs";

const read = (name) => fs.readFileSync(path.join(import.meta.dirname, "..", name), "utf8");
const at = (h, m, s = 0) => new Date(Date.UTC(2026, 11, 9, h, m, s));

test("the APK carries the release build id and a code that counts from 2026", () => {
  const { versionName, versionCode } = parseBuildId("2026-12-09.0703", at(7, 3));
  assert.equal(versionName, "2026-12-09.0703");
  const expected = Math.floor((Date.UTC(2026, 11, 9, 7, 3) - Date.UTC(2026, 0, 1)) / 1000);
  assert.equal(versionCode, expected);
});

test("every later build gets a larger versionCode, so Android accepts the install", () => {
  const first = parseBuildId("2026-12-09.0703", at(7, 3)).versionCode;
  const nextDay = parseBuildId("2026-12-10.0000", new Date(Date.UTC(2026, 11, 10, 0, 0))).versionCode;
  assert.ok(nextDay > first, "the next day must be higher");
});

test("a retried build inside the same minute still grows, so it can replace the first one", () => {
  const first = parseBuildId("2026-12-09.0703", at(7, 3, 10)).versionCode;
  const retry = parseBuildId("2026-12-09.0703", at(7, 3, 50)).versionCode;
  assert.ok(retry > first);
});

test("a malformed build id fails the build instead of shipping a wrong version", () => {
  assert.throws(() => parseBuildId("2026-12-09"), /YYYY-MM-DD\.HHMM/);
  assert.throws(() => parseBuildId(""), /YYYY-MM-DD\.HHMM/);
});

test("stamping rewrites both Gradle lines and leaves the rest alone", () => {
  const gradle = 'android {\n  defaultConfig {\n    versionCode 1\n    versionName "1.0"\n  }\n}\n';
  const stamped = stampGradle(gradle, "2026-12-09.0703", at(7, 3));
  assert.match(stamped, /versionCode \d{6,}/);
  assert.match(stamped, /versionName "2026-12-09\.0703"/);
  assert.doesNotMatch(stamped, /versionCode 1\b/);
  assert.match(stamped, /defaultConfig \{/);
  assert.throws(() => stampGradle("android { }", "2026-12-09.0703"), /no versionCode/);
});

test("the build stamps it and the app can show it", () => {
  const build = read("scripts/configure-android-build.mjs");
  assert.match(build, /stampGradle\(original, versionJson\.build\)/);
  assert.match(build, /Stamped the APK/);
  assert.match(read("package.json"), /"@capacitor\/app"/);
  for (const page of ["admin.html", "student.html", "parent.html"]) {
    assert.match(read(page), /نسخة التطبيق/, `${page} must show the installed build`);
  }
});
