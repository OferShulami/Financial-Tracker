/**
 * Runs the real parseIsracard_ (apps_script/Import.gs) on cell values sent as JSON on stdin.
 * Called by the scripts in scripts/ (check_export.py, reconcile_exports.py, parse_report.py);
 * not meant to be run by hand.
 * Input: { sheets: [{ name, rows }] }, where a date cell is { "$date": "yyyy-mm-dd" }.
 * Output, default: a summary without merchant names, unless SHOW_ROWS=1.
 * Output, with --json: { rows, lines } as JSON, where
 *   rows  = what parseIsracard_ returns for the whole file (exactly what would be queued);
 *   lines = every row under a header row, each run through parseIsracard_ on its own
 *           (a file with just that header and that row), so a report can show, row by row,
 *           what the real parser made of it: { sheet, row, header, cells, parsed }.
 */
const { createEnv } = require('./harness');

const HEADER_MARK = 'תאריך רכישה';

function parse(content) {
  const env = createEnv();
  const folder = env.addFolder('local');
  const file = env.addFile(folder, 'export.xlsx', 'me@example.com', content);
  return env.call('parseIsracard_(f)', { f: file });
}

const text = c => String(c === null || c === undefined ? '' : c).trim();
const isHeader = row => row.map(text).includes(HEADER_MARK);

/** Each row under a header, parsed alone with that header. */
function lineByLine(content) {
  const lines = [];
  content.sheets.forEach(sheet => {
    let header = null;
    sheet.rows.forEach((row, i) => {
      if (isHeader(row)) { header = { row: i + 1, cells: row }; return; }
      if (!header || row.every(c => text(c) === '')) return;
      const one = parse({ sheets: [{ name: sheet.name, rows: [header.cells, row] }] });
      lines.push({ sheet: sheet.name, row: i + 1, header: header.row, cells: row, parsed: one[0] || null });
    });
  });
  return lines;
}

let input = '';
process.stdin.on('data', d => { input += d; });
process.stdin.on('end', () => {
  const content = JSON.parse(input, (k, v) => {
    if (v && typeof v === 'object' && '$date' in v) {
      const [y, m, d] = v.$date.split('-').map(Number);
      return new Date(y, m - 1, d);
    }
    return v;
  });
  const rows = parse(content);

  if (process.argv.includes('--json')) {
    process.stdout.write(JSON.stringify({ rows, lines: lineByLine(content) }));
    return;
  }

  // Rows the parser dropped although they sit under a header and have a merchant name.
  const dropped = [];
  content.sheets.forEach(sheet => {
    let cols = null;
    sheet.rows.forEach((row, i) => {
      const cells = row.map(text);
      if (cells.includes(HEADER_MARK)) {
        cols = { date: cells.indexOf(HEADER_MARK), bank: cells.indexOf('שם בית עסק'), amount: cells.indexOf('סכום חיוב') };
        if (cols.bank === -1 || cols.amount === -1) { dropped.push({ sheet: sheet.name, row: i + 1, why: 'header without שם בית עסק / סכום חיוב' }); cols = null; }
        return;
      }
      if (!cols || !cells[cols.bank]) return;
      const amount = Number(String(row[cols.amount]).replace(/[₪,\s]/g, ''));
      const isDate = row[cols.date] instanceof Date || /^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/.test(cells[cols.date]);
      if (!isDate) dropped.push({ sheet: sheet.name, row: i + 1, why: `no purchase date (cell: "${cells[cols.date].slice(0, 12)}")` });
      else if (isNaN(amount)) dropped.push({ sheet: sheet.name, row: i + 1, why: 'amount is not a number' });
      else if (amount === 0) dropped.push({ sheet: sheet.name, row: i + 1, why: 'amount is 0' });
    });
  });

  const total = rows.reduce((s, r) => s + r.amount, 0);
  const months = {};
  rows.forEach(r => { const m = r.date.slice(0, 7); months[m] = (months[m] || 0) + 1; });
  const refunds = rows.filter(r => r.amount < 0);
  console.log(`Sheets in file: ${content.sheets.length}`);
  console.log(`Transactions found: ${rows.length}`);
  console.log(`Refunds (negative): ${refunds.length}`);
  console.log(`Total charged: ₪${total.toFixed(2)}   <- compare with the total in the bank export`);
  console.log(`Purchase months: ${Object.entries(months).sort().map(([m, n]) => `${m} (${n})`).join(', ')}`);
  console.log(`Rows skipped under a header: ${dropped.length}`);
  dropped.forEach(d => console.log(`  - sheet "${d.sheet}", row ${d.row}: ${d.why}`));
  if (process.env.SHOW_ROWS === '1') {
    console.log('\nAll transactions (private, do not paste anywhere):');
    rows.forEach(r => console.log(`  ${r.date}  ${r.amount.toFixed(2).padStart(10)}  ${r.bank}`));
  }
});
