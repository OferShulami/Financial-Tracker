/**
 * Builds a local preview of the approval page with made-up data, no Google needed:
 *   TZ=Asia/Jerusalem node tests/preview.js <output folder>
 * Writes preview-ofer.html and preview-shay.html. The buttons work against the fake data.
 */
const fs = require('fs');
const path = require('path');
const { createEnv, buildTab } = require('./harness');
const { isracardExport, budgetTabs, MAPPING } = require('./fixtures');

const out = process.argv[2];
if (!out) { console.error('Usage: node tests/preview.js <output folder>'); process.exit(1); }

const env = createEnv();
Object.entries(budgetTabs()).forEach(([name, months]) => buildTab(env.main, name, months));
env.setupSystem().getSheetByName('מיפוי').getRange(2, 1, MAPPING.length, 4).setValues(MAPPING);
const folder = env.addFolder('ייבוא');
Object.assign(env.props, { FOLDER_ID: folder.id, SHAY_EMAIL: 'shay@example.com', OFER_KEY: 'k-ofer', SHAY_KEY: 'k-shay' });
env.addFile(folder, 'ofer-nov.xlsx', 'ofer@example.com', isracardExport());
env.addFile(folder, 'shay-nov.xlsx', 'shay@example.com', isracardExport());
env.call('runImport_(false)');

const html = fs.readFileSync(path.join(__dirname, '..', 'apps_script', 'ReviewPage.html'), 'utf8');
['ofer', 'shay'].forEach(user => {
  const key = `k-${user}`;
  const data = env.call(`getReviewData('${key}')`);
  // Stand-in for google.script.run: same call shape, answers from the fake data.
  const stub = `<script>
  const FAKE = ${JSON.stringify(data)};
  window.google = { script: { get run() {
    let ok = () => {}, fail = () => {};
    const api = {
      withSuccessHandler(f) { ok = f; return api; },
      withFailureHandler(f) { fail = f; return api; },
      getReviewData() { setTimeout(() => ok(FAKE), 150); },
      importFromPage() { setTimeout(() => ok({ imported: 0, errors: 0 }), 400); },
      processItem(k, d) { setTimeout(() => d.action === 'skip'
        ? ok({ ok: true, note: 'דילגת' })
        : ok({ ok: true, note: 'נרשם ב-' + d.tab + ' (תצוגה מקדימה, לא נכתב באמת)' }), 400); }
    };
    return api;
  } } };
</script>`;
  const page = html.replace('<?= key ?>', key).replace('<script>', stub + '\n<script>')
    .replace('<meta charset="utf-8">', '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">');
  fs.writeFileSync(path.join(out, `preview-${user}.html`), page);
});
console.log('Wrote preview-ofer.html and preview-shay.html to', out);
