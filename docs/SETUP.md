# Go-live checklist

This is the step-by-step order for deploying v2. The short version is in the README under **Setup**.
Rule: **test everything on a copy of the spreadsheet first.** Touch the real sheet only after the copy passes part 3.

## 1. Before you start
- [ ] Every block in column A has a name: in `שבלונה עופר`, in `שבלונה שי` and in the current month. The page offers only named blocks.
- [ ] Locally, all tests pass: `TZ=Asia/Jerusalem node --test tests/`

## 2. Test environment (a copy)
- [ ] **File → Make a copy** of the spreadsheet. The copy gets its own Apps Script project.
- [ ] Create a test folder in Drive. Don't share it yet.
- [ ] In the copy, open **Extensions → Apps Script**:
  - [ ] **Project Settings ⚙️ → Show "appsscript.json" manifest file in editor**, then replace its content with `apps_script/appsscript.json`. This sets the time zone, V8, the Drive API v3 service and the web app settings.
  - [ ] Add the files `Layout`, `Import`, `Review` (script) and `ReviewPage` (HTML). Paste them from `apps_script/`. `Code` is already there.
  - [ ] Save, then check that **Services** shows `Drive` (v3).
- [ ] **Deploy → New deployment → Web app**. *Execute as*: Me. *Who has access*: Anyone with a Google account. Approve the Google permission screen yourself. Copy the URL.
- [ ] Reload the copy. Run **💳 ייבוא ישראכרט → הגדרות ייבוא** and enter the test folder link, both emails and the web app URL.
- [ ] Check:
  - [ ] The file `מעקב כלכלי – מערכת` exists in the root of your Drive, with the `תור` and `מיפוי` tabs.
  - [ ] The test folder now has the `עובד` and `שגיאה` subfolders.
  - [ ] In the script editor, **Triggers ⏰** shows `importNewFiles` running every hour.

## 3. End-to-end test on the copy
- [ ] Upload one real export to the test folder. Pick one with `$` rows or a refund. Run **ייבא עכשיו**.
- [ ] The rows appear in `תור`, the file moved to `עובד`, and an email arrived.
- [ ] The hidden tab `שערים` in the system file shows a USD → ILS number, not `#N/A`. (The `CURRENCY:USDILS` syntax is unverified.)
- [ ] Open your link on the phone:
  - [ ] approve rows into each tab;
  - [ ] create one new category;
  - [ ] skip one row.
- [ ] In the copy, check:
  - [ ] each row is in the right month and category block;
  - [ ] the SUM ranges include the new rows;
  - [ ] `סיכום` and `סה"כ חודשי` are right;
  - [ ] the merchants were learned in `מיפוי`.
- [ ] Upload the same file again and import. The page must flag the duplicates.
- [ ] Shay: she uploads a file and taps **🔄 בדוק קבצים חדשים**. She sees only her file, and only the בית/שי tabs.

**After a code fix:** paste the changed file, then **Deploy → Manage deployments → ✏️ → Version: New version**. The URL and the personal links stay the same. A *New deployment* would change the URL.

## 4. Go live
- [ ] In the copy, delete the `importNewFiles` trigger (or delete the copy). Otherwise two systems run imports.
- [ ] In Drive, create the real folder `ייבוא ישראכרט`. Share it with Shay as **Editor**, so she can upload.
- [ ] Repeat part 2 in the **real** spreadsheet's Apps Script project, with the real folder. This creates a new system file and new personal links.
- [ ] Optional: migrate the learned merchants.
  1. Share the new system file with the service account as Editor.
  2. Run `.venv/bin/python scripts/migrate_mapping.py "<system file link>"`.
  3. Check that the rows appear in `מיפוי`.
- [ ] Remove the service account. It is no longer needed:
  - [ ] take it off the system file and off the main sheet;
  - [ ] delete its key in Google Cloud;
  - [ ] delete `config/service_account.json`.
- [ ] Send Shay her personal link.
- [ ] The first real month: each of you imports one export.
- [ ] The next day, check that **Executions** in the script editor shows the hourly runs with no failures.

## 5. Keep the repo in sync
The live project is the source of truth. After any change there, copy the files back into `apps_script/` and compare them by SHA-256, then commit.
