#!/usr/bin/env node
// Wires Firebase Cloud Messaging into a freshly generated Capacitor Android project.
//
// The google-services.json files are kept in mobile/firebase and copied into
// android/app at build time, because the generated android/ project is not in the
// repo. A repository secret (raw JSON or a base64 line) overrides the file.
//
// Run with no secret and this exits 0 with a notice: the APK still builds, it just
// carries no push, which is what happens today until the Firebase files are in place.
//
// usage: node scripts/configure-android-push.mjs student|admin
import fs from 'node:fs';
import path from 'node:path';
import { decodeSecretJson } from './secret-json.mjs';

const which = (process.argv[2] || 'student').toLowerCase();
const secretName = which === 'admin' ? 'GOOGLE_SERVICES_JSON_ADMIN' : 'GOOGLE_SERVICES_JSON';
const root = process.cwd();
const androidDir = path.join(root, 'android');
const appGradle = path.join(androidDir, 'app', 'build.gradle');
const rootGradle = path.join(androidDir, 'build.gradle');
const target = path.join(androidDir, 'app', 'google-services.json');

function fail(message) {
  console.error('::error::' + message);
  process.exit(1);
}

if (!fs.existsSync(appGradle) || !fs.existsSync(rootGradle)) {
  fail('android/ is missing. Run "npx cap add android" before this script.');
}

// The files live in the repo (mobile/firebase), because everything inside them is
// already public in the shipped APK. A repository secret still wins if one is set,
// so a rotation does not need a commit.
const repoFile = path.join(root, 'mobile', 'firebase', which === 'admin' ? 'admin.json' : 'student.json');
const raw = String(process.env[secretName] || '').trim() || (fs.existsSync(repoFile) ? fs.readFileSync(repoFile, 'utf8') : '');
if (!raw.trim()) {
  console.log(`Firebase push not configured: ${secretName} is empty and ${path.relative(root, repoFile)} is missing, so this APK ships without push.`);
  process.exit(0);
}

// The secret can be the raw file the Firebase console downloaded or a base64 line;
// a phone paste is easier to get right without encoding anything by hand.
let parsed;
try {
  parsed = decodeSecretJson(raw, secretName);
} catch (error) {
  fail(error.message);
}
// The console can hand back one file holding both apps, so look for this build's
// package anywhere in it instead of trusting the order of the clients.
const expected = which === 'admin' ? 'com.zmacademy.admin' : 'com.zmacademy.app';
const clients = Array.isArray(parsed?.client) ? parsed.client : [];
const packages = clients
  .map((client) => client?.client_info?.android_client_info?.package_name)
  .filter(Boolean);
if (!packages.length) fail(`${secretName} has no Android client in it; download the file again from Firebase.`);
if (!packages.includes(expected)) {
  fail(`${secretName} covers ${packages.join(', ')}, but this build is ${expected}.`);
}
const packageName = expected;
fs.writeFileSync(target, JSON.stringify(parsed, null, 2));
console.log(`google-services.json written for ${packageName || expected}.`);

// Root gradle: make the google-services plugin resolvable.
let rootText = fs.readFileSync(rootGradle, 'utf8');
if (!rootText.includes('com.google.gms:google-services')) {
  const anchor = /classpath ['"]com\.android\.tools\.build:gradle:[^'"]+['"]/;
  const match = rootText.match(anchor);
  if (!match) fail('Could not find the Android Gradle plugin classpath in android/build.gradle.');
  rootText = rootText.replace(match[0], `${match[0]}\n        classpath 'com.google.gms:google-services:4.4.2'`);
  fs.writeFileSync(rootGradle, rootText);
  console.log('Added the google-services classpath to android/build.gradle.');
}

// App gradle: apply the plugin after the Android application plugin.
let appText = fs.readFileSync(appGradle, 'utf8');
if (!appText.includes('com.google.gms.google-services')) {
  appText = `${appText.trimEnd()}\n\napply plugin: 'com.google.gms.google-services'\n`;
  fs.writeFileSync(appGradle, appText);
  console.log('Applied the google-services plugin in android/app/build.gradle.');
}
