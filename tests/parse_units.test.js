/**
 * Edge cases of the small parsing helpers in apps_script/Import.gs: dates, amounts, currencies,
 * dollar conversion and header layouts. All data is made up.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEnv, FX } = require('./harness');
const { LOCAL_HEADER } = require('./fixtures');

const env = createEnv();
const date = v => env.call("(d => d ? Utilities.formatDate(d, 'x', 'yyyy-MM-dd') : null)(parseDate_(v))", { v });

/** Parses a one-sheet file: header + rows. */
function parseRows(rows, header = LOCAL_HEADER) {
  const e = createEnv();
  const file = e.addFile(e.addFolder('t'), 'x.xlsx', 'me@example.com', { sheets: [{ name: 's', rows: [header, ...rows] }] });
  return e.call('parseIsracard_(f)', { f: file });
}
const row = (d, bank, charge, cur = '₪') => [d, bank, charge, cur, charge, cur, '1', ''];

test('dates: the formats the bank and Google may give', () => {
  assert.equal(date('03.11.26'), '2026-11-03');
  assert.equal(date('3.1.26'), '2026-01-03');
  assert.equal(date('03/11/2026'), '2026-11-03');
  assert.equal(date('03-11-26'), '2026-11-03');
  assert.equal(date(new Date(2026, 10, 3)), '2026-11-03', 'a real date cell');
  assert.equal(date(' 03.11.26 '), '2026-11-03', 'spaces around');
});

test('dates: empty and text give no date', () => {
  for (const v of ['', 'טקסט', '2026', '03.11', null]) assert.equal(date(v), null, JSON.stringify(v));
});

test('dates: impossible dates are refused, not rolled over', () => {
  assert.equal(date('31.02.26'), null, '31 February');
  assert.equal(date('32.13.26'), null, 'day 32, month 13');
  assert.equal(date('00.11.26'), null, 'day 0');
  assert.equal(date('29.02.28'), '2028-02-29', 'a leap day is fine');
  assert.equal(date(new Date('x')), null, 'an invalid Date object');
});

test('a row with an impossible date is kept, with no date and the cell text, not dropped', () => {
  const got = parseRows([row('31.02.26', 'א', 50), row('טקסט', 'ב', 60)]);
  assert.deepEqual(got, [{ date: '', bank: 'א', amount: 50, currency: 'ILS', badDate: '31.02.26' }],
    'a text cell that is not a date at all is still skipped');
});

test('amounts: number cells and text with ₪ and commas', () => {
  const got = parseRows([
    row('01.11.26', 'א', 1200.5),
    row('01.11.26', 'ב', '1,200.50'),
    row('01.11.26', 'ג', '₪ 45.90'),
    row('01.11.26', 'ד', -149.9),
    row('01.11.26', 'ה', 0),
    row('01.11.26', 'ו', ''),
    row('01.11.26', 'ז', 'טקסט')
  ]).map(r => [r.bank, r.amount]);
  assert.deepEqual(got, [['א', 1200.5], ['ב', 1200.5], ['ג', 45.9], ['ד', -149.9]], '0, empty and text are skipped');
});

test('rows without a date or a merchant are skipped', () => {
  const got = parseRows([row('', 'א', 10), row('01.11.26', '', 10), row('01.11.26', '  ', 10), row('01.11.26', 'ד', 10)]);
  assert.deepEqual(got.map(r => r.bank), ['ד']);
});

test('currencies: symbols, codes and Hebrew names', () => {
  const code = v => env.call('currencyCode_(v)', { v });
  for (const v of ['₪', 'ILS', 'ש"ח', 'ש״ח', 'שקל', '', null]) assert.equal(code(v), 'ILS', JSON.stringify(v));
  for (const v of ['$', 'USD', 'usd', 'דולר']) assert.equal(code(v), 'USD', v);
  assert.equal(code('€'), 'EUR');
  assert.equal(code('£'), 'GBP');
  assert.equal(code('CHF'), 'CHF', 'unknown codes pass through');
});

test('dollars: converted to agorot, a dollar refund stays negative, shekels untouched', () => {
  const e = createEnv();
  e.setupSystem();
  const conv = (a, c) => e.call('toShekels_(a, c)', { a, c });
  assert.deepEqual(conv(45.9, 'ILS'), { amount: 45.9, note: '' });
  assert.equal(conv(9.99, 'USD').amount, 36.96, '9.99 × 3.7 = 36.963');
  assert.equal(conv(-10, 'USD').amount, -37);
  assert.match(conv(10, 'USD').note, /^הומר מ-\$10 לפי שער 3\.700$/);
  const saved = FX.USD; delete FX.USD;
  try {
    const e2 = createEnv(); e2.setupSystem();
    const r = e2.call("toShekels_(10, 'USD')");
    assert.equal(r.amount, 10, 'no rate: amount stays in dollars');
    assert.match(r.note, /^⚠️/);
  } finally { FX.USD = saved; }
});

test('layout: columns in another order are found by name', () => {
  const header = ['מטבע חיוב', 'סכום חיוב', 'שם בית עסק', 'תאריך רכישה'];
  const got = parseRows([['$', 12, 'GITHUB', '01.11.26']], header);
  assert.deepEqual(got, [{ date: '2026-11-01', bank: 'GITHUB', amount: 12, currency: 'USD' }]);
});

test('layout: no currency column means shekels', () => {
  const got = parseRows([['01.11.26', 'א', 10]], ['תאריך רכישה', 'שם בית עסק', 'סכום חיוב']);
  assert.equal(got[0].currency, 'ILS');
});

test('layout: a header without "סכום חיוב" turns reading off until the next good header', () => {
  const got = parseRows([
    row('01.11.26', 'א', 10),
    ['תאריך רכישה', 'שם בית עסק', 'סכום עסקה'],
    ['02.11.26', 'ב', 20],
    LOCAL_HEADER,
    row('03.11.26', 'ג', 30)
  ]);
  assert.deepEqual(got.map(r => r.bank), ['א', 'ג']);
});

test('layout: two sheets in one file, and a section with no rows', () => {
  const e = createEnv();
  const file = e.addFile(e.addFolder('t'), 'x.xlsx', 'me@example.com', { sheets: [
    { name: 'a', rows: [LOCAL_HEADER, row('01.11.26', 'א', 10), LOCAL_HEADER] },
    { name: 'b', rows: [['כותרת'], LOCAL_HEADER, row('02.11.26', 'ב', 20)] }
  ] });
  assert.deepEqual(e.call('parseIsracard_(f)', { f: file }).map(r => r.bank), ['א', 'ב']);
});

test('rows before the first header are never read', () => {
  const got = parseRows([]);
  assert.equal(got.length, 0);
  const e = createEnv();
  const file = e.addFile(e.addFolder('t'), 'x.xlsx', 'me@example.com',
    { sheets: [{ name: 's', rows: [row('01.11.26', 'לפני', 10), LOCAL_HEADER, row('02.11.26', 'אחרי', 20)] }] });
  assert.deepEqual(e.call('parseIsracard_(f)', { f: file }).map(r => r.bank), ['אחרי']);
});
