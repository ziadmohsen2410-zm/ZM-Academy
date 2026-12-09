// The APK has to carry the release build id, otherwise the phone cannot say which
// build it is running and Android refuses an install whose versionCode did not grow.
// Kept separate from the Gradle wiring so the arithmetic can be tested.
const EPOCH = Date.UTC(2026, 0, 1);

export function parseBuildId(buildId, now = new Date()) {
  const text = String(buildId || '').trim();
  const stamp = text.match(/^(\d{4})-(\d{2})-(\d{2})\.(\d{2})(\d{2})$/);
  if (!stamp) throw new Error(`build id is not in the YYYY-MM-DD.HHMM shape: ${text}`);
  const [, year, month, day, hour, minute] = stamp.map(Number);
  const builtAt = Date.UTC(year, month - 1, day, hour, minute);
  // versionCode counts seconds since 2026-01-01 UTC on the build clock, not on the
  // build id: a retried job inside the same minute still gets a larger code, so the
  // phone accepts the new APK instead of refusing it as the same version.
  const clock = Number(now instanceof Date ? now.getTime() : now) || 0;
  const versionCode = Math.floor((Math.max(builtAt, clock) - EPOCH) / 1000);
  if (!(versionCode > 0)) throw new Error(`versionCode came out at ${versionCode}; check the build id.`);
  if (versionCode > 2100000000) throw new Error(`versionCode ${versionCode} would overflow what Android accepts.`);
  return { versionName: text, versionCode, builtAt };
}

export function stampGradle(gradleText, buildId, now = new Date()) {
  const { versionName, versionCode } = parseBuildId(buildId, now);
  const text = String(gradleText || '');
  if (!/versionCode\s+\d+/.test(text) || !/versionName\s+"[^"]*"/.test(text)) {
    throw new Error('android/app/build.gradle has no versionCode/versionName to stamp.');
  }
  return text
    .replace(/versionCode\s+\d+/, `versionCode ${versionCode}`)
    .replace(/versionName\s+"[^"]*"/, `versionName "${versionName}"`);
}
