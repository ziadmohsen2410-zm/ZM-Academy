// An exam draft must not be built on an old edition without saying so. The Ministry path carries
// the curriculum year, so the edition is read from the URL rather than from a typed label.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const worker = fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8');

test('the edition is read from the Ministry path, and 2026-2027 is the current one', () => {
  assert.match(worker, /const CURRENT_CURRICULUM_YEAR='2026-2027';/);
  assert.match(worker, /function referenceEdition\(reference\)\{[\s\S]{0,220}match\(\/\(20\\d\{2\}\)\[_-\]\(20\\d\{2\}\)\//, 'the year is parsed out of the url');
  assert.match(worker, /function referenceIsCurrent\(reference\)\{/, 'and compared to the current year');
});

test('a draft on a non-current or undated reference states it instead of staying quiet', () => {
  assert.match(worker, /editionWarning/, 'there is an edition warning');
  assert.match(worker, /مش طبعة '\+CURRENT_CURRICULUM_YEAR\+'/, 'it names the current edition');
  assert.match(worker, /من غير سنة في الرابط/, 'an undated reference is called out too');
  assert.match(worker, /reference_editions:referenceEditions/, 'the response carries each reference edition');
  assert.match(worker, /edition_warning:editionWarning\|\|null/, 'and the warning field');
});
