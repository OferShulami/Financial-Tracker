/**
 * Offline tests for the Apps Script import. Run from the project root:
 *   TZ=Asia/Jerusalem node --test tests/
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEnv, buildTab } = require('./harness');
const { isracardExport, budgetTabs, MAPPING } = require('./fixtures');

const OFER = 'ofer@example.com';
const SHAY = 'shay@example.com';

/** A full fake world: budget tabs, system file with mapping, settings, shared folder. */
function world() {
  const env = createEnv();
  Object.entries(budgetTabs()).forEach(([name, months]) => buildTab(env.main, name, months));
  const system = env.setupSystem();
  system.getSheetByName('מיפוי').getRange(2, 1, MAPPING.length, 4).setValues(MAPPING);
  const folder = env.addFolder('ייבוא ישראכרט');
  Object.assign(env.props, { FOLDER_ID: folder.id, OFER_EMAIL: OFER, SHAY_EMAIL: SHAY,
    WEBAPP_URL: 'https://script.google.com/fake/exec', OFER_KEY: 'k-ofer', SHAY_KEY: 'k-shay' });
  env.folder = folder;
  return env;
}

const queueRows = env => env.system.getSheetByName('תור').data.slice(1).filter(r => r.length);
const sheetRows = (env, tab) => env.main.getSheetByName(tab).getDataRange().getValues();
const summaryOf = (env, tab, monthLabel) => {
  const rows = sheetRows(env, tab);
  const start = rows.findIndex(r => r[0] === monthLabel);
  const i = rows.findIndex((r, idx) => idx > start && ['סיכום', 'סה"כ חודשי'].includes(r[0]));
  return { row: i + 1, total: rows[i][3] };
};

// ---------------- 1. Reading the Isracard file ----------------

test('parse: reads both sections, skips totals and zero rows, keeps refunds negative', () => {
  const env = world();
  const file = env.addFile(env.folder, 'nov.xlsx', OFER, isracardExport());
  const rows = env.call('parseIsracard_(f)', { f: file });
  const byBank = Object.fromEntries(rows.map(r => [r.bank, r]));

  assert.equal(rows.length, 10, 'on-cycle 6 + off-cycle 4');
  assert.ok(!byBank['מנוי בהטבה'], 'fully discounted (charge 0) skipped');
  assert.ok(!rows.some(r => r.bank.includes('סה"כ')), 'total rows skipped');
  assert.equal(byBank['שופרסל דיל'].date, '2026-11-03', 'dd.mm.yy text date');
  assert.equal(byBank['NETFLIX.COM'].date, '2026-10-30', 'purchase date, not the bank charge date');
  assert.equal(byBank['GITHUB'].currency, 'USD');
  assert.equal(byBank['שופרסל דיל'].currency, 'ILS');
  assert.ok(!rows.some(r => /ביצעת|תנאים/.test(r.bank)), 'future and legal text ignored');
  assert.equal(byBank['איקאה'].amount, 400, 'charged amount, not the full installment price');
  assert.equal(byBank['זארה'].amount, -149.9, 'refund stays negative');
  assert.equal(rows.filter(r => r.bank === 'קפה נחת').length, 2, 'two real coffees are both kept');
  assert.equal(env.trashed.length, 1, 'temporary converted sheet is trashed');
});

test('parse: a file with no header row gives no rows', () => {
  const env = world();
  const file = env.addFile(env.folder, 'other.xlsx', OFER, { sheets: [{ name: 'x', rows: [['שלום', 'עולם'], ['1', '2']] }] });
  assert.equal(env.call('parseIsracard_(f)', { f: file }).length, 0);
});

// ---------------- 2. Import: queue, uploader, folders, emails ----------------

test('import: queues Ofer and Shay files, moves files, sorts out bad ones, sends emails', () => {
  const env = world();
  env.addFile(env.folder, 'ofer-nov.xlsx', OFER, isracardExport());
  env.addFile(env.folder, 'shay-nov.xlsx', SHAY.toUpperCase(), isracardExport());   // email case differs
  env.addFile(env.folder, 'broken.xlsx', OFER, { broken: true });
  env.addFile(env.folder, 'empty.xlsx', OFER, { sheets: [{ name: 'x', rows: [['a']] }] });
  env.addFile(env.folder, 'photo.jpg', OFER, null, 'image/jpeg');

  const counts = env.call('runImport_(true)');
  assert.equal(counts.ofer, 10);
  assert.equal(counts.shay, 10);
  assert.equal(counts.errors, 2);

  const q = queueRows(env);
  assert.equal(q.length, 20);
  assert.equal(q.filter(r => r[3] === 'shay').length, 10, 'Shay detected by file owner');
  assert.ok(q.every(r => r[7] === 'pending'));

  const names = f => env.folder.sub(f).files.map(x => x.name).sort();
  assert.deepEqual(names('עובד'), ['ofer-nov.xlsx', 'shay-nov.xlsx']);
  assert.deepEqual(names('שגיאה'), ['broken.xlsx', 'empty.xlsx']);
  assert.deepEqual(env.folder.files.map(f => f.name), ['photo.jpg'], 'non-Excel files are left alone');

  assert.equal(env.mails.length, 3, 'one to Ofer, one to Shay, one error report');
  const toShay = env.mails.find(m => m.to === SHAY);
  assert.ok(toShay.body.includes('k=k-shay') && !toShay.body.includes('k-ofer'), 'Shay gets only her own link');
  assert.ok(!env.mails.some(m => /\d+\.\d|₪/.test(m.body)), 'emails carry no amounts');
  const github = q.find(r => r[5] === 'GITHUB');
  assert.equal(github[6], 37, 'dollars converted at the current rate (10 × 3.7)');
  assert.match(github[8], /\$10.*3\.700/);
});

// ---------------- 3. Approval page data: who sees what, suggestions, duplicates ----------------

function importedWorld() {
  const env = world();
  env.addFile(env.folder, 'ofer-nov.xlsx', OFER, isracardExport());
  env.call('runImport_(false)');
  return env;
}

test('page: Ofer sees everything with suggestions from the mapping', () => {
  const env = importedWorld();
  const data = env.call("getReviewData('k-ofer')");
  assert.deepEqual(data.allowedTabs, ['בית', 'עופר', 'שי']);
  assert.equal(data.items.length, 10);
  const item = bank => data.items.find(i => i.bank === bank);

  assert.deepEqual(item('פז תחנת דלק').suggestion, { tab: 'שי', name: 'פז', category: 'דלק' });
  assert.deepEqual(item('NETFLIX.COM').suggestion, { tab: 'בית', name: 'נטפליקס', category: 'שוטף' });
  assert.equal(item('AMAZON MKTPLACE').suggestion, null, 'unknown merchant: no guess');
  assert.equal(item('NETFLIX.COM').monthKey, '2026-10');

  assert.ok(!data.tabs['עופר'].categories['2026-11'].includes('בית'), 'formula block hidden');
  assert.deepEqual(data.tabs['שי'].categories['2026-11'], ['מנויים', 'דלק', 'הוצאות כלליות']);
});

test('page: Shay sees only her files and only בית/שי', () => {
  const env = importedWorld();
  env.addFile(env.folder, 'shay.xlsx', SHAY, isracardExport());
  env.call('runImport_(false)');
  const data = env.call("getReviewData('k-shay')");
  assert.deepEqual(data.allowedTabs, ['בית', 'שי']);
  assert.equal(data.items.length, 10, 'not Ofer’s 10');
  assert.ok(!('עופר' in data.tabs));
  const spotify = data.items.find(i => i.bank === 'ספוטיפיי');
  assert.equal(spotify.suggestion.tab, 'שי', 'never suggests עופר to Shay');
});

test('page: a wrong key is refused', () => {
  const env = importedWorld();
  assert.throws(() => env.call("getReviewData('guess')"), /קישור לא תקין/);
  assert.throws(() => env.call("getReviewData('')"), /קישור לא תקין/);
});

test('duplicates: a row already in the sheet is flagged', () => {
  const env = importedWorld();
  const data = env.call("getReviewData('k-ofer')");
  const shufersal = data.items.find(i => i.bank === 'שופרסל דיל');
  assert.equal(shufersal.dups.length, 1);
  assert.equal(shufersal.dups[0].name, 'שופרסל');
  assert.equal(data.items.find(i => i.bank === 'AMAZON MKTPLACE').dups.length, 0);
});

test('duplicates: the same file uploaded twice is flagged', () => {
  const env = importedWorld();
  env.addFile(env.folder, 'ofer-nov (1).xlsx', OFER, isracardExport());
  env.call('runImport_(false)');
  const data = env.call("getReviewData('k-ofer')");
  const amazons = data.items.filter(i => i.bank === 'AMAZON MKTPLACE');
  assert.equal(amazons.length, 2);
  assert.ok(amazons.every(a => a.dups.length >= 1), 'each copy points at the other');
});

test('duplicates: approving one coffee flags the second one on the next load', () => {
  const env = importedWorld();
  const coffees = env.call("getReviewData('k-ofer')").items.filter(i => i.bank === 'קפה נחת');
  env.call('processItem("k-ofer", d)', { d: { id: coffees[0].id, action: 'add', tab: 'שי', month: '2026-11',
    category: 'הוצאות כלליות', newCategory: false, name: 'קפה נחת' } });
  const after = env.call("getReviewData('k-ofer')").items.find(i => i.bank === 'קפה נחת');
  assert.ok(after.dups.some(d => d.tab === 'שי'));
});

// ---------------- 4. Writing approved rows ----------------

function approve(env, key, bank, decision) {
  const item = env.call(`getReviewData('${key}')`).items.find(i => i.bank === bank);
  return env.call(`processItem('${key}', d)`, { d: Object.assign({ id: item.id, action: 'add', newCategory: false }, decision) });
}

test('write: first free row of the block, numbered, total updated, merchant learned', () => {
  const env = importedWorld();
  const before = summaryOf(env, 'שי', 'נובמבר 2026').total;
  const res = approve(env, 'k-ofer', 'פז תחנת דלק', { tab: 'שי', month: '2026-11', category: 'דלק', name: 'פז' });
  const rows = sheetRows(env, 'שי');
  const r = rows.findIndex(x => x[0] === 'דלק') + 1;
  assert.match(res.note, new RegExp(`שורה ${r}$`));
  assert.deepEqual(rows[r - 1].slice(1, 5).map(String).slice(0, 1), ['1']);
  assert.equal(rows[r - 1][3], 'פז');
  assert.equal(rows[r - 1][4], 250);
  assert.equal(summaryOf(env, 'שי', 'נובמבר 2026').total, before + 250);
  const q = queueRows(env).find(x => x[5] === 'פז תחנת דלק');
  assert.equal(q[7], 'done');
});

test('write: a full block grows by one row, merge and total stay right', () => {
  const env = importedWorld();
  const sheet = env.main.getSheetByName('בית');
  const before = summaryOf(env, 'בית', 'נובמבר 2026');
  approve(env, 'k-ofer', 'AMAZON MKTPLACE', { tab: 'בית', month: '2026-11', category: 'קניות שבועיות', name: 'אמזון' });
  const after = summaryOf(env, 'בית', 'נובמבר 2026');
  assert.equal(after.row, before.row + 1, 'summary moved down one row');
  assert.equal(after.total, before.total + 112.35);
  const start = sheetRows(env, 'בית').findIndex((x, i) => i > 6 && x[0] === 'קניות שבועיות') + 1;
  const merge = sheet.merges.find(m => m.r1 === start);
  assert.equal(merge.r2 - merge.r1 + 1, 3, 'merge in column A grew to 3 rows');
});

test('write: a refund lowers the total', () => {
  const env = importedWorld();
  const before = summaryOf(env, 'שי', 'נובמבר 2026').total;
  approve(env, 'k-ofer', 'זארה', { tab: 'שי', month: '2026-11', category: 'הוצאות כלליות', name: 'זארה (זיכוי)' });
  assert.equal(Math.round((summaryOf(env, 'שי', 'נובמבר 2026').total - before) * 100) / 100, -149.9);
});

test('write: a new category goes above the summary of the latest month and is counted', () => {
  const env = importedWorld();
  const before = summaryOf(env, 'שי', 'נובמבר 2026');
  approve(env, 'k-ofer', 'AMAZON MKTPLACE', { tab: 'שי', month: '2026-11', category: 'קניות אונליין', newCategory: true, name: 'אמזון' });
  const after = summaryOf(env, 'שי', 'נובמבר 2026');
  assert.equal(after.row, before.row + 2);
  assert.equal(after.total, before.total + 112.35);
  assert.ok(env.call("getReviewData('k-ofer')").tabs['שי'].categories['2026-11'].includes('קניות אונליין'));
});

test('write: a new category in an older month is refused', () => {
  const env = importedWorld();
  assert.throws(() => approve(env, 'k-ofer', 'NETFLIX.COM',
    { tab: 'בית', month: '2026-10', category: 'סטרימינג', newCategory: true, name: 'נטפליקס' }), /רק לחודש האחרון/);
});

test('write: a full single-row block grows and the total still counts it', () => {
  const env = importedWorld();
  approve(env, 'k-ofer', 'ספוטיפיי', { tab: 'עופר', month: '2026-11', category: 'פנאי', name: 'ספוטיפיי' });
  const before = summaryOf(env, 'עופר', 'נובמבר 2026').total;
  approve(env, 'k-ofer', 'קפה נחת', { tab: 'עופר', month: '2026-11', category: 'פנאי', name: 'קפה' });
  assert.equal(summaryOf(env, 'עופר', 'נובמבר 2026').total, before + 18);
  const cats = env.call("getReviewData('k-ofer')").tabs['עופר'].categories['2026-11'];
  assert.deepEqual(cats, ['חובה', 'פנאי'], 'still one פנאי block, now two rows');
  const rows = sheetRows(env, 'עופר');
  const start = rows.findIndex(r => r[0] === 'פנאי');
  assert.deepEqual([rows[start][3], rows[start + 1][3]], ['ספוטיפיי', 'קפה']);
});

test('learning: the chosen category moves to the front for next time', () => {
  const env = importedWorld();
  approve(env, 'k-ofer', 'NETFLIX.COM', { tab: 'בית', month: '2026-10', category: 'קניות שבועיות', name: 'נטפליקס' });
  const row = env.system.getSheetByName('מיפוי').data.find(r => r[0] === 'NETFLIX.COM');
  assert.equal(row[3], 'קניות שבועיות|שוטף');
});

test('permissions: Shay cannot write to עופר, cannot see Ofer items; skip works; no double processing', () => {
  const env = importedWorld();
  env.addFile(env.folder, 'shay.xlsx', SHAY, isracardExport());
  env.call('runImport_(false)');
  const shayItem = env.call("getReviewData('k-shay')").items[0];
  const oferItem = env.call("getReviewData('k-ofer')").items.find(i => !env.call("getReviewData('k-shay')").items.some(s => s.id === i.id));

  assert.throws(() => env.call('processItem("k-shay", d)', { d: { id: shayItem.id, action: 'add', tab: 'עופר', month: '2026-11', category: 'חובה', name: 'x' } }), /אין הרשאה/);
  assert.throws(() => env.call('processItem("k-shay", d)', { d: { id: oferItem.id, action: 'skip' } }), /לא נמצאה/);
  assert.equal(env.call('processItem("k-shay", d)', { d: { id: shayItem.id, action: 'skip' } }).note, 'דילגת');
  assert.equal(env.call('processItem("k-shay", d)', { d: { id: shayItem.id, action: 'skip' } }).note, 'כבר טופלה');
});

test('currency: no rate from Google Finance keeps dollars and warns on the page', () => {
  const { FX } = require('./harness');
  const saved = FX.USD;
  delete FX.USD;
  try {
    const env = importedWorld();
    const item = env.call("getReviewData('k-ofer')").items.find(i => i.bank === 'GITHUB');
    assert.equal(item.amount, 10);
    assert.match(item.note, /^⚠️/);
  } finally { FX.USD = saved; }
});

test('bad date: the charge reaches the page with a warning and is written on the 1st of the chosen month', () => {
  const env = world();
  const content = isracardExport();
  content.sheets[0].rows.find(r => r[1] === 'פז תחנת דלק')[0] = '31.02.26';
  env.addFile(env.folder, 'bad-date.xlsx', OFER, content);
  env.call('runImport_(false)');
  const item = env.call("getReviewData('k-ofer')").items.find(i => i.bank === 'פז תחנת דלק');
  assert.equal(item.date, '');
  assert.equal(item.monthKey, '', 'no month guessed; the page falls back to the latest month');
  assert.match(item.note, /^⚠️ תאריך לא תקין בקובץ \(31\.02\.26\)/);
  approve(env, 'k-ofer', 'פז תחנת דלק', { tab: 'שי', month: '2026-11', category: 'דלק', name: 'פז' });
  const written = sheetRows(env, 'שי').find(r => r[3] === 'פז');
  assert.equal(ymd(written[2]), '2026-11-01');
});

const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

test('currency: the conversion note stays in the queue after approval', () => {
  const env = importedWorld();
  approve(env, 'k-ofer', 'GITHUB', { tab: 'עופר', month: '2026-11', category: 'חובה', name: 'GitHub' });
  const q = queueRows(env).find(r => r[5] === 'GITHUB');
  assert.equal(q[7], 'done');
  assert.match(q[8], /הומר.*עופר!D\d+/);
});
