import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const android = path.join(root, 'android');
const manifestPath = path.join(android, 'app', 'src', 'main', 'AndroidManifest.xml');
const sourceIcon = path.join(root, 'assets', 'icon-512.png');
const targetDir = path.join(android, 'app', 'src', 'main', 'res', 'drawable-nodpi');
const targetIcon = path.join(targetDir, 'zm_academy_icon.png');

await mkdir(targetDir, { recursive: true });
await cp(sourceIcon, targetIcon);

let manifest = await readFile(manifestPath, 'utf8');
manifest = manifest
  .replace(/android:icon="@mipmap\/ic_launcher"/, 'android:icon="@drawable/zm_academy_icon"')
  .replace(/android:roundIcon="@mipmap\/ic_launcher_round"/, 'android:roundIcon="@drawable/zm_academy_icon"');

if (!manifest.includes('android:icon="@drawable/zm_academy_icon"')) {
  throw new Error('Could not assign the ZM Academy launcher icon in AndroidManifest.xml');
}
await writeFile(manifestPath, manifest);
console.log('Installed the ZM Academy 512px icon as the Android launcher icon.');
