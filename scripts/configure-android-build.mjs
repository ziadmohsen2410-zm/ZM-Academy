import { access, appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseBuildId, stampGradle } from './version-stamp.mjs';

const root = process.cwd();
const gradleFile = path.join(root, 'android', 'app', 'build.gradle');
const keystore = path.join(process.env.HOME || '', '.android', 'debug.keystore');
await access(gradleFile);
await access(keystore);

// Stamp the version first: a bad build id should fail before anything else is written.
const versionJson = JSON.parse(await readFile(path.join(root, 'version.json'), 'utf8'));
const { versionName, versionCode } = parseBuildId(versionJson.build);
const original = await readFile(gradleFile, 'utf8');
await writeFile(gradleFile, stampGradle(original, versionJson.build));
console.log(`Stamped the APK: versionName ${versionName}, versionCode ${versionCode}.`);

const source = await readFile(gradleFile, 'utf8');
const marker = '// ZM_ACADEMY_STABLE_DEBUG_SIGNING';
if (!source.includes(marker)) {
  const block = `

// ZM_ACADEMY_STABLE_DEBUG_SIGNING
android {
    signingConfigs {
        debug {
            storeFile file(System.getenv("HOME") + "/.android/debug.keystore")
            storePassword "android"
            keyAlias "androiddebugkey"
            keyPassword "android"
        }
    }
}
`;
  await appendFile(gradleFile, block);
}
console.log('Gradle debug signing explicitly points to the verified ZM Academy keystore.');
