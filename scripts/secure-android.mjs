import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const base = path.join(process.cwd(), 'android', 'app', 'src', 'main', 'java');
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

const file = await findMainActivity(base);
if (!file) throw new Error('Capacitor MainActivity.java was not found.');
let source = await readFile(file, 'utf8');
if (!source.includes('ZM_SYSTEM_BAR_INSETS')) {
  const packageLine = source.match(/^package .*;\s*$/m)?.[0];
  if (!packageLine) throw new Error('Could not locate Java package declaration.');
  source = source.replace(packageLine, packageLine + `

import android.graphics.Color;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;`);
  const method = `
    // ZM_SYSTEM_BAR_INSETS: keep app content clear of Android system bars on gesture and 3-button navigation.
    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        super.onCreate(savedInstanceState);
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
        controller.setAppearanceLightStatusBars(false);
        controller.setAppearanceLightNavigationBars(false);
        View content = findViewById(android.R.id.content);
        if (content != null) {
            final int initialLeft = content.getPaddingLeft();
            final int initialTop = content.getPaddingTop();
            final int initialRight = content.getPaddingRight();
            final int initialBottom = content.getPaddingBottom();
            ViewCompat.setOnApplyWindowInsetsListener(content, (view, insets) -> {
                Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars());
                view.setPadding(initialLeft + bars.left, initialTop + bars.top,
                    initialRight + bars.right, initialBottom + bars.bottom);
                return insets;
            });
            ViewCompat.requestApplyInsets(content);
        }
    }`;
  source = source.replace(/(public class MainActivity extends BridgeActivity\\s*\\{)/, '$1' + method);
  if (!source.includes('ZM_SYSTEM_BAR_INSETS') || !source.includes('FLAG_SECURE')) {
    throw new Error('Could not install secure window and system-bar inset handling.');
  }
  await writeFile(file, source);
}
console.log('Android secure window and system-bar inset handling are enabled.');
