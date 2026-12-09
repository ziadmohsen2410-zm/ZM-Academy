import io, json

# ---------------------------------------------------------------- build script
p = 'scripts/configure-android-build.mjs'
s = io.open(p, encoding='utf-8').read()

s = s.replace(
"""import { access, appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';""",
"""import { access, appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';""")

assert s.count("const source = await readFile(gradleFile, 'utf8');") == 1

s = s.replace(
"""const source = await readFile(gradleFile, 'utf8');""",
"""// The APK carries the release build id, so the phone can say which build it has.
// versionCode grows every build (minutes since 1 Jan 2026) because Android refuses
// to install a build whose code is not higher than the installed one.
const versionJson = JSON.parse(await readFile(path.join(root, 'version.json'), 'utf8'));
const buildId = String(versionJson.build || '').trim();
const stamp = buildId.match(/^(\\d{4})-(\\d{2})-(\\d{2})\\.(\\d{2})(\\d{2})$/);
if (!stamp) throw new Error(`version.json build id is not in the YYYY-MM-DD.HHMM shape: ${buildId}`);
const builtAt = Date.UTC(Number(stamp[1]), Number(stamp[2]) - 1, Number(stamp[3]), Number(stamp[4]), Number(stamp[5]));
const versionCode = Math.floor((builtAt - Date.UTC(2026, 0, 1)) / 60000);
if (!(versionCode > 0)) throw new Error('versionCode came out at or below zero; check the build id.');

let source = await readFile(gradleFile, 'utf8');
if (!/versionCode\\s+\\d+/.test(source) || !/versionName\\s+"[^"]*"/.test(source)) {
  throw new Error('android/app/build.gradle has no versionCode/versionName to stamp.');
}
source = source
  .replace(/versionCode\\s+\\d+/, `versionCode ${versionCode}`)
  .replace(/versionName\\s+"[^"]*"/, `versionName "${buildId}"`);
await writeFile(gradleFile, source);
console.log(`Stamped the APK: versionName ${buildId}, versionCode ${versionCode}.`);

source = await readFile(gradleFile, 'utf8');""")

io.open(p, 'w', encoding='utf-8').write(s)
print('configure-android-build.mjs stamps the version now')

# ---------------------------------------------------------------- package.json
p = 'package.json'
d = json.load(io.open(p, encoding='utf-8'))
d['dependencies']['@capacitor/app'] = '^7.1.2'
d['dependencies'] = dict(sorted(d['dependencies'].items()))
io.open(p, 'w', encoding='utf-8').write(json.dumps(d, indent=2, ensure_ascii=False) + "\n")
print('@capacitor/app added')

# ---------------------------------------------------------------- pages
APP_VERSION_JS = r'''
// ---- which build is installed on this phone ----
// Only meaningful inside the native app; in a browser the plugin is absent and
// this returns an empty string, so the page looks exactly as it did.
async function zmAppVersionText(){
  try{
    const plugin=window.Capacitor&&window.Capacitor.Plugins&&window.Capacitor.Plugins.App;
    if(!plugin||typeof plugin.getInfo!=='function') return '';
    const info=await plugin.getInfo();
    const version=String(info&&info.version||'').trim();
    const build=String(info&&info.build||'').trim();
    if(!version) return '';
    return `نسخة التطبيق: ${version}${build?` (${build})`:''}`;
  }catch(error){ return ''; }
}
'''

# student + parent: put it under the push row inside the notifications sheet
for page, anchor in (
    ('student.html', '<div class="zm-notif-push">'),
    ('parent.html', '<div id="parentPushRow"'),
):
    html = io.open(page, encoding='utf-8').read()
    assert html.count(anchor) == 1, (page, html.count(anchor))
    html = html.replace(anchor, '<div class="muted" id="zmAppVersionLine" style="font-size:12px;padding:6px 16px"></div>' + anchor, 1)
    assert html.count("function zmNativePushRegister(") == 1, page
    html = html.replace("function zmNativePushRegister(", APP_VERSION_JS.strip('\n') + "\nfunction zmNativePushRegister(", 1)
    # fill the line once, from the push-state painter that already runs with a session
    marker = "async function %s(){" % ('zmPushState' if page == 'student.html' else 'parentPushState')
    assert html.count(marker) == 1, (page, marker)
    html = html.replace(marker, marker + "\n  zmAppVersionText().then(text=>{ const el=document.getElementById('zmAppVersionLine'); if(el&&text) el.textContent=text; });", 1)
    io.open(page, 'w', encoding='utf-8').write(html)
    print(page, 'shows the app version')

# admin: next to «نسخة الواجهة» on the login screen and in the footer
html = io.open('admin.html', encoding='utf-8').read()
old = 'الدخول مخصص لحسابات الإدارة فقط. · نسخة الواجهة <span data-admin-build>2026-12-08.1728</span>'
assert html.count(old) == 1, html.count(old)
html = html.replace(old, old + ' <span id="adminAppVersion"></span>')
old2 = '<div style="margin-top:6px">نسخة الواجهة: <span data-admin-build>2026-12-08.1728</span></div>'
assert html.count(old2) == 1, html.count(old2)
html = html.replace(old2, old2 + '\n      <div class="muted small" style="margin-top:4px" id="adminAppVersionFooter"></div>')
assert html.count("function zmNativePushRegister(") == 1
html = html.replace("function zmNativePushRegister(", APP_VERSION_JS.strip('\n') + "\nfunction zmNativePushRegister(", 1)
marker = "async function adminPushState(){"
assert html.count(marker) == 1
html = html.replace(marker, marker + """
  zmAppVersionText().then(text=>{ if(!text) return; ['#adminAppVersion','#adminAppVersionFooter'].forEach(sel=>{ const el=document.querySelector(sel); if(el) el.textContent=sel==='#adminAppVersion'?'· '+text:text; }); });""", 1)
io.open('admin.html', 'w', encoding='utf-8').write(html)
print('admin.html shows the app version')

# ---------------------------------------------------------------- workflow: pass the build id through
p = '.github/workflows/mobile-build.yml'
s = io.open(p, encoding='utf-8').read()
assert s.count('node scripts/configure-android-build.mjs') == 2
io.open(p, 'w', encoding='utf-8').write(s)
print('workflow already calls configure-android-build.mjs twice')
