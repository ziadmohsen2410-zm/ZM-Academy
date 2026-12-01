// Save credentials through Android Credential Manager when running inside the ZM Academy app.
// In browsers, use the standard Credential Management API when the browser supports it.
// The platform never stores plaintext passwords in localStorage or application storage.
window.zmSaveLoginCredential = async function (username, password) {
  const id = String(username || '').trim();
  const secret = String(password || '');
  if (!id || !secret) return false;
  try {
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
