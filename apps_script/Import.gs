/**
 * @fileoverview Picks up Isracard exports from a shared Drive folder and queues their
 * transactions for approval in the 'תור' tab of the system file, then emails a link to the approval page.
 *
 * Needs the Drive advanced service (v3) enabled in the Apps Script editor.
 * Settings live in Script Properties (set from the menu), never in the code:
 *   FOLDER_ID, OFER_EMAIL, SHAY_EMAIL, WEBAPP_URL, OFER_KEY, SHAY_KEY, SYSTEM_ID
 * The menu runs as whoever clicks it, so only Ofer should use it.
 * Shay imports from the button on the approval page, which runs as Ofer.
 */

const QUEUE_HEADER = ['id', 'file_id', 'file_name', 'uploader', 'date', 'bank', 'amount', 'status', 'note', 'imported_at'];
const XLSX_MIME = ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel'];

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('💳 ייבוא ישראכרט')
    .addItem('ייבא עכשיו', 'importNewFiles')
    .addItem('קישורים לדף האישורים', 'showReviewLinks')
    .addSeparator()
    .addItem('הגדרות ייבוא', 'setupImport')
    .addToUi();
}

function props_() {
  return PropertiesService.getScriptProperties();
}

/** Menu: asks for the settings, creates the subfolders, the keys and the hourly trigger. */
function setupImport() {
  const ui = SpreadsheetApp.getUi();
  const p = props_();
  const ask = (key, question) => {
    const current = p.getProperty(key) || '';
    const res = ui.prompt('הגדרות ייבוא', `${question}\n(ערך נוכחי: ${current || 'אין'})\nהשאר ריק כדי לא לשנות.`, ui.ButtonSet.OK_CANCEL);
    if (res.getSelectedButton() !== ui.Button.OK) throw new Error('בוטל');
    const value = res.getResponseText().trim();
    if (value) p.setProperty(key, value);
  };

  ask('FOLDER_ID', 'קישור או ID של התיקייה המשותפת בדרייב:');
  ask('OFER_EMAIL', 'כתובת המייל של עופר:');
  ask('SHAY_EMAIL', 'כתובת המייל של שי:');
  ask('WEBAPP_URL', 'כתובת דף האישורים (Deploy > Web app URL):');

  const folderValue = p.getProperty('FOLDER_ID') || '';
  const idMatch = folderValue.match(/[-\w]{25,}/);
  if (idMatch) p.setProperty('FOLDER_ID', idMatch[0]);
  ['OFER_KEY', 'SHAY_KEY'].forEach(k => {
    if (!p.getProperty(k)) p.setProperty(k, Utilities.getUuid().replace(/-/g, ''));
  });

  const folder = DriveApp.getFolderById(p.getProperty('FOLDER_ID'));
  subfolder_(folder, 'עובד');
  subfolder_(folder, 'שגיאה');

  // System file in the root of Ofer's Drive (not in the shared folder).
  if (!p.getProperty('SYSTEM_ID')) {
    p.setProperty('SYSTEM_ID', SpreadsheetApp.create('מעקב כלכלי – מערכת').getId());
  }
  getOrCreateTab_(IMPORT_CFG.QUEUE_TAB, QUEUE_HEADER);
  getOrCreateTab_(IMPORT_CFG.MAPPING_TAB, ['bank_name', 'tab', 'display_name', 'categories']);
  const system = systemSpreadsheet_();
  system.getSheets()
    .filter(s => [IMPORT_CFG.QUEUE_TAB, IMPORT_CFG.MAPPING_TAB].indexOf(s.getName()) === -1)
    .forEach(s => { if (s.getLastRow() === 0) system.deleteSheet(s); });

  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'importNewFiles')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('importNewFiles').timeBased().everyHours(1).create();

  ui.alert('ההגדרות נשמרו. הייבוא ירוץ אוטומטית כל שעה.');
  showReviewLinks();
}

function showReviewLinks() {
  const p = props_();
  const url = p.getProperty('WEBAPP_URL');
  if (!url) { SpreadsheetApp.getUi().alert('חסרה כתובת דף האישורים. הרץ "הגדרות ייבוא".'); return; }
  const systemId = p.getProperty('SYSTEM_ID');
  SpreadsheetApp.getUi().alert(
    'קישורים אישיים (אל תשתפו אותם):\n\n' +
    `עופר:\n${reviewLink_('ofer')}\n\nשי:\n${reviewLink_('shay')}` +
    (systemId ? `\n\nקובץ המערכת (תור + מיפוי), רק לעופר:\nhttps://docs.google.com/spreadsheets/d/${systemId}/edit` : '')
  );
}

function reviewLink_(user) {
  const p = props_();
  return `${p.getProperty('WEBAPP_URL')}?k=${p.getProperty(user === 'shay' ? 'SHAY_KEY' : 'OFER_KEY')}`;
}

function subfolder_(folder, name) {
  const it = folder.getFoldersByName(name);
  return it.hasNext() ? it.next() : folder.createFolder(name);
}

/** Hourly trigger + Ofer's menu. (A trigger passes an event object, so the options live in runImport_.) */
function importNewFiles() {
  runImport_(true);
}

/**
 * Queues every new Excel file in the folder.
 * Returns { ofer, shay } counts, or null if another import is running.
 */
function runImport_(sendEmails) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return null;
  try {
    const p = props_();
    const folderId = p.getProperty('FOLDER_ID');
    if (!folderId) throw new Error('התיקייה לא הוגדרה. הרץ "הגדרות ייבוא".');
    const folder = DriveApp.getFolderById(folderId);
    const done = subfolder_(folder, 'עובד');
    const failed = subfolder_(folder, 'שגיאה');
    const queue = getOrCreateTab_(IMPORT_CFG.QUEUE_TAB, QUEUE_HEADER);

    const counts = { ofer: 0, shay: 0 };
    const errors = [];
    const files = folder.getFiles();
    while (files.hasNext()) {
      const file = files.next();
      const isExcel = XLSX_MIME.indexOf(file.getMimeType()) !== -1 || /\.xlsx?$/i.test(file.getName());
      if (!isExcel) continue;
      try {
        const uploader = uploaderOf_(file);
        const rows = parseIsracard_(file);
        if (rows.length === 0) throw new Error('לא נמצאו עסקאות בקובץ');
        const now = new Date();
        const out = rows.map(r => {
          const fx = toShekels_(r.amount, r.currency);
          const badDate = r.badDate ? `⚠️ תאריך לא תקין בקובץ (${r.badDate}): בחר חודש, ייכתב ה-1 בחודש` : '';
          const note = [badDate, fx.note].filter(String).join(' · ');
          return [Utilities.getUuid().slice(0, 8), file.getId(), file.getName(), uploader,
            r.date, r.bank, fx.amount, 'pending', note, now];
        });
        const start = queue.getLastRow() + 1;
        queue.getRange(start, 5, out.length, 1).setNumberFormat('@'); // keep dates as text
        queue.getRange(start, 1, out.length, QUEUE_HEADER.length).setValues(out);
        file.moveTo(done);
        counts[uploader] += rows.length;
      } catch (err) {
        file.moveTo(failed);
        errors.push(`${file.getName()}: ${err.message}`);
      }
    }
    if (sendEmails) notify_(counts, errors);
    else if (errors.length) notify_({ ofer: 0, shay: 0 }, errors); // errors always reach Ofer
    counts.errors = errors.length;
    return counts;
  } finally {
    lock.releaseLock();
  }
}

/** 'shay' if Shay owns the file (she uploaded it), otherwise 'ofer'. */
function uploaderOf_(file) {
  const shay = (props_().getProperty('SHAY_EMAIL') || '').toLowerCase();
  const owner = file.getOwner();
  const email = owner ? String(owner.getEmail()).toLowerCase() : '';
  return shay && email === shay ? 'shay' : 'ofer';
}

/**
 * Converts the Excel file to a temporary Google Sheet and reads the transactions.
 * Finds every header row with 'תאריך רכישה' (Isracard has separate local/abroad sections).
 * Returns [{ date: 'yyyy-MM-dd', bank, amount, currency }]. Amount is the charged amount; refunds are negative.
 * A row whose date cell looks like a date but is impossible (e.g. 31.02.26) is kept with date ''
 * and badDate = the cell text, so the approval page can ask instead of dropping the charge.
 */
function parseIsracard_(file) {
  const temp = Drive.Files.create(
    { name: `tmp-import-${file.getName()}`, mimeType: MimeType.GOOGLE_SHEETS },
    file.getBlob(),
    { fields: 'id' }
  );
  try {
    const result = [];
    const tz = Session.getScriptTimeZone();
    SpreadsheetApp.openById(temp.id).getSheets().forEach(sheet => {
      let cols = null;
      sheet.getDataRange().getValues().forEach(row => {
        const cells = row.map(c => String(c).trim());
        if (cells.indexOf('תאריך רכישה') !== -1) {
          cols = { date: cells.indexOf('תאריך רכישה'), bank: cells.indexOf('שם בית עסק'), amount: cells.indexOf('סכום חיוב'),
            currency: cells.indexOf('מטבע חיוב') };
          if (cols.bank === -1 || cols.amount === -1) cols = null;
          return;
        }
        if (!cols) return;
        const date = parseDate_(row[cols.date]);
        const rawDate = String(row[cols.date]).trim();
        const badDate = !date && DATE_TEXT_RE.test(rawDate);
        // Refunds (זיכוי) stay negative, so they lower the month's total.
        const amount = Number(String(row[cols.amount]).replace(/[₪,\s]/g, ''));
        const bank = String(row[cols.bank]).trim();
        if ((date || badDate) && bank && amount && !isNaN(amount)) {
          const item = { date: date ? Utilities.formatDate(date, tz, 'yyyy-MM-dd') : '', bank: bank, amount: amount,
            currency: currencyCode_(cols.currency === -1 ? '' : row[cols.currency]) };
          if (badDate) item.badDate = rawDate;
          result.push(item);
        }
      });
    });
    return result;
  } finally {
    DriveApp.getFileById(temp.id).setTrashed(true);
  }
}

/** '₪' / 'ש"ח' / '' -> 'ILS', '$' -> 'USD', '€' -> 'EUR', '£' -> 'GBP'; other codes as they are. */
function currencyCode_(value) {
  const s = String(value || '').trim().toUpperCase();
  if (s === '' || s === '₪' || s === 'ILS' || s.indexOf('ש"ח') !== -1 || s.indexOf('ש״ח') !== -1 || s.indexOf('שקל') !== -1) return 'ILS';
  if (s === '$' || s === 'USD' || s.indexOf('דולר') !== -1) return 'USD';
  if (s === '€' || s === 'EUR' || s.indexOf('יורו') !== -1) return 'EUR';
  if (s === '£' || s === 'GBP') return 'GBP';
  return s;
}

const FX_SYMBOL = { USD: '$', EUR: '€', GBP: '£' };

/**
 * Converts a foreign-currency charge to shekels at today's rate (Google Finance).
 * Returns { amount, note }. If no rate is found, the amount stays in the foreign currency
 * and the note says so, so the approval page can warn.
 */
function toShekels_(amount, currency) {
  if (!currency || currency === 'ILS') return { amount: amount, note: '' };
  const original = `${FX_SYMBOL[currency] || currency + ' '}${amount}`;
  const rate = fxRate_(currency);
  if (!rate) return { amount: amount, note: `⚠️ חויב ${original}, לא נמצא שער. הסכום בגיליון יהיה בדולר` };
  return { amount: Math.round(amount * rate * 100) / 100, note: `הומר מ-${original} לפי שער ${rate.toFixed(3)}` };
}

const fxCache_ = {};

/**
 * Today's rate from a GOOGLEFINANCE cell in the hidden 'שערים' tab of the system file.
 * Google does not let Apps Script read historical rates, so this is the rate at import time
 * (delayed up to 20 minutes). Returns a number or null.
 */
function fxRate_(currency) {
  if (currency in fxCache_) return fxCache_[currency];
  const sheet = getOrCreateTab_('שערים', ['currency', 'rate']);
  if (!sheet.isSheetHidden()) sheet.hideSheet();
  const cell = sheet.getRange(2, 1, 1, 2);
  cell.setValues([[currency, `=GOOGLEFINANCE("CURRENCY:${currency}ILS")`]]);
  let rate = null;
  for (let i = 0; i < 5 && rate === null; i++) {
    SpreadsheetApp.flush();
    const v = Number(sheet.getRange(2, 2).getValue());
    if (v > 0) rate = v;
    else Utilities.sleep(1000);
  }
  fxCache_[currency] = rate;
  return rate;
}

const DATE_TEXT_RE = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/;

/** Accepts a Date, "dd.mm.yy", "dd/mm/yyyy" and similar. Impossible dates (31.02.26) give null. */
function parseDate_(value) {
  if (value instanceof Date) return isNaN(value) ? null : value;
  const m = String(value).trim().match(DATE_TEXT_RE);
  if (!m) return null;
  let year = Number(m[3]);
  if (year < 100) year += 2000;
  const d = new Date(year, Number(m[2]) - 1, Number(m[1]));
  // new Date() rolls 31.02 over to 03.03; refuse it instead.
  return d.getDate() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 ? d : null;
}

function notify_(counts, errors) {
  const p = props_();
  const emails = { ofer: p.getProperty('OFER_EMAIL'), shay: p.getProperty('SHAY_EMAIL') };
  ['ofer', 'shay'].forEach(user => {
    if (!counts[user] || !emails[user]) return;
    MailApp.sendEmail(emails[user], `💳 ${counts[user]} עסקאות מחכות לאישור`,
      `יובאו ${counts[user]} עסקאות חדשות מישראכרט.\n\nלאישור:\n${reviewLink_(user)}`);
  });
  if (errors.length && emails.ofer) {
    MailApp.sendEmail(emails.ofer, '⚠️ שגיאה בייבוא ישראכרט',
      `הקבצים הבאים הועברו לתיקייה "שגיאה":\n\n${errors.join('\n')}`);
  }
}
