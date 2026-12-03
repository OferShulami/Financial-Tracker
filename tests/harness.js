/**
 * Offline test harness: runs the real apps_script/*.gs files in Node with small fakes of the
 * Google services they use (SpreadsheetApp, DriveApp, Drive, MailApp, ...).
 * The fake sheet keeps merged ranges and formulas in step with row inserts the way Google Sheets
 * does, and evaluates simple formulas (SUM, cell refs, + - * /), so totals can be checked.
 * All data here is made up. Nothing touches Google.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

// ---------- A1 helpers ----------
const colNum = letters => letters.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
// A reference: optional 'sheet'! prefix, then A1 or A1:B2.
const REF_RE = /(?:'([^']+)'!)?\$?([A-Z]{1,2})\$?(\d+)(?::\$?([A-Z]{1,2})\$?(\d+))?/g;

class FakeRange {
  constructor(sheet, row, col, rows, cols) { Object.assign(this, { sheet, row, col, rows, cols }); }
  cells(fn) {
    for (let r = 0; r < this.rows; r++) for (let c = 0; c < this.cols; c++) fn(this.row + r, this.col + c, r, c);
  }
  getRow() { return this.row; }
  getLastRow() { return this.row + this.rows - 1; }
  getValues() { const out = []; this.cells((R, C, r, c) => { (out[r] = out[r] || [])[c] = this.sheet.value(R, C); }); return out; }
  getDisplayValues() { return this.getValues().map(r => r.map(v => (v === null || v === undefined) ? '' : String(v))); }
  getValue() { return this.sheet.value(this.row, this.col); }
  setValues(vals) { this.cells((R, C, r, c) => this.sheet.set(R, C, vals[r][c])); return this; }
  setValue(v) { this.sheet.set(this.row, this.col, v); return this; }
  setFormula(f) { this.sheet.set(this.row, this.col, f); return this; }
  clearContent() { this.cells((R, C) => this.sheet.set(R, C, '')); return this; }
  setNumberFormat() { return this; }
  setFontWeight() { return this; }
  setBackground() { return this; }
  copyTo() { return this; }
  moveTo(target) {
    const raw = [];
    this.cells((R, C, r, c) => { (raw[r] = raw[r] || [])[c] = this.sheet.raw(R, C); this.sheet.set(R, C, ''); });
    target.cells((R, C, r, c) => target.sheet.set(R, C, raw[r][c]));
    return this;
  }
  isPartOfMerge() { return this.getMergedRanges().length > 0; }
  getMergedRanges() {
    return this.sheet.merges
      .filter(m => m.r1 <= this.getLastRow() && m.r2 >= this.row && m.c1 <= this.col + this.cols - 1 && m.c2 >= this.col)
      .map(m => new FakeRange(this.sheet, m.r1, m.c1, m.r2 - m.r1 + 1, m.c2 - m.c1 + 1));
  }
  breakApart() {
    this.sheet.merges = this.sheet.merges.filter(m =>
      !(m.r1 <= this.getLastRow() && m.r2 >= this.row && m.c1 <= this.col + this.cols - 1 && m.c2 >= this.col));
    return this;
  }
  merge() {
    this.sheet.merges.push({ r1: this.row, r2: this.getLastRow(), c1: this.col, c2: this.col + this.cols - 1 });
    return this;
  }
}

class FakeSheet {
  constructor(book, name, rows) {
    this.book = book;
    this.name = name;
    this.data = (rows || []).map(r => r.slice());
    this.merges = [];
  }
  getName() { return this.name; }
  setFrozenRows() { return this; }
  isSheetHidden() { return !!this.hidden; }
  hideSheet() { this.hidden = true; return this; }
  appendRow(values) { const r = this.getLastRow() + 1; values.forEach((v, i) => this.set(r, i + 1, v)); return this; }
  raw(r, c) { const row = this.data[r - 1]; return row && row[c - 1] !== undefined ? row[c - 1] : ''; }
  set(r, c, v) {
    while (this.data.length < r) this.data.push([]);
    const row = this.data[r - 1];
    while (row.length < c) row.push('');
    row[c - 1] = v;
  }
  value(r, c, depth) {
    const v = this.raw(r, c);
    return (typeof v === 'string' && v.startsWith('=')) ? this.book.evaluate(this, v, depth || 0) : v;
  }
  getLastRow() {
    for (let r = this.data.length; r >= 1; r--) if (this.data[r - 1].some(v => v !== '' && v !== null)) return r;
    return 0;
  }
  getLastColumn() { return Math.max(10, ...this.data.map(r => r.length)); }
  getRange(row, col, rows, cols) {
    if (typeof row === 'string') { // 'A1' or 'A1:B2'
      REF_RE.lastIndex = 0;
      const m = REF_RE.exec(row);
      const c1 = colNum(m[2]), r1 = Number(m[3]);
      const c2 = m[4] ? colNum(m[4]) : c1, r2 = m[5] ? Number(m[5]) : r1;
      return new FakeRange(this, r1, c1, r2 - r1 + 1, c2 - c1 + 1);
    }
    return new FakeRange(this, row, col, rows || 1, cols || 1);
  }
  getDataRange() { return new FakeRange(this, 1, 1, Math.max(1, this.getLastRow()), this.getLastColumn()); }
  /** Inserts an empty row so it becomes row `at`. Merges and formulas move like in Google Sheets. */
  insertAt_(at) {
    this.data.splice(at - 1, 0, []);
    this.merges.forEach(m => {
      if (at <= m.r1) { m.r1++; m.r2++; } else if (at <= m.r2) m.r2++;
    });
    this.book.shiftFormulas(this, at);
  }
  insertRowBefore(r) { this.insertAt_(r); }
  insertRowsBefore(r, n) { for (let i = 0; i < n; i++) this.insertAt_(r); }
  insertRowAfter(r) {
    // Inserting after the last row of a merge does not grow it.
    this.data.splice(r, 0, []);
    this.merges.forEach(m => { if (r + 1 <= m.r1) { m.r1++; m.r2++; } });
    this.book.shiftFormulas(this, r + 1, true);
  }
}

class FakeBook {
  constructor(id, name) { this.id = id; this.name = name; this.sheets = []; }
  getId() { return this.id; }
  getName() { return this.name; }
  getSheets() { return this.sheets.slice(); }
  getSheetByName(n) { return this.sheets.find(s => s.name === n) || null; }
  insertSheet(n) { const s = new FakeSheet(this, n, []); this.sheets.push(s); return s; }
  deleteSheet(s) { this.sheets = this.sheets.filter(x => x !== s); }
  addSheet(name, rows, merges) { const s = new FakeSheet(this, name, rows); s.merges = merges || []; this.sheets.push(s); return s; }

  /** Moves row references after a row insert in `sheet` at row `at`. afterMode: range ending at at-1 does not grow. */
  shiftFormulas(target, at) {
    this.sheets.forEach(s => s.data.forEach(row => row.forEach((v, i) => {
      if (typeof v !== 'string' || !v.startsWith('=')) return;
      row[i] = v.replace(REF_RE, (all, sh, c1, r1, c2, r2) => {
        const onTarget = sh ? sh === target.name : s === target;
        if (!onTarget) return all;
        let a = Number(r1), b = r2 ? Number(r2) : null;
        const prefix = sh ? `'${sh}'!` : '';
        if (b === null) return `${prefix}${c1}${a >= at ? a + 1 : a}`;
        if (at <= a) { a++; b++; } else if (at <= b) b++;
        return `${prefix}${c1}${a}:${c2}${b}`;
      });
    })));
  }

  evaluate(sheet, formula, depth) {
    if (depth > 20) throw new Error('formula loop');
    const num = (sh, c, r) => { const x = Number(sh.value(r, colNum(c), depth + 1)); return isNaN(x) ? 0 : x; };
    // Exchange rates come from FX (set by the tests); a missing rate gives a non-number, like #N/A.
    formula = formula.replace(/GOOGLEFINANCE\("CURRENCY:(\w{3})ILS"\)/g, (_, c) => (c in FX ? String(FX[c]) : "NaN"));
    let expr = formula.slice(1).replace(/SUM\(([^)]*)\)/g, (_, inner) => {
      REF_RE.lastIndex = 0;
      const m = REF_RE.exec(inner);
      const sh = m[1] ? this.getSheetByName(m[1]) : sheet;
      let total = 0;
      for (let r = Number(m[3]); r <= Number(m[5] || m[3]); r++) total += num(sh, m[2], r);
      return `(${total})`;
    });
    expr = expr.replace(REF_RE, (all, sh, c1, r1) => `(${num(sh ? this.getSheetByName(sh) : sheet, c1, Number(r1))})`);
    return Function(`return (${expr});`)();
  }
}

// ---------- Drive fakes ----------
const FX = { USD: 3.7 };
let idCounter = 0;
const newId = prefix => `${prefix}_${String(++idCounter).padStart(28, '0')}`;

class FakeFolder {
  constructor(name) { this.id = newId('folder'); this.name = name; this.files = []; this.folders = []; }
  getId() { return this.id; }
  getFiles() { const list = this.files.slice(); let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; }
  getFoldersByName(n) { const hit = this.folders.filter(f => f.name === n); let i = 0; return { hasNext: () => i < hit.length, next: () => hit[i++] }; }
  createFolder(n) { const f = new FakeFolder(n); this.folders.push(f); return f; }
  sub(n) { return this.folders.find(f => f.name === n); }
}

class FakeFile {
  /** content: { sheets: [{ name, rows }] } for an Excel export, or { broken: true }. */
  constructor(folder, name, ownerEmail, content, mime) {
    Object.assign(this, { folder, name, ownerEmail, content, id: newId('file'),
      mime: mime || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    folder.files.push(this);
  }
  getId() { return this.id; }
  getName() { return this.name; }
  getMimeType() { return this.mime; }
  getOwner() { return { getEmail: () => this.ownerEmail }; }
  getBlob() { return { content: this.content }; }
  moveTo(dest) { this.folder.files = this.folder.files.filter(f => f !== this); dest.files.push(this); this.folder = dest; }
}

/** Builds the Apps Script globals and loads the project files. Returns { ctx, call, main, system, ... }. */
function createEnv() {
  const props = {};
  const mails = [];
  const books = {};
  const trashed = [];
  const main = new FakeBook(newId('main'), 'מעקב כלכלי 2.0');
  books[main.id] = main;
  let system = null;
  const folders = {};

  const SpreadsheetApp = {
    getActiveSpreadsheet: () => main,
    openById: id => { if (!books[id]) throw new Error('no spreadsheet ' + id); return books[id]; },
    create: name => { const b = new FakeBook(newId('sys'), name); b.addSheet('Sheet1', []); books[b.id] = b; system = b; return b; },
    flush: () => {},
    getUi: () => { throw new Error('no UI in tests'); },
    CopyPasteType: { PASTE_FORMAT: 'format', PASTE_DATA_VALIDATION: 'validation' }
  };
  const pad = n => String(n).padStart(2, '0');
  const globals = {
    console, Math, JSON, Date, String, Number, Array, Object, Error, RegExp, isNaN,
    SpreadsheetApp,
    PropertiesService: { getScriptProperties: () => ({
      getProperty: k => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }) },
    Session: { getScriptTimeZone: () => 'Asia/Jerusalem' },
    Utilities: {
      getUuid: () => require('crypto').randomUUID(),
      sleep: () => {},
      formatDate: (d, tz, fmt) => fmt
        .replace('yyyy', d.getFullYear()).replace('yy', String(d.getFullYear()).slice(2))
        .replace('MM', pad(d.getMonth() + 1)).replace('dd', pad(d.getDate()))
    },
    Logger: { log: () => {} },
    MailApp: { sendEmail: (to, subject, body) => mails.push({ to, subject, body }) },
    MimeType: { GOOGLE_SHEETS: 'application/vnd.google-apps.spreadsheet' },
    DriveApp: {
      getFolderById: id => { if (!folders[id]) throw new Error('no folder'); return folders[id]; },
      getFileById: id => ({ setTrashed: () => trashed.push(id) })
    },
    Drive: { Files: { create: (meta, blob) => {
      if (!blob.content || blob.content.broken) throw new Error('Unable to convert the file');
      const b = new FakeBook(newId('tmp'), meta.name);
      blob.content.sheets.forEach(s => b.addSheet(s.name, s.rows));
      books[b.id] = b;
      return { id: b.id };
    } } },
    ScriptApp: { getProjectTriggers: () => [], deleteTrigger: () => {}, newTrigger: () => ({ timeBased: () => ({ everyHours: () => ({ create: () => {} }) }) }) },
    HtmlService: {}
  };
  const ctx = vm.createContext(globals);
  ['Code.gs', 'Layout.gs', 'Import.gs', 'Review.gs'].forEach(f =>
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'apps_script', f), 'utf8'), ctx, { filename: f }));

  return {
    ctx, main, props, mails, trashed, books,
    get system() { return system; },
    /** Runs an expression inside the Apps Script context, e.g. call('readLayout_(s)', { s }). */
    call(expr, vars) {
      Object.assign(ctx, vars || {});
      const out = vm.runInContext(expr, ctx);
      return (out && typeof out === 'object') ? JSON.parse(JSON.stringify(out)) : out; // plain objects across the vm boundary
    },
    addFolder(name) { const f = new FakeFolder(name); folders[f.id] = f; return f; },
    addFile(folder, name, owner, content, mime) { return new FakeFile(folder, name, owner, content, mime); },
    /** Creates the system file with empty 'תור' and 'מיפוי' tabs, like the settings menu does. */
    setupSystem() {
      props.SYSTEM_ID = SpreadsheetApp.create('מעקב כלכלי – מערכת').getId();
      vm.runInContext("getOrCreateTab_(IMPORT_CFG.QUEUE_TAB, QUEUE_HEADER); getOrCreateTab_(IMPORT_CFG.MAPPING_TAB, ['bank_name','tab','display_name','categories']);", ctx);
      return system;
    }
  };
}

/**
 * Adds a budget tab built from a compact description:
 * months: [{ label, blocks: [{ name, rows, filled: [[date, name, amount], ...] }], summary }]
 * Each block is merged in column A when it has more than one row. Summary row gets
 * D = SUM(E of the month), like FormulaService does for the personal tabs.
 */
function buildTab(book, name, months) {
  const rows = [['', 'מס׳', 'תאריך', 'תיאור', 'סכום']];
  const merges = [];
  months.forEach(m => {
    rows.push([m.label, '', '', '', '']);
    const first = rows.length + 1;
    m.blocks.forEach(b => {
      const start = rows.length + 1;
      for (let i = 0; i < b.rows; i++) {
        const f = (b.filled || [])[i];
        rows.push([i === 0 ? b.name : '', f ? i + 1 : '', f ? f[0] : '', f ? f[1] : '', f ? f[2] : '']);
      }
      if (b.rows > 1) merges.push({ r1: start, r2: start + b.rows - 1, c1: 1, c2: 1 });
    });
    const sumRow = rows.length + 1;
    rows.push([m.summary, '', '', `=SUM(E${first}:E${sumRow - 1})`, '']);
  });
  return book.addSheet(name, rows, merges);
}

module.exports = { createEnv, buildTab, FakeBook, FX };
