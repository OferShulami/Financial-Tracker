/**
 * @fileoverview Reads the month/category layout of a budget tab and writes rows into it.
 * Shared by the importer (Import.gs) and the approval page (Review.gs).
 * Reuses CONFIG.MONTHS and FormulaService from Code.gs.
 */

const IMPORT_CFG = {
  TABS: ['בית', 'עופר', 'שי'],
  QUEUE_TAB: 'תור',
  MAPPING_TAB: 'מיפוי',
  SUMMARY_LABELS: ['סיכום', 'סה"כ חודשי'],
  // Blocks filled by formulas: never offered as a category.
  HIDDEN_CATEGORIES: { 'בית': [], 'עופר': ['בית'], 'שי': ['בית'] },
  ALLOWED_TABS: { ofer: ['בית', 'עופר', 'שי'], shay: ['בית', 'שי'] },
  DUP_TOLERANCE: 2.5,
  MONTHS_ON_PAGE: 4
};

/** Parses a month header such as "נובמבר 2026" or "מרץ 26". Returns "2026-11" or null. */
function parseMonthHeader_(text) {
  const s = String(text).trim();
  const monthIdx = CONFIG.MONTHS.findIndex(m => s.indexOf(m) === 0);
  const yearMatch = s.match(/(\d{2,4})\s*$/);
  if (monthIdx === -1 || !yearMatch) return null;
  let year = Number(yearMatch[1]);
  if (year < 100) year += 2000;
  return `${year}-${String(monthIdx + 1).padStart(2, '0')}`;
}

/** "2026-11" for a Date or a "2026-11-05" string. */
function monthKeyOf_(date) {
  const d = (date instanceof Date) ? date : new Date(date + 'T00:00:00');
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Returns the layout of a tab:
 * { months: [{ key, label, row, summaryRow, blocks: [{ label, start, end }] }], values }
 * Rows are 1-based. A category block is a merged range in column A, or a labeled
 * cell followed by unlabeled rows.
 */
function readLayout_(sheet) {
  const last = sheet.getLastRow();
  if (last < 1) return { months: [], values: [] };
  const values = sheet.getRange(1, 1, last, 5).getValues();

  // For every row: the label and first row of the block it belongs to.
  const label = new Array(last).fill(null);
  const blockStart = new Array(last).fill(null);
  sheet.getRange(1, 1, last, 1).getMergedRanges().forEach(m => {
    const top = m.getRow();
    const text = String(values[top - 1][0]).trim();
    for (let r = top; r <= m.getLastRow() && r <= last; r++) {
      label[r - 1] = text;
      blockStart[r - 1] = top;
    }
  });
  for (let i = 0; i < last; i++) {
    if (blockStart[i] !== null) continue;
    const own = String(values[i][0]).trim();
    if (own !== '' || i === 0) {
      label[i] = own;
      blockStart[i] = i + 1;
    } else {
      label[i] = label[i - 1];
      blockStart[i] = blockStart[i - 1];
    }
  }

  const months = [];
  for (let i = 0; i < last; i++) {
    if (blockStart[i] !== i + 1) continue;
    const key = parseMonthHeader_(label[i]);
    if (key) months.push({ key: key, label: label[i], row: i + 1 });
  }

  months.forEach((m, idx) => {
    const limit = idx + 1 < months.length ? months[idx + 1].row - 1 : last;
    m.summaryRow = limit + 1;
    m.blocks = [];
    for (let r = m.row + 1; r <= limit; r++) {
      const text = label[r - 1];
      if (IMPORT_CFG.SUMMARY_LABELS.indexOf(text) !== -1) { m.summaryRow = r; break; }
      const start = blockStart[r - 1];
      const current = m.blocks[m.blocks.length - 1];
      if (current && current.start === start) current.end = r;
      else m.blocks.push({ label: text, start: start < m.row + 1 ? m.row + 1 : start, end: r });
    }
  });

  return { months: months, values: values };
}

/** Category names offered for a month in a tab. */
function categoriesOf_(tab, month) {
  const hidden = IMPORT_CFG.HIDDEN_CATEGORIES[tab] || [];
  const names = [];
  month.blocks.forEach(b => {
    if (b.label && hidden.indexOf(b.label) === -1 && names.indexOf(b.label) === -1) names.push(b.label);
  });
  return names;
}

/** Rows in the month that look like this transaction (name in D, amount within tolerance). */
function findDuplicates_(tab, layout, monthKey, names, amount) {
  const month = layout.months.find(m => m.key === monthKey);
  if (!month) return [];
  const needles = names.map(n => String(n || '').trim()).filter(n => n !== '');
  const found = [];
  for (let r = month.row + 1; r < month.summaryRow; r++) {
    const row = layout.values[r - 1];
    const desc = String(row[3]).trim();
    const price = Number(String(row[4]).replace(/[₪,\s]/g, ''));
    if (desc === '' || isNaN(price)) continue;
    const nameHit = needles.some(n => desc.indexOf(n) !== -1 || n.indexOf(desc) !== -1);
    if (nameHit && Math.abs(price - amount) <= IMPORT_CFG.DUP_TOLERANCE) {
      const date = row[2] instanceof Date
        ? Utilities.formatDate(row[2], Session.getScriptTimeZone(), 'dd/MM/yy') : String(row[2]);
      found.push({ tab: tab, row: r, date: date, name: desc, amount: price });
    }
  }
  return found;
}

/**
 * Writes one transaction into tab/month/category.
 * newCategory=true adds the category block to the month first (latest month only).
 * Returns the row number written.
 */
function writeTransaction_(sheet, tab, monthKey, category, newCategory, name, date, amount) {
  let layout = readLayout_(sheet);
  let month = layout.months.find(m => m.key === monthKey);
  if (!month) throw new Error(`החודש ${monthKey} לא קיים בגיליון ${tab}`);

  let block = month.blocks.find(b => b.label === category);
  if (!block) {
    if (!newCategory) throw new Error(`הקטגוריה "${category}" לא קיימת בחודש ${month.label} בגיליון ${tab}`);
    if (month !== layout.months[layout.months.length - 1]) {
      throw new Error('אפשר להוסיף קטגוריה חדשה רק לחודש האחרון בגיליון');
    }
    addCategoryBlock_(sheet, tab, month, category);
    layout = readLayout_(sheet);
    month = layout.months.find(m => m.key === monthKey);
    block = month.blocks.find(b => b.label === category);
  }

  let row = null;
  for (let r = block.start; r <= block.end; r++) {
    const v = layout.values[r - 1];
    if (String(v[3]).trim() === '' && String(v[4]).trim() === '') { row = r; break; }
  }
  if (row === null) row = insertRowInBlock_(sheet, block, month);

  const numberCell = sheet.getRange(row, 2);
  if (String(numberCell.getValue()).trim() === '') numberCell.setValue(row - block.start + 1);
  sheet.getRange(row, 3, 1, 3).setValues([[date, name, amount]]);
  sheet.getRange(row, 3).setNumberFormat('dd/MM/yy');
  return row;
}

/**
 * Adds an empty row at the end of a block and returns its number. Keeps merges and SUM ranges.
 * A SUM range only grows when a row is inserted strictly inside it, so the insert point is chosen
 * to always be inside the block, never right below it.
 */
function insertRowInBlock_(sheet, block, month) {
  const cols = sheet.getLastColumn();
  let newRow;
  if (block.end > block.start) {
    // Inserting inside the block extends the merge in column A and any SUM over the block.
    sheet.insertRowBefore(block.end);
    newRow = block.end;
    const source = sheet.getRange(block.end + 1, 1, 1, cols);
    source.copyTo(sheet.getRange(newRow, 1, 1, cols), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    source.copyTo(sheet.getRange(newRow, 1, 1, cols), SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION, false);
  } else if (month && block.start > month.row + 1) {
    // Single-row block that is not the month's first: a row inserted below it could fall outside
    // the SUM (e.g. when it sits right above the summary). Insert above it instead, move the
    // existing row up into the new row, and merge the label over both rows.
    sheet.insertRowBefore(block.start);
    sheet.getRange(block.start + 1, 1, 1, 5).moveTo(sheet.getRange(block.start, 1, 1, 5));
    newRow = block.start + 1;
    const source = sheet.getRange(block.start, 1, 1, cols);
    source.copyTo(sheet.getRange(newRow, 1, 1, cols), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    source.copyTo(sheet.getRange(newRow, 1, 1, cols), SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION, false);
    sheet.getRange(block.start, 1, 2, 1).merge();
  } else {
    sheet.insertRowAfter(block.end);
    newRow = block.end + 1;
    const source = sheet.getRange(block.end, 1, 1, cols);
    source.copyTo(sheet.getRange(newRow, 1, 1, cols), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    source.copyTo(sheet.getRange(newRow, 1, 1, cols), SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION, false);
  }
  sheet.getRange(newRow, 2, 1, 4).clearContent();
  return newRow;
}

/** Adds a 2-row category block just above the month's summary row, then refreshes the totals. */
function addCategoryBlock_(sheet, tab, month, category) {
  const at = month.summaryRow;
  const cols = sheet.getLastColumn();
  sheet.insertRowsBefore(at, 2);
  const source = sheet.getRange(at - 1, 1, 1, cols);
  [at, at + 1].forEach(r => {
    source.copyTo(sheet.getRange(r, 1, 1, cols), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    source.copyTo(sheet.getRange(r, 1, 1, cols), SpreadsheetApp.CopyPasteType.PASTE_DATA_VALIDATION, false);
  });
  sheet.getRange(at, 1, 2, 5).breakApart().clearContent();
  sheet.getRange(at, 1, 2, 1).merge().setValue(category);
  FormulaService.inject(sheet, month.row, tab);
}

// ---------- System file: 'תור' and 'מיפוי' live in a separate spreadsheet in Ofer's Drive ----------
// It sits outside the shared upload folder, so Shay can't open it. All code runs as Ofer
// (trigger + web app "Execute as: Me"), so Shay never needs access to it.

function systemSpreadsheet_() {
  const id = PropertiesService.getScriptProperties().getProperty('SYSTEM_ID');
  if (!id) throw new Error('קובץ המערכת לא הוגדר. הרץ "הגדרות ייבוא".');
  return SpreadsheetApp.openById(id);
}

function getOrCreateTab_(name, header) {
  const ss = systemSpreadsheet_();
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// ---------- Merchant mapping (tab 'מיפוי': bank_name | tab | display_name | categories) ----------

function readMapping_() {
  const sheet = getOrCreateTab_(IMPORT_CFG.MAPPING_TAB, ['bank_name', 'tab', 'display_name', 'categories']);
  const last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, 4).getValues().map((r, i) => ({
    row: i + 2,
    bank: String(r[0]).trim(),
    tab: String(r[1]).trim(),
    name: String(r[2]).trim(),
    categories: String(r[3]).split('|').map(c => c.trim()).filter(c => c !== '')
  }));
}

/** Suggestion for a bank name, preferring tabs the user may use. */
function suggestFor_(mapping, bank, allowedTabs) {
  const hits = mapping.filter(m => m.bank === String(bank).trim() && allowedTabs.indexOf(m.tab) !== -1);
  if (hits.length === 0) return null;
  const hit = hits[0];
  return { tab: hit.tab, name: hit.name, category: hit.categories[0] || '' };
}

/** Learns bank -> (tab, name, category). The last-used category moves to the front. */
function learnMapping_(bank, tab, name, category) {
  const sheet = getOrCreateTab_(IMPORT_CFG.MAPPING_TAB, ['bank_name', 'tab', 'display_name', 'categories']);
  const existing = readMapping_().find(m => m.bank === String(bank).trim() && m.tab === tab);
  if (existing) {
    const cats = [category].concat(existing.categories.filter(c => c !== category));
    sheet.getRange(existing.row, 3, 1, 2).setValues([[name, cats.join('|')]]);
  } else {
    sheet.appendRow([String(bank).trim(), tab, name, category]);
  }
}
