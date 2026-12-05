import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const source = path.join(root, 'mobile-web');
const output = path.join(root, 'mobile-admin-web');

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await cp(source, output, { recursive: true });

const admin = await readFile(path.join(root, 'admin.html'), 'utf8');
if (!/استعادة كلمات المرور|password.reset/i.test(admin)) {
  throw new Error('Admin password-reset panel was not found in admin.html');
}
await writeFile(path.join(output, 'index.html'), admin.replace(/<base[^>]*>/gi, ''));
console.log('Prepared private Android admin app bundle with password-reset panel.');
