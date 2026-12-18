// The paid ad card has one size for the whole site, chosen from the admin panel. The default
// must be today's size, so «متوسط» has to be a no-op, and every page that renders an ad has to
// load the shared script that applies the choice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const script = existsSync('assets/zm-ad-size.js') ? readFileSync('assets/zm-ad-size.js', 'utf8') : '';

test('the shared ad-size script exists and reads the saved size', () => {
  assert.ok(script.includes('/api/public/settings'));
  assert.ok(script.includes('adSize'));
  assert.ok(script.includes("value === 'md') return;"), 'medium must apply nothing at all');
});

test('every page that renders an ad loads the shared script', () => {
  for (const page of ['index.html', 'login.html', 'parent.html', 'register.html', 'student.html', 'teacher.html']) {
    const html = readFileSync(page, 'utf8');
    assert.ok(html.includes('zm-paid-ads-slot'), `${page} has no ad slot`);
    assert.ok(html.includes('assets/zm-ad-size.js'), `${page} does not load the ad-size script`);
  }
});

test('the admin panel offers the three sizes and saves the choice with the other settings', () => {
  const admin = readFileSync('admin.html', 'utf8');
  assert.ok(admin.includes('data-ad-size="sm"') && admin.includes('data-ad-size="md"') && admin.includes('data-ad-size="lg"'));
  assert.ok(admin.includes('saveAdSizeBtn'));
  assert.ok(admin.includes("adSize:(window.__adSize||'md')"), 'saving platform settings must keep the ad size');
});
