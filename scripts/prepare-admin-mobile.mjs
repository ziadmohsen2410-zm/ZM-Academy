import { readFile, writeFile } from 'node:fs/promises';

const configPath = new URL('../capacitor.config.json', import.meta.url);
const config = JSON.parse(await readFile(configPath, 'utf8'));
config.appId = 'com.zmacademy.admin';
config.appName = 'ZM Academy Admin';
// The app loads the live site, so point it straight at the admin panel instead of
// the public landing page.
config.server = Object.assign({}, config.server, {
  url: 'https://ziadmohsen2410-zm.github.io/ZM-Academy/admin.html',
});
await writeFile(configPath, JSON.stringify(config, null, 2) + '\n');

const launcher = `<!doctype html>
<html lang="ar" dir="rtl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="0;url=./admin.html"><title>ZM Academy Admin</title></head>
<body><p>جارٍ فتح لوحة إدارة ZM Academy...</p><script>location.replace('./admin.html');</script></body>
</html>
`;
await writeFile(new URL('../mobile-web/index.html', import.meta.url), launcher);
console.log('Standalone admin app identity and launcher configured.');
