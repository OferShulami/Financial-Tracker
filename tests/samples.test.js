/**
 * The real parser on the 13 anonymized Isracard exports (tests/data/*.json, made by
 * scripts/samples_to_json.py from samples/). Both folders are git-ignored; without them these tests skip.
 *
 * Each file is also read by a second, independent reader written here from the bank's layout,
 * with its own strict date and currency rules. The two must agree row for row.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createEnv } = require('./harness');

const DATA = path.join(__dirname, 'data');
const files = fs.existsSync(DATA) ? fs.readdirSync(DATA).filter(f => f.endsWith('.json')).sort() : [];

function load(name) {
  return JSON.parse(fs.readFileSync(path.join(DATA, name), 'utf8'), (k, v) => {
    if (v && typeof v === 'object' && '$date' in v) {
      const [y, m, d] = v.$date.split('-').map(Number);
      return new Date(y, m - 1, d);
    }
    return v;
  });
}

/** The sample file of a statement month, e.g. byMonth('10_2026'). */
const byMonth = mm_yyyy => files.find(f => f.includes(`_${mm_yyyy}-`));

function realParser(content) {
  const env = createEnv();
  const file = env.addFile(env.addFolder('t'), 'x.xlsx', 'me@example.com', content);
  return env.call('parseIsracard_(f)', { f: file });
}

/** Independent reader: only the bank's real formats (dd.mm.yy text, numbers, ₪ / $). */
function expectedRows(content) {
  const CURRENCY = { '₪': 'ILS', '$': 'USD' };
  const out = [];
  content.sheets.forEach(sheet => {
    let cols = null;
    sheet.rows.forEach(row => {
      const cells = row.map(c => (c === null || c === undefined ? '' : String(c).trim()));
      if (cells.includes('תאריך רכישה')) {
        cols = { date: cells.indexOf('תאריך רכישה'), bank: cells.indexOf('שם בית עסק'),
          charge: cells.indexOf('סכום חיוב'), currency: cells.indexOf('מטבע חיוב') };
        return;
      }
      if (!cols) return;
      const m = /^(\d\d)\.(\d\d)\.(\d\d)$/.exec(cells[cols.date]);
      const charge = row[cols.charge];
      if (!m || !cells[cols.bank] || typeof charge !== 'number' || charge === 0) return;
      assert.ok(cells[cols.currency] in CURRENCY, `unknown currency "${cells[cols.currency]}"`);
      out.push({ date: `20${m[3]}-${m[2]}-${m[1]}`, bank: cells[cols.bank], amount: charge,
        currency: CURRENCY[cells[cols.currency]] });
    });
  });
  return out;
}

if (files.length === 0) {
  test('samples: skipped (run scripts/samples_to_json.py to create tests/data/)', { skip: true }, () => {});
}

files.forEach(name => {
  test(`samples: ${name} is read like the independent reader reads it`, () => {
    const content = load(name);
    const rows = realParser(content);
    assert.deepEqual(rows, expectedRows(content));
    assert.ok(rows.length > 0, 'at least one transaction');
    assert.ok(rows.every(r => r.bank && !/סה"כ|סה״כ/.test(r.bank)), 'no empty merchant, no total row');

    // Purchase dates fall before the end of the statement month.
    const [, mm, yyyy] = /_(\d\d)_(\d{4})/.exec(name);
    const end = `${yyyy}-${mm}-31`;
    rows.forEach(r => assert.ok(r.date <= end, `${r.date} is after the statement month`));
  });
});

test('samples: known cases from the real files', { skip: files.length === 0 }, () => {
  const dec25 = realParser(load(byMonth('12_2025')));
  assert.equal(dec25.filter(r => r.amount < 0).length, 1, 'the one refund stays negative');
  const oct26 = realParser(load(byMonth('10_2026')));
  assert.equal(oct26.filter(r => r.currency === 'USD').length, 2, 'two rows charged in $');
  // Fully discounted purchases (charge 0) exist in the real files and are never read.
  let zeros = 0;
  files.forEach(name => {
    const content = load(name);
    const dated = content.sheets.flatMap(s => s.rows).filter(r => /^\d\d\.\d\d\.\d\d$/.test(String(r[0])));
    zeros += dated.filter(r => r[4] === 0).length;
    assert.equal(realParser(content).length, dated.filter(r => r[4] !== 0).length, `${name}: dated rows minus 0-charge rows`);
  });
  assert.ok(zeros > 0, 'the samples do contain 0-charge rows');
});
