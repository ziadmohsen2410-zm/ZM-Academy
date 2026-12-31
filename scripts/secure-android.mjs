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
    } else if (entry.name === 'MainActivity.java') return full;
  }
  return null;
}

const manifestPath = path.join(androidRoot, 'AndroidManifest.xml');
let manifest = await readFile(manifestPath, 'utf8');
if (!manifest.includes('android.permission.POST_NOTIFICATIONS')) {
  manifest = manifest.replace(/<application\b/, '    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />\n\n    <application');
  if (!manifest.includes('android.permission.POST_NOTIFICATIONS')) throw new Error('Could not add Android notification permission to manifest.');
  await writeFile(manifestPath, manifest);
}

if (!manifest.includes('android.permission.RECORD_AUDIO')) {
  manifest = manifest.replace(/<application\b/, '    <uses-permission android:name="android.permission.RECORD_AUDIO" />\n\n    <application');
  if (!manifest.includes('android.permission.RECORD_AUDIO')) throw new Error('Could not add Android microphone permission to manifest.');
  await writeFile(manifestPath, manifest);
}

// Keyboard (Ziad 2026-12-31): the WebView must resize when the phone
// keyboard opens, otherwise the writing field stays hidden under it.
if (!manifest.includes('windowSoftInputMode')) {
  manifest = manifest.replace(/(<activity\b[^>]*android:name="[^"]*MainActivity"[^>]*?)(\/?>)/,
    '$1 android:windowSoftInputMode="adjustResize"$2');
  if (!manifest.includes('windowSoftInputMode')) {
    manifest = manifest.replace(/(<activity\b[^>]*?)(\/?>)/, '$1 android:windowSoftInputMode="adjustResize"$2');
  }
  if (!manifest.includes('windowSoftInputMode')) throw new Error('Could not set adjustResize for the phone keyboard.');
  await writeFile(manifestPath, manifest);
}

const file = await findMainActivity(javaRoot);
if (!file) throw new Error('Capacitor MainActivity.java was not found.');
let source = await readFile(file, 'utf8');
const classOpen = /(public class MainActivity extends BridgeActivity\s*\{)/;
if (!classOpen.test(source)) throw new Error('Could not locate Capacitor MainActivity class.');
if (!source.includes('POST_NOTIFICATIONS')) {
  const onCreate = /@Override\s+public void onCreate\(android\.os\.Bundle savedInstanceState\)\s*\{([\s\S]*?)\n\s*\}/;
  const request = '\n        if (android.os.Build.VERSION.SDK_INT >= 33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != android.content.pm.PackageManager.PERMISSION_GRANTED) {\n            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1001);\n        }';
  if (onCreate.test(source)) {
    source = source.replace(onCreate, (match) => match.includes('super.onCreate(savedInstanceState);') ? match.replace('super.onCreate(savedInstanceState);', 'super.onCreate(savedInstanceState);' + request) : match);
  } else {
    source = source.replace(classOpen, '$1\n    @Override\n    public void onCreate(android.os.Bundle savedInstanceState) {\n        getWindow().setFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE, android.view.WindowManager.LayoutParams.FLAG_SECURE);\n        super.onCreate(savedInstanceState);' + request + '\n    }');
  }
  if (!source.includes('POST_NOTIFICATIONS')) throw new Error('Could not add Android notification permission request.');
  if (!source.includes('FLAG_SECURE')) source = source.replace('super.onCreate(savedInstanceState);', 'getWindow().setFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE, android.view.WindowManager.LayoutParams.FLAG_SECURE);\n        super.onCreate(savedInstanceState);');
  await writeFile(file, source);
}

const packageMatch = source.match(/^package\s+([A-Za-z0-9_.]+);/m);
if (!packageMatch) throw new Error('Could not detect Android package for password manager plugin.');
const pluginSource = `package ${packageMatch[1]};

import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "ZMPasswordManager")
public class ZMPasswordManagerPlugin extends Plugin {
    private static final String ALIAS = "zm_academy_login_v1";
    private static final String PREFS = "zm_secure_credentials";

    private SecretKey getOrCreateKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(ALIAS)) {
            return ((KeyStore.SecretKeyEntry) store.getEntry(ALIAS, null)).getSecretKey();
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .build());
        return generator.generateKey();
    }

    @PluginMethod
    public void savePassword(PluginCall call) {
        String username = call.getString("username");
        String password = call.getString("password");
        if (username == null || username.trim().isEmpty() || password == null || password.isEmpty()) {
            call.reject("اسم المستخدم وكلمة المرور مطلوبان.");
            return;
        }
        try {
            String payload = username.trim() + "\\n" + password;
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey());
            byte[] encrypted = cipher.doFinal(payload.getBytes(StandardCharsets.UTF_8));
            byte[] iv = cipher.getIV();
            byte[] combined = new byte[iv.length + encrypted.length];
            System.arraycopy(iv, 0, combined, 0, iv.length);
            System.arraycopy(encrypted, 0, combined, iv.length, encrypted.length);
            getContext().getSharedPreferences(PREFS, 0).edit()
                .putString("credential", Base64.encodeToString(combined, Base64.NO_WRAP)).apply();
            call.resolve();
        } catch (Exception error) {
            call.reject("تعذر حفظ بيانات الدخول بأمان.", error);
        }
    }

    @PluginMethod
    public void getPassword(PluginCall call) {
        try {
            SharedPreferences prefs = getContext().getSharedPreferences(PREFS, 0);
            String encoded = prefs.getString("credential", null);
            if (encoded == null) { call.resolve(new JSObject()); return; }
            byte[] combined = Base64.decode(encoded, Base64.NO_WRAP);
            if (combined.length <= 12) { call.resolve(new JSObject()); return; }
            byte[] iv = new byte[12];
            byte[] encrypted = new byte[combined.length - 12];
            System.arraycopy(combined, 0, iv, 0, 12);
            System.arraycopy(combined, 12, encrypted, 0, encrypted.length);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), new GCMParameterSpec(128, iv));
            String payload = new String(cipher.doFinal(encrypted), StandardCharsets.UTF_8);
            int separator = payload.indexOf('\\n');
            if (separator < 1) { call.resolve(new JSObject()); return; }
            JSObject result = new JSObject();
            result.put("username", payload.substring(0, separator));
            result.put("password", payload.substring(separator + 1));
            call.resolve(result);
        } catch (Exception error) {
            call.reject("تعذر استرجاع بيانات الدخول المحفوظة.", error);
        }
    }
}
`;
const pluginPath = path.join(path.dirname(file), 'ZMPasswordManagerPlugin.java');
await writeFile(pluginPath, pluginSource);
if (!source.includes('registerPlugin(ZMPasswordManagerPlugin.class)')) {
  source = source.replace('super.onCreate(savedInstanceState);', 'registerPlugin(ZMPasswordManagerPlugin.class);\n        super.onCreate(savedInstanceState);');
  await writeFile(file, source);
}

// مايك المساعد: WebView مش بيدعم Web Speech API، فبنحط SpeechRecognizer بتاع أندرويد ورا جسر Capacitor،
// وبنطلب إذن RECORD_AUDIO وقت ما الطالب يدوس «اتكلم» زي إذن الإشعارات.
const speechTemplatePath = path.join(process.cwd(), 'scripts', 'android', 'ZMSpeechPlugin.java');
const speechTemplate = await readFile(speechTemplatePath, 'utf8');
const speechPath = path.join(path.dirname(file), 'ZMSpeechPlugin.java');
await writeFile(speechPath, speechTemplate.replace('package __PACKAGE__;', `package ${packageMatch[1]};`));
source = await readFile(file, 'utf8');
if (!source.includes('registerPlugin(ZMSpeechPlugin.class)')) {
  source = source.replace('super.onCreate(savedInstanceState);', 'registerPlugin(ZMSpeechPlugin.class);\n        super.onCreate(savedInstanceState);');
  if (!source.includes('registerPlugin(ZMSpeechPlugin.class)')) throw new Error('Could not register the Android speech plugin.');
  await writeFile(file, source);
}

console.log('Android secure window, notification and microphone permissions, encrypted password manager, and the speech bridge are configured.');
