import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// زر الرجوع في أندرويد لازم يمشي خطوة لورا في التطبيق، ومش يقفل التطبيق غير وهو في الصفحة الرئيسية.
// الصفحات اللي فيها أقسام (زي لوحة الإدارة) بتعرّف window.zmHardwareBack وبترجّع true لو handled.
const MARKER = 'ZM_ACADEMY_BACK_HANDLER';
const javaRoot = path.join(process.cwd(), 'android', 'app', 'src', 'main', 'java');

async function findMainActivity(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = await findMainActivity(full);
      if (found) return found;
    } else if (entry.name === 'MainActivity.java') return full;
  }
  return null;
}

const file = await findMainActivity(javaRoot);
if (!file) throw new Error('Capacitor MainActivity.java was not found.');
let source = await readFile(file, 'utf8');

if (!source.includes(MARKER)) {
  const className = (source.match(/public class (\w+) extends BridgeActivity/) || [])[1];
  if (!className) throw new Error('Could not locate Capacitor MainActivity class.');

  const handler = `
    // ${MARKER}
    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        final android.webkit.WebView zmWebView = getBridge() != null ? getBridge().getWebView() : null;
        if (zmWebView == null) {
            super.onBackPressed();
            return;
        }
        zmWebView.evaluateJavascript(
            "(function(){try{return window.zmHardwareBack?!!window.zmHardwareBack():false;}catch(e){return false;}})()",
            new android.webkit.ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    if (value != null && value.contains("true")) return;
                    if (zmWebView.canGoBack()) {
                        zmWebView.goBack();
                        return;
                    }
                    ${className}.super.onBackPressed();
                }
            });
    }
`;

  const lastBrace = source.lastIndexOf('}');
  if (lastBrace < 0) throw new Error('Could not locate the end of the MainActivity class.');
  source = source.slice(0, lastBrace) + handler + source.slice(lastBrace);
  if (!source.includes(MARKER) || !source.includes('canGoBack()')) throw new Error('Could not add the Android back handler.');
  await writeFile(file, source);
}

console.log('Android hardware back walks the in-app history and only exits from the home screen.');
