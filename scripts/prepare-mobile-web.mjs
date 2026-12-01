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
console.log('Prepared local mobile web bundle in mobile-web/');
