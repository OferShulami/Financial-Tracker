/**
 * @fileoverview The approval page (web app).
 * Deploy as: Execute as "Me", access "Anyone with a Google account".
 * Each person opens a personal link (?k=<key>); the key decides who they are.
 * Ofer sees every pending transaction; Shay sees only the files she uploaded.
 */

function doGet(e) {
  const template = HtmlService.createTemplateFromFile('ReviewPage');
  template.key = (e && e.parameter && e.parameter.k) || '';
  return template.evaluate()
    .setTitle('אישור עסקאות')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** 'ofer' | 'shay' for a valid key, otherwise throws. */
function userFromKey_(key) {
  const p = props_();
  if (key && key === p.getProperty('OFER_KEY')) return 'ofer';
  if (key && key === p.getProperty('SHAY_KEY')) return 'shay';
  throw new Error('קישור לא תקין');
}

function readQueue_() {
  const sheet = getOrCreateTab_(IMPORT_CFG.QUEUE_TAB, QUEUE_HEADER);
  const last = sheet.getLastRow();
  if (last < 2) return { sheet: sheet, items: [] };
  const tz = Session.getScriptTimeZone();
  const items = sheet.getRange(2, 1, last - 1, QUEUE_HEADER.length).getValues().map((r, i) => ({
    row: i + 2,
    id: String(r[0]),
    fileId: String(r[1]),
    fileName: String(r[2]),
    uploader: String(r[3]),
    date: r[4] instanceof Date ? Utilities.formatDate(r[4], tz, 'yyyy-MM-dd') : String(r[4]),
    bank: String(r[5]),
    amount: Number(r[6]),
    status: String(r[7]),
    note: String(r[8] || '')
  }));
  return { sheet: sheet, items: items };
}

function visibleTo_(user, item) {
  return user === 'ofer' || item.uploader === user;
}

/** Everything the page needs: pending items with suggestions and duplicates, and per-tab months/categories. */
function getReviewData(key) {
  const user = userFromKey_(key);
  const allowed = IMPORT_CFG.ALLOWED_TABS[user];
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  const layouts = {};
  const tabs = {};
  allowed.forEach(tab => {
    const layout = readLayout_(ss.getSheetByName(tab));
    layouts[tab] = layout;
    const months = layout.months.slice(-IMPORT_CFG.MONTHS_ON_PAGE);
    tabs[tab] = {
      months: months.map(m => ({ key: m.key, label: m.label })),
      categories: months.reduce((acc, m) => { acc[m.key] = categoriesOf_(tab, m); return acc; }, {})
    };
  });

  const mapping = readMapping_();
  const queue = readQueue_().items;
  const items = queue
    .filter(it => it.status === 'pending' && visibleTo_(user, it))
    .map(it => {
      const suggestion = suggestFor_(mapping, it.bank, allowed);
      const monthKey = it.date ? monthKeyOf_(it.date) : '';
      const names = [it.bank, suggestion && suggestion.name];
      let dups = [];
      allowed.forEach(tab => { dups = dups.concat(findDuplicates_(tab, layouts[tab], monthKey, names, it.amount)); });
      dups.forEach(d => { d.where = `${d.tab}, שורה ${d.row}`; });
      // The same transaction from another file (the same export uploaded twice).
      // Matches inside one file are separate charges (e.g. two coffees), so they are not flagged.
      queue
        .filter(o => o.id !== it.id && o.fileId !== it.fileId && o.status !== 'skipped' && visibleTo_(user, o) &&
          o.date === it.date && o.bank === it.bank && o.amount === it.amount)
        .forEach(o => dups.push({ tab: 'תור', row: o.row, date: o.date.split('-').reverse().join('/').replace(/\/(\d\d)(\d\d)$/, '/$2'),
          name: o.bank, amount: o.amount,
          where: `גם בקובץ ${o.fileName}${o.status === 'done' ? ' (כבר נרשמה)' : ' (ממתינה)'}` }));
      return {
        id: it.id, date: it.date, bank: it.bank, amount: it.amount, fileName: it.fileName,
        monthKey: monthKey, suggestion: suggestion, dups: dups, note: it.note
      };
    });

  return { user: user, allowedTabs: allowed, tabs: tabs, items: items };
}

/** Page button "בדוק קבצים חדשים": runs the import as Ofer (no emails). */
function importFromPage(key) {
  userFromKey_(key);
  const counts = runImport_(false);
  if (!counts) return { busy: true };
  return { imported: counts.ofer + counts.shay, errors: counts.errors };
}

/**
 * Handles one card.
 * decision: { id, action: 'add'|'skip', tab, month, category, newCategory, name }
 */
function processItem(key, decision) {
  const user = userFromKey_(key);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const queue = readQueue_();
    const item = queue.items.find(it => it.id === decision.id);
    if (!item || !visibleTo_(user, item)) throw new Error('העסקה לא נמצאה');
    if (item.status !== 'pending') return { ok: true, note: 'כבר טופלה' };

    if (decision.action === 'skip') {
      queue.sheet.getRange(item.row, 8, 1, 2).setValues([['skipped', `דילג: ${user}`]]);
      return { ok: true, note: 'דילגת' };
    }

    const tab = String(decision.tab);
    if (IMPORT_CFG.ALLOWED_TABS[user].indexOf(tab) === -1) throw new Error('אין הרשאה לגיליון הזה');
    const name = String(decision.name || '').trim();
    const category = String(decision.category || '').trim();
    if (!name || !category) throw new Error('חסר שם או קטגוריה');

    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tab);
    // A row with an impossible date in the bank file (date '') goes on the 1st of the chosen month.
    const parts = (item.date || `${decision.month}-01`).split('-').map(Number);
    const date = new Date(parts[0], parts[1] - 1, parts[2]);
    const row = writeTransaction_(sheet, tab, String(decision.month), category, !!decision.newCategory,
      name, date, item.amount);

    learnMapping_(item.bank, tab, name, category);
    const done = `${tab}!D${row} (${user})`;
    queue.sheet.getRange(item.row, 8, 1, 2).setValues([['done', item.note ? `${item.note} · ${done}` : done]]);
    return { ok: true, note: `נרשם ב-${tab}, שורה ${row}` };
  } finally {
    lock.releaseLock();
  }
}
