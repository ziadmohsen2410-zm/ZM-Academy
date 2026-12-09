import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
// Inline code inside <script src=...> is silently ignored by browsers. That is how the
// teacher assistant button did nothing, so no page may carry code in a src script.
test('no html page has inline code inside a script tag that has src', () => {
  for (const f of fs.readdirSync('.').filter(x => x.endsWith('.html'))) {
    const html = fs.readFileSync(f, 'utf8');
    for (const m of html.matchAll(/<script\b([^>]*\bsrc=[^>]*)>([\s\S]*?)<\/script>/gi)) {
      assert.equal(m[2].trim(), '', f + ' has code inside <script ' + m[1].trim().slice(0, 60) + '>');
    }
  }
});
