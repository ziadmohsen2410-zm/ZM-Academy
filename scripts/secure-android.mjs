import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const androidRoot = path.join(process.cwd(), 'android', 'app', 'src', 'main');
const javaRoot = path.join(androidRoot, 'java');

async function findMainActivity(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = await findMainActivity(full);
      if (found) return found;
    } else if (entry.name === 'MainActivity.java') {
      return full;
    }
  }
  return null;
}

const manifestPath = path.join(androidRoot, 'AndroidManifest.xml');
let manifest = await readFile(manifestPath, 'utf8');
if (!manifest.includes('android.permission.POST_NOTIFICATIONS')) {
  manifest = manifest.replace(/<application\\b/, '    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />\\n\\n    <application');
  if (!manifest.includes('android.permission.POST_NOTIFICATIONS')) {
    throw new Error('Could not add Android notification permission to manifest.');
  }
  await writeFile(manifestPath, manifest);
}

const file = await findMainActivity(javaRoot);
if (!file) throw new Error('Capacitor MainActivity.java was not found.');
let source = await readFile(file, 'utf8');
const classOpen = /(public class MainActivity extends BridgeActivity\\s*\\{)/;
if (!classOpen.test(source)) throw new Error('Could not locate Capacitor MainActivity class.');
if (!source.includes('POST_NOTIFICATIONS')) {
  const onCreate = /@Override\\s+public void onCreate\\(android\\.os\\.Bundle savedInstanceState\\)\\s*\\{([\\s\\S]*?)\\n\\s*\\}/;
  const permissionRequest = `
        if (android.os.Build.VERSION.SDK_INT >= 33
                && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1001);
        }`;
  if (onCreate.test(source)) {
    source = source.replace(onCreate, (match) => match.replace(/super\\.onCreate\\(savedInstanceState\\);/, 'super.onCreate(savedInstanceState);' + permissionRequest));
  } else {
    source = source.replace(classOpen, '$1\\n    @Override\\n    public void onCreate(android.os.Bundle savedInstanceState) {\\n        getWindow().setFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE, android.view.WindowManager.LayoutParams.FLAG_SECURE);\\n        super.onCreate(savedInstanceState);' + permissionRequest + '\\n    }');
  }
  if (!source.includes('POST_NOTIFICATIONS')) throw new Error('Could not add Android notification permission request.');
  if (!source.includes('FLAG_SECURE')) {
    source = source.replace(/super\\.onCreate\\(savedInstanceState\\);/, 'getWindow().setFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE, android.view.WindowManager.LayoutParams.FLAG_SECURE);\\n        super.onCreate(savedInstanceState);');
  }
  await writeFile(file, source);
}
console.log('Android secure window and runtime notification permission are configured.');
