import { readFile, writeFile } from 'node:fs/promises';

const serviceConfig = JSON.parse(await readFile('android/app/google-services.json', 'utf8'));
const packageNames = (serviceConfig.client || []).map(client => client.client_info?.android_client_info?.package_name).filter(Boolean);
if (!packageNames.includes('com.zmacademy.app')) {
  throw new Error('google-services.json does not contain the student package com.zmacademy.app');
}

const rootPath = 'android/build.gradle';
const appPath = 'android/app/build.gradle';
let root = await readFile(rootPath, 'utf8');
let app = await readFile(appPath, 'utf8');

if (!root.includes('com.google.gms:google-services')) {
  const dependencyBlock = /dependencies\s*\{/;
  if (!dependencyBlock.test(root)) throw new Error('Could not locate root Gradle dependencies block');
  root = root.replace(dependencyBlock, match => match + "\n        classpath 'com.google.gms:google-services:4.4.2'");
}
if (!app.includes('com.google.gms.google-services')) {
  app += "\n\napply plugin: 'com.google.gms.google-services'\n";
}
await writeFile(rootPath, root);
await writeFile(appPath, app);
console.log('Firebase Google Services Gradle plugin configured for com.zmacademy.app');
