#!/usr/bin/env node
// Wires Firebase Cloud Messaging into a freshly generated Capacitor Android project.
//
// The google-services.json file is never committed. It arrives as a base64 secret
// (GOOGLE_SERVICES_JSON_BASE64 for the student app, GOOGLE_SERVICES_JSON_ADMIN_BASE64
// for the admin app) and is written straight into android/app at build time.
//
// Run with no secret and this exits 0 with a notice: the APK still builds, it just
// carries no push, which is what happens today until the Firebase files are in place.
//
// usage: node scripts/configure-android-push.mjs student|admin
import fs from 'node:fs';
import path from 'node:path';

const which = (process.argv[2] || 'student').toLowerCase();
const secretName = which === 'admin' ? 'GOOGLE_SERVICES_JSON_ADMIN_BASE64' : 'GOOGLE_SERVICES_JSON_BASE64';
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

const raw = process.env[secretName];
if (!raw || !raw.trim()) {
  console.log(`Firebase push not configured: ${secretName} is empty, so this APK ships without push.`);
  process.exit(0);
}

// Base64 is what GitHub secrets carry; a plain JSON blob is accepted too so the
// script can be run by hand without encoding anything.
let json = raw.trim();
if (!json.startsWith('{')) json = Buffer.from(json, 'base64').toString('utf8');
let parsed;
try {
  parsed = JSON.parse(json);
} catch (error) {
  fail(`${secretName} is not valid google-services JSON: ${error.message}`);
}
const packageName = parsed?.client?.[0]?.client_info?.android_client_info?.package_name;
const expected = which === 'admin' ? 'com.zmacademy.admin' : 'com.zmacademy.app';
if (packageName && packageName !== expected) {
  fail(`${secretName} belongs to ${packageName}, but this build is ${expected}.`);
}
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
