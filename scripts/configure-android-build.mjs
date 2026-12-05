import { access, appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const gradleFile = path.join(root, 'android', 'app', 'build.gradle');
const keystore = path.join(process.env.HOME || '', '.android', 'debug.keystore');
await access(gradleFile);
await access(keystore);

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
