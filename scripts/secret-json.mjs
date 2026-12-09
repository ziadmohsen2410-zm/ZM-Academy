// A GitHub secret typed on a phone arrives in whatever shape was easiest to paste:
// the raw JSON the console downloaded, or a base64 line. Both are accepted here so
// nobody has to encode anything by hand, and a bad paste fails loudly instead of
// shipping a broken build.
export function decodeSecretJson(raw, label) {
  const text = String(raw == null ? '' : raw).replace(/^\uFEFF/, '').trim();
  if (!text) throw new Error(`${label} is empty.`);
  if (text.startsWith('{')) return parseJson(text, label);
  const compact = text.replace(/\s+/g, '');
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
    let decoded = '';
    try {
      decoded = Buffer.from(compact, 'base64').toString('utf8').replace(/^\uFEFF/, '').trim();
    } catch (error) {
      throw new Error(`${label} looks like base64 but could not be decoded: ${error.message}`);
    }
    if (decoded.startsWith('{')) return parseJson(decoded, label);
  }
  throw new Error(`${label} is neither JSON nor base64-encoded JSON. Paste the file contents exactly.`);
}

function parseJson(text, label) {
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
    return parsed;
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error.message}`);
  }
}
