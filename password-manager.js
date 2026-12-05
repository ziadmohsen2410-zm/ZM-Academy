// Save credentials through Android Credential Manager when running inside the ZM Academy app.
// In browsers, use the standard Credential Management API when the browser supports it.
// Passwords are passed only to the device or browser credential vault.
window.zmSaveLoginCredential = async function (username, password) {
  const id = String(username || '').trim();
  const secret = String(password || '');
  if (!id || !secret) return false;
  try {
    if (localStorage.getItem('zm_password_save_consent') !== 'yes') {
      if (!window.confirm('هل تريد حفظ اسم المستخدم وكلمة المرور على هذا الجهاز لتسهيل تسجيل الدخول لاحقًا؟')) return false;
      localStorage.setItem('zm_password_save_consent', 'yes');
    }
    const nativePlugin = window.Capacitor?.Plugins?.ZMPasswordManager;
    if (nativePlugin && typeof nativePlugin.savePassword === 'function') {
      await nativePlugin.savePassword({ username: id, password: secret });
      return true;
    }
  } catch (error) {
    console.warn('ZM native password save was unavailable:', error?.message || error);
  }
  try {
    if (window.PasswordCredential && navigator.credentials?.store) {
      const credential = new PasswordCredential({ id, password: secret, name: id });
      await navigator.credentials.store(credential);
      return true;
    }
  } catch (error) {
    console.warn('Browser password save was unavailable:', error?.message || error);
  }
  return false;
};


// Request a saved credential when the user focuses either login field.
window.zmGetLoginCredential = async function () {
  try {
    const nativePlugin = window.Capacitor?.Plugins?.ZMPasswordManager;
    if (nativePlugin && typeof nativePlugin.getPassword === 'function') {
      const result = await nativePlugin.getPassword();
      if (result && result.username && result.password) return result;
    }
  } catch (error) {
    console.info('ZM native credential retrieval was unavailable:', error?.message || error);
  }
  try {
    if (navigator.credentials?.get) {
      const credential = await navigator.credentials.get({ password: true, mediation: 'optional' });
      if (credential && credential.type === 'password') return { username: credential.id, password: credential.password };
    }
  } catch (error) {
    console.info('Browser credential retrieval was unavailable:', error?.message || error);
  }
  return null;
};

window.zmAttachLoginAutofill = function (usernameField, passwordField) {
  const username = typeof usernameField === 'string' ? document.querySelector(usernameField) : usernameField;
  const password = typeof passwordField === 'string' ? document.querySelector(passwordField) : passwordField;
  if (!username || !password || username.dataset.zmAutofillAttached === '1') return;
  username.dataset.zmAutofillAttached = '1';
  let pending = false;
  const request = async () => {
    if (pending || (username.value && password.value)) return;
    pending = true;
    try {
      const credential = await window.zmGetLoginCredential();
      if (credential && !username.value && !password.value) {
        username.value = credential.username;
        password.value = credential.password;
        for (const field of [username, password]) {
          field.dispatchEvent(new Event('input', { bubbles: true }));
          field.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    } finally { pending = false; }
  };
  username.addEventListener('focus', request, { passive: true });
  password.addEventListener('focus', request, { passive: true });
};
