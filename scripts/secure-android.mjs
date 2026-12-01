import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const base = path.join(root, 'android', 'app', 'src', 'main', 'java');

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
const packageLine = source.match(/^package .*;\s*$/m)?.[0];
if (!packageLine) throw new Error('Could not locate Java package declaration.');

if (!source.includes('ZM_SYSTEM_BAR_INSETS')) {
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
        registerPlugin(ZMPasswordManagerPlugin.class);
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
  source = source.replace(/(public class MainActivity extends BridgeActivity\s*\{)/, '$1' + method);
  if (!source.includes('ZM_SYSTEM_BAR_INSETS') || !source.includes('FLAG_SECURE')) {
    throw new Error('Could not install secure window and system-bar inset handling.');
  }
}
if (!source.includes('registerPlugin(ZMPasswordManagerPlugin.class);')) {
  source = source.replace('super.onCreate(savedInstanceState);', 'registerPlugin(ZMPasswordManagerPlugin.class);\n        super.onCreate(savedInstanceState);');
}
if (!source.includes('registerPlugin(ZMPasswordManagerPlugin.class);')) {
  throw new Error('Could not register the Android password manager plugin.');
}
await writeFile(file, source);

const packageDir = path.dirname(file);
const pluginFile = path.join(packageDir, 'ZMPasswordManagerPlugin.java');
const pluginSource = `package ${source.match(/^package\s+([\w.]+);/m)?.[1]};

import android.os.CancellationSignal;
import androidx.core.content.ContextCompat;
import androidx.credentials.CredentialManager;
import androidx.credentials.CreatePasswordRequest;
import androidx.credentials.CreateCredentialResponse;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.GetPasswordOption;
import androidx.credentials.PasswordCredential;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.CreateCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "ZMPasswordManager")
public class ZMPasswordManagerPlugin extends Plugin {
    @PluginMethod
    public void getPassword(PluginCall call) {
        try {
            CredentialManager manager = CredentialManager.create(getContext());
            GetCredentialRequest request = new GetCredentialRequest.Builder()
                .addCredentialOption(new GetPasswordOption())
                .build();
            manager.getCredentialAsync(
                getContext(),
                request,
                new CancellationSignal(),
                ContextCompat.getMainExecutor(getContext()),
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override
                    public void onResult(GetCredentialResponse result) {
                        if (result.getCredential() instanceof PasswordCredential) {
                            PasswordCredential credential = (PasswordCredential) result.getCredential();
                            JSObject response = new JSObject();
                            response.put("username", credential.getId());
                            response.put("password", credential.getPassword());
                            call.resolve(response);
                        } else {
                            call.reject("No saved password credential was selected.");
                        }
                    }
                    @Override
                    public void onError(GetCredentialException error) {
                        call.reject(error.getMessage() == null ? "No saved credential was selected." : error.getMessage());
                    }
                }
            );
        } catch (Exception error) {
            call.reject(error.getMessage() == null ? "Credential manager is unavailable." : error.getMessage());
        }
    }

    @PluginMethod
    public void savePassword(PluginCall call) {
        String username = call.getString("username");
        String password = call.getString("password");
        if (username == null || username.trim().isEmpty() || password == null || password.isEmpty()) {
            call.reject("Username and password are required.");
            return;
        }
        try {
            CredentialManager manager = CredentialManager.create(getContext());
            CreatePasswordRequest request = new CreatePasswordRequest(username.trim(), password, null, false, false);
            manager.createCredentialAsync(
                getContext(),
                request,
                new CancellationSignal(),
                ContextCompat.getMainExecutor(getContext()),
                new CredentialManagerCallback<CreateCredentialResponse, CreateCredentialException>() {
                    @Override
                    public void onResult(CreateCredentialResponse result) {
                        call.resolve();
                    }
                    @Override
                    public void onError(CreateCredentialException error) {
                        call.reject(error.getMessage() == null ? "Password save was cancelled or unavailable." : error.getMessage());
                    }
                }
            );
        } catch (Exception error) {
            call.reject(error.getMessage() == null ? "Password manager is unavailable." : error.getMessage());
        }
    }
}
`;
await writeFile(pluginFile, pluginSource);

const gradleFile = path.join(root, 'android', 'app', 'build.gradle');
let gradle = await readFile(gradleFile, 'utf8');
if (!gradle.includes('androidx.credentials:credentials:')) {
  if (!/dependencies\s*\{/.test(gradle)) throw new Error('Could not locate Android app dependencies block.');
  const credentialDependencies = [
    '    implementation "androidx.credentials:credentials:1.5.0"',
    '    implementation "androidx.credentials:credentials-play-services-auth:1.5.0"'
  ].join('\n');
  gradle = gradle.replace(/dependencies\s*\{/, match => match + '\n' + credentialDependencies);
  await writeFile(gradleFile, gradle);
}
