# Financial Tracker 📊

> A shared household budget in Google Sheets. Drop the monthly credit-card export into a shared Drive folder, approve each transaction on your phone, and it lands in the right month and category. It runs entirely on **Google Apps Script**: no server, no bot tokens, no local machine.

![Google Apps Script](https://img.shields.io/badge/Google%20Apps%20Script-4285F4?logo=google&logoColor=white)
![Google Sheets](https://img.shields.io/badge/Google%20Sheets-34A853?logo=googlesheets&logoColor=white)
![Google Drive](https://img.shields.io/badge/Google%20Drive-4285F4?logo=googledrive&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)

---

## Overview

Tracking a shared budget by hand is slow. Every month someone copies dozens of credit-card transactions into a spreadsheet, decides whether each one is a **household** or a **personal** expense, gives it a clean name, puts it in the right category, and keeps the totals correct.

This project automates that work and keeps a human in the loop:

1. **Upload.** Either partner drops the monthly **Isracard** Excel export into a shared Google Drive folder, from a phone or a computer.
2. **Prepare.** Every hour, or on demand from a menu, Apps Script converts the file, reads the transactions and queues them. It suggests a sheet, a name and a category for merchants it has seen before, and it flags possible duplicates.
3. **Approve.** An email links to a mobile-friendly approval page. Each transaction gets a card. Pick 🏠 Home / 👤 Ofer / 👤 Shay, confirm the category (or add a new one), and approve or skip. For a possible duplicate, the page shows the existing row and asks what to do.
4. **Write.** Approved rows go into the correct month and category block. The page fills the first free row, or inserts a new row and keeps merges and totals intact. It also remembers the merchant for next time.

Alongside the import, the existing in-sheet automation numbers rows, adds dates, deploys each new month from templates, and splits shared home costs 50/50 into the personal sheets.

## Architecture

```mermaid
flowchart LR
    A[Isracard .xlsx] -->|upload| B[(Shared Drive folder)]
    B -->|hourly trigger / menu| C[Import.gs<br/>convert + parse]
    C --> D[(System file: תור<br/>pending queue)]
    C -->|email with link| U[Ofer / Shay]
    U --> E[Approval page<br/>Review.gs + ReviewPage.html]
    D --> E
    M[(System file: מיפוי<br/>learned merchants)] <--> E
    E -->|Layout.gs| F[(Sheets: בית / עופר / שי)]
    G[Code.gs<br/>numbering, templates, formulas] --> F
```

| File | Responsibility |
|------|----------------|
| `apps_script/Import.gs` | Menu, settings, hourly trigger. Converts xlsx → Sheet via the Drive API, parses Isracard sections, queues rows, sends emails |
| `apps_script/Review.gs` | Web app: personal links, per-user visibility and permissions, processes each approve/skip |
| `apps_script/ReviewPage.html` | The approval page (RTL, mobile-first, light/dark) |
| `apps_script/Layout.gs` | Reads month and category blocks from merged cells, finds duplicates, writes rows, adds categories, learns merchants |
| `apps_script/Code.gs` | In-sheet automation: auto-numbering, auto-date, monthly templates, formula injection |

## Features

- **Zero infrastructure.** Everything runs inside the spreadsheet's Apps Script project, on Google's servers.
- **Robust parsing.** The parser finds every `תאריך רכישה` header row, so both the local and the abroad sections of the export are read. It accepts real dates or `dd.mm.yy` text, ignores zero amounts, and moves broken files to an `שגיאה` folder with an email alert.
- **Human-in-the-loop.** Nothing is written until someone approves it. Duplicates are never skipped silently.
- **Learns merchants.** The page remembers each bank name with its sheet, display name and recent categories, and pre-fills them next time.
- **Layout-aware writes.** Categories are detected from merged column-A blocks. A full block grows by one row without breaking merges or `SUM` ranges. A new category is added just above the month's summary row, and the totals are rebuilt.
- **Two users, two views.** The admin sees every pending transaction. The second user sees only the files she uploaded and can assign them only to Home or to her own sheet.
- **No secrets in code.** Folder ID, emails, page URL and access keys live in Script Properties.
- **Runs as the owner.** The trigger and the web app (*Execute as: Me*) both run as the owner. The second user only needs upload access to the shared folder. The queue and the mapping live in a separate system file in the owner's Drive, outside the shared folder.

## Setup

### 1. Spreadsheet
The spreadsheet has the tabs `בית`, `עופר`, `שי` and their templates `שבלונה בית/עופר/שי`. Each month starts with a header such as `נובמבר 2026` in column A. Each category is a block whose name sits in a merged column-A cell. Give every block a name.

### 2. Apps Script
1. In the sheet, open **Extensions → Apps Script** and add the files from `apps_script/`. Use the same names: `Code`, `Layout`, `Import`, `Review` (script) and `ReviewPage` (HTML). Apps Script does not allow two files with the same name, even of different types.
2. Turn on **Project Settings → Show "appsscript.json" manifest file in editor**, and paste `apps_script/appsscript.json` into it. This adds the **Drive API** (v3) service, the time zone and the web app settings.
3. Select **Deploy → New deployment → Web app**. Set *Execute as*: **Me**, and *Who has access*: **Anyone with a Google account**. Copy the web app URL.
4. Reload the sheet. In the new **💳 ייבוא ישראכרט** menu, run **הגדרות ייבוא**. Enter the Drive folder link, both email addresses and the web app URL. This creates the `עובד`/`שגיאה` subfolders, the system file `מעקב כלכלי – מערכת` (queue + mapping, in your Drive root), the access keys and the hourly trigger.
5. **קישורים לדף האישורים** shows each person's personal link. Keep the links private: the key in the link is the login.

For the full go-live order (test on a copy first, then the checks), see [docs/SETUP.md](docs/SETUP.md).

### 3. Optional: import an existing merchant mapping
If you used the earlier bot, `scripts/migrate_mapping.py` copies `config/mapping.json` into the system file's `מיפוי` tab (format: `config/mapping.example.json`). First share the system file with your service account, then run `python scripts/migrate_mapping.py "<system file link>"`.

## Usage
Drop the Excel export into the shared folder. Within an hour you get an email; open the link and approve. To import right away, tap **🔄 בדוק קבצים חדשים** on the page. The sheet menu's **ייבא עכשיו** runs as whoever clicks it, so only the owner should use it.

## Tests
The `tests/` folder runs the real `.gs` files in Node against small fakes of the Google services, with made-up data. The fake sheet keeps merged cells and `SUM` ranges in step with row inserts, the way Google Sheets does. The tests cover parsing, who sees what, suggestions, duplicates, row writing, totals and permissions.

```bash
TZ=Asia/Jerusalem node --test tests/
```

- `node tests/preview.js <folder>` builds a clickable preview of the approval page with fake data.
- `python scripts/check_export.py <export.xlsx>` runs the parser on a real export on your own machine. It prints counts and totals only, with no merchant names unless you pass `--show`.

### Checking the parser against real exports (local only, nothing is uploaded)
Each Isracard export carries its own totals, so the parser can be checked against the bank itself:
- `python scripts/reconcile_exports.py imports/*.xlsx` compares the sum of the rows the parser read with each section's `סה"כ` row and with the card total. It prints only OK or the difference.
- `python scripts/parse_report.py imports/*.xlsx` writes `reports/parse-report.xlsx`: every row of each export next to what the parser read from it. Rows it read differently are red, and skipped rows are grey with the reason. It holds real data, so keep it local.
- `python scripts/anonymize_export.py imports/*.xlsx` makes anonymized copies in `samples/`. Then `python scripts/samples_to_json.py` turns them into `tests/data/`, and `tests/samples.test.js` checks the parser on them against a second, independent reader. Without `tests/data/`, those tests are skipped.

`imports/`, `samples/`, `tests/data/` and `reports/` are git-ignored.

## Project history
Version 1 was a Python Telegram bot. It needed a running computer and a bot token, and only one person could use it. Version 2 moved everything into Apps Script so both partners can use it from their phones.

## License
Released under the [MIT License](LICENSE).
