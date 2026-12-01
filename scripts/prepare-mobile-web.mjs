import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const output = path.join(root, 'mobile-web');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });

const allowed = new Set(['.html', '.js', '.css', '.webmanifest', '.png', '.jpg', '.jpeg', '.webp', '.svg', '.ico', '.woff', '.woff2', '.ttf']);
const entries = await readdir(root, { withFileTypes: true });

for (const entry of entries) {
  if (!entry.isFile()) continue;
  const ext = path.extname(entry.name).toLowerCase();
  if (allowed.has(ext)) {
    await cp(path.join(root, entry.name), path.join(output, entry.name));
  }
}

await cp(path.join(root, 'assets'), path.join(output, 'assets'), { recursive: true });
// Native Android WebView may draw edge-to-edge beneath the system status bar.
// Apply the safe-area offset to every bundled page, not only the PDF viewer.
const htmlPages = (await readdir(output, { withFileTypes: true }))
  .filter((entry) => entry.isFile() && entry.name.endsWith('.html'));
const nativeInsets = `<style id="zm-native-safe-area">html.zm-native-app body{padding-top:max(env(safe-area-inset-top,0px),26px)!important}html.zm-native-app body header{top:max(env(safe-area-inset-top,0px),26px)!important}</style><script>document.documentElement.classList.add('zm-native-app');</script>`;
for (const page of htmlPages) {
  const file = path.join(output, page.name);
  const source = await (await import('node:fs/promises')).readFile(file, 'utf8');
  if (!source.includes('id="zm-native-safe-area"')) {
    const updated = source.replace(/<head([^>]*)>/i, (match) => match + nativeInsets);
    await (await import('node:fs/promises')).writeFile(file, updated);
  }
}
console.log(`Prepared local mobile web bundle with safe-area support in mobile-web/ (${htmlPages.length} HTML pages).`);
