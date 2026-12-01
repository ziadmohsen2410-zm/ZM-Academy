import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const base = path.join(process.cwd(), 'android', 'app', 'src', 'main', 'java');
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

const file = await findMainActivity(base);
if (!file) throw new Error('Capacitor MainActivity.java was not found.');
let source = await readFile(file, 'utf8');
if (!source.includes('FLAG_SECURE')) {
  const packageLine = source.match(/^package .*;\s*$/m)?.[0];
  if (!packageLine) throw new Error('Could not locate Java package declaration.');
  source = source.replace(packageLine, packageLine + '\n\nimport android.view.WindowManager;');
  source = source.replace(/(public class MainActivity extends BridgeActivity\s*\{)/, '$1\n    @Override\n    public void onCreate(android.os.Bundle savedInstanceState) {\n        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);\n        super.onCreate(savedInstanceState);\n    }');
  if (!source.includes('FLAG_SECURE')) throw new Error('Could not install Android screenshot protection.');
  await writeFile(file, source);
}
console.log('Android FLAG_SECURE is enabled in MainActivity.');
