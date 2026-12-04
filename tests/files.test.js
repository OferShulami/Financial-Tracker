// Apps Script refuses two files with the same name, even of different types
// (e.g. Review.gs and Review.html). The offline harness cannot see this, so check it here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('apps_script files have unique base names', () => {
  const dir = path.join(__dirname, '..', 'apps_script');
  const names = fs.readdirSync(dir)
    .filter(f => /\.(gs|html)$/.test(f))
    .map(f => f.replace(/\.(gs|html)$/, '').toLowerCase());
  const dupes = names.filter((n, i) => names.indexOf(n) !== i);
  assert.deepStrictEqual(dupes, [], `duplicate names: ${dupes.join(', ')}`);
});

test('every HtmlService template name points to an existing html file', () => {
  const dir = path.join(__dirname, '..', 'apps_script');
  const code = fs.readdirSync(dir).filter(f => f.endsWith('.gs'))
    .map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  const refs = [...code.matchAll(/createTemplateFromFile\('([^']+)'\)/g)].map(m => m[1]);
  assert.ok(refs.length > 0);
  refs.forEach(r => assert.ok(fs.existsSync(path.join(dir, r + '.html')), `${r}.html is missing`));
});
